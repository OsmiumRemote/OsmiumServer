import { WebSocketServer } from "ws";
import { RelayAttemptFeedback } from "./relay-attempt-feedback.mjs";
import { controlLatency, logFailure, observeRelayNode, RelaySessionStats } from "./relay-observation.mjs";
import { createRelaySecurity } from "./security/relay-security.mjs";
import { RelayAccountLimits, relayLeaseMs } from "./relay-account-limits.mjs";
import { RelayRoutingHealth, relayNetwork } from "./relay-routing-health.mjs";
import { RelayPathHistory, compareRelayPaths, relayLatencyToleranceMs } from "./relay-path-history.mjs";
import { RelayGeoIndex, countryName, locationName, mainlandRegionCode, placeName } from "./relay-geo.mjs";
import { RelayNodeLifecycle, chinaDate } from "./relay-node-lifecycle.mjs";
import { relayHostname, relayResolver } from "./relay-dns.mjs";
import { readPublicOrigin } from "./service-policy.mjs";
import { sqliteTransaction } from "./storage-records.mjs";
import { createHash, createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { openSync, closeSync, readSync, fstatSync, existsSync } from "node:fs";
import https from "node:https";
import { isIP } from "node:net";

const roles = ["client", "host"];
const mainlandChina = "CN";
const queueLifetimeMs = 120_000;
const queueLimit = 1000;
const relayPrepareTimeoutMs = 1_800;
const telemetryIntervalMs = 5_000;
const requestedBandwidth = { video: 9_000_000, audio: 250_000 };
const maxRelayUpdateMessageBytes = 90 * 1024;
const maxControlBufferBytes = 128 * 1024;
const relayEndpoint = (node, channel, legacy = false) =>
  `${legacy ? "wss" : "https"}://${node.hostname ?? node.ip}:${node.user_port}/${channel === "audio" ? "relay-audio" : "relay"}`;
const validBandwidth = value => Number.isSafeInteger(value) && value >= 1 && value <= 100_000;

function loadRelayUpdate(path, targeted = false) {
  if (!path) return null;
  try {
    const file = openSync(path, "r");
    let payload;
    try {
      const info = fstatSync(file);
      if (!info.isFile() || info.size > maxRelayUpdateMessageBytes) throw new Error("Invalid update file");
      const buffer = Buffer.alloc(maxRelayUpdateMessageBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = readSync(file, buffer, length, buffer.length - length, null);
        if (!read) break;
        length += read;
      }
      if (length > maxRelayUpdateMessageBytes) throw new Error("Invalid update size");
      payload = JSON.parse(buffer.toString("utf8", 0, length));
    } finally {
      closeSync(file);
    }
    const { type, revision, bytes, sha256, source, signature } = payload;
    if (type !== "relay_update" || !Number.isSafeInteger(revision) || revision < 1 ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 64 * 1024 ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
        typeof source !== "string" || source.length !== Math.ceil(bytes / 3) * 4 ||
        typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) throw new Error("Invalid update format");
    const body = Buffer.from(source, "base64");
    if (body.length !== bytes || body.toString("base64") !== source ||
        createHash("sha256").update(body).digest("hex") !== sha256) throw new Error("Invalid update digest");
    const release = { type, revision, bytes, sha256, source, signature };
    if (targeted) {
      const targets = payload.targets;
      if (!Array.isArray(targets) || !targets.length || targets.length > 32 ||
          targets.some(id => typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id))) throw new Error("Invalid relay targets");
      return { targets: new Set(targets), release };
    }
    return release;
  } catch (error) {
    logFailure({ module: "community-relay", operation: "load-update", stage: "configuration", error });
    return null;
  }
}
const nodeDefinition = `(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES contributor_accounts(id), name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, ip TEXT NOT NULL, management_port INTEGER NOT NULL,
  user_port INTEGER NOT NULL, credential TEXT NOT NULL, pending TEXT, rotated INTEGER NOT NULL,
  bandwidth_limit_mbps INTEGER NOT NULL DEFAULT 8,
  created_at INTEGER NOT NULL DEFAULT 0, first_online_at INTEGER,
  hostname TEXT, ddns INTEGER NOT NULL DEFAULT 0 CHECK(ddns IN (0,1)),
  paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
  upload_limit_mbps INTEGER NOT NULL DEFAULT 8 CHECK(upload_limit_mbps BETWEEN 1 AND 100000),
  download_limit_mbps INTEGER NOT NULL DEFAULT 8 CHECK(download_limit_mbps BETWEEN 1 AND 100000),
  origin_key TEXT, pending_origin_key TEXT,
  last_seen_at INTEGER, total_online_ms INTEGER NOT NULL DEFAULT 0,
  offline_since INTEGER, offline_notice INTEGER NOT NULL DEFAULT 0, offline_notice_at INTEGER,
  endpoint_verified INTEGER NOT NULL DEFAULT 0 CHECK(endpoint_verified IN (0,1))
)`;

export const ipv4 = value => String(value ?? "").replace(/^::ffff:/i, "");

export { chinaDate };

