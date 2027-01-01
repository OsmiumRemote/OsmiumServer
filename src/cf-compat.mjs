import nodeCrypto from "node:crypto";
import tls from "node:tls";
import net from "node:net";


if (globalThis.crypto?.subtle && typeof globalThis.crypto.subtle.timingSafeEqual !== "function") {
    globalThis.crypto.subtle.timingSafeEqual = function timingSafeEqualPolyfill(a, b) {
        const viewA = ArrayBuffer.isView(a)
            ? Buffer.from(a.buffer, a.byteOffset, a.byteLength)
            : Buffer.from(a);
        const viewB = ArrayBuffer.isView(b)
            ? Buffer.from(b.buffer, b.byteOffset, b.byteLength)
            : Buffer.from(b);
        if (viewA.byteLength !== viewB.byteLength) {
            throw new TypeError("Input buffers must have the same byte length");
        }
        return nodeCrypto.timingSafeEqual(viewA, viewB);
    };
}

export class WebSocketRequestResponsePair {
    constructor(request, response) {
        this.request = String(request);
        this.response = String(response);
    }
}

function pendingRegistrationIp(attachment) {
    return attachment?.deviceId ? "" : attachment?.observedIp || "unknown";
}

const maxSignalBacklog = 2 * 1024 * 1024;
const maxQueuedMessages = 128;

export class NodeWebSocketAdapter {
    constructor() {
        this._rawWs = null;
        this._attachment = null;
        this._context = null;
        this._tags = [];
        this._autoRespTimestamp = null;
        this._closing = false;
        this._closeNotified = false;
        this._pendingSends = [];
        this._pendingBytes = 0;
        this._inbox = [];
        this._inboxBytes = 0;
        this._dispatching = false;
    }

    get closed() {
        return this._closing || (this._rawWs !== null && this._rawWs.readyState !== 1);
    }

    _clearQueues() {
        this._inbox.length = this._pendingSends.length = 0;
        this._inboxBytes = this._pendingBytes = 0;
    }

    async _dispatchMessages(hub) {
        this._dispatching = true;
        try {
            while (!this.closed && this._inbox.length) {
                const { text, bytes } = this._inbox.shift();
                this._inboxBytes -= bytes;
                try {
                    await hub.webSocketMessage(this, text);
                } catch (error) {
                    console.error("[OsmiumServer] Signaling message failed", error);
                }
            }
        } finally {
            this._dispatching = false;
        }
    }

    _notifyClosed(hub, ctx, isError, code = 1006, reason = "") {
        if (this._closeNotified) return;
        this._closeNotified = true;
        this._closing = true;
        this._clearQueues();
        ctx._removeSocket(this);
        if (isError) {
            Promise.resolve(hub.webSocketError(this)).catch((error) => {
                console.error("[OsmiumServer] Signaling webSocketError handler failed", error);
            });
        } else {
            Promise.resolve(hub.webSocketClose(this, code, String(reason || ""))).catch((error) => {
                console.error("[OsmiumServer] Signaling webSocketClose handler failed", error);
            });
        }
    }

    _abortBeforeBind(hub, ctx) {
        this._notifyClosed(hub, ctx, true, 1006, "Aborted before upgrade");
    }

    _bindRawSocket(rawWs, hub, ctx) {
        this._rawWs = rawWs;

        rawWs.on("message", (data, isBinary) => {
            if (this.closed || isBinary) return;
            const text = typeof data === "string" ? data : data.toString("utf8");
            if (text.length > 131072) return;
            const autoPair = ctx._autoResponsePair;
            if (autoPair && text === autoPair.request) {
                this._autoRespTimestamp = new Date();
                this.send(autoPair.response);
                return;
            }
            const bytes = Buffer.byteLength(data);
            if (this._inbox.length >= maxQueuedMessages || this._inboxBytes + bytes > maxSignalBacklog) {
                this.close(1013, "Signaling backlog");
                return;
            }
            this._inbox.push({ text, bytes });
            this._inboxBytes += bytes;
            if (!this._dispatching) void this._dispatchMessages(hub);
        });

        rawWs.on("close", (code, reason) => {
            this._notifyClosed(hub, ctx, false, code, reason);
        });

        rawWs.on("error", () => {
            this._notifyClosed(hub, ctx, true, 1006, "Socket error");
        });

        if (this._closing) {
            this._pendingSends.length = 0;
            try { rawWs.close(1000, "Closed"); } catch {
                try { rawWs.terminate(); } catch {}
            }
            return;
        }

        const pending = this._pendingSends.splice(0);
        this._pendingBytes = 0;
        for (const item of pending) {
            try { this.send(item); } catch {}
        }
    }

    serializeAttachment(obj) {
        const previousIp = pendingRegistrationIp(this._attachment);
        this._attachment = obj === undefined ? null : structuredClone(obj);
        this._context?._updatePendingRegistration(this, previousIp, pendingRegistrationIp(this._attachment));
    }

    deserializeAttachment() {
        return this._attachment === null ? null : structuredClone(this._attachment);
    }

