import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { OsmiumSignalingHub, sendCommunityOfflineNotice, sendLayoutShareEmail } from "./core.mjs";
import { CommunityRelay, isPublicIPv4 } from "./community-relay.mjs";
import { RelayGeoIndex } from "./relay-geo.mjs";
import { RelayNodeLifecycle } from "./relay-node-lifecycle.mjs";
import { RelaySessionStats } from "./relay-observation.mjs";
import { RelayAccountLimits } from "./relay-account-limits.mjs";
import { RelayRoutingHealth } from "./relay-routing-health.mjs";
import { createMessageCenter, messageReadBodyLimit, messageReadPath } from "./message-center.mjs";
import { openContributorPortal } from "./contributor.mjs";
import { openLayoutExchange, submissionBodyLimit } from "./layout-exchange/store.mjs";
import { openLayoutReview } from "./layout-exchange/review.mjs";
import { isReleasePath, openReleasePortal } from "./release/portal.mjs";
import { deviceAnnotationsBodyLimit, deviceAnnotationsPath } from "./device-annotations.mjs";
import { TOUCH_LAYOUTS_MAX_BYTES } from "./touch-layouts.mjs";

export const contract = 1;
export { OsmiumSignalingHub as Hub };

const deliveryReportPath = "/api/email/delivery-report";
const deliveryId = token => createHash("sha256").update(token).digest("hex").slice(0, 48);

const inboundPath = "/api/email/inbound-report";
const inboundDigest = value => createHash("sha256").update(value).digest("hex");

export function openInboundMail(db, env) {
  if (!env.DOTENV_CONFIG_PATH || !env.APP_SECRET) return null;
  let publicKey;
  try {
    publicKey = createPublicKey(readFileSync(env.DOTENV_CONFIG_PATH + ".inbound.pub"));
    if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("Unexpected inbound key");
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[Mail] Inbound verification unavailable");
    return null;
  }
  const seal = value => createHmac("sha256", env.APP_SECRET).update("incoming:" + value).digest("hex");
  const read = db.prepare("SELECT v FROM system_kv WHERE k=?");
  const list = db.prepare("SELECT k,v FROM system_kv WHERE k GLOB ?");
  const insert = db.prepare("INSERT OR IGNORE INTO system_kv(k,v) VALUES(?,?)");
  const replace = db.prepare("UPDATE system_kv SET v=? WHERE k=? AND v=?");
  const expire = db.prepare("DELETE FROM system_kv WHERE k GLOB 'mail-in:*' AND json_extract(v,'$.until') <= ?");
  let sweepAt = 0;
  function sweep(now) {
    if (now < sweepAt) return;
    expire.run(now);
    sweepAt = now + 60000;
  }

  function begin(email, digits, challenge, expires, sealed, previous = null) {
    const now = Date.now();
    if (expires <= now) return null;
    sweep(now);
    const sender = inboundDigest("osmium-mailbox-v1:" + email);
    const mailbox = seal(sender);
    const expected = seal(inboundDigest("osmium-digits-v1:" + sender + ":" + digits));
    const name = "mail-in:request:" + mailbox + ":" + challenge;
    const unique = "mail-in:code:" + expected;
    if (previous && (previous.name !== name || !["empty", "length", "format", "multiple", "wrong"].includes(previous.item.state)))
      return null;
    const token = mailbox + "." + randomBytes(32).toString("hex");
    const data = JSON.stringify({ until: expires, started: now, expected, sealed, proof: seal(token), state: "waiting" });
    if (!insert.run(unique, JSON.stringify({ until: Math.max(expires, now + 900000) })).changes) return null;
    const updated = previous ? replace.run(data, name, previous.raw) : insert.run(name, data);
    return updated.changes === 1 ? token : null;
  }

  function readSession(challenge, token) {
    if (!/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(token)) return null;
    const name = "mail-in:request:" + token.slice(0, 64) + ":" + challenge;
    const raw = read.get(name)?.v;
    if (!raw) return null;
    const item = JSON.parse(raw);
    if (item.until <= Date.now() || !timingSafeEqual(Buffer.from(item.proof), Buffer.from(seal(token)))) return null;
    return { name, raw, item };
  }

  function consume({ name, raw, item }) {
    if (item.state !== "verified" || item.until <= Date.now()) return false;
    return replace.run(JSON.stringify({ until: item.until, state: "used", proof: item.proof }), name, raw).changes === 1;
  }

  async function report(request) {
    const reply = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
    if (request.method !== "POST" || request.headers.has("origin") ||
        request.headers.get("content-type") !== "application/octet-stream") return reply(403);
    const signature = request.headers.get("x-osmium-mail-signature") ?? "";
    if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return reply(403);
    const bytes = Buffer.from(await request.arrayBuffer());
    const match = /^osmium-in-v1:(\d{10}):(\d{10}):([a-f0-9]{64}):([a-f0-9]{64}|length|format|empty|multiple):([a-f0-9]{64})$/.exec(bytes.toString("utf8"));
    const now = Date.now();
    if (!match || Math.abs(now - Number(match[1]) * 1000) > 120000 ||
        !verify(null, bytes, publicKey, Buffer.from(signature, "base64url"))) return reply(403);
    sweep(now);
    const [, , date, sender, finding, receipt] = match;
    const signedAt = Number(date) * 1000;
    if (signedAt < now - 600000 || signedAt > now + 120000) return reply(204);
    const requests = list.all("mail-in:request:" + seal(sender) + ":*")
      .map(row => ({ ...row, item: JSON.parse(row.v) }))
      .filter(({ item }) => item.state === "waiting" && item.until > now && item.started <= signedAt + 120000);
    if (!requests.length) return reply(204);
    const expected = seal(finding);
    const accepted = requests.find(r => r.item.expected === expected);
    const target = accepted ?? requests.sort((a, b) => b.item.started - a.item.started)[0];
    if (!insert.run("mail-in:seen:" + receipt, JSON.stringify({ until: now + 900000 })).changes) return reply(204);
    const state = accepted ? "verified" : finding.length === 64 ? "wrong" : finding;
    replace.run(JSON.stringify({ ...target.item, state }), target.k, target.v);
    return reply(204);
  }

  return { begin, readSession, consume, report };
}

