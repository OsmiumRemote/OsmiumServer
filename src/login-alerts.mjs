import { createHmac, hkdfSync } from "node:crypto";
import { isIP } from "node:net";
import { HISTORY_RETENTION_MS, STORAGE_HOT_LIMIT } from "./storage-protocol.mjs";
import { sqliteTransaction } from "./storage-records.mjs";
import { locationName, placeName } from "./relay-geo.mjs";
import { t } from "./i18n.mjs";

const noticeLifetime = 30 * 86400_000;
const methods = {
  login: "password",
  login_key: "loginKey",
  passkey: "passkey",
  login_2fa: "second",
  qr_login: "scan",
  qr_login_external: "scanExternal",
  oauth_wechat: "wechat",
  recovery_login: "recovery"
};
const providers = new Map([["oauth_google", "Google"], ["oauth_github", "GitHub"],
  ["oauth_microsoft", "Microsoft"], ["oauth_apple", "Apple"], ["oauth_qq", "QQ"]]);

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
    const geo = relay?.geoIndex?.get(ip);
    const location = locationName(geo, true);
    const provider = field(geo?.isp, 96);
    const number = geo?.asn;
    const network = [provider, Number.isSafeInteger(number) && number > 0 && "AS" + number].filter(Boolean).join(" - ");
    return { location, network };
  } catch {
    return { location: "", network: "" };
  }
}

function localizedPlace(value) {
  return [...new Set(field(value, 160).split(" / ").map(placeName).filter(Boolean))].join(" / ");
}

export function qrLoginLocation(relay, address, hint, language) {
  const ip = canonicalIp(address);
  const place = ip && locationOf(relay, ip).location;
  const previous = hint === t("zh-CN", "placeUnknown") ? "" : localizedPlace(hint);
  return place || previous || t(language, "placeUnknown");
}

function render(data, language) {
  const label = key => t(language, key);
  const unknown = label("unknown");
  const method = Object.hasOwn(methods, data.method) ? label(methods[data.method]) : providers.get(data.method) ?? unknown;
  const device = [data.device, data.os].filter(Boolean).join(" / ");
  const line = (key, text) => ({ kind: "paragraph", runs: [{ text: label(key) + "  ", bold: true }, { text: text || unknown }] });
  return [
    line("ip", data.mask),
    line("area", data.location || localizedPlace(data.places?.[0] || data.places?.[1])),
    line("isp", data.network),
    line("method", method + (data.secondFactor ? " + " + label("second") : "")),
    line("device", device),
    ...(data.deviceId ? [line("deviceId", data.deviceId)] : []),
    { kind: "paragraph", runs: [{ text: label("ipAdvice") }] }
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
    if (!input.registration && !previous.get(uid, tag) && !seeds.some(([hash]) => hash === tag)) {
      await relay?.geoIndex?.lookup(ip, 750, false);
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
    const summary = {
      id: -row.seq, kind: "login_ip", publishedAt: row.created,
      title: t(language, "newTitle"),
      preview: t(language, "newPreview")
    };
    if (!detail) return summary;
    const data = open("login:" + uid + ":" + row.created, Buffer.from(row.ref, "base64url"));
    return { ...summary, blocks: render(data, language) };
  }

  return { record, message, prune: now => expire.run(now - HISTORY_RETENTION_MS) };
}
