import { createHmac } from "node:crypto";
import { chinaDate } from "./relay-node-lifecycle.mjs";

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