function mailReceipts(db, env) {
  if (!env.DOTENV_CONFIG_PATH) return null;
  let key;
  try {
    key = createPublicKey(readFileSync(env.DOTENV_CONFIG_PATH + ".mail.pub"));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Invalid mail verification key");
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[Mail] Delivery verification key unavailable");
    return null;
  }
  const find = db.prepare("SELECT v FROM system_kv WHERE k = ?");
  const insert = db.prepare("INSERT INTO system_kv(k,v) VALUES(?,?)");
  const update = db.prepare("UPDATE system_kv SET v = ? WHERE k = ? AND v = ?");
  const expire = db.prepare("DELETE FROM system_kv WHERE k GLOB 'mail-receipt:*' AND json_extract(v,'$.expires') <= ?");
  let nextSweep = 0;

  function issue(ttl = 600, privateFlow = false, mailbox = null) {
    const now = Date.now();
    const seconds = Math.max(1, Math.min(600, Math.trunc(ttl)));
    if (now >= nextSweep) {
      expire.run(now);
      nextSweep = now + 60000;
    }
    const token = randomBytes(32).toString("hex");
    const id = deliveryId(token);
    const recipient = mailbox && db.prepare("SELECT id FROM users WHERE email_hmac=? AND has_email=1 AND locked=0")
      .get(mailbox)?.id;
    insert.run("mail-receipt:" + id, JSON.stringify({
      expires: now + seconds * 1000, hideUntil: privateFlow ? now + 30000 : 0, state: "pending",
      notice: recipient ? { recipient, mailbox } : undefined
    }));
    return { id, client: { token, expires_in: seconds } };
  }

  function finish(id, state) {
    const name = "mail-receipt:" + id;
    const stored = find.get(name)?.v;
    if (!stored) return;
    const item = JSON.parse(stored);
    if (item.expires <= Date.now() || item.state !== "pending") return;
    if (item.notice && state === "rejected") {
      const { recipient, mailbox } = item.notice;
      if (env.LAYOUT_EXCHANGE?.recordMailRejection(recipient, mailbox, Date.now())) {
        env.SIGNALING_HUB.get("global").broadcastMessageCenterChanged(recipient);
      }
    }
    update.run(JSON.stringify({ ...item, state, notice: undefined }), name, stored);
  }

  function status(token) {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return "expired";
    const stored = find.get("mail-receipt:" + deliveryId(token))?.v;
    if (!stored) return "expired";
    const item = JSON.parse(stored);
    const now = Date.now();
    if (item.expires <= now) return "expired";
    if (item.state === "closed" && now < item.hideUntil) return "pending";
    return item.state;
  }

  async function report(request) {
    const reply = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
    if (request.method !== "POST" || request.headers.has("origin") ||
        request.headers.get("content-type") !== "application/octet-stream") return reply(403);
    const signature = request.headers.get("x-osmium-mail-signature") || "";
    if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return reply(403);
    const bytes = Buffer.from(await request.arrayBuffer());
    const match = /^osmium-mail-v1:([0-9]{10}):([a-f0-9]{48}):(sent|rejected)$/.exec(bytes.toString("utf8"));
    if (!match || Math.abs(Date.now() - Number(match[1]) * 1000) > 120000 ||
        !verify(null, bytes, key, Buffer.from(signature, "base64url"))) return reply(403);
    finish(match[2], match[3] === "sent" ? "closed" : "rejected");
    return reply(204);
  }

  return { issue, status, report, finish };
}

