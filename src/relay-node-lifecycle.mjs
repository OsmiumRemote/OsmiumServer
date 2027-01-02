import { sqliteTransaction } from "./storage-records.mjs";

const offlineExpiryMs = 3 * 86_400_000;
const startupGraceMs = 45_000;
const noticeDelayMs = 20 * 60_000;
const noticeIntervalMs = 5_000;
const noticeRetryDelayMs = 60_000;
const dailyNoticeLimit = 5;

export function chinaDate(now = Date.now()) {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
}

export class RelayNodeLifecycle {
  constructor(db, clock) {
    this.db = db;
    this.clock = clock;
    this.startedAt = clock();
    db.exec(`CREATE TABLE IF NOT EXISTS community_relay_region_numbers (
      region TEXT NOT NULL, node TEXT NOT NULL, ordinal INTEGER NOT NULL,
      PRIMARY KEY(region, node), UNIQUE(region, ordinal)
    );
    CREATE TABLE IF NOT EXISTS community_relay_notice_budget (
      owner TEXT NOT NULL, day TEXT NOT NULL, attempts INTEGER NOT NULL,
      PRIMARY KEY(owner, day)
    );
    CREATE INDEX IF NOT EXISTS community_relay_last_seen ON community_nodes(last_seen_at)
      WHERE first_online_at IS NOT NULL AND paused=0;
    `);

    // Existing untracked nodes get a full recovery window. Only completed historical intervals
    // with both audit events contribute to the initial cumulative uptime.
    db.prepare(`WITH history AS (
      SELECT node, at, kind, lag(kind) OVER per_node AS previous_kind, lag(at) OVER per_node AS previous_at
      FROM contributor_audit WHERE kind IN ('online','offline')
      WINDOW per_node AS (PARTITION BY node ORDER BY seq)
    ), lifetime AS (
      SELECT node, sum(at - previous_at) AS duration FROM history
      WHERE kind='offline' AND previous_kind='online' AND at>previous_at GROUP BY node
    ) UPDATE community_nodes SET last_seen_at=?,
      total_online_ms=COALESCE((SELECT duration FROM lifetime WHERE node=community_nodes.id),0)
      WHERE first_online_at IS NOT NULL AND last_seen_at IS NULL`).run(this.startedAt);

    this.record = db.prepare(`UPDATE community_nodes SET total_online_ms=total_online_ms+?, last_seen_at=?,
      offline_since=NULL, offline_notice=0, offline_notice_at=NULL WHERE id=?`);
    this.recordOffline = db.prepare(`UPDATE community_nodes SET total_online_ms=total_online_ms+?, last_seen_at=?,
      offline_since=?, offline_notice=0, offline_notice_at=NULL WHERE id=?`);
    this.findNumber = db.prepare("SELECT ordinal FROM community_relay_region_numbers WHERE region=? AND node=?");
    this.assignNumber = db.prepare(`INSERT INTO community_relay_region_numbers(region,node,ordinal)
      SELECT ?,?,COALESCE(max(ordinal),0)+1 FROM community_relay_region_numbers WHERE region=?
      ON CONFLICT(region,node) DO NOTHING RETURNING ordinal`);
    this.regionNumbers = new Map();
  }

  regionNumber(id, location) {
    const key = location.normalize("NFKC").trim().toLowerCase();
    const cached = this.regionNumbers.get(id);
    if (cached?.key === key) return cached.number;
    const number = this.findNumber.get(key, id)?.ordinal ??
      this.assignNumber.get(key, id, key)?.ordinal ?? this.findNumber.get(key, id).ordinal;
    this.regionNumbers.set(id, { key, number });
    return number;
  }

  heartbeat(state, now) {
    if (state.online) {
      state.unsavedOnlineMs = (state.unsavedOnlineMs ?? 0) + Math.max(0, now - state.last);
      return;
    }
    this.checkpoint(state, now);
  }

  checkpoint(state, at) {
    this.record.run(state.unsavedOnlineMs ?? 0, at, state.node.id);
    state.unsavedOnlineMs = 0;
    state.lifetimeCheckpoint = at;
  }

  checkpointOnline(nodes) {
    const active = [...nodes].filter(state => state.online && state.last > state.lifetimeCheckpoint);
    if (!active.length) return;
    sqliteTransaction(this.db, () => {
      for (const state of active) {
        this.record.run(state.unsavedOnlineMs ?? 0, state.last, state.node.id);
      }
    });
    for (const state of active) {
      state.unsavedOnlineMs = 0;
      state.lifetimeCheckpoint = state.last;
    }
  }

