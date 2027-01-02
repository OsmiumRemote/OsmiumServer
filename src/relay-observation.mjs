import { createHmac, randomBytes } from "node:crypto";
import { chinaDate } from "./relay-node-lifecycle.mjs";

export function transportStage(error, fallback) {
  const codes = [error?.code, error?.cause?.code, error?.cause?.errors?.[0]?.code, error?.errors?.[0]?.code]
    .filter(code => typeof code === "string");
  if (codes.some(code => /^(?:ENOTFOUND|EAI_AGAIN|ENODATA|ESERVFAIL|EAI_FAIL)$/.test(code))) return "dns";
  if (codes.some(code => /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code))) return "tls";
  if (codes.some(code => /^(?:ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EPIPE|EADDRNOTAVAIL|UND_ERR_CONNECT_TIMEOUT)$/.test(code))) return "tcp";
  if (error?.name === "TimeoutError" || codes.some(code => /TIMEOUT|ETIMEDOUT/.test(code))) return "timeout";
  return fallback;
}

function diagnosticCode(value) {
  if (Number.isInteger(value) && value >= 0 && value <= 9999) return value;
  if (typeof value === "string" &&
      /^(?:(?:AP-|CP-|RP-)?[0-9]{3,4}|(?:E|SQLITE_|UND_ERR_|OSMIUM_)[A-Z0-9_]{1,48})$/.test(value)) return value;
}

function errorClass(error) {
  const name = error?.name;
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,40}(?:Error|Exception)$/.test(name) ? name : "Error";
}

export function diagnosticLabel(error) {
  return diagnosticCode(error?.code) ?? errorClass(error);
}

const diagnosticMessages = new Set([
  "Invalid update file", "Invalid update size", "Invalid update format", "Invalid update digest",
  "Invalid relay targets", "Invalid Windows release signing key", "Invalid setting", "Settings file too large"
]);

function safeException(error, depth = 0) {
  if (error == null || depth > 2) return undefined;
  const name = errorClass(error);
  const code = diagnosticCode(error.code);
  const raw = error.message;
  const message = diagnosticMessages.has(raw) ? raw : undefined;
  const stack = typeof error.stack === "string" ? error.stack.slice(0, 16384).split("\n", 14).slice(1)
    .map(line => line.match(/^\s+at .{0,512}?[\\/ (]([a-zA-Z0-9._-]{1,80}\.[cm]?js):([0-9]+):([0-9]+)\)?$/))
    .filter(Boolean).slice(0, 8).map(match => match[1] + ":" + match[2] + ":" + match[3]) : [];
  return { name, code, message, stack, cause: safeException(error.cause, depth + 1) };
}

const failureRates = new Map();

export function logFailure({ module, operation, requestId, stage, code, status, retryable, error, node, version }) {
  if (typeof module !== "string" || !/^[a-z][a-z-]{0,39}$/.test(module)) module = "api";
  if (typeof operation !== "string" || !/^[a-z][a-z0-9/-]{0,69}$/.test(operation)) operation = "request";
  if (typeof stage !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(stage)) stage = "processing";
  if (typeof node !== "string" || !/^[a-f0-9]{10}$/.test(node)) node = undefined;
  if (version !== "1" && version !== "2") version = undefined;
  if (!Number.isInteger(status) || status < 100 || status > 599) status = undefined;
  requestId = requestIdFor(requestId);
  const level = status >= 500 || error && !status ? "error" : "warn";
  const minute = Math.floor(Date.now() / 60000);
  const bucket = module + "/" + stage;
  let rate = failureRates.get(bucket);
  if (rate?.minute !== minute) {
    if (failureRates.size >= 256) failureRates.clear();
    rate = { minute, count: 0 };
    failureRates.set(bucket, rate);
  }
  rate.count++;
  if (rate.count > 30 && rate.count % 250 !== 0) return;
  const transient = typeof retryable === "boolean" ? retryable : (status ? [408, 425, 429].includes(status) || status >= 500 :
    !["authentication", "tls", "configuration", "decryption", "response-validation"].includes(stage));
  let detail, smtpCode;
  try {
    detail = safeException(error);
    const smtp = error?.smtpCode;
    if (Number.isInteger(smtp) && smtp >= 100 && smtp < 600) smtpCode = smtp;
  } catch {
    detail = { name: "Error" };
  }
  console[level](JSON.stringify({ level, module, operation, requestId, stage, node, version,
    code: diagnosticCode(code) ?? detail?.code ?? detail?.cause?.code, httpStatus: status, retryable: transient, exception: detail,
    smtpCode, count: rate.count }));
}

export function requestIdFor(value) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : randomBytes(16).toString("hex");
}

export function relayFailure(requestId, operation, stage, status, error, node, version) {
  const retryable = ["dns", "rate-limit", "service-stopping", "duplicate-connection"].includes(stage) ? true : undefined;
  logFailure({ module: "community-relay", operation, stage, status, requestId, error, node, version, retryable });
}

export function requestFailure(module, operation, status, code, error, stage) {
  const requestId = requestIdFor();
  const phase = stage ?? error?.smtpStage ?? (status === 401 ? "authentication" :
    status === 403 ? "authorization" : status === 429 ? "rate-limit" : status < 500 ? "request" : "processing");
  logFailure({ requestId, module, operation, stage: phase, code, status, error, retryable: error?.smtpRetryable });
  return requestId;
}

