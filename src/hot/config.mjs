import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { createSecureContext } from "node:tls";
import { verifySmtpConnection } from "../core.mjs";
import { createProxyTrust } from "../security/proxy-trust.mjs";
import { createSmtpUpstreamRouter, readSmtpUpstreams } from "../smtp-upstreams.mjs";
import { ipv4 } from "../community-relay.mjs";

const ranges = {
  SMTP_PORT: [1, 65535], OSMIUM_STUN_PORT: [1, 65535], RELAY_ROUTING_PILOT_PERCENT: [0, 100],
  OSMIUM_CONNECT_COOLDOWN_MS: [0, 86400000], DAILY_REMOTE_CAPTCHA_STEP: [1, 1000000000],
  OTP_TTL_SECONDS: [60, 1800], OTP_SEND_COOLDOWN_SECONDS: [10, 600], QR_LOGIN_TTL_SECONDS: [60, 600],
  QR_CONFIRM_DELAY_SECONDS: [2, 15], QR_REFRESH_CAPTCHA_WINDOW_SECONDS: [10, 600],
  QR_REFRESH_CAPTCHA_THRESHOLD: [1, 20], CAPTCHA_CHALLENGE_TTL_SECONDS: [30, 1800],
  OAUTH_LOGIN_TTL_SECONDS: [60, 900], USER_DAILY_MAX_OPS: [10, 100000]
};
const redirects = ["GOOGLE_REDIRECT_URI", "QQ_REDIRECT_URI", "WECHAT_REDIRECT_URI"];
export const liveKeys = new Set([...Object.keys(ranges), ...redirects, "OSMIUM_STUN_HOST", "OSMIUM_STUN_SERVERS_JSON",
  "RELAY_GEO_WEIGHTS_JSON", "OSMIUM_VERSION_COMPAT_JSON", "OSMIUM_UPDATE_MANIFEST_JSON", "ALLOWED_WEB_ORIGINS",
  "SMTP_UPSTREAMS_JSON", "OSMIUM_CDN_ORIGIN_HELPER", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
  "QQ_APP_ID", "QQ_APP_KEY", "WECHAT_APP_ID", "WECHAT_APP_SECRET", "WECHAT_MOBILE_APP_ID", "WECHAT_MOBILE_APP_SECRET"]);

function check(valid) {
  if (!valid) throw new Error("Invalid setting");
}

function host(value) {
  return typeof value === "string" && value.length <= 253 &&
    (isIP(value) || value.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)));
}

function json(value) {
  const data = JSON.parse(value || "{}");
  check(data && typeof data === "object" && !Array.isArray(data));
  return data;
}

export function validateLive(values, keys) {
  for (const key of keys) {
    const value = values[key];
    check(typeof value === "string" && !/[\x00-\x1f]/.test(value));
    if (key in ranges) {
      const [min, max] = ranges[key];
      check(/^\d+$/.test(value) && +value >= min && +value <= max);
    }
    if (key === "OSMIUM_STUN_HOST" || key === "SMTP_HOST" && value) check(host(value));
    if (key === "OSMIUM_STUN_SERVERS_JSON") {
      const list = JSON.parse(value || "[]");
      check(Array.isArray(list) && list.length <= 8);
      for (const row of list) {
        const parts = typeof row === "string" ? row.split(":") : [row.host, row.port];
        const port = parts[1] ?? 3478;
        check(parts.length <= 2 && host(parts[0]) && /^\d+$/.test(port) && +port > 0 && +port < 65536);
      }
    }
    if (key === "RELAY_GEO_WEIGHTS_JSON") {
      for (const [name, weight] of Object.entries(json(value))) {
        check(["ip9", "i5p", "myipdns", "pconline"].includes(name) && Number.isInteger(weight) && weight >= 0 && weight <= 10);
      }
    }
    if (key === "OSMIUM_UPDATE_MANIFEST_JSON") {
      for (const item of Object.values(json(value))) check(item === null ||
        typeof item === "object" && !Array.isArray(item) && typeof item.version === "string");
    }
    if (key === "OSMIUM_VERSION_COMPAT_JSON") {
      const config = json(value);
      check((!config.defaultPolicy || ["allow", "deny"].includes(config.defaultPolicy)) &&
        (!config.globalMinVersion || /^\d+(?:\.\d+){2,3}$/.test(config.globalMinVersion)) &&
        (!config.blockedVersions || Array.isArray(config.blockedVersions) && config.blockedVersions.every(v => typeof v === "string")) &&
        (!config.rules || Array.isArray(config.rules) && config.rules.every(v => v && typeof v === "object")));
    }
    if (key === "ALLOWED_WEB_ORIGINS" || redirects.includes(key) && value) {
      for (const item of value.split(",")) {
        const url = new URL(item.trim());
        check(url.protocol === "https:" && !url.username && !url.password && !url.hash &&
          (key !== "ALLOWED_WEB_ORIGINS" || url.origin === item.trim()));
      }
    }
  }
  for (const [a, b] of [["GEETEST_CAPTCHA_ID", "GEETEST_CAPTCHA_KEY"], ["CONTRIBUTOR_TURNSTILE_SITE_KEY",
    "CONTRIBUTOR_TURNSTILE_SECRET_KEY"], ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    ["QQ_APP_ID", "QQ_APP_KEY"], ["WECHAT_APP_ID", "WECHAT_APP_SECRET"], ["WECHAT_MOBILE_APP_ID", "WECHAT_MOBILE_APP_SECRET"]]) {
    if (keys.includes(a) || keys.includes(b)) check(Boolean(values[a]) === Boolean(values[b]));
  }
}

