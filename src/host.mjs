import "dotenv/config";
import { parentPort } from "node:worker_threads";
import { createRuntime } from "./hot/runtime.mjs";
import { openImageReviews } from "./image-review.mjs";
import { liveConfiguration, validateLive } from "./hot/config.mjs";
import http from "node:http";
import https from "node:https";
import { createSecureServer } from "node:http2";
import { http3Edge } from "./http3-edge.mjs";
import { createEventChannels } from "./https-events.mjs";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { WebSocketServer } from "ws";
import { openSqliteDatabase, SqliteD1Adapter } from "./db-sqlite.mjs";
import { initSqliteSchema } from "./sqlite-schema.mjs";
import { createRedisClient, HybridStateStore } from "./hybrid-state-store.mjs";
import { NodeDurableObjectCtx } from "./cf-compat.mjs";
import { OsmiumSignalingHub } from "./core.mjs";
import { CommunityRelay, ipv4 } from "./community-relay.mjs";
import { portalStyles } from "./contributor.mjs";
import { createProxyTrust } from "./security/proxy-trust.mjs";
import { openAdminPortal } from "./security/admin-portal.mjs";
import { createRuntimeSettings } from "./runtime-settings.mjs";
import { readAllowedWebOrigins, readPublicOrigin } from "./service-policy.mjs";
import { createSmtpUpstreamRouter, readSmtpUpstreams } from "./smtp-upstreams.mjs";
import { monitorRegistrationQuota } from "./registration-quota.mjs";
import { openAccountStorage } from "./account-storage.mjs";
import { startAccountBackups } from "./account-storage-backup.mjs";
import { MainStorageLink } from "./storage-link.mjs";
import { isWindowsUpdateRequest } from "./release/windows-updates.mjs";

const HOST = (process.env.HOST || "127.0.0.1").trim();
const PORT = Number.parseInt(process.env.PORT || "8787", 10) || 8787;
const PUBLIC_ORIGIN = readPublicOrigin(process.env);
const proxyTrust = createProxyTrust(process.env, ipv4);
const extractVerifiedIp = req => req.osmiumH3Address ?? proxyTrust.verifiedIp(req);

const HOST_HEADER_RE = /^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*|\[[0-9a-fA-F:]+\])(?::\d{1,5})?$/;
const publicUrl = new URL(PUBLIC_ORIGIN);
if (!["http:", "https:"].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password ||
    publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) throw new Error("Invalid PUBLIC_ORIGIN");

const legacyUrl = process.env.OSMIUM_LEGACY_API_ORIGIN ? new URL(process.env.OSMIUM_LEGACY_API_ORIGIN) : null;
if (legacyUrl && (legacyUrl.protocol !== "https:" || legacyUrl.origin !== process.env.OSMIUM_LEGACY_API_ORIGIN ||
    legacyUrl.origin === publicUrl.origin)) throw new Error("Invalid legacy API origin");

function legacyIngress(req) {
    return legacyUrl && req.headers.host?.toLowerCase() === legacyUrl.host && proxyTrust.secureRelayTraffic(req);
}

function sanitizeHostHeader(raw) {
    if (typeof raw !== "string") return "";
    const candidate = raw.trim();
    if (!candidate || candidate.length > 255 || !HOST_HEADER_RE.test(candidate)) return "";
    return URL.canParse("https://" + candidate) ? candidate : "";
}

