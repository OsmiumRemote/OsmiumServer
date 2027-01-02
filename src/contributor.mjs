import { languageAssets } from "./portal-languages.mjs";
import { preferredLanguage } from "./i18n.mjs";
import { readAsset } from "./hot/shared.mjs";
import { readContributorOrigin } from "./service-policy.mjs";
import { relayNodeHistory, requestFailure } from "./relay-observation.mjs";
import { createReadStream, statSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createContributorAccess } from "./security/contributor-access.mjs";
import { sendCommunityVerification, validPortalHeaders, verifyGeetestV4 } from "./core.mjs";

function assets(entries) {
  return new Map(entries.map(([route, type, file]) => [route,
    [type, readAsset(import.meta, file)]]));
}
const html = "text/html; charset=utf-8";
const js = "text/javascript; charset=utf-8";
const css = "text/css; charset=utf-8";
export const portalStyles = {
  base: readAsset(import.meta, "./portal-ui/base.css"),
  auth: readAsset(import.meta, "./portal-ui/auth.css"),
  workspace: readAsset(import.meta, "./portal-ui/workspace.css"),
  logo: readAsset(import.meta, "./portal-ui/logo.png")
};
const loginAssets = assets([
  ["/", html, "./contributor/index.html"],
  ["/login.js", js, "./contributor/login.js"],
  ["/mail-receipts.js", js, "./release/ui/common.js"],
  ["/deploy", html, "./contributor/deploy.html"],
  ["/deploy.css", css, "./contributor/deploy.css"],
  ["/deploy.js", js, "./contributor/deploy.js"]
]);
for (const [path, resource] of languageAssets()) loginAssets.set(path, resource);
loginAssets.set("/base.css", [css, portalStyles.base]);
loginAssets.set("/auth.css", [css, portalStyles.auth]);
loginAssets.set("/logo.png", ["image/png", portalStyles.logo]);
const pageTemplate = readAsset(import.meta, "./contributor/workspace.html", "utf8");
const workspacePages = new Map([
  ["/workspace", "overview"], ["/workspace/nodes", "nodes"], ["/workspace/map", "map"],
  ["/workspace/connections", "connections"], ["/workspace/observations", "observations"], ["/workspace/activity", "activity"]
].map(([path, page]) => [
  path,
  pageTemplate.replace(/<!-- page:(\S+) -->([\s\S]*?)<!-- \/page -->/g, (_, name, markup) => name === page ? markup : "")
    .replace('data-page=""', `data-page="${page}"`)
    .replace(`<a href="${path}">`, `<a href="${path}" aria-current="page">`)
]));
const workspaceAssets = assets([
  ["/workspace.js", js, "./contributor/portal.js"],
  ["/observations.js", js, "./contributor/observations.js"],
  ["/node-map.js", js, "./contributor/node-map.js"],
  ["/map/china.json", "application/json", "./contributor/map/china.json"],
  ["/map/world.json", "application/json", "./contributor/map/world.json"],
  ["/contributor.css", css, "./contributor/portal.css"]
]);
workspaceAssets.set("/workspace.css", [css, portalStyles.workspace]);