export function liveConfiguration({ db, env, relay, proxy, refresh }) {
  let previousTrust;
  let until = 0;
  let current = proxy;
  const trust = {};
  for (const name of Object.keys(proxy)) {
    trust[name] = req => {
      if (previousTrust && Date.now() >= until) previousTrust = undefined;
      const source = previousTrust?.isRelayCdnIngress(req) ? previousTrust : current;
      return source[name](req);
    };
  }
  const certificates = [];
  function register(server, prefix) {
    const certFile = env[prefix + "_TLS_CERT"], keyFile = env[prefix + "_TLS_KEY"];
    if (!certFile || !keyFile) return;
    let cert = readFileSync(certFile), key = readFileSync(keyFile);
    certificates.push(() => {
      const next = { cert: readFileSync(certFile), key: readFileSync(keyFile), minVersion: "TLSv1.2" };
      if (cert.equals(next.cert) && key.equals(next.key)) return null;
      createSecureContext(next);
      return () => {
        server.setSecureContext(next);
        cert = next.cert;
        key = next.key;
      };
    });
  }
  function renew() {
    const changes = certificates.map(prepare => prepare()).filter(Boolean);
    for (const change of changes) change();
    return changes.length;
  }
  async function prepare(next, keys) {
    validateLive(next, keys);
    const trusted = keys.includes("OSMIUM_CDN_ORIGIN_HELPER") ? createProxyTrust(next, ipv4) : null;
    let smtp;
    if (keys.includes("SMTP_UPSTREAMS_JSON")) {
      const upstreams = readSmtpUpstreams(next.SMTP_UPSTREAMS_JSON);
      await Promise.all(upstreams.map(verifySmtpConnection));
      smtp = createSmtpUpstreamRouter(db, upstreams);
    }
    if (next.SMTP_HOST && keys.some(key => ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"].includes(key))) {
      check(next.SMTP_USER && next.SMTP_PASS);
      await verifySmtpConnection({ host: next.SMTP_HOST, port: Number(next.SMTP_PORT || 465),
        user: next.SMTP_USER, pass: next.SMTP_PASS });
    }
    return () => {
      refresh();
      if (trusted) {
        previousTrust = current;
        until = Date.now() + 120_000;
        current = trusted;
      }
      if (smtp !== undefined) env.SMTP_UPSTREAM_ROUTER = smtp;
      if (keys.includes("RELAY_ROUTING_PILOT_PERCENT")) relay.routingPilot = Number(next.RELAY_ROUTING_PILOT_PERCENT);
      if (keys.includes("RELAY_GEO_WEIGHTS_JSON")) relay.geoIndex.configure(json(next.RELAY_GEO_WEIGHTS_JSON));
    };
  }
  return { trust, prepare, register, renew };
}