export class RelaySessionStats {
  constructor(db, maskKey, clock) {
    this.maskKey = maskKey;
    this.clock = clock;
    db.exec(`CREATE TABLE IF NOT EXISTS community_relay_sessions (
      day TEXT NOT NULL, fingerprint BLOB NOT NULL, outcome TEXT NOT NULL
        CHECK(outcome IN ('pending','connected','unavailable','ended')),
      interrupted INTEGER NOT NULL DEFAULT 0, recovered INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(day, fingerprint)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS community_relay_stat_window (
      day TEXT PRIMARY KEY, started INTEGER NOT NULL, channel_started INTEGER
    ) WITHOUT ROWID;`);
    const now = clock();
    this.day = chinaDate(now);
    this.prune = db.prepare("DELETE FROM community_relay_sessions WHERE day<?");
    this.prune.run(this.day);
    db.prepare("UPDATE community_relay_sessions SET outcome='ended' WHERE outcome='pending'").run();
    if (!db.prepare("SELECT 1 FROM community_relay_stat_window LIMIT 1").get()) {
      db.prepare("INSERT INTO community_relay_stat_window(day,started) VALUES(?,?)").run(this.day, now);
    }
    this.window = db.prepare("SELECT started,channel_started FROM community_relay_stat_window WHERE day=?");
    this.begin = db.prepare(`INSERT INTO community_relay_sessions(day,fingerprint,outcome) VALUES(?,?,'pending')
      ON CONFLICT(day,fingerprint) DO UPDATE SET outcome='pending' WHERE outcome IN ('unavailable','ended')`);
    this.ready = db.prepare(`UPDATE community_relay_sessions SET outcome='connected', recovered=interrupted
      WHERE day=? AND fingerprint=?`);
    this.interrupt = db.prepare(`UPDATE community_relay_sessions SET interrupted=1
      WHERE day=? AND fingerprint=? AND outcome='connected'`);
    this.finish = db.prepare(`UPDATE community_relay_sessions SET outcome=?
      WHERE day=? AND fingerprint=? AND outcome='pending'`);
    this.read = db.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE outcome='connected') AS connected,
      count(*) FILTER (WHERE outcome='pending') AS pending,
      count(*) FILTER (WHERE outcome='unavailable') AS unavailable,
      count(*) FILTER (WHERE outcome='ended') AS ended,
      count(*) FILTER (WHERE interrupted=1) AS interrupted,
      count(*) FILTER (WHERE recovered=1) AS recovered
      FROM community_relay_sessions WHERE day=?`);
  }

  roll(day) {
    if (day <= this.day) return;
    this.prune.run(day);
    this.day = day;
  }

  start(sid) {
    const day = chinaDate(this.clock());
    this.roll(day);
    const fingerprint = createHmac("sha256", this.maskKey).update("relay-session/").update(day).update("/").update(sid).digest();
    this.begin.run(day, fingerprint);
    return { day, fingerprint };
  }

  record(session, event) {
    if (!session) return;
    const { day, fingerprint } = session;
    if (event === "connected") this.ready.run(day, fingerprint);
    else if (event === "interrupted") this.interrupt.run(day, fingerprint);
    else this.finish.run(event, day, fingerprint);
  }

  totals(day) {
    this.roll(day);
    const window = this.window.get(day);
    return { ...this.read.get(day), startedAt: window?.started ?? null, channelStartedAt: window?.channel_started ?? null };
  }
}

export function controlLatency(samples) {
  if (!samples?.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const medianMs = (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2;
  return { count, minMs: sorted[0], medianMs, p95Ms: sorted[Math.ceil(count * 0.95) - 1], maxMs: sorted.at(-1) };
}

const sampleInterval = 5_000;
const historyWindow = 15 * 60_000;

export function observeRelayNode(relay, row, state, now) {
  const connected = Boolean(state && relay.connected(state, now));
  const connecting = Boolean(relay.pendingNodes.get(row.id)?.readyState === 1 ||
    (state?.lastSeq === -1 && state.ws.readyState === 1));
  const connection = connected ? "online" : connecting ? "connecting" : row.first_online_at ? "offline" : "pending";
  const routing = relay.routingHealth?.get(row.id)?.status(now) ?? "available";
  const ready = connected && relay.available(state, now) && state.bandwidthApplied !== false;
  const available = ready && routing === "available";
  const health = row.paused ? "paused" : ready ? routing : connected ? "unavailable" : "offline";
  const metrics = connected ? state.metrics : {};
  const { activeUsers = 0, inBps = 0, outBps = 0 } = metrics;
  const forwarding = !connected ? null : inBps || outBps ? "traffic" : activeUsers ? "idle" : "empty";
  return { connection, available, health, forwarding, activeUsers, inBps, outBps,
    pingMs: metrics.pingMs > 0 ? metrics.pingMs : null };
}

export function sampleRelayNodes(relay, now) {
  if (now >= relay.lastObservationAt && now - relay.lastObservationAt < sampleInterval) return;
  relay.lastObservationAt = now;
  for (const state of relay.nodes.values()) {
    const { connection, health, inBps, outBps, pingMs } = observeRelayNode(relay, state.node, state, now);
    const history = state.observation.samples;
    while (history.length && (history[0].at < now - historyWindow || history.at(-1).at > now)) history.shift();
    if (connection !== "online" && history.at(-1)?.connection === connection && history.at(-1).health === health) continue;
    if (connection !== "online" && !history.length) continue;
    history.push({ at: now, connection, health, inBps, outBps, pingMs,
      onlineSince: connection === "online" ? state.observation.onlineSince : null });
  }
}

export function relayNodeHistory(relay, owner, id) {
  if (!relay.db.prepare("SELECT 1 FROM community_nodes WHERE id=? AND owner=?").get(id, owner)) return null;
  const now = relay.clock();
  const samples = relay.nodes.get(id)?.observation.samples ?? [];
  return { now, windowMs: historyWindow, intervalMs: sampleInterval,
    samples: samples.filter(sample => sample.at >= now - historyWindow && sample.at <= now) };
}
