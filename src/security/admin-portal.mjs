import { languageAssets } from "../portal-languages.mjs";
import { preferredLanguage, t } from "../i18n.mjs";
import { maxPackage } from "../hot/bundle.mjs";
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import https from "node:https";
import { createContributorAccount } from "./contributor-accounts.mjs";

const hash = value => createHash("sha256").update(value).digest();
const valid = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const matches = (value, expected) => Boolean(expected && valid(value) && timingSafeEqual(hash(value), expected));
const asset = name => readFileSync(new URL(`./admin/${name}`, import.meta.url));
const workspace = asset("index.html").toString().replace("</body>", () => asset("workspace.html").toString() + "</body>");

function readClientCertificate(file) {
  const pem = readFileSync(file, "utf8").trim();
  if (!/^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem))
    throw new Error("Expected a single public administrator certificate");
  const cert = new X509Certificate(pem);
  if (cert.ca || !cert.keyUsage?.includes("1.3.6.1.5.5.7.3.2") || cert.issuer !== cert.subject ||
      !cert.verify(cert.publicKey)) throw new Error("Invalid administrator client certificate");
  return cert;
}

async function jsonBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) throw new Error();
  const cl = req.headers["content-length"];
  if (cl !== undefined) {
    const declared = Number(cl);
    if (!Number.isFinite(declared) || declared < 0 || declared > 32768) throw new Error();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new Error();
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || Array.isArray(body) || typeof body !== "object") throw new Error();
  return body;
}