    send(payload) {
        if (this.closed) return;
        const binary = payload instanceof ArrayBuffer || ArrayBuffer.isView(payload);
        const data = binary ? payload : String(payload);
        const bytes = binary ? data.byteLength : Buffer.byteLength(data);
        if ((this._rawWs?.bufferedAmount ?? this._pendingBytes) + bytes > maxSignalBacklog) {
            this.close(1013, "Signaling backlog");
            return;
        }
        if (!this._rawWs) {
            if (this._pendingSends.length >= 64) return this.close(1013, "Signaling backlog");
            this._pendingSends.push(data);
            this._pendingBytes += bytes;
            return;
        }
        try {
            this._rawWs.send(data, { binary }, error => {
                if (error) this.close(1011, "Signaling write failed");
            });
        } catch {
            this.close(1011, "Signaling write failed");
        }
    }

    close(code = 1000, reason = "") {
        if (this._closing) return;
        this._closing = true;
        this._clearQueues();
        if (!this._rawWs) {
            // No WebSocket close event will release an unfinished upgrade.
            this._context?._removeSocket(this);
            return;
        }
        try {
            this._rawWs.close(code, String(reason || "").slice(0, 120));
        } catch {
            try { this._rawWs.terminate(); } catch {}
        }
    }
}

export class WebSocketPair {
    constructor() {
        const sock = new NodeWebSocketAdapter();
        this[0] = sock;  
        this[1] = sock;  
    }
}

export class DurableObject {
    constructor(ctx, env) {
        this.ctx = ctx;
        this.env = env;
    }
}

export class NodeDurableObjectCtx {
    constructor(stateStore) {
        this._sockets = new Set();
        this._pendingRegistrations = new Map();
        this._autoResponsePair = null;
        this._alarmAt = null;
        this._alarmTimer = null;
        this._hub = null;
        this._initPromises = [];
        this.storage = {
            sql: stateStore,
            getAlarm: async () => this._alarmAt,
            setAlarm: async (ts) => {
                const when = ts instanceof Date ? ts.getTime() : Number(ts);
                if (!Number.isFinite(when)) return;
                this._alarmAt = when;
                if (this._alarmTimer) clearTimeout(this._alarmTimer);
                const delay = Math.max(10, Math.min(2_147_483_000, when - Date.now()));
                this._alarmTimer = setTimeout(() => {
                    this._alarmTimer = null;
                    this._alarmAt = null;
                    if (this._hub && typeof this._hub.alarm === "function") {
                        Promise.resolve(this._hub.alarm()).catch((err) => {
                            console.error("[OsmiumServer] alarm error:", err?.message || err);
                        });
                    }
                }, delay);
                if (typeof this._alarmTimer.unref === "function") {
                    this._alarmTimer.unref();
                }
            },
            deleteAlarm: async () => {
                this._alarmAt = null;
                if (this._alarmTimer) {
                    clearTimeout(this._alarmTimer);
                    this._alarmTimer = null;
                }
            }
        };
    }

    get socketCount() { return this._sockets.size; }

    attachHub(hub) {
        this._hub = hub;
    }

    async ready() {
        if (this._initPromises.length > 0) {
            await Promise.all(this._initPromises);
            this._initPromises = [];
        }
    }

    blockConcurrencyWhile(fn) {
        const p = Promise.resolve().then(fn);
        this._initPromises.push(p);
        return p;
    }

    waitUntil(promise) {
        Promise.resolve(promise).catch((err) => {
            console.error("[OsmiumServer] background task error:", err?.message || err);
        });
    }

    setWebSocketAutoResponse(pair) {
        this._autoResponsePair = pair || null;
    }

    getWebSocketAutoResponseTimestamp(ws) {
        return ws?._autoRespTimestamp || null;
    }

    acceptWebSocket(ws, tags = []) {
        ws._tags = Array.isArray(tags) ? [...tags] : [];
        this._sockets.add(ws);
        ws._context = this;
        this._updatePendingRegistration(ws, "", pendingRegistrationIp(ws._attachment));
    }

    _removeSocket(ws) {
        this._sockets.delete(ws);
        this._updatePendingRegistration(ws, pendingRegistrationIp(ws._attachment), "");
        ws._context = null;
    }

    _updatePendingRegistration(ws, previousIp, nextIp) {
        if (previousIp === nextIp) return;
        const previous = this._pendingRegistrations.get(previousIp);
        if (previous) {
            previous.delete(ws);
            if (!previous.size) this._pendingRegistrations.delete(previousIp);
        }
        if (!nextIp) return;
        let pending = this._pendingRegistrations.get(nextIp);
        if (!pending) this._pendingRegistrations.set(nextIp, pending = new Set());
        pending.add(ws);
    }

    pendingRegistrationCount(ip) {
        return this._pendingRegistrations.get(ip)?.size ?? 0;
    }

    *pendingRegistrationSockets() {
        for (const pending of this._pendingRegistrations.values()) yield* pending;
    }

    getWebSockets(tag) {
        if (!tag) return Array.from(this._sockets);
        const out = [];
        for (const ws of this._sockets) {
            if (Array.isArray(ws._tags) && ws._tags.includes(tag)) {
                out.push(ws);
            }
        }
        return out;
    }