  disconnected(state, now) {
    this.recordOffline.run(state.unsavedOnlineMs ?? 0, state.last, now, state.node.id);
    state.unsavedOnlineMs = 0;
  }

  prune(relay, now) {
    if (now - this.startedAt < startupGraceMs) return;
    for (const row of this.db.prepare(`SELECT id, owner FROM community_nodes
      WHERE first_online_at IS NOT NULL AND paused=0 AND last_seen_at<=?
        AND COALESCE(offline_since,last_seen_at)<=?`).all(now - offlineExpiryMs, now - offlineExpiryMs)) {
      const state = relay.nodes.get(row.id);
      if (state && relay.connected(state, now)) continue;
      relay.remove(row.owner, row.id, "node_offline_expired", now - offlineExpiryMs);
    }
  }

  notices(relay, now) {
    if (!relay.sendOfflineNotice || relay.stopping || this.noticeJob || now - this.startedAt < startupGraceMs ||
        now < (this.nextNoticeCheck ?? 0)) return;
    this.nextNoticeCheck = now + noticeIntervalMs;
    this.noticeJob = this.sendNotices(relay, now).catch(() => console.error("[community-relay] Offline notice processing failed"))
      .finally(() => { this.noticeJob = null; });
  }

  async sendNotices(relay, now) {
    const day = chinaDate(now);
    const cutoff = now - noticeDelayMs;
    const pending = this.db.prepare(`SELECT n.id,n.owner,n.name,COALESCE(n.offline_since,n.last_seen_at) AS offlineSince,a.email
      FROM community_nodes n JOIN contributor_accounts a ON a.id=n.owner
      LEFT JOIN community_relay_notice_budget b ON b.owner=n.owner AND b.day=?
      WHERE n.first_online_at IS NOT NULL AND n.paused=0 AND n.last_seen_at<=? AND n.offline_notice_at IS NULL
        AND COALESCE(n.offline_since,n.last_seen_at)<=? AND COALESCE(b.attempts,0)<?
      ORDER BY offlineSince,n.id LIMIT 50`).all(day, cutoff, cutoff, dailyNoticeLimit);
    const markHandled = this.db.prepare(`UPDATE community_nodes SET offline_notice_at=?
      WHERE id=? AND COALESCE(offline_since,last_seen_at)=? AND offline_notice_at IS NULL AND paused=0
        AND NOT EXISTS (SELECT 1 FROM community_relay_notice_budget WHERE owner=community_nodes.owner AND day=? AND attempts>=?)`);
    const claim = this.db.prepare(`INSERT INTO community_relay_notice_budget(owner,day,attempts) VALUES(?,?,1)
      ON CONFLICT(owner,day) DO UPDATE SET attempts=attempts+1`);
    const release = this.db.prepare(`UPDATE community_nodes SET offline_notice_at=NULL
      WHERE id=? AND COALESCE(offline_since,last_seen_at)=? AND offline_notice_at=?`);
    const refund = this.db.prepare(`UPDATE community_relay_notice_budget SET attempts=attempts-1
      WHERE owner=? AND day=? AND attempts>0`);
    for (const node of pending) {
      if (relay.stopping) return;
      const at = this.clock();
      const target = relay.nodes.get(node.id);
      if (target && relay.connected(target, at)) continue;
      if (![...relay.nodes.values()].some(state => state.node.id !== node.id &&
        relay.available(state, at) && state.bandwidthApplied &&
        (relay.routingHealth.get(state.node.id)?.status(at) ?? "available") === "available")) return;
      const sendDay = chinaDate(at);
      const reserved = sqliteTransaction(this.db, () => {
        if (!markHandled.run(at, node.id, node.offlineSince, sendDay, dailyNoticeLimit).changes) return false;
        claim.run(node.owner, sendDay);
        return true;
      });
      if (!reserved) continue;
      try {
        await relay.sendOfflineNotice(node.email, node.name, node.offlineSince, node.owner);
        console.info("[community-relay] Offline notice accepted by SMTP");
      }
      catch (error) {
        if (error?.smtpRetryable) {
          sqliteTransaction(this.db, () => {
            release.run(node.id, node.offlineSince, at);
            refund.run(node.owner, sendDay);
          });
          this.nextNoticeCheck = this.clock() + noticeRetryDelayMs;
        }
        console.warn("[community-relay] Offline notice delivery failed", error?.smtpStage ?? "preparation", error?.smtpCode ?? 0);
      }
    }
    this.db.prepare("DELETE FROM community_relay_notice_budget WHERE day<?").run(day);
  }
}