export function openContributorPortal(relay, env, extractIp, { verifyCaptcha = verifyGeetestV4, runtime } = {}) {
  const { db } = relay;
  const origin = readContributorOrigin(env);
  if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("CONTRIBUTOR_ORIGIN must be HTTPS");
  const alternateOrigins = (env.CONTRIBUTOR_ADDITIONAL_ORIGINS || "").split(",").map(value => value.trim())
    .filter(Boolean).map(value => new URL(value));
  if (alternateOrigins.some(url => url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash)) throw new Error("Invalid CONTRIBUTOR_ADDITIONAL_ORIGINS");
  const hosts = new Set([origin.host, ...alternateOrigins.map(url => url.host)]);
  const access = createContributorAccess(relay, env, origin, { sendCommunityVerification, alternateOrigins, verifyCaptcha, state: runtime });
  const archive = env.RELAY_DOWNLOAD_FILE || new URL("../../OsmiumRelay/dist/osmium-community-relay.tar.gz", import.meta.url);

  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    if (tls) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    const geetest = "https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com";
    res.setHeader("Content-Security-Policy", `default-src 'self'; script-src 'self' https://challenges.cloudflare.com ${geetest}; frame-src https://challenges.cloudflare.com ${geetest}; connect-src 'self' https://challenges.cloudflare.com ${geetest}; style-src 'self' 'unsafe-inline' ${geetest}; img-src 'self' data: blob: ${geetest}; font-src 'self' data: ${geetest}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    const send = (status, data) => {
      if (status >= 400) {
        const operation = /^\/api\/[a-z-]+(?:\/[a-z-]+)?$/.test(req.url) && req.url.length <= 70 ? req.url.slice(5) : "request";
        const requestId = requestFailure("contributor", operation, status, data.code);
        res.setHeader("X-Osmium-Request-Id", requestId);
      }
      return res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
    };
    const fail = status => send(status, { code: `CP-${status}` });
    if (!validPortalHeaders(req) || !hosts.has(req.headers.host?.toLowerCase())) return fail(403);
    const path = req.url;
    if (typeof path !== "string" || path.length > 2048) return fail(400);
    const ip = extractIp(req);
    const now = Date.now();
    if (req.method === "GET") {
      const { account } = access.identify(req, now);
      const pagePath = path.replace(/^(\/(?:deploy|workspace(?:\/[a-z]+)?)?)\?lang=[a-z]{2}-[A-Z]{2}$/, "$1");
      if (pagePath === "/" && account) return res.writeHead(303, { Location: "/workspace" }).end();
      const publicAsset = loginAssets.get(pagePath);
      if (publicAsset) return res.writeHead(200, { "Content-Type": publicAsset[0] }).end(publicAsset[1]);
      if (!access.allowRead(ip)) return fail(429);
      if (path === "/api/config") return send(200, access.loginConfig());
      const page = workspacePages.get(pagePath);
      if (page && !account && req.headers["sec-fetch-mode"] === "navigate") {
        return res.writeHead(303, { Location: "/" }).end();
      }
      if (!account) return fail(401);
      if (page) return res.writeHead(200, { "Content-Type": html }).end(page);
      const workspace = workspaceAssets.get(path);
      if (workspace) return res.writeHead(200, { "Content-Type": workspace[0] }).end(workspace[1]);
      if (path === "/download/relay") {
        const file = statSync(archive, { throwIfNoEntry: false });
        if (!file?.isFile()) return fail(404);
        if (!access.allowDownload(ip)) return fail(429);
        res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": file.size,
          "Content-Disposition": 'attachment; filename="osmium-community-relay.tar.gz"' });
        const stream = createReadStream(archive);
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        return stream.pipe(res);
      }
      if (path === "/api/workspace") {
        env.LANGUAGE_PREFERENCES?.save("contributor", account.id, preferredLanguage(req, null));
        return send(200, access.dashboardConfig(account));
      }
      if (path === "/api/stats") return send(200, relay.snapshot(account.id));
      const observation = /^\/api\/observations\/([a-f0-9-]{36})$/.exec(path);
      if (observation) {
        const history = relayNodeHistory(relay, account.id, observation[1]);
        return history ? send(200, history) : fail(404);
      }
      if (path === "/api/audit") {
        const records = db.prepare("SELECT at,kind,node FROM contributor_audit WHERE owner=? ORDER BY seq DESC LIMIT 1000").all(account.id);
        return send(200, { records });
      }
      return fail(404);
    }
    return access.post(req, res, {
      path, ip, now, send, fail,
      async respond(operation, id, value, authorized) {
        if (operation === "create") {
          const node = await relay.create(id, value, authorized);
          if (!node) {
            fail(400);
            return false;
          }
          send(201, node);
          return true;
        }
        if (operation === "edit") {
          const { status, endpointChanged, configuration } = await relay.edit(id, value, authorized);
          return status === 200 ? send(200, { ok: true, endpointChanged, configuration }) : fail(status);
        }
        if (operation === "bandwidth" || operation === "pause") {
          const status = operation === "bandwidth"
            ? relay.setBandwidthLimit(value.id, value.uploadLimitMbps, value.downloadLimitMbps, id)
            : relay.setPaused(id, value.id, value.paused);
          return status === 200 ? send(200, { ok: true }) : fail(status);
        }
        return relay.remove(id, value) ? send(200, { ok: true }) : fail(404);
      }
    });
  }

  const handler = (req, res) => {
    handle(req, res).catch(error => {
      const requestId = requestFailure("contributor", "request", 500, "CP-500", error);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "X-Osmium-Request-Id": requestId });
      res.end('{"code":"CP-500"}');
    });
  };
  const tls = env.CONTRIBUTOR_TLS_CERT && env.CONTRIBUTOR_TLS_KEY
    ? { cert: readFileSync(env.CONTRIBUTOR_TLS_CERT), key: readFileSync(env.CONTRIBUTOR_TLS_KEY), minVersion: "TLSv1.2" } : null;
  if (runtime) return { handler, tls, close: access.close };
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 15_000;
  server.maxHeadersCount = 64;
  server.maxConnections = 512;
  server.on("close", access.close);
  return server;
}