function requestTarget(req) {
    const rawUrl = req.url;
    if (!rawUrl || rawUrl.length > 4096 || !rawUrl.startsWith("/") || rawUrl.startsWith("//") ||
        /[\\#\u0000-\u001f\u007f]/.test(rawUrl) || !sanitizeHostHeader(req.headers.host ?? req.headers[":authority"]) ||
        ["TRACE", "TRACK", "CONNECT"].includes(req.method)) {
        throw Object.assign(new Error("Invalid request target"), { statusCode: 400 });
    }
    const origin = legacyIngress(req) ? legacyUrl : publicUrl;
    const url = new URL(rawUrl, origin);
    if (url.origin !== origin.origin || url.pathname !== rawUrl.split("?", 1)[0]) {
        throw Object.assign(new Error("Invalid request path"), { statusCode: 400 });
    }
    for (const name of ["host", "authorization", "origin", "x-stoken", "x-ltoken", "x-client-version", "x-osmium-client-scope", "x-osmium-channel", "x-osmium-ack", "x-osmium-seq", "x-osmium-poll"]) {
        if (req.headersDistinct?.[name]?.length > 1) {
            throw Object.assign(new Error("Ambiguous request header"), { statusCode: 400 });
        }
    }
    return url;
}

function buildWebRequest(req, url, bodyBuffer = null, signal = undefined) {
    const proxied = proxyTrust.forwardsRequest(req);
    const protoHeader = proxied ? String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() : "";

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined || k.startsWith(":")) continue;
        const lower = k.toLowerCase();
        if (["host", "forwarded", "x-helper", "x-osmium-peer-ip", "x-real-ip", "cf-connecting-ip"].includes(lower) ||
            lower.startsWith("x-forwarded-") || (lower === "upgrade" && !req.upgrade)) continue;
        if (lower === "x-osmium-geo-country" || lower === "x-osmium-geo-region" || lower === "x-osmium-geo-city") continue;
        if (!proxied && (lower === "cf-ipcountry" || lower === "x-geo-region" || lower === "x-geo-city")) {
            continue;
        }
        if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
        } else {
            headers.set(k, v);
        }
    }
    headers.set("Host", url.host);
    headers.set("CF-Connecting-IP", extractVerifiedIp(req));

    const method = (req.method || "GET").toUpperCase();
    const init = { method, headers, signal };
    if (bodyBuffer !== null && method !== "GET" && method !== "HEAD") {
        init.body = bodyBuffer;
    }
    const webReq = new Request(url, init);
    const tlsVersion = req.socket.encrypted
        ? (typeof req.socket.getProtocol === "function" ? (req.socket.getProtocol() || "TLSv1.3") : "TLSv1.3")
        : (proxied && protoHeader === "https" ? "TLSv1.3" : "");
    Object.defineProperty(webReq, "cf", {
        value: {
            tlsVersion,
            country: proxied ? String(req.headers["cf-ipcountry"] || "").slice(0, 16) : "",
            region: proxied ? String(req.headers["x-geo-region"] || "").slice(0, 64) : "",
            city: proxied ? String(req.headers["x-geo-city"] || "").slice(0, 64) : ""
        },
        enumerable: false
    });
    return webReq;
}

function readNodeRequestBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        function tooLarge() {
            let drained = 0;
            const finish = () => {
                clearTimeout(timer);
                req.off("data", drain);
                req.off("end", finish);
                req.off("close", finish);
                reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
            };
            const drain = bytes => {
                drained += bytes.length;
                if (drained >= 2 * 1024 * 1024) finish();
            };
            const timer = setTimeout(finish, 750).unref();
            req.on("data", drain);
            req.once("end", finish);
            req.once("close", finish);
            req.resume();
        }
        const method = (req.method || "GET").toUpperCase();
        if (method === "GET" || method === "HEAD") {
            resolve(null);
            return;
        }
        const cl = req.headers["content-length"];
        if (cl !== undefined) {
            const declared = Number(cl);
            if (!Number.isFinite(declared) || declared < 0) {
                reject(Object.assign(new Error("Invalid Content-Length"), { statusCode: 400 }));
                return;
            }
            if (declared > maxBytes) {
                tooLarge();
                return;
            }
        }
        const chunks = [];
        let total = 0;
        let settled = false;
        req.on("data", (chunk) => {
            if (settled) return;
            total += chunk.length;
            if (total > maxBytes) {
                settled = true;
                chunks.length = 0;
                tooLarge();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (settled) return;
            settled = true;
            resolve(chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0));
        });
        req.on("aborted", () => {
            if (settled) return;
            settled = true;
            reject(Object.assign(new Error("Request aborted"), { statusCode: 400 }));
        });
        req.on("error", (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        });
    });
}