    shutdown() {
        if (this._alarmTimer) {
            clearTimeout(this._alarmTimer);
            this._alarmTimer = null;
        }
        for (const ws of Array.from(this._sockets)) {
            try { ws.close(1001, "Server shutting down"); } catch {}
        }
        for (const ws of this._sockets) ws._context = null;
        this._sockets.clear();
        this._pendingRegistrations.clear();
    }
}





export function connect(address, options = {}) {
    const hostname = String(address?.hostname || "").trim();
    const port = Number(address?.port || 465);
    const useTls = options?.secureTransport === "on";
    if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("Invalid socket target");
    }

    let rawSocket;
    let resolveOpened;
    let rejectOpened;
    const opened = new Promise((res, rej) => {
        resolveOpened = res;
        rejectOpened = rej;
    });

    if (useTls) {
        rawSocket = tls.connect({
            host: hostname,
            port,
            servername: hostname,
            minVersion: "TLSv1.2",
            rejectUnauthorized: true
        });
        rawSocket.once("secureConnect", () => resolveOpened({ remoteAddress: `${hostname}:${port}` }));
    } else {
        rawSocket = net.connect({ host: hostname, port });
        rawSocket.once("connect", () => resolveOpened({ remoteAddress: `${hostname}:${port}` }));
    }

    rawSocket.setTimeout(15_000, () => {
        const err = new Error("Socket idle timeout");
        rejectOpened(err);
        rawSocket.destroy(err);
    });
    rawSocket.once("error", (err) => rejectOpened(err));

    const readable = new ReadableStream({
        start(controller) {
            rawSocket.on("data", (chunk) => {
                try {
                    controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
                } catch {}
            });
            rawSocket.on("end", () => {
                try { controller.close(); } catch {}
            });
            rawSocket.on("error", (err) => {
                try { controller.error(err); } catch {}
            });
        },
        cancel() {
            try { rawSocket.destroy(); } catch {}
        }
    });

    const writable = new WritableStream({
        write(chunk) {
            return new Promise((resolve, reject) => {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                rawSocket.write(buf, (err) => (err ? reject(err) : resolve()));
            });
        },
        close() {
            return new Promise((resolve) => {
                rawSocket.end(() => resolve());
            });
        },
        abort() {
            rawSocket.destroy();
        }
    });

    return {
        opened,
        readable,
        writable,
        close: async () => {
            try { rawSocket.destroy(); } catch {}
        }
    };
}




export function installCachesShim() {
    if (globalThis.caches?.default) return;
    const MAX_ENTRIES = 128;
    const MAX_ENTRY_BYTES = 64 * 1024;
    const store = new Map();
    globalThis.caches = {
        default: {
            async match(req) {
                const key = typeof req === "string" ? req : req.url;
                const hit = store.get(key);
                if (!hit) return undefined;
                if (Date.now() > hit.expiresAt) {
                    store.delete(key);
                    return undefined;
                }
                return new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
            },
            async put(req, resp) {
                const key = typeof req === "string" ? req : req.url;
                const cc = resp.headers.get("Cache-Control") || "";
                const m = cc.match(/max-age=(\d+)/i);
                const ttlMs = m ? Math.min(60_000, Math.max(1000, Number(m[1]) * 1000)) : 2000;
                const body = await resp.arrayBuffer();
                if (body.byteLength > MAX_ENTRY_BYTES) return;
                const now = Date.now();
                if (store.size >= MAX_ENTRIES && !store.has(key)) {
                    for (const [k, v] of store) {
                        if (now > v.expiresAt) store.delete(k);
                    }
                    while (store.size >= MAX_ENTRIES) {
                        const oldest = store.keys().next().value;
                        if (oldest === undefined) break;
                        store.delete(oldest);
                    }
                }
                store.set(key, {
                    status: resp.status,
                    headers: Array.from(resp.headers.entries()),
                    body,
                    expiresAt: now + ttlMs
                });
            }
        }
    };
}





export function installResponse101Shim() {
    const OrigResponse = globalThis.Response;
    if (!OrigResponse || OrigResponse.__osmium101Patched) return;
    const PatchedResponse = new Proxy(OrigResponse, {
        construct(target, args, newTarget) {
            const init = args[1];
            if (init && Number(init.status) === 101 && init.webSocket) {
                return {
                    status: 101,
                    statusText: init.statusText || "Switching Protocols",
                    headers: new Headers(init.headers || {}),
                    webSocket: init.webSocket,
                    body: null,
                    ok: false,
                    async text() { return ""; },
                    async arrayBuffer() { return new ArrayBuffer(0); },
                    clone() { return this; }
                };
            }
            return Reflect.construct(target, args, newTarget === PatchedResponse ? target : newTarget);
        }
    });
    PatchedResponse.__osmium101Patched = true;
    globalThis.Response = PatchedResponse;
}


if (!globalThis.WebSocketPair) globalThis.WebSocketPair = WebSocketPair;
if (!globalThis.WebSocketRequestResponsePair) globalThis.WebSocketRequestResponsePair = WebSocketRequestResponsePair;
installResponse101Shim();
installCachesShim();
