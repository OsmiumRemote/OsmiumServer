import { createHmac, hkdfSync } from "node:crypto";
import { isIP } from "node:net";
import { HISTORY_RETENTION_MS, STORAGE_HOT_LIMIT } from "./storage-protocol.mjs";
import { sqliteTransaction } from "./storage-records.mjs";

const noticeLifetime = 30 * 86400_000;
const methods = {
  login: ["邮箱密码", "Email and password"],
  login_key: ["登录密钥", "Login key"],
  login_2fa: ["两步验证", "Two-factor authentication"],
  qr_login: ["扫码登录", "QR code"],
  qr_login_external: ["外部扫码登录", "External QR code"],
  oauth_google: ["Google登录", "Google"],
  oauth_qq: ["QQ登录", "QQ"],
  oauth_wechat: ["微信登录", "WeChat"],
  recovery_login: ["保密邮箱验证码", "Recovery email code"]
};
const regions = ["zh-CN", "en"].map(locale => new Intl.DisplayNames(locale, { type: "region" }));

function canonicalIp(value) {
  if (typeof value !== "string" || value.length > 64) return "";
  const ip = value.trim();
  if (isIP(ip) === 4) return ip === "0.0.0.0" ? "" : ip;
  if (isIP(ip) !== 6 || ip.includes("%")) return "";
  const v6 = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(v6);
  if (!mapped) return v6 === "::" ? "" : v6;
  const [hi, lo] = mapped.slice(1).map(part => Number.parseInt(part, 16));
  return canonicalIp([hi >> 8, hi & 255, lo >> 8, lo & 255].join("."));
}

function field(value, limit = 64) {
  return typeof value === "string" ? value.toWellFormed().replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ").trim().slice(0, limit).toWellFormed() : "";
}

function locationOf(relay, ip) {
  try {
    const city = relay?.city?.get(ip);
    const geo = relay?.geoIndex?.get(ip);
    const country = geo?.country || city?.country?.iso_code;
    const sameCountry = !geo?.country || geo.country === city?.country?.iso_code;
    const places = regions.map((names, index) => {
      const local = row => field(row?.names?.[index ? "en" : "zh-CN"] || row?.names?.en || row?.names?.["zh-CN"]);
      const region = /^[A-Z]{2}$/.test(country) ? names.of(country) : local(city?.country);
      const divisions = sameCountry ? (city?.subdivisions ?? []).map(local) : [];
      const cached = !index || !divisions.length;
      const province = cached && geo?.region !== country && field(geo?.region) || divisions[0];
      const town = cached && field(geo?.city) || sameCountry && local(city?.city);
      const parts = [region, province, ...(province === divisions[0] ? divisions.slice(1) : []), town];
      return [...new Set(parts.filter(Boolean))].join(" / ");
    });
    const asn = relay?.asn?.get(ip);
    const provider = field(asn?.autonomous_system_organization || geo?.isp, 96);
    const number = asn?.autonomous_system_number ?? geo?.asn;
    const network = [provider, Number.isSafeInteger(number) && number > 0 && "AS" + number].filter(Boolean).join(" - ");
    return { places, network };
  } catch {
    return { places: [], network: "" };
  }
}

export function qrLoginLocation(relay, address, hint) {
  const ip = canonicalIp(address);
  const place = ip && locationOf(relay, ip).places[0];
  return place || field(hint, 160) || "未知位置";
}

function render(data, english) {
  const pick = (zh, en) => english ? en : zh;
  const index = Number(english);
  const unknown = pick("未知", "Unknown");
  const method = Object.hasOwn(methods, data.method) ? methods[data.method][index] : unknown;
  const device = [data.device, data.os].filter(Boolean).join(" / ");
  const line = (label, text) => ({ kind: "paragraph", runs: [{ text: label, bold: true }, { text: text || unknown }] });
  return [
    line(pick("登录IP片段　", "IP address  "), data.mask),
    line(pick("IP归属地　", "Approximate location  "), data.places[index]),
    line(pick("网络运营商　", "Network  "), data.network),
    line(pick("登录方式　", "Sign-in method  "), method + (data.secondFactor ? pick(" + 两步验证", " + two-factor authentication") : "")),
    line(pick("登录设备　", "Device  "), device),
    ...(data.deviceId ? [line(pick("设备ID　", "Device ID  "), data.deviceId)] : []),
    { kind: "paragraph", runs: [{ text: pick(
      "IP归属地仅供参考。若非本人登录，请在账户与安全中移除陌生设备、更改密码并检查两步验证。",
      "IP location is approximate. If this was not you, remove unfamiliar devices, change your password and check two-factor authentication in Account & Security."
    ) }] }
  ];
}