async function sendWebResponse(res, webResp) {
    const outHeaders = {};
    const setCookies = typeof webResp.headers.getSetCookie === "function"
        ? webResp.headers.getSetCookie()
        : [];
    for (const [k, v] of webResp.headers.entries()) {
        if (k.toLowerCase() === "set-cookie") continue;
        outHeaders[k] = v;
    }
    if (setCookies.length > 0) {
        outHeaders["set-cookie"] = setCookies;
    }

    res.writeHead(webResp.status, outHeaders);
    if (!webResp.body) {
        res.end();
        return;
    }
    const nodeStream = Readable.fromWeb(webResp.body);
    nodeStream.on("error", () => {
        if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
}

async function bootstrap() {
    const appSecret = (process.env.APP_SECRET || "").trim();
    if (appSecret.length < 32) {
        console.warn("[OsmiumServer] WARNING: APP_SECRET is empty or <32 chars. Account APIs will return 500 until configured in .env!");
    }

    const { db, dbPath, driver } = await openSqliteDatabase(process.env);
    initSqliteSchema(db);
    const storageLink = process.env.ACCOUNT_STORAGE_LINK_ENABLED === "true"
        ? new MainStorageLink(WebSocketServer, process.env.ACCOUNT_STORAGE_KEY?.trim(), db)
        : null;
    const accountStorage = openAccountStorage(db, process.env, storageLink);
    const accountBackups = startAccountBackups(accountStorage, dbPath, process.env);
    const dbAdapter = new SqliteD1Adapter(db, dbPath, driver);
    dbAdapter._schemaReady = true;
    const communityRelay = await CommunityRelay.open(db, process.env);
    console.log(`[OsmiumServer] SQLite ready (${driver}, WAL): ${dbPath}`);

    const redisClient = createRedisClient(process.env);
    if (redisClient) {
        const pong = await redisClient.ping();
        console.log(`[OsmiumServer] Redis connected (${pong}).`);
    } else {
        console.log("[OsmiumServer] Redis disabled (REDIS_ENABLED=false); ephemeral cache in memory only.");
    }

    const stateStore = new HybridStateStore(db, redisClient, appSecret);
    await stateStore.hydrate();
    console.log("[OsmiumServer] State hydrated from SQLite + Redis.");

    const doCtx = new NodeDurableObjectCtx(stateStore);
    const registrationQuota = monitorRegistrationQuota(process.env.SMTP_REGISTRATION_QUOTA_URL, { db });
    await registrationQuota?.refresh();
    let runtime;
    const env = {
        ...process.env,
        DB: dbAdapter,
        ACCOUNT_STORAGE: accountStorage,
        SMTP_UPSTREAM_ROUTER: createSmtpUpstreamRouter(db, readSmtpUpstreams(process.env.SMTP_UPSTREAMS_JSON)),
        REGISTRATION_QUOTA: registrationQuota,
        COMMUNITY_RELAY: communityRelay,
        REDIS: redisClient,
        SIGNALING_HUB: null
    };
    const config = liveConfiguration({ db, env, relay: communityRelay,
        refresh: () => runtime?.current.refresh() });
    if (env.RELAY_GEO_WEIGHTS_JSON) validateLive(env, ["RELAY_GEO_WEIGHTS_JSON"]);
    env.RUNTIME_SETTINGS = createRuntimeSettings(env, {
        prepare: config.prepare,
        changed: (before, after) => runtime?.current.hub.applyLivePolicy(before, after),
        audit: (status, keys) => runtime?.audit(status === 200 ? "settings" : "settings_rejected", undefined, keys.join(","))
    });
    const releaseOrigin = env.OSMIUM_RELEASE_ORIGIN || PUBLIC_ORIGIN;
    const releasePort = env.OSMIUM_RELEASE_PORT ? Number(env.OSMIUM_RELEASE_PORT) : null;
    const enabled = env.OSMIUM_RELEASE_ENABLED === "true";
    const releaseAccess = {
        origin: releaseOrigin,
        secure: proxyTrust.secureRelayTraffic,
        peerIp: extractVerifiedIp,
        host: req => (proxyTrust.forwardsRequest(req) && sanitizeHostHeader(req.headers["x-forwarded-host"])) || sanitizeHostHeader(req.headers.host ?? req.headers[":authority"])
    };
    const contributorPort = Number(env.CONTRIBUTOR_PORT || 49382);
    const admin = openAdminPortal(communityRelay, env, portalStyles);
    if (admin.port === PORT || admin.port === contributorPort) throw new Error("Admin portal requires a separate port");
    const reviewPort = Number(env.OSMIUM_LAYOUT_REVIEW_PORT || 49386);
    const validPortalPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535 &&
        ![PORT, admin.port, contributorPort].includes(port);
    if (enabled && releasePort !== null && !validPortalPort(releasePort)) throw new Error("Invalid release portal port");
    if (env.OSMIUM_LAYOUT_REVIEW_ORIGIN && (appSecret.length < 32 || !validPortalPort(reviewPort) || reviewPort === releasePort)) {
        throw new Error("Invalid layout review configuration");
    }
    const reviewSockets = (process.env.OSMIUM_IMAGE_REVIEW_SOCKETS ||
        "/run/osmium-review-1/review.sock,/run/osmium-review-2/review.sock").split(",").map(value => value.trim());
    env.IMAGE_REVIEWS = openImageReviews(db, appSecret, () => runtime.current, reviewSockets);
    const signaling = new OsmiumSignalingHub(doCtx, env);
    doCtx.attachHub(signaling);
    await doCtx.ready();
    runtime = await createRuntime({
        db, signaling, settings: env, relay: communityRelay, link: storageLink,
        portals: { layouts: {}, release: { managed: true }, contributor: {}, review: {} },
        access: {
            peerIp: extractVerifiedIp,
            release: releaseAccess,
            review: { secure: proxyTrust.secureRelayTraffic, peerIp: extractVerifiedIp }
        }
    }, dbPath, config);
    env.HOT_RUNTIME = runtime;
    const hub = runtime.dispatcher;
    const reviewServer = runtime.current.review ? http.createServer({
        requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 16_384
    }, (req, res) => runtime.http(req, res).review.handle(req, res)) : null;
    const releaseHost = enabled && new URL(releaseOrigin).host;
    const releaseServer = enabled && releasePort !== null ? http.createServer({
        requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 16_384
    }, (req, res) => {
        if (req.headers.host?.toLowerCase() !== releaseHost || !proxyTrust.secureRelayTraffic(req)) {
            res.writeHead(403, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
            return res.end(JSON.stringify({ ok: false, code: "RP-403" }));
        }
        if (req.url === "/" && (req.method === "GET" || req.method === "HEAD")) {
            res.writeHead(303, { Location: "/release/", "Cache-Control": "no-store" });
            return res.end();
        }
        return runtime.http(req, res).release.handle(req, res);
    }) : null;
    const contributorTls = runtime.current.contributor.tls;
    const serveContributor = (req, res) => runtime.http(req, res).contributor.handler(req, res);
    const contributor = contributorTls ? https.createServer(contributorTls, serveContributor) : http.createServer(serveContributor);
    contributor.requestTimeout = 10_000;
    contributor.headersTimeout = 5000;
    contributor.keepAliveTimeout = 15_000;
    contributor.maxHeadersCount = 64;
    contributor.maxConnections = 512;

    const execCtx = {
        waitUntil(p) {
            doCtx.waitUntil(p);
        }
    };

    const origins = readAllowedWebOrigins(env);
    const events = createEventChannels({
        origins, readBody: readNodeRequestBody,
        async open(req, res, create, control) {
            if (control) {
                await communityRelay.openControl(req, res, create, extractVerifiedIp(req));
                return;
            }
            const adapter = runtime.current.hub.openSignal(buildWebRequest(req, requestTarget(req)));
            if (!adapter._bindRawSocket) return sendWebResponse(res, adapter);
            const channel = create();
            if (!channel) return adapter._abortBeforeBind(hub, doCtx);
            adapter._bindRawSocket(channel, hub, doCtx);
        }
    });

    const { MAIN_TLS_CERT, MAIN_TLS_KEY } = process.env;
    if (Boolean(MAIN_TLS_CERT) !== Boolean(MAIN_TLS_KEY)) throw new Error("MAIN_TLS_CERT and MAIN_TLS_KEY must be set together");
    const tls = MAIN_TLS_CERT ? { cert: readFileSync(MAIN_TLS_CERT), key: readFileSync(MAIN_TLS_KEY), minVersion: "TLSv1.2" } : null;
    const h3 = http3Edge({ bin: process.env.OSMIUM_HTTP3_BIN, host: HOST, port: PORT,
        role: "main", cert: MAIN_TLS_CERT, key: MAIN_TLS_KEY });
    const handleHttp = async (req, res) => {
        req.osmiumH3Address = h3.address(req);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Cache-Control", "no-store");
        const abort = new AbortController();
        res.once("close", () => abort.abort());
        try {
            if (req.url === "/api/v2/signal" || req.url === "/internal/community-relay") {
                requestTarget(req);
                if (!proxyTrust.secureRelayTraffic(req)) return res.writeHead(426).end();
                return await events.handle(req, res, extractVerifiedIp(req), req.url === "/internal/community-relay");
            }
            const app = runtime.http(req, res);
            const { release, isReleasePath } = app;
            if (release && isReleasePath(req.url)) {
                if (!releaseServer) return await release.handle(req, res);
                const read = req.method === "GET" || req.method === "HEAD";
                const path = req.url.split("?", 1)[0];
                if (read && ["/release", "/release/", "/release/workspace"].includes(path)) {
                    res.writeHead(302, { Location: releaseOrigin + path, "Cache-Control": "no-store" });
                } else {
                    res.writeHead(404, { "Cache-Control": "no-store" });
                }
                return res.end();
            }
            if (release && isWindowsUpdateRequest(req.url)) return release.serveWindowsUpdate(req, res);
            if (req.url === "/api/community-relay/origin") {
                const relayIp = proxyTrust.secureRelayTraffic(req) ? extractVerifiedIp(req) : "";
                return await communityRelay.serveControlOrigin(req, res, relayIp);
            }
            const url = requestTarget(req);
            const body = await readNodeRequestBody(req, app.bodyLimit(url.pathname));
            const webReq = buildWebRequest(req, url, body, abort.signal);
            const webResp = await app.fetch(webReq, execCtx);
            if (!res.destroyed) await sendWebResponse(res, webResp);
        } catch (err) {
            if (abort.signal.aborted) return;
            if (err?.statusCode === 400) {
                if (!res.headersSent) res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
                if (!res.writableEnded) res.end(JSON.stringify({ ok: false, code: 1001 }));
                return;
            }
            if (err?.statusCode === 413) {
                if (!res.headersSent) res.writeHead(413, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...(req.httpVersionMajor === 1 ? { Connection: "close" } : {}) });
                if (!res.writableEnded) res.end(JSON.stringify({ ok: false, code: 1003 }));
                return;
            }
            console.error("[OsmiumServer] HTTP request failed");
            if (!res.headersSent) {
                res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
            }
            if (!res.writableEnded) {
                res.end(JSON.stringify({ ok: false, code: 5001 }));
            }
        }
    };
    const server = tls ? createSecureServer({ ...tls, allowHTTP1: true }, handleHttp) : http.createServer(handleHttp);
    server.headersTimeout = 10_000;
    server.requestTimeout = 30_000;
    server.keepAliveTimeout = 15_000;
    server.maxHeadersCount = 64;
    config.register(server, "MAIN");
    config.register(contributor, "CONTRIBUTOR");
    if (admin.server) config.register(admin.server, "ADMIN", admin.trust);

    const legacySockets = legacyUrl && new WebSocketServer({
        noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false, clientTracking: false
    });
    server.on("upgrade", (req, socket, head) => {
        socket.on("error", () => {});
        const legacy = legacyIngress(req);
        if (!legacy && storageLink?.accept(req, socket, head)) return;
        if (req.url === "/internal/community-relay" && req.method === "GET" && !req.headers.origin) {
            try {
                requestTarget(req);
                if (proxyTrust.secureRelayTraffic(req)) {
                    const ip = extractVerifiedIp(req);
                    void communityRelay.handleUpgrade(req, socket, head, ip)
                        .catch(() => socket.destroy());
                    return;
                }
            } catch {
                return socket.destroy();
            }
        }
        if (legacy && req.method === "GET" && req.headers.upgrade?.toLowerCase() === "websocket") {
            try {
                const url = requestTarget(req);
                if (url.pathname === "/" || url.pathname === "/ws") {
                    const adapter = runtime.current.hub.openSignal(buildWebRequest(req, url), true);
                    if (!adapter._bindRawSocket) {
                        const status = adapter.status || 403;
                        return socket.end("HTTP/1.1 " + status + " " + (http.STATUS_CODES[status] || "Error") +
                            "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                    }
                    const abort = () => adapter._abortBeforeBind(hub, doCtx);
                    if (socket.destroyed || !socket.writable) return abort();
                    socket.once("close", abort);
                    legacySockets.handleUpgrade(req, socket, head, ws => {
                        socket.off("close", abort);
                        adapter._bindRawSocket(ws, hub, doCtx);
                    });
                    return;
                }
            } catch {
                return socket.destroy();
            }
        }
        socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    });

    server.listen({ port: PORT, host: HOST, backlog: 4096 }, () => {
        h3.start();
        env.IMAGE_REVIEWS.start();
        console.log(`[OsmiumServer] Listening on ${tls ? "https" : "http"}://${HOST}:${PORT} (public: ${PUBLIC_ORIGIN})`);
    });
    contributor.listen(contributorPort, process.env.CONTRIBUTOR_HOST || "127.0.0.1", () => {
        console.log("[OsmiumServer] Contributor portal listening on port", contributorPort);
    });
    admin.server?.listen(admin.port, admin.host);
    reviewServer?.listen(reviewPort, "127.0.0.1", () => console.log(`[OsmiumServer] Layout review listening on port ${reviewPort}`));
    releaseServer?.listen(releasePort, "127.0.0.1", () => console.log(`[OsmiumServer] Release platform listening on port ${releasePort}`));
    console.info("[HotUpdate] Ready", runtime.status().current.slice(0, 12));

    let shuttingDown = false;
    async function shutdown(signal) {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`[OsmiumServer] Received ${signal}, shutting down gracefully...`);
        h3.close();
        server.close();
        events.close();
        const relayShutdown = communityRelay.shutdown();
        contributor.close();
        admin.server?.close();
        reviewServer?.close();
        releaseServer?.close();
        await env.IMAGE_REVIEWS.close();
        await runtime.stop();
        await runtime.current.release?.close();
        await runtime.current.exchange?.close();
        registrationQuota?.close();
        await relayShutdown;
        doCtx.shutdown();
        await accountBackups?.close();
        storageLink?.close();
        await accountStorage.close();
        await stateStore.flush();
        if (redisClient) {
            try { await redisClient.quit(); } catch {}
        }
        try { await dbAdapter.close(); } catch {}
        process.exit(0);
    }

    function signal(name) {
        if (name === "SIGHUP") runtime.action("reload");
        else if (name === "SIGINT" || name === "SIGTERM") void shutdown(name);
    }
    parentPort?.on("message", signal);
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => signal(name));
}

bootstrap().catch((err) => {
    console.error("[OsmiumServer] Fatal startup error:", err);
    process.exit(1);
});