export function openAdminPortal(relay, env, styles, { clock = Date.now, log = console.info } = {}) {
  const css = "text/css; charset=utf-8";
  const host = env.ADMIN_HOST?.trim() || "127.0.0.1";
  const port = Number(env.ADMIN_PORT || "49384");
  if (!env.ADMIN_CLIENT_CERT?.trim()) {
    log("[OsmiumAdmin] Listener disabled: ADMIN_CLIENT_CERT is not configured");
    return { server: null, host, port: null };
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid admin port");
  const assets = new Map([
    ...languageAssets(),
    ["/", ["text/html; charset=utf-8", workspace]],
    ["/workspace", ["text/html; charset=utf-8", workspace]],
    ["/login.js", ["text/javascript; charset=utf-8", asset("login.js")]],
    ["/workspace.js", ["text/javascript; charset=utf-8", asset("workspace.js")]],
    ["/base.css", [css, styles.base]], ["/logo.png", ["image/png", styles.logo]],
    ["/workspace.css", [css, Buffer.concat([styles.workspace, asset("workspace.css")])]]
  ]);
  const { ADMIN_TLS_CERT, ADMIN_TLS_KEY } = env;
  if (!ADMIN_TLS_CERT || !ADMIN_TLS_KEY) throw new Error("Admin TLS configuration is incomplete");
  const client = readClientCertificate(env.ADMIN_CLIENT_CERT);
  const validFrom = client.validFromDate.getTime(), validTo = client.validToDate.getTime();
  const trust = { ca: client.toString(), minVersion: "TLSv1.3" };
  const tls = { ...trust, cert: readFileSync(ADMIN_TLS_CERT), key: readFileSync(ADMIN_TLS_KEY),
    requestCert: true, rejectUnauthorized: true, handshakeTimeout: 5000 };
  const loopback = host === "127.0.0.1" || host === "::1";
  let origin = env.ADMIN_ORIGIN ? new URL(env.ADMIN_ORIGIN) : null;
  if (origin && (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
    origin.protocol !== "https:")) throw new Error("Invalid admin origin");
  if (!loopback && !origin) throw new Error("Admin origin is required");

  const configDirectory = mkdtempSync(join(process.env.RUNTIME_DIRECTORY || tmpdir(), "osmium-admin-"));
  const configKeyFile = join(configDirectory, "config-key");
  let configHash;
  function removeConfigKey() {
    try { unlinkSync(configKeyFile); } catch {}
    try { rmdirSync(configDirectory); } catch {}
  }
  try {
    const configKey = randomBytes(32).toString("hex");
    writeFileSync(configKeyFile, configKey + "\n", { mode: 0o600, flag: "wx" });
    configHash = hash(configKey);
  } catch (error) {
    removeConfigKey();
    throw error;
  }
  process.once("exit", removeConfigKey);
  let configWindow = { until: 0, count: 0 };
  let actionWindows = new Map();
  let creating = false;
  let receiving = false;

  function allowWindow(key, limit, now) {
    let win = actionWindows.get(key);
    if (!win || now >= win.until) {
      win = { until: now + 60_000, count: 0 };
      actionWindows.set(key, win);
    }
    return ++win.count <= limit;
  }

  function authorized(req) {
    const socket = req.socket;
    const now = clock();
    if (!socket.encrypted || !socket.authorized || socket.destroyed || now < validFrom || now >= validTo) return false;
    const peer = socket.getPeerX509Certificate();
    return Boolean(peer && peer.raw.equals(client.raw));
  }

  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'");
    const send = (status, data) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
    const fail = status => send(status, { code: `AP-${status}` });
    if (!authorized(req)) return fail(401);
    if (req.headers.host !== origin?.host || req.headers.authorization !== undefined ||
        (req.headers.origin !== undefined && req.headers.origin !== origin.origin) ||
        (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))) return fail(403);
    const path = req.url;
    if (typeof path !== "string" || path.length > 2048) return fail(400);
    const now = clock();
    if (req.method === "GET") {
      const resource = assets.get(path.replace(/^(\/(?:workspace)?)\?lang=[a-z]{2}-[A-Z]{2}$/, "$1"));
      if (resource) {
        const body = resource[1] === workspace
          ? workspace.replace("ENABLE_ADMIN_SCRIPT", () => t(preferredLanguage(req), "enableAdminScript"))
          : resource[1];
        return res.writeHead(200, { "Content-Type": resource[0] }).end(body);
      }
      if (path === "/api/session") return send(200, { authentication: "mtls", fingerprint: client.fingerprint256 });
      if (path === "/api/bandwidth") return send(200, relay.bandwidthSettings());
      if (path === "/api/runtime") {
        return env.HOT_RUNTIME ? send(200, env.HOT_RUNTIME.status()) : fail(503);
      }
      if (path === "/api/config") {
        if (!env.RUNTIME_SETTINGS) return fail(503);
        return send(200, { fields: env.RUNTIME_SETTINGS.snapshot() });
      }
      return fail(404);
    }
    if (req.method !== "POST" || req.headers.origin !== origin.origin || req.headers["x-osmium-admin"] !== "1") return fail(403);
    if (path === "/api/runtime/apply" || path === "/api/runtime/rollback" || path === "/api/runtime/reload") {
      if (!env.HOT_RUNTIME) return fail(403);
      if (!allowWindow("runtime", 10, now)) return fail(429);
      if (!matches(req.headers["x-osmium-verification"], configHash)) return fail(403);
      const command = path.slice("/api/runtime/".length);
      let bytes;
      if (command === "apply") {
        if (req.headers["content-type"] !== "application/octet-stream" ||
            req.headers["content-encoding"] || req.headers["transfer-encoding"]) return fail(400);
        const length = Number(req.headers["content-length"]);
        if (!Number.isInteger(length) || length < 96 || length > maxPackage) return fail(413);
        if (receiving) return fail(409);
        receiving = true;
        try {
          bytes = Buffer.alloc(length);
          let total = 0;
          for await (const chunk of req) {
            total += chunk.length;
            if (total > length) return fail(413);
            chunk.copy(bytes, total - chunk.length);
          }
          if (total !== length) return fail(400);
        } finally { receiving = false; }
      }
      if (!authorized(req)) return fail(401);
      const status = env.HOT_RUNTIME.action(command, bytes);
      return status === 202 ? send(202, { ok: true }) : fail(status);
    }
    let input;
    try { input = await jsonBody(req); } catch { return fail(400); }
    if (!authorized(req)) return fail(401);
    if (path === "/api/config") {
      if (!env.RUNTIME_SETTINGS) return fail(503);
      if (now >= configWindow.until) configWindow = { until: now + 60_000, count: 0 };
      if (++configWindow.count > 16) return fail(429);
      if (!matches(input.verificationKey, configHash)) return fail(403);
      const status = await env.RUNTIME_SETTINGS.update(input.values);
      return status === 200 ? send(200, { ok: true }) : fail(status);
    }
    if (path === "/api/bandwidth") {
      if (!allowWindow("bandwidth", 30, now)) return fail(429);
      const status = relay.setBandwidthLimit(input.id, input.uploadLimitMbps, input.downloadLimitMbps);
      return status === 200 ? send(status, { ok: true }) : fail(status);
    }
    if (path !== "/api/contributors") return fail(404);
    if (!allowWindow("contributors", 20, now)) return fail(429);
    if (creating) return fail(429);
    creating = true;
    try {
      const { status, account } = await createContributorAccount(relay.db, input);
      if (!account) return fail(status);
      relay.audit(account.id, "account_created_by_admin");
      return send(status, { email: account.email });
    } finally {
      creating = false;
    }
  }

  const handler = (req, res) => {
    handle(req, res).catch(() => {
      console.error("[OsmiumAdmin] Request failed");
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end('{"code":"AP-500"}');
    });
  };
  const server = https.createServer(tls, handler);
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  server.keepAliveTimeout = 15_000;
  server.maxHeadersCount = 64;
  server.maxConnections = 64;
  server.once("listening", () => {
    origin ??= new URL(`https://${host === "::1" ? "[::1]" : host}:${server.address().port}`);
    log(`[OsmiumAdmin] configuration key file: ${configKeyFile}\n[OsmiumAdmin] ${origin.origin} - mutual TLS`);
  });
  server.once("close", () => {
    configHash = null;
    process.off("exit", removeConfigKey);
    removeConfigKey();
  });
  return { server, host, port, trust };
}