export function openLoginAlerts(db, secret, seal, open) {
  const key = hkdfSync("sha256", secret, "Osmium login alerts", "address-v1", 32);
  const fingerprint = (uid, ip) => createHmac("sha256", key).update(uid).update("\0").update(ip).digest();
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_login_addresses (
      uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tag BLOB NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY(uid,tag)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS account_login_addresses_expiry ON account_login_addresses(last_seen);
  `);
  const initialized = db.prepare("SELECT 1 FROM account_login_addresses WHERE uid=? LIMIT 1");
  const previous = db.prepare("SELECT last_seen FROM account_login_addresses WHERE uid=? AND tag=?");
  const touch = db.prepare(`INSERT INTO account_login_addresses(uid,tag,last_seen) VALUES(?,?,?)
    ON CONFLICT(uid,tag) DO UPDATE SET last_seen=max(last_seen,excluded.last_seen)`);
  const expire = db.prepare("DELETE FROM account_login_addresses WHERE last_seen<?");
  const insert = db.prepare("INSERT INTO account_notices(recipient,kind,ref,created,expires) VALUES(?,'login_ip',?,?,?)");

  async function record(uid, input, { storage, relay, decrypt, mask }) {
    const ip = canonicalIp(input.ip);
    if (!ip) return false;
    const tag = fingerprint(uid, ip);
    const seeds = [];
    if (!input.registration && !initialized.get(uid) && storage) {
      try {
        const rows = storage.readCache("login", uid, { limit: STORAGE_HOT_LIMIT }).values;
        for (const row of rows) {
          const old = canonicalIp(await decrypt(row.ip_enc).catch(() => ""));
          if (old && Number.isSafeInteger(row.created_at)) seeds.push([fingerprint(uid, old), row.created_at]);
        }
      } catch {
        console.warn("[LoginAlert] Recent address history unavailable");
      }
    }
    return sqliteTransaction(db, () => {
      for (const [hash, at] of seeds) touch.run(uid, hash, at);
      const known = previous.get(uid, tag);
      touch.run(uid, tag, input.at);
      if (input.registration || known && known.last_seen >= input.at - HISTORY_RETENTION_MS) return false;
      const deviceText = value => field(value).replaceAll(ip, mask(ip));
      const data = {
        mask: mask(ip), method: input.method, secondFactor: input.secondFactor,
        deviceId: /^\d{6,12}$/.test(input.deviceId) && input.deviceId !== "000000" ? input.deviceId : "",
        device: deviceText(input.deviceName), os: deviceText(input.osVersion), ...locationOf(relay, ip)
      };
      const ref = seal("login:" + uid + ":" + input.at, data).toString("base64url");
      insert.run(uid, ref, input.at, input.at + noticeLifetime);
      return true;
    });
  }

  function message(uid, row, language, detail = false) {
    const english = language === "en";
    const summary = {
      id: -row.seq, kind: "login_ip", publishedAt: row.created,
      title: english ? "Sign-in from a new IP address" : "新IP登录提醒",
      preview: english ? "Your account was accessed from a new IP address. Review the sign-in details." :
        "你的账户已从新IP地址登录，请核对登录详情。"
    };
    if (!detail) return summary;
    const data = open("login:" + uid + ":" + row.created, Buffer.from(row.ref, "base64url"));
    return { ...summary, blocks: render(data, english) };
  }

  return { record, message, prune: now => expire.run(now - HISTORY_RETENTION_MS) };
}