function viewOf(state, env) {
  const methods = OsmiumSignalingHub.prototype;
  return new Proxy(state, {
    get(target, key, receiver) {
      if (key === "env") return env;
      if (Object.hasOwn(target, key)) return target[key];
      return Reflect.get(methods, key, receiver);
    }
  });
}

export function createBusiness(shared, pin) {
  const { db, settings, signaling, relay, portals, access } = shared;
  const env = Object.create(settings);
  env.MAIL_RECEIPTS = mailReceipts(db, env);
  env.INBOUND_MAIL = openInboundMail(db, env);
  const hub = viewOf(signaling, env);
  env.PIN_SESSION = pin;
  env.SIGNALING_HUB = { idFromName: name => String(name || "global"), get: () => hub };
  env.BROADCAST_MESSAGE_CENTER = () => hub.broadcastMessageCenterChanged();
  env.MESSAGE_CENTER = createMessageCenter(db);
  const secret = env.APP_SECRET?.trim() ?? "";
  const exchange = secret.length >= 32 ? openLayoutExchange(db, env.ACCOUNT_STORAGE, secret,
    (uid, address) => sendLayoutShareEmail(env, uid, address), portals.layouts, env.IMAGE_REVIEWS) : null;
  env.LAYOUT_EXCHANGE = exchange;
  let mounted = false;
  let updates;
  Object.defineProperty(env, "RELEASE_UPDATES", {
    get: () => mounted ? settings.RELEASE_UPDATES : updates,
    set: value => {
      if (mounted) settings.RELEASE_UPDATES = value;
      else updates = value;
    }
  });
  const release = env.OSMIUM_RELEASE_ENABLED === "true"
    ? openReleasePortal(db, env, { ...access.release, runtime: portals.release }) : null;
  const review = env.OSMIUM_LAYOUT_REVIEW_ORIGIN
    ? openLayoutReview(db, env, exchange, { ...access.review, runtime: portals.review }) : null;
  const contributor = openContributorPortal(relay, env, access.peerIp, { runtime: portals.contributor });

  function activate() {
    hub.configureRouting(env);
    mounted = true;
    release?.refresh();
    Object.setPrototypeOf(relay, CommunityRelay.prototype);
    relay.refreshControlRuntime(env);
    Object.setPrototypeOf(relay.accountLimits, RelayAccountLimits.prototype);
    Object.setPrototypeOf(relay.lifecycle, RelayNodeLifecycle.prototype);
    if (relay.sessionStats) Object.setPrototypeOf(relay.sessionStats, RelaySessionStats.prototype);
    else relay.sessionStats = new RelaySessionStats(db, relay.maskKey, relay.clock);
    for (const state of relay.routingHealthStates()) Object.setPrototypeOf(state, RelayRoutingHealth.prototype);
    if (relay.geoIndex) {
      Object.setPrototypeOf(relay.geoIndex, RelayGeoIndex.prototype);
      relay.geoIndex.isPublic = isPublicIPv4;
      relay.geoIndex.configure(JSON.parse(env.RELAY_GEO_WEIGHTS_JSON || "{}"));
    }
    relay.sendOfflineNotice = (address, name, since) => sendCommunityOfflineNotice(env, address, name, since);
  }

  function bodyLimit(path) {
    if (path === inboundPath) return 256;
    if (path === deliveryReportPath) return 128;
    if (path === "/api/auth/email/delivery") return 256;
    if (path === "/api/internal/feedback/log") return 4_001_024;
    if (path === "/api/internal/feedback/image") return 6_668_000;
    if (path === messageReadPath) return messageReadBodyLimit;
    if (path === "/api/account/layout-exchange/submit") return submissionBodyLimit;
    if (path === deviceAnnotationsPath) return deviceAnnotationsBodyLimit;
    if (path === "/api/account/touch-layouts") return TOUCH_LAYOUTS_MAX_BYTES;
    if (path === "/api/account/profile") return 98304;
    if (path === "/api/account/quick-launch/apps") return 163840;
    if (path === "/api/account/shell-credentials") return 22500;
    if (path === "/api/account/layout-exchange/import" || path === "/api/account/layout-exchange/delete" ||
        path === "/api/account/layout-exchange/engagement" || path === "/api/account/devices/update" ||
        path === "/api/account/devices/update/check") return 512;
    return 16384;
  }

  return {
    hub, release, review, contributor, exchange, activate, bodyLimit, isReleasePath,
    fetch(request, context) {
      const path = new URL(request.url).pathname;
      if (path === inboundPath) return env.INBOUND_MAIL?.report(request) ?? new Response(null, { status: 404 });
      if (path === deliveryReportPath && env.MAIL_RECEIPTS) return env.MAIL_RECEIPTS.report(request);
      return worker.fetch(request, env, context);
    },
    refresh: () => { hub.configureRouting(env); release?.refresh(); }
  };
}
