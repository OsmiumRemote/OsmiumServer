import { randomBytes } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { NodeDurableObjectCtx } from "../cf-compat.mjs";
import { HybridStateStore } from "../hybrid-state-store.mjs";
import { SqliteD1Adapter } from "../db-sqlite.mjs";
import { initSqliteSchema } from "../sqlite-schema.mjs";
import { CommunityRelay } from "../community-relay.mjs";
import { loadBusiness } from "./loader.mjs";
import { unpack } from "./bundle.mjs";

async function probe(api) {
  if (api.contract !== 1) throw new Error("Incompatible business contract");
  const db = new DatabaseSync(":memory:");
  initSqliteSchema(db);
  const sql = new HybridStateStore(db, null);
  await sql.hydrate();
  const ctx = new NodeDurableObjectCtx(sql);
  const settings = { DB: new SqliteD1Adapter(db, ":memory:", "node:sqlite"), APP_SECRET: randomBytes(32).toString("hex"),
    PUBLIC_ORIGIN: "https://probe.invalid", OSMIUM_RELEASE_ENABLED: "true",
    OSMIUM_LAYOUT_REVIEW_ORIGIN: "https://review.invalid" };
  const relay = settings.COMMUNITY_RELAY = await CommunityRelay.open(db, settings);
  const signaling = new api.Hub(ctx, settings);
  ctx.attachHub(signaling);
  await ctx.ready();
  const shared = { db, settings, signaling, relay,
    portals: { contributor: {}, layouts: {}, release: { managed: true }, review: {} },
    access: { peerIp: () => "127.0.0.1",
      release: { origin: settings.PUBLIC_ORIGIN, masterKey: randomBytes(32), secure: () => true, peerIp: () => "127.0.0.1" },
      review: { masterKey: randomBytes(32) } } };
  const app = api.createBusiness(shared, () => {});
  app.activate();
  const response = await app.fetch(new Request(settings.PUBLIC_ORIGIN + "/health"), ctx);
  if (response.status !== 200 || !(await response.json()).ok) throw new Error("Health check failed");
  const logo = await app.fetch(new Request(settings.PUBLIC_ORIGIN + "/assets/logo.png"), ctx);
  if (logo.status !== 200 || (await logo.arrayBuffer()).byteLength < 16) throw new Error("Asset check failed");
  const reply = await app.fetch(new Request(settings.PUBLIC_ORIGIN + "/ws", { headers: { Upgrade: "websocket" } }), ctx);
  if (reply.status !== 101) throw new Error("WebSocket upgrade failed");
  const socket = reply.webSocket;
  const messages = [];
  socket.send = value => messages.push(JSON.parse(value));
  await app.hub.webSocketMessage(socket, JSON.stringify({ type: "ping", clientTs: 413 }));
  if (messages.at(-1)?.type !== "pong") throw new Error("WebSocket heartbeat failed");
  relay.maintain();
  if (!Array.isArray(relay.bandwidthSettings().nodes)) throw new Error("Invalid relay state");
  ctx.shutdown();
  app.contributor.close();
  await app.release.close();
  await app.exchange.close();
  await relay.shutdown();
  await sql.flush();
  db.close();
}

try {
  const bundle = unpack(Buffer.from(workerData.bytes), workerData.key, { kernel: workerData.kernel });
  if (workerData.checkTime && (bundle.issued <= workerData.floor || bundle.issued > Date.now() + 300_000 ||
      bundle.issued < Date.now() - 7 * 86400_000)) throw new Error("Stale release");
  const api = await loadBusiness(bundle.files);
  await probe(api);
  parentPort.postMessage({ id: bundle.id, issued: bundle.issued, files: bundle.files });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