export function openCommunitySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contributor_accounts (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contributor_otps (
      email TEXT PRIMARY KEY, code TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contributor_password_reset_otps (
      owner TEXT PRIMARY KEY NOT NULL REFERENCES contributor_accounts(id) ON DELETE CASCADE,
      nonce TEXT NOT NULL, code TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS contributor_node_otps (
      owner TEXT PRIMARY KEY, code TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contributor_sessions (
      token TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS community_nodes ${nodeDefinition};
    CREATE TABLE IF NOT EXISTS contributor_audit (
      seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, node TEXT
    );
    CREATE INDEX IF NOT EXISTS contributor_audit_owner ON contributor_audit(owner, kind, seq);
    CREATE TABLE IF NOT EXISTS community_daily (
      node TEXT NOT NULL, day TEXT NOT NULL, region TEXT NOT NULL, isp TEXT NOT NULL,
      succeeded INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
      upstream INTEGER NOT NULL DEFAULT 0, downstream INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(node,day,region,isp)
    );
  `);
  const nodeColumns = new Set(db.prepare("PRAGMA table_info(community_nodes)").all().map(column => column.name));
  if (!nodeColumns.has("bandwidth_limit_mbps")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN bandwidth_limit_mbps INTEGER NOT NULL DEFAULT 0");
  }
  if (!nodeColumns.has("created_at")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0");
  }
  if (!nodeColumns.has("first_online_at")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN first_online_at INTEGER");
  }
  if (!nodeColumns.has("hostname")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN hostname TEXT");
  }
  if (!nodeColumns.has("ddns")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN ddns INTEGER NOT NULL DEFAULT 0 CHECK(ddns IN (0,1))");
  }
  if (!nodeColumns.has("paused")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1))");
  }
  if (!nodeColumns.has("upload_limit_mbps")) {
    db.exec(`SAVEPOINT migrate_node_bandwidth;
      ALTER TABLE community_nodes ADD COLUMN upload_limit_mbps INTEGER NOT NULL DEFAULT 8 CHECK(upload_limit_mbps BETWEEN 1 AND 100000);
      ALTER TABLE community_nodes ADD COLUMN download_limit_mbps INTEGER NOT NULL DEFAULT 8 CHECK(download_limit_mbps BETWEEN 1 AND 100000);
      UPDATE community_nodes SET bandwidth_limit_mbps = CASE WHEN bandwidth_limit_mbps BETWEEN 1 AND 100000 THEN bandwidth_limit_mbps ELSE 8 END;
      UPDATE community_nodes SET upload_limit_mbps=bandwidth_limit_mbps, download_limit_mbps=bandwidth_limit_mbps;
      RELEASE migrate_node_bandwidth;`);
  }
  if (!nodeColumns.has("origin_key")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN origin_key TEXT");
  }
  if (!nodeColumns.has("pending_origin_key")) {
    db.exec("ALTER TABLE community_nodes ADD COLUMN pending_origin_key TEXT");
  }
  for (const [name, definition] of Object.entries({ last_seen_at: "INTEGER", total_online_ms: "INTEGER NOT NULL DEFAULT 0",
    offline_since: "INTEGER", offline_notice: "INTEGER NOT NULL DEFAULT 0", offline_notice_at: "INTEGER" })) {
    if (!nodeColumns.has(name)) db.exec(`ALTER TABLE community_nodes ADD COLUMN ${name} ${definition}`);
  }
  const legacyUnique = db.prepare(`SELECT 1 FROM pragma_index_list('community_nodes') AS indexes WHERE origin='u'
    AND (SELECT group_concat(name, ',') FROM pragma_index_info(indexes.name))='ip,user_port'`).get();
  if (legacyUnique) {
    const fields = `id,owner,name,name_key,ip,management_port,user_port,credential,pending,rotated,
      bandwidth_limit_mbps,created_at,first_online_at,hostname,ddns,paused,upload_limit_mbps,
      download_limit_mbps,origin_key,pending_origin_key,last_seen_at,total_online_ms,offline_since,offline_notice,offline_notice_at`;
    db.exec("SAVEPOINT relay_endpoint_claims");
    try {
      db.exec(`CREATE TABLE community_nodes_migrated ${nodeDefinition};
        INSERT INTO community_nodes_migrated(${fields}) SELECT ${fields} FROM community_nodes;
        UPDATE community_nodes_migrated SET first_online_at=0 WHERE created_at=0 AND first_online_at IS NULL;
        UPDATE community_nodes_migrated SET endpoint_verified=1 WHERE first_online_at IS NOT NULL;
        DROP TABLE community_nodes;
        ALTER TABLE community_nodes_migrated RENAME TO community_nodes;
        RELEASE relay_endpoint_claims;`);
    } catch (error) {
      db.exec("ROLLBACK TO relay_endpoint_claims; RELEASE relay_endpoint_claims");
      throw error;
    }
  }
  if (!legacyUnique && !nodeColumns.has("endpoint_verified")) {
    db.exec("SAVEPOINT relay_endpoint_verified");
    try {
      db.exec(`ALTER TABLE community_nodes ADD COLUMN endpoint_verified INTEGER NOT NULL DEFAULT 0 CHECK(endpoint_verified IN (0,1));
        UPDATE community_nodes SET endpoint_verified=1 WHERE first_online_at IS NOT NULL;
        RELEASE relay_endpoint_verified;`);
    } catch (error) {
      db.exec("ROLLBACK TO relay_endpoint_verified; RELEASE relay_endpoint_verified");
      throw error;
    }
  }
  db.exec(`DROP INDEX IF EXISTS community_nodes_host_port;
    DROP INDEX IF EXISTS community_nodes_verified_ip_port;
    DROP INDEX IF EXISTS community_nodes_verified_host_port;
    CREATE UNIQUE INDEX IF NOT EXISTS community_nodes_claimed_ip_port ON community_nodes(ip,user_port)
      WHERE endpoint_verified=1;
    CREATE UNIQUE INDEX IF NOT EXISTS community_nodes_claimed_host_port ON community_nodes(hostname,user_port)
      WHERE hostname IS NOT NULL AND endpoint_verified=1;`);
}

function distance(a, b) {
  if ([a.lat, a.lon, b.lat, b.lon].every(Number.isFinite)) {
    const rad = Math.PI / 180;
    const h = Math.sin((a.lat - b.lat) * rad / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((a.lon - b.lon) * rad / 2) ** 2;
    return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  if (!a.country || !b.country) return null;
  if (a.country !== b.country) return 15_000;
  const sameRegion = a.country === mainlandChina ? sameMainlandProvince(a, b) : a.region && a.region === b.region;
  return sameRegion ? 0 : 2_000;
}

function carrier(name) {
  if (/chinanet|china telecom|cn telecom|电信/i.test(name)) return "中国电信";
  if (/cmnet|china mobile|chinamobile|移动/i.test(name)) return "中国移动";
  if (/china unicom|chinaunicom|unicom|联通/i.test(name)) return "中国联通";
  return name;
}

const comparableRegion = name => name?.replace(/(?:省|市|(?:壮族|回族|维吾尔)?自治区)$/, "");

function supportsMedia(state, legacyOnly, allowWss, web) {
  if (web && (!state.browserRelay || (!state.legacyMedia && !state.browserProof))) return false;
  if (legacyOnly) return state.legacyMedia === true;
  return state.httpsRelay === true || (allowWss === true && state.legacyMedia === true);
}

function sameMainlandProvince(a, b) {
  if (a.country !== mainlandChina || b.country !== mainlandChina) return false;
  const left = a.regionCode || mainlandRegionCode(a.region);
  const right = b.regionCode || mainlandRegionCode(b.region);
  if (left && right) return left === right;
  const region = comparableRegion(a.region);
  return Boolean(region && region !== mainlandChina && region === comparableRegion(b.region));
}

function sameMainlandCity(a, b) {
  if (a.country !== mainlandChina || b.country !== mainlandChina) return false;
  const city = comparableRegion(a.city);
  return Boolean(city && city === comparableRegion(b.city) && sameMainlandProvince(a, b));
}

function localRoutingPeers(client, host) {
  const peers = [client, host];
  if (peers.some(geo => geo.country && geo.country !== mainlandChina)) return [];
  if (sameMainlandProvince(client, host) && peers.every(geo => geo.provinceVotes > 0)) return peers;
  const verified = peers.filter(geo => geo.country === mainlandChina && geo.provinceVerified);
  return verified.length < 2 || sameMainlandProvince(client, host) ? verified : [];
}

function hasDeviceSamples(leg) {
  return Boolean(leg && !leg.failed && !leg.fromNetwork && leg.received >= 2 && leg.received === leg.attempts);
}

const mainlandCarriers = new Map([
  ["中国电信", 1], ["中国联通", 2], ["中国移动", 3]
]);
const backboneCarriers = new Map([
  [4134, 1], [4809, 1], [4837, 2], [9929, 2], [9808, 3]
]);

function mainlandCarrier(geo) {
  return mainlandCarriers.get(carrier(geo.isp ?? "")) ?? backboneCarriers.get(geo.asn) ?? 0;
}

function hasProvince(geo) {
  return Boolean(geo.regionCode || (geo.region && geo.region !== mainlandChina));
}

export function mainlandNetworkHints(client, host) {
  if (client?.country !== mainlandChina || host?.country !== mainlandChina) return null;
  const a = mainlandCarrier(client);
  const b = mainlandCarrier(host);
  const area = sameMainlandCity(client, host) ? 1 : sameMainlandProvince(client, host) ? 2
    : hasProvince(client) && hasProvince(host) ? 3 : 0;
  const common = (area << 2) | (a && b && a !== b ? 16 : 0);
  return { client: common | a, host: common | b };
}

function networkMapGroups(data, owner) {
  const groups = new Map();
  for (const { row, geo, available } of data) {
    if (row.owner === owner) continue;
    const { country = "", region = "", city = "" } = geo;
    const key = JSON.stringify([country, region, city]);
    let group = groups.get(key);
    if (!group) {
      group = { location: { country, countryName: countryName(country), region, city, latitude: null, longitude: null }, total: 0, available: 0 };
      groups.set(key, group);
    }
    if (group.location.latitude === null && Number.isFinite(geo.lat) && Number.isFinite(geo.lon)) {
      group.location.latitude = Math.round(geo.lat);
      group.location.longitude = Math.round(geo.lon);
    }
    group.total++;
    group.available += Number(available);
  }
  return [...groups.values()];
}

function isSafeProbeHost(rawHostname) {
  const host = String(rawHostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  const mapped = ipv4(host);
  const family = isIP(mapped);
  if (family === 4) {
    const [a, b, c] = mapped.split(".").map(Number);
    return a > 0 && a < 224 && a !== 10 && a !== 127 &&
      !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && [0, 168].includes(b)) &&
      !(a === 192 && b === 88 && c === 99) && !(a === 198 && [18, 19].includes(b)) &&
      !(a === 198 && b === 51 && c === 100) && !(a === 203 && b === 0 && c === 113);
  }
  if (family === 6) {
    if (mapped === "::" || mapped === "::1") return false;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(mapped)) return false;
    return true;
  }
  return true;
}

export class CommunityRelay {
  constructor(db, { probe, probes = [], controlOriginFile, cdnControlOrigin, maskKey = secret(), clock = Date.now,
    routingPilot = 0,
    resolveHostname = relayResolver(isPublicIPv4), resolveControlEdges } = {}) {
    this.db = db;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: false });
    this.geoIndex = new RelayGeoIndex(isPublicIPv4, clock);
    this.clock = clock;
    this.customProbe = Boolean(probe);
    this.probe = probe ?? checkReachability;
    this.resolveHostname = resolveHostname;
    this.probes = probes;
    this.controlOriginFile = controlOriginFile;
    this.cdnControlOrigin = cdnControlOrigin;
    if (cdnControlOrigin) {
      const resolver = new Resolver({ timeout: 1200, tries: 2 });
      this.resolveControlEdges = resolveControlEdges ?? (() => resolver.resolve4(cdnControlOrigin.hostname + ".", { ttl: true }));
    }
    this.maskKey = maskKey;
    this.nodes = new Map();
    this.routingHealth = new Map();
    this.pathHistory = new RelayPathHistory(maskKey);
    this.pathProbes = new Map();
    this.routingIpv4 = new WeakMap();
    this.routingPilot = routingPilot;
    this.routingDecisions = { compared: 0, different: 0, applied: 0 };
    this.nextRoutingLog = this.clock() + 300_000;
    this.pendingNodes = new Map();
    this.routes = new Map();
    this.inFlight = new Map();
    this.waiting = new Map();
    this.queuedSessionCount = 0;
    this.accountLimits = new RelayAccountLimits();
    this.quotaFenceUntil = 0;
    this.stopping = false;
    this.pendingTraffic = new Map();
    this.nextTelemetryFlush = this.clock() + telemetryIntervalMs;
    openCommunitySchema(db);
    this.recordDaily = db.prepare(`INSERT INTO community_daily VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET succeeded=succeeded+excluded.succeeded, failed=failed+excluded.failed,
      upstream=upstream+excluded.upstream, downstream=downstream+excluded.downstream`);
    this.attemptFeedback = new RelayAttemptFeedback(db);
    this.sessionStats = new RelaySessionStats(db, maskKey, clock);
    this.lifecycle = new RelayNodeLifecycle(db, clock);
  }

  static async open(db, env) {
    const probes = JSON.parse(env.RELAY_SPEED_PROBES || "[]");
    if (!Array.isArray(probes) || probes.length > 16 || probes.some(item => {
      const url = new URL(item.url);
      return url.protocol !== "https:" || url.username || url.password ||
        !isSafeProbeHost(url.hostname) ||
        url.hostname === new URL(readPublicOrigin(env)).hostname ||
        typeof item.region !== "string" || !item.region || typeof item.isp !== "string" || !item.isp;
    })) throw new Error("Invalid RELAY_SPEED_PROBES configuration");
    const cdnOriginValue = env.RELAY_CDN_CONTROL_ORIGIN?.trim();
    const cdnControlOrigin = cdnOriginValue ? new URL(cdnOriginValue) : undefined;
    if (cdnControlOrigin && (cdnControlOrigin.protocol !== "https:" || cdnControlOrigin.username ||
        cdnControlOrigin.password || cdnControlOrigin.pathname !== "/" || cdnControlOrigin.search ||
        cdnControlOrigin.hash || relayHostname(cdnControlOrigin.hostname) !== cdnControlOrigin.hostname)) {
      throw new Error("Invalid CDN relay ingress configuration");
    }
    const relay = new CommunityRelay(db, { probes, cdnControlOrigin, controlOriginFile: env.RELAY_CONTROL_ORIGIN_FILE?.trim(),
      maskKey: env.APP_SECRET?.length >= 32 ? env.APP_SECRET : secret(),
      routingPilot: Math.max(0, Math.min(100, Number.parseInt(env.RELAY_ROUTING_PILOT_PERCENT, 10) || 0)) });
    if (env.OSMIUM_LEGACY_API_ORIGIN) {
      relay.legacyApiOrigin = new URL(env.OSMIUM_LEGACY_API_ORIGIN);
      if (!cdnControlOrigin || cdnControlOrigin.origin === relay.legacyApiOrigin.origin)
        throw new Error("A separate relay CDN endpoint is required for legacy API compatibility");
    }
    relay.updateRelease = loadRelayUpdate(env.RELAY_UPDATE_FILE?.trim());
    relay.nextGeoRefresh = 0;
    relay.nextNodeLookup = 0;
    relay.nextUpdateOfferAt = 0;
    relay.quotaFenceUntil = relay.clock() + relayLeaseMs;
    relay.timer = setInterval(() => relay.maintain(), 500).unref();
    return relay;
  }

  maintain() {
    const relay = this;
    try {
      relay.tick();
      const now = relay.clock();
      if (now >= relay.nextGeoRefresh) {
        relay.nextGeoRefresh = now + 5000;
        relay.geoIndex.prune();
        if (now >= relay.nextNodeLookup) {
          relay.nextNodeLookup = now + 60_000;
          for (const row of relay.db.prepare("SELECT DISTINCT ip FROM community_nodes WHERE endpoint_verified=1").iterate()) {
            relay.geoIndex.warm(row.ip);
          }
        }
        for (const state of relay.nodes.values()) {
          if (!state.verified) continue;
          relay.geoIndex.warm(state.node.ip);
          state.geo = relay.geo(state.node.ip);
        }
      }
      if (now >= relay.nextRoutingLog) {
        relay.nextRoutingLog = now + 300_000;
        if (relay.routingDecisions.compared) {
          console.info("[community-relay] Path selection", relay.routingDecisions);
          relay.routingDecisions = { compared: 0, different: 0, applied: 0 };
        }
      }
    } catch (error) {
      logFailure({ module: "community-relay", operation: "maintain", stage: "maintenance", error });
    }
  }

  setRoutingIpv4(ws, value) {
    const now = this.clock();
    const ip = typeof value === "string" && value.length <= 15 && isPublicIPv4(value) ? value : null;
    const previous = this.routingIpv4.get(ws);
    this.routingIpv4.set(ws, { ip, expires: now + 25 * 60_000, nextLookup: previous?.nextLookup ?? 0 });
  }

  warmRoutingEndpoint(peer) {
    const observed = peer.info.observedIp;
    this.geoIndex.warm(observed, true);
    const hint = this.routingIpv4.get(peer.ws);
    const now = this.clock();
    if (!hint?.ip || hint.ip === observed || !isPublicIPv4(observed) || hint.expires <= now ||
        now < hint.nextLookup || this.countryOf(observed) === mainlandChina) return;
    hint.nextLookup = now + 60_000;
    this.geoIndex.warm(hint.ip, true);
  }

  routingEndpoint(peer, web = false) {
    const observed = peer.info.observedIp;
    const original = { ip: observed, pathKey: `device:${peer.info.deviceId}:${observed}` };
    const hint = this.routingIpv4.get(peer.ws);
    if (web || peer.info.tokenScope === "web" || !hint?.ip || hint.expires <= this.clock() ||
        !isPublicIPv4(observed)) return original;
    if (hint.ip === observed) return { ...original, reported: hint.ip };
    const country = this.countryOf(observed);
    if (!country) return original;
    if (country === mainlandChina || this.countryOf(hint.ip) !== mainlandChina)
      return { ...original, reported: hint.ip };
    return { ip: hint.ip, reported: hint.ip, pathKey: `hint:${peer.info.deviceId}:${observed}:${hint.ip}` };
  }

  mainlandHints(client, host) {
    const a = this.routingEndpoint(client);
    const b = this.routingEndpoint(host);
    const left = this.geo(a.ip), right = this.geo(b.ip);
    if (!left.country || !right.country) return undefined;
    return mainlandNetworkHints(left, right);
  }

  countryOf(ip) {
    return this.geoIndex.get(ip)?.country;
  }

  geo(ip) {
    return this.geoIndex.get(ip) ?? {};
  }

  audit(owner, kind, node = null) {
    this.db.prepare("INSERT INTO contributor_audit(owner,at,kind,node) VALUES(?,?,?,?)")
      .run(owner, this.clock(), kind, node);
    this.db.prepare(`DELETE FROM contributor_audit WHERE owner=? AND kind=? AND seq <
      COALESCE((SELECT seq FROM contributor_audit WHERE owner=? AND kind=? ORDER BY seq DESC LIMIT 1 OFFSET 999),0)`)
      .run(owner, kind, owner, kind);
  }

  remove(owner, id, kind = "node_removed", cutoff) {
    const result = cutoff === undefined
      ? this.db.prepare("DELETE FROM community_nodes WHERE owner=? AND id=?").run(owner, id)
      : this.db.prepare(`DELETE FROM community_nodes WHERE owner=? AND id=? AND first_online_at IS NOT NULL
          AND paused=0 AND COALESCE(offline_since,last_seen_at)<=?`).run(owner, id, cutoff);
    if (!result.changes) return false;
    this.pendingNodes.get(id)?.terminate();
    this.routingHealth.delete(id);
    this.lifecycle.regionNumbers.delete(id);
    const state = this.nodes.get(id);
    if (state) {
      this.offline(state);
      state.ws.terminate();
      this.nodes.delete(id);
    }
    this.audit(owner, kind, id);
    this.drainQueue();
    return true;
  }

  send(state, message) {
    if (state.ws.readyState !== 1 || state.ws.bufferedAmount > maxControlBufferBytes) return false;
    try {
      state.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  closeControlSocket(ws, code) {
    if (ws.readyState === 3) return;
    const deadline = setTimeout(() => ws.terminate(), 1500).unref();
    ws.once("close", () => clearTimeout(deadline));
    if (ws.readyState === 1) ws.close(code);
  }

  refreshControlRuntime(env) {
    if (!this.customProbe) this.probe = checkReachability;
    const file = env.DOTENV_CONFIG_PATH && env.DOTENV_CONFIG_PATH + ".relay-rollout";
    const rollout = file && existsSync(file) ? loadRelayUpdate(file, true) : null;
    if (!rollout || rollout.release.revision <= (this.updateRelease?.revision ?? 0)) {
      this.controlRollout = null;
      return;
    }
    if (this.controlRollout?.release.sha256 === rollout.release.sha256 &&
        this.controlRollout.release.revision === rollout.release.revision) {
      this.controlRollout.targets = rollout.targets;
      return;
    }
    this.controlRollout = { ...rollout, after: this.clock() + 75000 };
  }

  offerUpdate(state, floor, now) {
    if (state.legacyMedia || (this.legacyApiOrigin && state.controlOrigin === this.legacyApiOrigin.origin)) return;
    if (!Number.isSafeInteger(floor) || floor < 1) return;
    const rollout = this.controlRollout;
    const candidate = rollout && now >= rollout.after && rollout.release.revision > floor &&
      rollout.targets.has(createHash("sha256").update(state.node.id).digest("hex"));
    const release = candidate ? rollout.release : this.updateRelease;
    if (!release || floor >= release.revision ||
        state.updateOffered === release.revision || now < this.nextUpdateOfferAt || !state.bandwidthApplied ||
        state.ws.bufferedAmount + maxRelayUpdateMessageBytes > maxControlBufferBytes) return;
    if (this.send(state, release)) {
      state.updateOffered = release.revision;
      this.nextUpdateOfferAt = now + (candidate ? 75_000 : 15_000);
    }
  }

  record(node, geo, succeeded, failed, day = chinaDate(this.clock())) {
    this.recordDaily.run(node, day, geo.region || geo.city || countryName(geo.country) || "未知", geo.isp || "未知", succeeded, failed, 0, 0);
  }

  recordTraffic(node, now, ingress, egress) {
    if (!(ingress || egress)) return;
    const day = chinaDate(now);
    let nodes = this.pendingTraffic.get(day);
    if (!nodes) {
      nodes = new Map();
      this.pendingTraffic.set(day, nodes);
    }
    const counts = nodes.get(node) ?? { ingress: 0, egress: 0 };
    counts.ingress += ingress;
    counts.egress += egress;
    nodes.set(node, counts);
  }

  flushTelemetry(now, force = false) {
    if (!force && now < this.nextTelemetryFlush) return;
    this.nextTelemetryFlush = now + telemetryIntervalMs;
    this.lifecycle.checkpointOnline(this.nodes.values());
    if (!this.pendingTraffic.size) return;
    sqliteTransaction(this.db, () => {
      for (const [day, nodes] of this.pendingTraffic) {
        for (const [node, { ingress, egress }] of nodes) {
          this.recordDaily.run(node, day, "", "", 0, 0, ingress, egress);
        }
      }
    });
    this.pendingTraffic.clear();
  }

  recordReady(route) {
    sqliteTransaction(this.db, () => {
      this.record(route.node.node.id, route.clientGeo, 1, 0);
      this.sessionStats.record(route.sessionStats, "connected");
    });
  }

  recordAttemptFailure(state, route, stage) {
    const day = chinaDate(this.clock());
    sqliteTransaction(this.db, () => {
      this.attemptFeedback.record(day, state.node.id, stage);
      this.record(state.node.id, route.clientGeo, 0, 1, day);
      if (stage === "interrupted") this.sessionStats.record(route.sessionStats, "interrupted");
    });
  }

  score(state, clientGeo, hostGeo) {
    const endpoints = [clientGeo, hostGeo].filter(geo => geo.country || Number.isFinite(geo.lat));
    if (!endpoints.length) return 0;
    const distances = endpoints.map(geo => distance(geo, state.geo) ?? Infinity);
    return (distances.reduce((sum, value) => sum + value, 0) / distances.length + Math.max(...distances)) / 2;
  }

  networkScore(state, clientGeo, hostGeo) {
    return [clientGeo, hostGeo].reduce((sum, geo) => {
      const regional = state.speed.filter(result => geo.region && comparableRegion(result.region) === comparableRegion(geo.region));
      const carrierMatches = regional.filter(result => geo.isp && carrier(result.isp) === geo.isp);
      const paths = carrierMatches.length ? carrierMatches : regional.length ? regional : state.speed;
      const latency = Math.min(1000, ...paths.map(result => result.latencyMs));
      return sum + latency - (geo.isp && state.geo.isp === geo.isp ? 30 : 0);
    }, 0);
  }

  inRoutingPilot(route) {
    return createHmac("sha256", this.maskKey).update(route.sid).digest().readUInt32BE(0) % 100 < this.routingPilot;
  }

  relayPathLegs(state, route, now) {
    return roles.map(role => this.pathHistory.estimate(state, route[`${role}PathKey`], route[`${role}Geo`], now));
  }

  orderByObservedPaths(candidates, route, now, observations) {
    if (candidates.length < 2 || route.preferredNode) return candidates;
    const scores = candidates.map(state => {
      const legs = observations?.get(state) ?? this.relayPathLegs(state, route, now);
      const estimated = roles.map((role, index) => {
        if (legs[index] && !legs[index].fromNetwork) return legs[index];
        const kilometers = distance(route[`${role}Geo`], state.geo);
        const median = Number.isFinite(kilometers) ? Math.min(1000, 30 + kilometers * .02) : 180;
        return { median, tail: median * 1.6 };
      });
      return { state, sampled: legs.filter(leg => leg && !leg.fromNetwork).length, failed: Number(legs.some(leg => leg?.failed)),
        total: estimated.reduce((sum, leg) => sum + Math.max(1, leg.median), 0),
        tail: Math.max(...estimated.map(leg => leg.tail)), remaining: this.nodeHeadroom(state) };
    });
    if (!scores.some(score => score.sampled > 0) || scores.every(score => score.failed)) return candidates;
    const fastest = Math.min(...scores.filter(score => !score.failed).map(score => score.total));
    const ranked = scores.sort((a, b) => compareRelayPaths(a, b, fastest)).map(entry => entry.state);
    this.routingDecisions.compared++;
    if (ranked[0] !== candidates[0]) this.routingDecisions.different++;
    if (route.clientGeo.provinceVerified && route.hostGeo.provinceVerified &&
        !route.webController && !this.inRoutingPilot(route)) return candidates;
    if (ranked[0] !== candidates[0]) this.routingDecisions.applied++;
    return ranked;
  }

  selectRelay(route, available, budgets, deadline, now) {
    const { clientGeo, hostGeo } = route;
    if (clientGeo.country !== mainlandChina && hostGeo.country !== mainlandChina) {
      return { state: this.orderByObservedPaths(available, route, now).find(node => budgets.has(node)) };
    }
    const mainland = [];
    const overseas = [];
    for (const state of budgets.keys()) {
      if (state.geo.country === mainlandChina) mainland.push(state);
      else overseas.push(state);
    }
    if (!mainland.length || (overseas.length && performance.now() + relayPrepareTimeoutMs >= deadline)) {
      const [state] = this.orderByObservedPaths(overseas, route, now);
      return { state, reason: mainland.length ? "mainland-prepare-deadline" : "mainland-ineligible" };
    }
    const peers = localRoutingPeers(clientGeo, hostGeo);
    if (peers.length) {
      return this.selectLocalRelay(mainland, route, deadline, Number(overseas.length > 0), now, peers);
    }
    if (route.qualityFallback && mainland.length > 1 && !route.preferredNode) {
      const measured = mainland.flatMap(state => {
        const legs = this.relayPathLegs(state, route, now);
        if (!legs.every(hasDeviceSamples) ||
            this.attemptFeedback.penalty(state, route, now) > 0) return [];
        return [{ state, total: legs[0].median + legs[1].median,
          tail: Math.max(legs[0].tail, legs[1].tail), remaining: this.nodeHeadroom(state), failed: 0 }];
      });
      if (measured.length >= 2) {
        const fastest = Math.min(...measured.map(path => path.total));
        const [best] = measured.sort((a, b) => compareRelayPaths(a, b, fastest));
        return { state: best.state, reason: "measured-p2p-fallback" };
      }
    }
    const [state] = this.orderByObservedPaths(mainland, route, now);
    return { state, reason: "no-shared-province" };
  }

  selectLocalRelay(mainland, route, deadline, fallbackSlots, now, peers) {
    const observations = new Map(mainland.map(state => [state, this.relayPathLegs(state, route, now)]));
    const ranked = this.orderByObservedPaths(mainland, route, now, observations);
    const profiles = ranked.map(state => {
      const city = peers.some(geo => geo.cityVerified && sameMainlandCity(geo, state.geo));
      const province = city || peers.some(geo => sameMainlandProvince(geo, state.geo));
      const legs = observations.get(state);
      const measured = legs.every(hasDeviceSamples);
      const failed = legs.some(leg => leg?.failed) ||
        (!measured && this.attemptFeedback.penalty(state, route, now) > 0);
      const total = measured ? legs.reduce((sum, leg) => sum + leg.median, 0) : Infinity;
      const tail = measured ? Math.max(...legs.map(leg => leg.tail)) : Infinity;
      return { state, city, province, failed, measured, total, tail };
    });
    const healthy = profiles.filter(path => !path.failed);
    const candidates = healthy.length ? healthy : profiles;
    const cities = candidates.filter(path => path.city);
    const province = candidates.filter(path => path.province);
    const outside = candidates.filter(path => !path.province);
    const local = province[0] ?? profiles.find(path => path.province);
    if (!province.length) {
      return { state: outside[0].state, local: local?.state,
        reason: local ? "province-path-failures" : "province-ineligible" };
    }
    const remaining = deadline - performance.now();
    if (outside.length && remaining <= relayPrepareTimeoutMs * (fallbackSlots + 1)) {
      return { state: outside[0].state, local: local.state, reason: "province-prepare-deadline" };
    }
    if (cities.length) {
      const otherCity = province.find(path => !path.city);
      const laterSlots = fallbackSlots + Number(outside.length > 0) + 1;
      if (otherCity && remaining <= relayPrepareTimeoutMs * laterSlots) {
        return { state: otherCity.state, local: cities[0].state, reason: "city-prepare-deadline" };
      }
      return { state: cities[0].state, reason: "local-city" };
    }
    const tentative = peers.length === 1 || peers.some(geo => !geo.provinceVerified);
    if (tentative && outside.length && province.every(path => path.measured)) {
      const localTotal = Math.min(...province.map(path => path.total));
      const localTail = Math.min(...province.map(path => path.tail));
      const better = outside.find(path => path.measured &&
        path.total + relayLatencyToleranceMs < localTotal && path.tail <= localTail);
      if (better) return { state: better.state, local: local.state, reason: "faster-measured-path" };
    }
    const failedCity = profiles.find(path => path.city);
    return { state: local.state, local: failedCity?.state,
      reason: failedCity ? "city-path-failures" : peers.length === 1 ? "verified-province" :
        tentative ? "matching-province-votes" : "local-province" };
  }

  regionalSelection(route, selection, available, budgets, saturatedConnections, now) {
    const peers = [route.clientGeo, route.hostGeo];
    const { state, reason } = selection;
    const localCity = node => peers.some(geo => sameMainlandCity(geo, node.geo));
    const localProvince = node => localCity(node) || peers.some(geo => sameMainlandProvince(geo, node.geo));
    const crossProvince = peers.some(geo => geo.country === mainlandChina &&
      !sameMainlandProvince(geo, state.geo) && !sameMainlandCity(geo, state.geo));
    const crossCity = peers.some(geo => geo.country === mainlandChina && geo.city) && !localCity(state);
    if (!crossProvince && !crossCity && peers.every(geo => geo.provinceVerified)) return null;

    const location = geo => ({ country: geo.country || null, provinceVerified: Boolean(geo.provinceVerified),
      votes: geo.votes ?? 0, provinceVotes: geo.provinceVotes ?? 0, cityVotes: geo.cityVotes ?? 0,
      province: (geo.region !== geo.country && geo.region) || geo.regionCode || null, city: geo.city || null });
    const describe = node => {
      const [client, host] = this.relayPathLegs(node, route, now);
      return { node: this.displayNodeId(node.node.id), ...location(node.geo), client, host };
    };
    const availableSet = new Set(available);
    const count = nodes => ({
      known: nodes.length,
      available: nodes.filter(node => this.available(node, now)).length,
      tried: nodes.filter(node => route.tried.get(node.node.id) === node.ws).length,
      budgetRejected: nodes.filter(node => availableSet.has(node) && !budgets.has(node)).length,
      reservationRejected: nodes.filter(node => saturatedConnections.has(node.ws)).length,
      eligible: nodes.filter(node => budgets.has(node)).length
    });
    const nodes = [...this.nodes.values()];
    return { at: new Date(now).toISOString(), channel: route.channel, reason,
      controller: location(route.clientGeo), host: location(route.hostGeo), selected: describe(state),
      cityCandidates: count(nodes.filter(localCity)), provinceCandidates: count(nodes.filter(localProvince)),
      local: selection.local ? describe(selection.local) : null };
  }

  pathProbeCandidates(deviceId, ip, web, pathKey, legacyMedia, allowWss, now) {
    if (!ip) return [];
    const geo = this.geo(ip);
    const preferMainland = geo.country === mainlandChina;
    const nodes = [...this.nodes.values()].filter(state => this.available(state, now) &&
      supportsMedia(state, legacyMedia, allowWss, web) && (!web || state.browserProbe));
    if (!nodes.length) return [];
    const ranked = nodes.map(state => ({ state, estimate: this.pathHistory.estimate(state, pathKey, geo, now),
      city: Number(sameMainlandCity(geo, state.geo)), province: Number(sameMainlandProvince(geo, state.geo)),
      distance: this.score(state, geo, {}) })).sort((a, b) => Number(a.estimate?.failed ?? false) -
        Number(b.estimate?.failed ?? false) || b.city - a.city || b.province - a.province ||
        (preferMainland ? Number(b.state.geo.country === mainlandChina) - Number(a.state.geo.country === mainlandChina) : 0) ||
        Number(!a.estimate) - Number(!b.estimate) ||
        (a.estimate?.median ?? 180) - (b.estimate?.median ?? 180) || a.distance - b.distance);
    const candidates = ranked.slice(0, 2).map(entry => entry.state);
    if (ranked.length > 2) {
      const rest = ranked.slice(2);
      const index = createHmac("sha256", this.maskKey).update(`${deviceId}:${Math.floor(now / 45_000)}`)
        .digest().readUInt32BE(0) % rest.length;
      candidates.push(rest[index].state);
    }
    return candidates;
  }

  diagnosticPage(peer, scope, offset, allowWss) {
    const now = this.clock();
    const legacy = peer.info.legacySignal === true;
    const { ip, pathKey } = this.routingEndpoint(peer);
    const selected = this.pathProbeCandidates(peer.info.deviceId, ip, false, pathKey, legacy, allowWss, now);
    const size = 24;
    const rows = scope === "all" ? this.db.prepare(
      "SELECT id, name, ip, paused FROM community_nodes ORDER BY id LIMIT ? OFFSET ?"
    ).all(size + 1, offset) : selected.map(state => state.node);
    const nodes = rows.slice(0, size).map(row => {
      const state = this.nodes.get(row.id);
      const region = locationName(this.geo(row.ip), true) || "";
      const item = { name: row.name, region, candidate: selected.includes(state) };
      if (row.paused) return { ...item, status: "paused" };
      if (!state || !this.connected(state, now)) return { ...item, status: "offline" };
      if (!this.available(state, now) || !supportsMedia(state, legacy, allowWss, false) ||
          state.node.ip !== row.ip || !isPublicIPv4(row.ip)) return { ...item, status: "unavailable" };
      return { ...item, status: "online", url: relayEndpoint(state.node, "video"), address: row.ip };
    });
    return { nodes, next: rows.length > size ? offset + size : null };
  }

  startPathProbe(deviceId, ip, web = false, pathKey = ip, sourceIp = ip, legacyMedia = false, allowWss = false) {
    const now = this.clock();
    const prior = this.pathProbes.get(deviceId);
    if (!ip || prior?.sourceIp === sourceIp && now - prior.at < 30_000) return null;
    const candidates = this.pathProbeCandidates(deviceId, ip, web, pathKey, legacyMedia, allowWss, now);
    if (!candidates.length) return null;
    const entries = candidates.map(state => ({
      state, endpoint: this.pathHistory.endpoint(state),
      url: relayEndpoint(state.node, "video", state.legacyMedia && web),
      address: state.node.ip
    }));
    const id = randomUUID();
    this.pathProbes.delete(deviceId);
    this.pathProbes.set(deviceId, { id, ip, sourceIp, pathKey, at: now, entries, received: false });
    if (this.pathProbes.size > 4096) this.pathProbes.delete(this.pathProbes.keys().next().value);
    return { type: "relay_path_probe", probeId: id, candidates: entries.map(({ url, address }) => ({ url, address })) };
  }

  reportPathProbe(deviceId, id, results, ip, identity, pathKey = ip) {
    const probe = this.pathProbes.get(deviceId);
    const now = this.clock();
    if (!probe || probe.id !== id || probe.received || now - probe.at >= 10_000 ||
        ip !== probe.ip || pathKey !== probe.pathKey || !Array.isArray(results) || results.length !== probe.entries.length) return;
    probe.received = true;
    const geo = probe.sourceIp === ip ? this.geo(ip) : null;
    for (const [index, entry] of probe.entries.entries()) {
      const state = this.nodes.get(entry.state.node.id);
      if (state === entry.state && this.pathHistory.endpoint(state) === entry.endpoint) {
        this.pathHistory.observe(state, pathKey, geo, identity, results[index], now);
      }
    }
  }

  healthFor(state) {
    const id = state.node.id;
    if (!this.routingHealth.has(id)) this.routingHealth.set(id, new RelayRoutingHealth());
    return this.routingHealth.get(id);
  }

  networkHealth(global, network) {
    if (!network) return null;
    global.networks ??= new Map();
    if (!global.networks.has(network) && global.networks.size < 128) {
      global.networks.set(network, new RelayRoutingHealth());
    }
    return global.networks.get(network) ?? null;
  }

  *routingHealthStates() {
    for (const global of this.routingHealth.values()) {
      yield global;
      if (global.networks) yield* global.networks.values();
    }
  }

  routeHealth(state, route) {
    const global = this.healthFor(state);
    if (global.probeSlots) return global;
    return [route.clientGeo, route.hostGeo].map(geo => global.networks?.get(relayNetwork(geo)))
      .find(health => health?.probeSlots) ?? global;
  }

  acceptsRoute(state, route, now = this.clock()) {
    if (!this.available(state, now) ||
        !supportsMedia(state, route.legacyMedia, route.allowWss, route.webController)) return false;
    const health = this.routeHealth(state, route);
    if (!health.probeSlots) return true;
    if (now < health.holdUntil || !route.measureQuality) return false;
    if (route.channel === "audio") {
      const video = this.routes.get(`${route.sid}:video`);
      return video?.node === state && video.probeHealth === health && video.probeIncident === health.incident;
    }
    const cohort = new Set();
    for (const id of state.sessions) {
      const peer = this.routes.get(id);
      if (peer?.probeHealth === health && peer.probeIncident === health.incident) cohort.add(peer.user);
    }
    return !cohort.has(route.user) && cohort.size + state.reservations.size < health.probeSlots;
  }

  onlineRoutes(state) {
    return [...state.sessions].map(id => this.routes.get(id)).filter(route => route?.status === "active");
  }

  retryClientRoute(route, role) {
    const now = this.clock(), state = route.node, global = this.healthFor(state);
    const online = this.available(state, now);
    const recentRetry = route.retryNode?.id === state.node.id && now - route.retryNode.at < 30_000;
    let retry = false;
    if (online && route.status === "offered" && route.probeHealth?.probeSlots &&
        route.probeHealth.incident === route.probeIncident) route.probeHealth.restrict(now);
    if (online && route.status === "active") {
      const active = this.onlineRoutes(state);
      const network = relayNetwork(role === "host" ? route.hostGeo : route.clientGeo);
      let health = this.routeHealth(state, route);
      let incident = global.disconnect(route, role, active, now, true);
      if (incident) health = global;
      else if (network && !global.probeSlots) {
        const scoped = this.networkHealth(global, network);
        if (scoped) {
          health = scoped;
          incident = scoped.disconnect(route, role,
            active.filter(peer => [peer.clientGeo, peer.hostGeo].some(geo => relayNetwork(geo) === network)), now);
        }
      }
      if (incident) {
        const affected = new Set([...health.failures.values()].filter(event => now - event.at <= 8000).map(event => event.user));
        for (const id of state.sessions) {
          const other = this.routes.get(id);
          if (other && other !== route && affected.has(other.user)) this.moveForQuality(other);
        }
      } else if (route.probeIncident && route.probeHealth === health && route.probeIncident === health.incident) {
        health.restrict(now);
      } else {
        retry = this.routeHealth(state, route).status(now) === "available" && !recentRetry;
      }
    }
    if (retry) route.retryNode = { id: state.node.id, at: now };
    this.fail(route, true, retry);
  }

  moveForQuality(route) {
    const now = this.clock();
    if (!route.node || route.status !== "active" || !route.canStage || route.parent ||
        this.routes.has(`${route.id}:standby`) || now < (route.nextMoveAt ?? 0)) return;
    route.nextMoveAt = now + 30_000;
    const replacement = { ...route, id: `${route.id}:standby`, parent: route, status: "assigning",
      tried: new Map([[route.node.node.id, route.node.ws]]), pendingId: null, node: null, grant: null,
      notifyQueue: null, nextMoveAt: null, preferredNode: null };
    if (!this.candidates(replacement).some(state => this.budget(replacement, state))) return;
    this.accountLimits.hold(replacement.accounts, replacement.sid, 1);
    this.routes.set(replacement.id, replacement);
    void this.assign(replacement);
  }

  routeForGrant(sid, channel, routeId) {
    const id = `${sid}:${channel}`;
    const active = this.routes.get(id);
    if (active?.routeId === routeId) return active;
    const staged = this.routes.get(`${id}:standby`);
    return staged?.routeId === routeId ? staged : null;
  }

  cancelStaged(route) {
    this.inFlight.get(route.pendingId)?.finish(false);
    this.drop(route);
    this.releaseRoute(route);
  }

  activateStaged(route) {
    const parent = route.parent;
    if (!parent || this.routes.get(parent.id) !== parent || parent.status !== "active") {
      this.cancelStaged(route);
      return false;
    }
    this.drop(parent);
    this.releaseRoute(parent);
    this.routes.delete(route.id);
    route.node.sessions.delete(route.id);
    route.id = parent.id;
    route.notifyQueue = parent.notifyQueue;
    route.parent = null;
    route.nextMoveAt = this.clock() + 60_000;
    route.node.sessions.add(route.id);
    this.routes.set(route.id, route);
    if (route.channel === "video") route.notifyQuota?.(route.routeId, this.videoKbps(route.grant));
    return true;
  }

  inspectRoutingHealth(state, now) {
    const global = this.routingHealth.get(state.node.id);
    if (!global || !this.available(state, now)) return;
    const active = this.onlineRoutes(state);
    const examine = (health, cohort) => {
      for (const route of cohort) {
        if (route.probeHealth === health && route.probeIncident === health.incident && now - route.activeAt >= 60_000 &&
            (!route.lossSamples?.length || now - route.lossSamples.at(-1).at >= 8000)) route.probeIncident = null;
      }
      const probes = cohort.filter(route => route.probeHealth === health && route.probeIncident === health.incident);
      return health.evaluate(cohort, probes, now, health === global).routes ?? [];
    };
    const affected = new Set(examine(global, active).map(route => route.sid));
    for (const [network, health] of global.networks ?? []) {
      const cohort = active.filter(route => relayNetwork(route.clientGeo) === network ||
        route.probeHealth === health);
      for (const route of examine(health, cohort)) affected.add(route.sid);
      if (!cohort.length && !health.probeSlots && !health.failures.size && !health.reports.size) global.networks.delete(network);
    }
    for (const id of state.sessions) {
      const route = this.routes.get(id);
      if (route && affected.has(route.sid)) this.moveForQuality(route);
    }
  }

  canWait(route) {
    const now = this.clock();
    return [...this.nodes.values()].some(state => this.available(state, now) &&
      supportsMedia(state, route.legacyMedia, route.allowWss, route.webController) &&
      route.tried.get(state.node.id) !== state.ws);
  }

  bandwidthSettings() {
    this.pruneUnconnectedNodes(this.clock());
    return {
      queueCount: new Set(Array.from(this.waiting.values(), route => route.sid)).size,
      nodes: this.db.prepare(`SELECT id, name, upload_limit_mbps AS uploadLimitMbps,
        download_limit_mbps AS downloadLimitMbps FROM community_nodes ORDER BY name_key`).all()
        .map(node => {
          const state = this.nodes.get(node.id);
          const online = !!state && this.connected(state, this.clock());
          return { ...node, online, applied: online && state.bandwidthApplied,
            controlOrigin: online ? state.controlOrigin : null,
            controlProtocol: online ? (state.upgraded ? "wss" : "https") : null,
            relayRevision: online ? state.metrics.relayRevision ?? null : null,
            controlRtt: online ? controlLatency(state.controlSamples) : null,
            outBps: online ? state.metrics.outBps ?? 0 : 0 };
        })
    };
  }

  setBandwidthLimit(id, uploadLimitMbps, downloadLimitMbps, owner = null) {
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
        !validBandwidth(uploadLimitMbps) || !validBandwidth(downloadLimitMbps)) return 400;
    const node = this.db.prepare("SELECT owner, upload_limit_mbps, download_limit_mbps FROM community_nodes WHERE id=?").get(id);
    if (!node || owner !== null && node.owner !== owner) return 404;
    if (node.upload_limit_mbps === uploadLimitMbps && node.download_limit_mbps === downloadLimitMbps) return 200;
    const limitMbps = Math.min(uploadLimitMbps, downloadLimitMbps);
    this.db.prepare(`UPDATE community_nodes SET bandwidth_limit_mbps=?, upload_limit_mbps=?,
      download_limit_mbps=? WHERE id=?`).run(limitMbps, uploadLimitMbps, downloadLimitMbps, id);
    this.audit(node.owner, "bandwidth_limit_changed", id);
    this.applyBandwidthLimit(id, uploadLimitMbps, downloadLimitMbps);
    return 200;
  }

  applyBandwidthLimit(id, uploadLimitMbps, downloadLimitMbps) {
    const state = this.nodes.get(id);
    if (state) {
      Object.assign(state.node, { bandwidth_limit_mbps: Math.min(uploadLimitMbps, downloadLimitMbps),
        upload_limit_mbps: uploadLimitMbps, download_limit_mbps: downloadLimitMbps });
      if (state.ws.readyState === 1) {
        state.bandwidthApplied = false;
        state.bandwidthSentAt = this.clock();
        if (!this.send(state, { type: "bandwidth_limit", ...this.bandwidthLimits(state.node) })) state.ws.terminate();
      }
    }
    this.drainQueue();
  }

  setPaused(owner, id, paused) {
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) || typeof paused !== "boolean") return 400;
    const node = this.db.prepare("SELECT paused FROM community_nodes WHERE id=? AND owner=?").get(id, owner);
    if (!node) return 404;
    if (Boolean(node.paused) === paused) return 200;
    const state = this.nodes.get(id);
    const now = this.clock();
    const reopenedAt = !paused && !(state && this.connected(state, now)) ? now : null;
    this.db.prepare(`UPDATE community_nodes SET paused=?, offline_notice=0, offline_notice_at=NULL,
      offline_since=CASE WHEN first_online_at IS NOT NULL THEN COALESCE(?,offline_since) ELSE NULL END
      WHERE id=?`).run(Number(paused), reopenedAt, id);
    if (state) {
      state.node.paused = Number(paused);
      if (paused) {
        for (const pending of this.inFlight.values()) if (pending.ws === state.ws) pending.finish(false);
        for (const routeId of state.sessions) {
          const route = this.routes.get(routeId);
          if (route) this.fail(route, false);
        }
      }
    }
    this.audit(owner, paused ? "node_paused" : "node_resumed", id);
    this.drainQueue();
    return 200;
  }

  nodeCapacities(state) {
    const measured = state.speed.reduce((max, probe) => Math.max(max, probe.mbps), 0) * 1_000_000;
    const usable = measured || requestedBandwidth.video;
    const bandwidth = limit => Math.min(limit * 1_000_000 || Infinity, usable);
    return {
      ingress: bandwidth(state.node.download_limit_mbps ?? state.node.bandwidth_limit_mbps),
      egress: bandwidth(state.node.upload_limit_mbps ?? state.node.bandwidth_limit_mbps)
    };
  }

  nodeCapacity(state) {
    const { ingress, egress } = this.nodeCapacities(state);
    return Math.min(ingress, egress);
  }

  nodeHeadroom(state, excludedGrant) {
    const { ingress, egress } = this.nodeCapacities(state);
    let live = 0, held = 0;
    for (const grant of this.accountLimits.grantsForNode(state.node.id)) {
      if (grant === excludedGrant) continue;
      if (grant.retired || grant.ws !== state.ws || state.reservations.has(grant.id)) held += grant.bps;
      else live += grant.bps;
    }
    return Math.max(0, Math.min(ingress - Math.max(live, state.metrics.inBps ?? 0),
      egress - Math.max(live, state.metrics.outBps ?? 0)) - held);
  }

  admission(state, channel, hardBps, excludedGrant) {
    return state.bandwidthApplied && hardBps >= 8_000 && hardBps <= this.nodeHeadroom(state, excludedGrant);
  }

  budget(route, state, releasableBps = 0) {
    if (this.clock() < this.quotaFenceUntil || !this.canReserveRoute(state) || !state.bandwidthApplied) return 0;
    const capacity = this.nodeCapacity(state);
    const authorized = this.accountLimits.budget(route, capacity, releasableBps);
    const base = Math.min(requestedBandwidth[route.channel], authorized);
    const remaining = this.nodeHeadroom(state);
    if (!base || remaining < base) return 0;
    return Math.floor(Math.min(authorized, remaining));
  }

  quotaHeartbeat(state, seq) {
    const grants = [...state.quotaGrants].filter(grant => !grant.retired && grant.ws === state.ws);
    const { ingress, egress } = this.nodeCapacities(state);
    const capacity = Math.min(ingress, egress);
    const committed = grants.reduce((sum, grant) => sum + grant.hardBps, 0);
    const utilization = Math.max((state.metrics.inBps || 0) / ingress, (state.metrics.outBps || 0) / egress);
    state.quotaHeadroomSamples = utilization <= .72 && state.bandwidthApplied
      ? Math.min(3, (state.quotaHeadroomSamples ?? 0) + 1) : 0;
    const hasHeadroom = state.quotaHeadroomSamples >= 2;
    const pressure = state.quotaPressure ?? 1;
    state.quotaPressure = utilization >= .96 ? Math.max(.65, pressure * .94) :
      utilization <= .80 ? Math.min(1, pressure + (hasHeadroom ? .12 : .04)) : pressure;
    const factor = Math.min(1, capacity / Math.max(1, committed)) * state.quotaPressure;
    const held = [...this.accountLimits.grantsForNode(state.node.id)]
      .filter(grant => grant.retired || grant.ws !== state.ws)
      .reduce((sum, grant) => sum + grant.bps, 0);
    let spare = Math.max(0, capacity - held - grants.reduce((sum, grant) => sum + grant.bps, 0));
    const quotas = grants.map(grant => {
      const target = Math.max(8_000, Math.floor(grant.hardBps * factor));
      const growth = hasHeadroom ? 1.32 : utilization <= .80 ? 1.12 : 1;
      const bps = Math.floor(Math.min(grant.hardBps, target, grant.bps * growth, grant.bps + spare));
      spare += grant.bps - bps;
      return { grant, bps };
    });
    if (!this.send(state, { type: "heartbeat_ack", seq, quotas: quotas.map(({ grant, bps }) => [grant.id, bps]) })) return false;
    for (const { grant, bps } of quotas) {
      grant.until = state.last + relayLeaseMs;
      const priorKbps = this.videoKbps(grant);
      grant.bps = bps;
      const currentKbps = this.videoKbps(grant);
      if (grant.route.grant === grant && currentKbps !== priorKbps) grant.route.notifyQuota?.(grant.id, currentKbps);
    }
    return true;
  }

  videoKbps(grant) {
    return grant.route.channel === "video" ? Math.max(1, Math.floor(grant.bps * .88 / 1000)) : 0;
  }

  releaseRoute(route) {
    if (this.routes.delete(route.id)) this.accountLimits.hold(route.accounts, route.sid, -1);
  }

  request({ sid, channel, clientIp, hostIp, user, hostUser, webController = false, measureQuality = false,
    legacyMedia = false, allowWss = false, qualityFallback = false,
    clientPathKey = clientIp, hostPathKey = hostIp,
    deliver, notifyQueue, notifyQuota, notifyDiagnosis, notifyCommit, canStage = false }) {
    const id = `${sid}:${channel}`;
    const existing = this.routes.get(id);
    if (existing) {
      existing.deliver = deliver;
      existing.notifyQuota = notifyQuota;
      existing.notifyDiagnosis = notifyDiagnosis;
      existing.notifyCommit = notifyCommit;
      existing.clientPathKey = clientPathKey;
      existing.hostPathKey = hostPathKey;
      if (clientIp && clientIp !== existing.clientIp) {
        existing.clientIp = clientIp;
        existing.clientGeo = this.geo(clientIp);
      }
      if (hostIp && hostIp !== existing.hostIp) {
        existing.hostIp = hostIp;
        existing.hostGeo = this.geo(hostIp);
      }
      if (notifyQueue) existing.notifyQueue = notifyQueue;
      if (existing.status === "offered") deliver(existing);
      if (existing.status === "queued" && notifyQueue) {
        existing.queueStatus = { position: existing.queueStatus.position, total: this.queuedSessionCount };
        notifyQueue(existing.queueStatus);
      }
      return;
    }
    const accounts = [...new Set([user, hostUser].filter(Boolean))];
    if (!user || !this.accountLimits.canOpen(accounts, sid)) return deliver(null, "account_limit");
    const route = { id, sid, channel, user, accounts, webController, measureQuality, legacyMedia, allowWss, canStage,
      qualityFallback,
      sessionStats: channel === "video" ? this.sessionStats.start(sid) : null,
      clientIp, hostIp, clientPathKey, hostPathKey, clientGeo: this.geo(clientIp), hostGeo: this.geo(hostIp),
      deliver, notifyQueue, notifyQuota, notifyDiagnosis, notifyCommit, tried: new Map() };
    this.accountLimits.hold(accounts, sid, 1);
    this.routes.set(id, route);
    if (notifyQueue && this.waiting.size && this.candidates(route).length) {
      this.enqueue(route);
      this.drainQueue();
    } else {
      this.assign(route);
    }
  }

  enqueue(route) {
    route.status = "queued";
    route.queueDeadline ??= this.clock() + queueLifetimeMs;
    if (this.waiting.size >= queueLimit || route.queueDeadline <= this.clock()) return this.finishUnavailable(route);
    this.waiting.set(route.id, route);
    this.notifyQueue({ immediate: route });
  }

  notifyQueue({ immediate, flushTotals = false } = {}) {
    const positions = new Map();
    for (const { sid } of this.waiting.values()) {
      if (!positions.has(sid)) positions.set(sid, positions.size + 1);
    }
    const total = positions.size;
    this.queuedSessionCount = total;
    for (const route of this.waiting.values()) {
      const position = positions.get(route.sid);
      if (route !== immediate && position === route.queueStatus?.position &&
          (!flushTotals || total === route.queueStatus.total)) continue;
      route.queueStatus = { position, total };
      route.notifyQueue(route.queueStatus);
    }
  }

  drainQueue({ flushTotals = false } = {}) {
    for (const route of this.waiting.values()) {
      const candidates = this.candidates(route);
      if (route.queueDeadline <= this.clock() || !this.canWait(route)) {
        this.finishUnavailable(route);
      } else if (candidates.some(node => this.budget(route, node))) {
        this.waiting.delete(route.id);
        void this.assign(route);
      }
    }
    this.notifyQueue({ flushTotals });
  }

  finishUnavailable(route) {
    if (route.parent) {
      this.cancelStaged(route);
      return;
    }
    this.waiting.delete(route.id);
    this.sessionStats.record(route.sessionStats, "unavailable");
    if (!route.tried.size) this.record("", route.clientGeo, 0, 1);
    this.drop(route);
    this.releaseRoute(route);
    route.deliver(null);
  }

  hasRoute(sid) {
    return this.routes.has(`${sid}:video`) || this.routes.has(`${sid}:audio`);
  }

  pending(sid) {
    return ["video", "audio"].some(channel =>
      ["assigning", "queued", "offered"].includes(this.routes.get(`${sid}:${channel}`)?.status));
  }

  async assign(route) {
    route.status = "assigning";
    const deadline = performance.now() + 9000;
    const saturatedConnections = new Set();
    let deferredNode = null;
    try {
      const waitMs = route.tried.size || route.parent ? 0 : route.qualityFallback ? 260 : 750;
      await Promise.all([this.geoIndex.lookup(route.clientIp, waitMs), this.geoIndex.lookup(route.hostIp, waitMs)]);
      while (this.routes.get(route.id) === route && performance.now() < deadline) {
        route.clientGeo = this.geo(route.clientIp);
        route.hostGeo = this.geo(route.hostIp);
        for (const node of this.nodes.values()) node.geo = this.geo(node.node.ip);
        const available = this.candidates(route).filter(state => !saturatedConnections.has(state.ws));
        const budgets = new Map();
        for (const state of available) {
          const hardBps = this.budget(route, state);
          if (hardBps > 0) budgets.set(state, hardBps);
        }
        if (!budgets.size) {
          if (!deferredNode) break;
          route.tried.delete(deferredNode);
          deferredNode = null;
          continue;
        }

        const now = this.clock();
        const selection = this.selectRelay(route, available, budgets, deadline, now);
        const { state } = selection;
        const regional = this.regionalSelection(route, selection, available, budgets, saturatedConnections, now);
        const hardBps = budgets.get(state);
        const connection = state.ws;
        route.tried.set(state.node.id, connection);
        const quickAttempt = route.qualityFallback && !route.parent && route.tried.size === 1 &&
          state.geo.country === mainlandChina && [...budgets.keys()].some(other =>
            other !== state && other.geo.country === mainlandChina);
        route.qualityFallback = false;
        const localAttempt = selection.reason === "local-province" || selection.reason === "local-city" ||
          selection.reason === "verified-province" || selection.reason === "matching-province-votes";
        const prepareMs = quickAttempt
          ? Math.min(600, Math.max(localAttempt ? 550 : 320, 2 * (controlLatency(state.controlSamples)?.p95Ms ?? 180) + 80))
          : relayPrepareTimeoutMs;
        const { routeId, expires, tokens, relayCredentials } = this.reserveCredentials(state, route);
        state.reservations.add(routeId);
        route.pendingId = routeId;
        const grant = this.accountLimits.reserve(route, state, routeId, hardBps, this.clock());
        let proofs, timedOut = false;
        try {
          proofs = await new Promise(resolve => {
            const finish = success => {
              clearTimeout(timer);
              this.inFlight.delete(routeId);
              resolve(success);
            };
            const timer = setTimeout(() => {
              timedOut = true;
              if (quickAttempt) deferredNode = state.node.id;
              finish(false);
            }, prepareMs);
            this.inFlight.set(routeId, { ws: connection, finish });
            if (this.send(state, { type: "prepare", routeId, key: `${route.sid}:${route.channel}`, sid: route.sid, channel: route.channel,
              expires, hardBps, quotaSeq: state.lastSeq, webController: route.webController, ...relayCredentials })) {
              grant.until = state.last + relayLeaseMs;
            } else finish(false);
          });
        } finally {
          state.reservations.delete(routeId);
          route.pendingId = null;
        }
        const currentConnection = state.ws === connection && this.available(state, this.clock());
        const saturated = proofs && currentConnection &&
          (!this.acceptsRoute(state, route) || !this.canReserveRoute(state) || !this.admission(state, route.channel, grant.bps, grant));
        if (!proofs || saturated || !currentConnection || this.routes.get(route.id) !== route) {
          this.accountLimits.release(grant);
          if (state.ws === connection) this.send(state, { type: "revoke", routeId });
          if (localAttempt && this.routes.get(route.id) === route) {
            console.info("[community-relay] Local candidate skipped", JSON.stringify({
              at: new Date(this.clock()).toISOString(), node: this.displayNodeId(state.node.id),
              channel: route.channel, prepareMs, reason: !currentConnection ? "offline" :
                saturated ? "saturated" : timedOut ? "prepare-timeout" : "prepare-rejected"
            }));
          }
          if (!proofs && deferredNode !== state.node.id && currentConnection && this.routes.get(route.id) === route)
            this.recordAttemptFailure(state, route, "prepare");
          if (saturated) {
            route.tried.delete(state.node.id);
            saturatedConnections.add(connection);
          }
          continue;
        }
        const path = relayEndpoint(state.node, route.channel, state.legacyMedia);
        const health = this.routeHealth(state, route);
        Object.assign(route, { routeId, path, expires, tokens, proofs, node: state, grant,
          probeHealth: health, probeIncident: health.probeSlots && route.channel === "video" ? health.incident : null,
          lossSamples: null, highLossSince: null, activeAt: null, queueDeadline: null,
          authorized: new Set(), authReplies: new Map(), preparedPeers: new Set(), committed: false,
          ready: new Set(), status: "offered" });
        state.sessions.add(route.id);
        if (regional) console.info("[community-relay] Regional selection", JSON.stringify(regional));
        route.deliver(route);
        return;
      }
    } catch (error) {
      logFailure({ module: "community-relay", operation: "allocate-route", stage: "allocation", error });
      if (this.routes.get(route.id) === route) this.finishUnavailable(route);
      return;
    }
    if (this.routes.get(route.id) !== route) return;
    if (route.notifyQueue && this.canWait(route)) {
      this.enqueue(route);
    } else {
      this.finishUnavailable(route);
    }
  }

  drop(route) {
    if (!route.node) return;
    for (const respond of route.authReplies.values()) respond(false);
    route.authReplies.clear();
    route.node.sessions.delete(route.id);
    this.accountLimits.retire(route.grant);
    this.send(route.node, { type: "revoke", routeId: route.routeId });
    route.node = null;
    route.tokens = null;
    route.proofs = null;
    route.grant = null;
  }

  fail(route, countFailure = true, retry = false) {
    if (!["offered", "active"].includes(route.status)) return;
    if (countFailure) this.recordAttemptFailure(route.node, route, route.status === "active" ? "interrupted" : "connect");
    if (route.parent) {
      this.cancelStaged(route);
      return;
    }
    const staged = this.routes.get(`${route.id}:standby`);
    if (staged) this.cancelStaged(staged);
    if (retry) {
      route.preferredNode = route.node.node.id;
      route.tried.delete(route.preferredNode);
    } else {
      route.preferredNode = null;
      route.tried.set(route.node.node.id, route.grant.ws);
    }
    const grant = route.grant;
    const timeToRelease = Math.max(0, Math.min(900, grant.until - this.clock()));
    this.drop(route);
    route.status = "assigning";
    let timer;
    const assign = () => {
      clearTimeout(timer);
      grant.onReleased = null;
      if (this.routes.get(route.id) === route) this.assign(route);
    };
    if (timeToRelease > 0) {
      timer = setTimeout(assign, timeToRelease).unref();
      grant.onReleased = assign;
    } else {
      this.assign(route);
    }
  }

  close(sid) {
    for (const channel of ["video", "audio"]) {
      const id = `${sid}:${channel}`, route = this.routes.get(id);
      const staged = this.routes.get(`${id}:standby`);
      if (staged) this.cancelStaged(staged);
      if (!route) continue;
      this.sessionStats.record(route.sessionStats, "ended");
      this.releaseRoute(route);
      this.waiting.delete(id);
      this.inFlight.get(route.pendingId)?.finish(false);
      this.drop(route);
    }
    this.drainQueue();
  }

  rejectPending() {
    for (const route of this.routes.values()) {
      if (route.status === "active") continue;
      this.inFlight.get(route.pendingId)?.finish(false);
      this.finishUnavailable(route);
    }
  }

  publicNodeLocation(ip) {
    const geo = this.geo(ip);
    return { country: geo.country || null, countryName: countryName(geo.country) || null,
      region: geo.region || null, city: geo.city || null };
  }

  publicNodeTraffic(now = this.clock()) {
    const day = chinaDate(now);
    const monthStart = day.slice(0, 8) + "01";
    const rows = this.db.prepare(`SELECT n.id, n.name, n.ip,
      COALESCE(sum(d.upstream + d.downstream) FILTER (WHERE d.day = ?), 0) AS todayBytes,
      COALESCE(sum(d.upstream + d.downstream), 0) AS monthBytes
      FROM community_nodes n LEFT JOIN community_daily d ON d.node = n.id AND d.day BETWEEN ? AND ?
      GROUP BY n.id ORDER BY n.name_key`).all(day, monthStart, day);
    const nodes = rows.map(({ id, name, ip, todayBytes, monthBytes }) => {
      for (const [date, traffic] of this.pendingTraffic) {
        if (date < monthStart || date > day) continue;
        const pending = traffic.get(id);
        if (!pending) continue;
        const bytes = pending.ingress + pending.egress;
        if (date === day) todayBytes += bytes;
        monthBytes += bytes;
      }
      return { name, location: this.publicNodeLocation(ip), todayBytes, monthBytes };
    });
    return { day, nodes };
  }

  snapshot(owner) {
    const now = this.clock(), day = chinaDate(now);
    this.pruneUnconnectedNodes(now);
    const summarize = (row, state) => {
      const { dailyUsers = 0, monthlyUsers = 0, relayRevision = null } = state?.metrics ?? {};
      const rates = state?.speed?.map(result => result.mbps).sort((a, b) => a - b) ?? [];
      const typicalMbps = rates[Math.floor((rates.length - 1) / 2)] ?? 0;
      const tier = !typicalMbps ? null : typicalMbps >= 200 ? "high" : typicalMbps >= 50 ? "standard" : "entry";
      return { ...observeRelayNode(this, row, state, now), dailyUsers, monthlyUsers, relayRevision, tier };
    };
    const rows = this.db.prepare(`SELECT id,owner,name,ip,hostname,ddns,paused,management_port,user_port,
      upload_limit_mbps,download_limit_mbps,created_at,first_online_at FROM community_nodes`).all();
    const data = rows.map(row => {
      const state = this.nodes.get(row.id);
      return { row, state, geo: this.geo(row.ip), ...summarize(row, state) };
    });
    const totals = data.reduce((acc, node) => {
      acc[node.available ? "available" : "unavailable"]++;
      if (node.connection === "online") acc.online++;
      acc.inBps += node.inBps;
      acc.outBps += node.outBps;
      return acc;
    }, { available: 0, unavailable: 0, online: 0, inBps: 0, outBps: 0 });
    totals.activeUsers = new Set([...this.routes.values()].filter(route => route.status === "active").map(route => route.user)).size;
    const channelTotals = `COALESCE(sum(succeeded) FILTER (WHERE node<>''),0) AS succeeded,
      COALESCE(sum(failed) FILTER (WHERE node<>''),0) AS failed,
      COALESCE(sum(failed) FILTER (WHERE node=''),0) AS unassigned`;
    const dayTotals = this.db.prepare(`SELECT COALESCE(sum(upstream),0) AS ingress,
      COALESCE(sum(downstream),0) AS egress, ${channelTotals} FROM community_daily WHERE day=?`).get(day);
    const pending = this.pendingTraffic.get(day);
    for (const { ingress, egress } of pending?.values() ?? []) {
      dayTotals.ingress += ingress;
      dayTotals.egress += egress;
    }
    const by = field => this.db.prepare(`SELECT ${field} AS name, ${channelTotals}
      FROM community_daily WHERE day=? AND ${field}<>'' GROUP BY ${field} ORDER BY name`).all(day);
    const regions = new Map();
    for (const row of by("region")) {
      const name = placeName(row.name);
      const total = regions.get(name) ?? { name, succeeded: 0, failed: 0, unassigned: 0 };
      for (const key of ["succeeded", "failed", "unassigned"]) total[key] += row[key];
      regions.set(name, total);
    }
    const publicNodes = data.map(({ row, geo, available, health, connection, forwarding, relayRevision, tier, activeUsers, inBps, outBps }) =>
      ({ name: row.name, label: row.name, region: locationName(geo) || "未知",
        isp: geo.isp || "未知", available, health, connection, forwarding, relayRevision, tier, activeUsers, inBps, outBps }));
    let nodes, mapGroups;
    if (owner) {
      const daily = new Map(this.db.prepare(`SELECT d.node, sum(d.succeeded) AS succeeded, sum(d.failed) AS failed,
        sum(d.upstream) AS ingress, sum(d.downstream) AS egress FROM community_daily d
        INNER JOIN community_nodes n ON n.id=d.node WHERE d.day=? AND n.owner=? GROUP BY d.node`)
        .all(day, owner).map(row => [row.node, row]));
      const interruptions = new Map(this.db.prepare(`SELECT f.node,f.count FROM community_attempt_failures f
        INNER JOIN community_nodes n ON n.id=f.node WHERE f.day=? AND f.stage='interrupted' AND n.owner=?`)
        .all(day, owner).map(row => [row.node, row.count]));
      const ownNodes = data.filter(entry => entry.row.owner === owner);
      for (const { row } of ownNodes) {
        const traffic = pending?.get(row.id);
        if (!traffic) continue;
        const today = daily.get(row.id) ?? { succeeded: 0, failed: 0, ingress: 0, egress: 0 };
        today.ingress += traffic.ingress;
        today.egress += traffic.egress;
        daily.set(row.id, today);
      }
      nodes = ownNodes.map(({ row, state, geo, ...metrics }) => ({
        id: row.id, name: row.name, ip: row.ip, managementPort: row.management_port, userPort: row.user_port,
        hostname: row.hostname, ddns: Boolean(row.ddns), paused: Boolean(row.paused),
        uploadLimitMbps: row.upload_limit_mbps, downloadLimitMbps: row.download_limit_mbps,
        cpuPercent: metrics.connection === "online" ? state.metrics.cpuPercent ?? null : null,
        memoryPercent: metrics.connection === "online" ? state.metrics.memoryPercent ?? null : null,
        heartbeatAt: state?.observation.heartbeatAt ?? null,
        onlineSince: metrics.connection === "online" ? state.observation.onlineSince : null,
        createdAt: row.created_at || 0,
        firstOnlineAt: row.first_online_at || null,
        unconnectedExpiresAt: row.created_at > 0 && !row.first_online_at ? row.created_at + UNCONNECTED_NODE_TTL : null,
        location: this.nodeLocation(geo),
        speed: (state?.speed ?? []).map(result => ({ ...result, region: placeName(result.region) })), ...metrics, today: {
          succeeded: 0, failed: 0, ingress: 0, egress: 0, ...daily.get(row.id), interrupted: interruptions.get(row.id) ?? 0
        }
      }));
      mapGroups = networkMapGroups(data, owner);
    }
    const sessions = this.sessionStats.totals(day);
    return { at: now, totals: { ...totals, ...dayTotals, sessions, attemptFailures: this.attemptFeedback.totals(day) },
      regions: [...regions.values()], networks: by("isp"), publicNodes, nodes, mapGroups };
  }

  nodeLocation(geo) {
    return { country: geo.country || "", countryName: countryName(geo.country), region: geo.region || "", city: geo.city || "",
      latitude: Number.isFinite(geo.lat) ? geo.lat : null, longitude: Number.isFinite(geo.lon) ? geo.lon : null,
      accuracyKm: Number.isFinite(geo.accuracyKm) ? geo.accuracyKm : null };
  }

  clientNodeInfo(state) {
    const geo = this.geo(state.node.ip);
    const { country, isp } = geo;
    let { region, city } = geo;
    if (!region && !city) region = countryName(country) || "未知";
    const samePlace = region && city && region.toLowerCase() === city.toLowerCase();
    const base = samePlace ? region : [region, city].filter(Boolean).join(" - ");
    const ordinal = this.lifecycle.regionNumber(state.node.id, base || country || "未知");
    if (ordinal > 1) {
      if (city && !samePlace) city = `${city} ${ordinal}`;
      else {
        region = `${region || country || "未知"} ${ordinal}`;
        if (samePlace) city = region;
      }
    }
    return { label: this.displayNodeId(state.node.id), address: state.node.ip, country, region, city, isp, ordinal };
  }

  shutdown() {
    this.stopping = true;
    this.geoIndex?.close();
    clearInterval(this.timer);
    try {
      this.flushTelemetry(this.clock(), true);
    } catch (error) {
      logFailure({ module: "community-relay", operation: "flush-telemetry", stage: "shutdown", error });
    }
    for (const ws of new Set([...this.pendingNodes.values(), ...Array.from(this.nodes.values(), state => state.ws)])) this.closeControlSocket(ws, 1012);
    return Promise.all([new Promise(resolve => this.wss.close(resolve)), this.lifecycle.noticeJob]);
  }
}

const { helpers, methods } = createRelaySecurity({
  chinaDate,
  createHash,
  createHmac,
  createPublicKey,
  https,
  ipv4,
  isIP,
  randomBytes,
  randomUUID,
  relayHostname,
  roles,
  validBandwidth,
  timingSafeEqual
});
const {
  UNCONNECTED_NODE_TTL,
  checkReachability,
  digest,
  isPublicIPv4,
  secret,
  validRelayPublicKey
} = helpers;
Object.defineProperties(CommunityRelay.prototype, Object.fromEntries(
  Object.entries(methods).map(([name, value]) => [name, { value, configurable: true, writable: true }])
));
export { UNCONNECTED_NODE_TTL, secret, digest, validRelayPublicKey, isPublicIPv4 };
