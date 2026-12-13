import { DatabaseSync } from "node:sqlite";
import { readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { Worker } from "node:worker_threads";
import { setTimeout as sleep } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import * as builtin from "../business.mjs";
import { sqliteTransaction } from "../storage-records.mjs";
import { installed } from "./bundle.mjs";
import { loadBusiness } from "./loader.mjs";

const probationMs = 60_000;
const idOf = version => version?.id ?? "";
const stamp = file => {
  try {
    const stat = statSync(file, { bigint: true });
    return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("-");
  } catch { return ""; }
};

function verifyPackage(bytes, key, kernel, floor, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./preflight.mjs", import.meta.url), {
      execArgv: ["--experimental-vm-modules"], env: {},
      resourceLimits: { maxOldGenerationSizeMb: 192, stackSizeMb: 4 },
      workerData: { bytes, key, kernel, checkTime: floor !== null, floor }
    });
    const timer = setTimeout(fail, 15_000);
    const abort = () => fail();
    let done = false;
    function finish() {
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      void worker.terminate();
    }
    function fail() {
      if (done) return;
      finish();
      reject(new Error("Preflight failed"));
    }
    worker.once("error", fail);
    worker.once("exit", fail);
    worker.once("message", result => {
      if (done) return;
      if (result.error || !result.id) return fail();
      finish();
      resolve(result);
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) fail();
  });
}

function journal(dbPath, baseline) {
  const db = new DatabaseSync(dbPath === ":memory:" ? ":memory:" : join(dirname(dbPath), "osmium-hot.db"));
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY, payload BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS live(id INTEGER PRIMARY KEY CHECK(id=1), base TEXT, active TEXT, previous TEXT, issued INTEGER);
    CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, at INTEGER, kind TEXT, revision TEXT, details TEXT);`);
  const base = baseline.kernel + ":" + baseline.id;
  function audit(kind, revision, details = "") {
    db.prepare("INSERT INTO events(at,kind,revision,details) VALUES(?,?,?,?)").run(Date.now(), kind, revision, details);
    db.exec("DELETE FROM events WHERE seq <= (SELECT MAX(seq)-1000 FROM events)");
    console.info("[HotUpdate]", kind, revision.slice(0, 12));
  }
  function load() { return db.prepare("SELECT * FROM live WHERE id=1").get(); }
  if (load()?.base !== base) sqliteTransaction(db, () => {
    db.exec("DELETE FROM versions");
    db.prepare("INSERT OR REPLACE INTO live VALUES(1,?,?,?,0)").run(base, baseline.id, "");
    audit("baseline", baseline.id);
  });
  function save(active, previous, issued, data, event) {
    sqliteTransaction(db, () => {
      if (data) db.prepare("INSERT OR REPLACE INTO versions VALUES(?,?)").run(active, data);
      db.prepare("UPDATE live SET active=?,previous=?,issued=max(issued,?) WHERE id=1").run(active, previous, issued);
      db.prepare("DELETE FROM versions WHERE id NOT IN (?,?)").run(active, previous);
      audit(event, active);
    });
  }
  return {
    audit, load, save,
    reserve: issued => db.prepare("UPDATE live SET issued=max(issued,?) WHERE id=1").run(issued),
    read: id => db.prepare("SELECT payload FROM versions WHERE id=?").get(id)?.payload,
    events: () => db.prepare("SELECT at,kind,revision,details FROM events ORDER BY seq DESC LIMIT 12").all(),
    close: () => db.close()
  };
}

export async function createRuntime(shared, dbPath, config) {
  const { settings, signaling, relay, link } = shared;
  const baseline = installed();
  baseline.files.clear();
  const log = journal(dbPath, baseline);
  const life = new AbortController();
  const owners = new WeakMap();
  const timers = [];
  let key;
  try { key = readFileSync(settings.OSMIUM_HOT_PUBLIC_KEY_FILE || "osmium-hot.pub", "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  let active, previous, candidate, pending, trial, phase = "idle", lastEvent = "started";
  let configJob, checking = false, consecutive = 0;
  function newCounters() {
    return { requests: 0, failures: 0, socketErrors: 0, closed: 0, registeredClosed: 0, messages: 0 };
  }
  let traffic = newCounters();
  let revision = 0;

  function audit(event, id = idOf(active), details) {
    lastEvent = event;
    try { log.audit(event, id, details); } catch { console.error("[HotUpdate] Audit unavailable"); }
  }

  function generation(api, id) {
    const entry = { id, disabled: false };
    if (active) shared.db.exec("PRAGMA query_only=ON");
    try {
      entry.app = api.createBusiness(shared, session => {
        if (!owners.has(session)) owners.set(session, entry);
      });
    } finally {
      if (active) shared.db.exec("PRAGMA query_only=OFF");
    }
    return entry;
  }

  async function prepare(bytes, fresh, expected) {
    const verified = await verifyPackage(bytes, key, baseline.kernel, fresh ? log.load().issued : null, life.signal);
    if (expected && expected !== verified.id) throw new Error("Unexpected release");
    if (fresh && verified.id === active.id) throw new Error("Already active");
    const files = new Map([...verified.files].map(([name, data]) => [name, Buffer.from(data)]));
    const api = await loadBusiness(files);
    life.signal.throwIfAborted();
    return { issued: verified.issued, entry: generation(api, verified.id) };
  }

  async function restore(id) {
    if (id === baseline.id) return generation(builtin, baseline.id);
    return (await prepare(log.read(id), false, id)).entry;
  }

  function switchTo(next) {
    try {
      next.app.activate();
      active = next;
      next.disabled = false;
      revision++;
      consecutive = 0;
      traffic = newCounters();
    } catch (error) {
      active?.app.activate();
      throw error;
    }
  }

  const stored = log.load();
  const original = generation(builtin, baseline.id);
  switchTo(original);
  if (stored.active !== baseline.id) {
    try {
      switchTo(await restore(stored.active));
      audit("restored");
    } catch {
      if (stored.previous && stored.previous !== baseline.id) {
        try { switchTo(await restore(stored.previous)); } catch {}
      }
      log.save(active.id, "", stored.issued, null, "recovered");
    }
  }
  for (const sessions of [signaling.pendingSessions, signaling.activeSessions]) {
    for (const session of sessions.values()) owners.set(session, active);
  }

  function snapshot() {
    let nodes = 0;
    for (const state of relay.nodes.values()) if (relay.connected(state, relay.clock())) nodes++;
    return { sockets: signaling.ctx.socketCount, devices: signaling.devices.size, nodes,
      sessions: signaling.activeSessions.size, reservations: relay.routes.size,
      storage: link ? Boolean(link.socket?.ready) : null };
  }

  async function probe(version) {
    const request = new Request("https://localhost/assets/logo.png", { method: "HEAD" });
    const result = await version.app.fetch(request, signaling.ctx);
    if (result.status !== 200 || result.headers.get("Content-Type") !== "image/png") throw new Error("Invalid response");
    const status = await version.app.fetch(new Request("https://localhost/api/update?platform=windows"), signaling.ctx);
    if (status.status !== 200 || !(await status.json()).ok) throw new Error("Health check failed");
  }

  function rollback(reason) {
    if (!previous) throw new Error("Missing previous version");
    const failed = active;
    const fallback = previous;
    const target = trial?.previousId ?? "";
    switchTo(fallback);
    failed.disabled = true;
    candidate = trial = previous = undefined;
    phase = "idle";
    lastEvent = reason;
    try { log.save(active.id, target, 0, null, reason); }
    catch { audit("persistence_failed"); }
  }

  async function deploy(bytes) {
    phase = "preflight";
    audit("checking");
    try {
      const { entry, issued } = await prepare(bytes, true);
      candidate = entry;
      phase = "canary";
      audit("canary", entry.id);
      for (let pass = 0; pass < 3; pass++) {
        await probe(entry);
        if (entry.disabled) throw new Error("Canary rejected");
        await sleep(700, undefined, { signal: life.signal });
      }
      if (entry.disabled || settings.RUNTIME_SETTINGS.status().busy || life.signal.aborted) throw new Error("Cannot switch");
      const before = snapshot();
      const old = active;
      const previousId = log.load().previous;
      log.reserve(issued);
      switchTo(entry);
      previous = old;
      candidate = undefined;
      phase = "probation";
      trial = { bytes, issued, previousId, before, started: performance.now() };
      audit("switched");
    } catch {
      candidate = undefined;
      phase = "idle";
      audit("rejected");
    }
  }

  async function check() {
    if (!trial || checking || phase !== "probation") return;
    checking = true;
    const version = active;
    const stage = trial;
    try {
      const { before, started } = stage;
      const elapsed = performance.now() - started;
      const now = snapshot();
      if (traffic.socketErrors >= 3 || traffic.failures >= 3 && traffic.failures * 10 >= traffic.requests ||
          traffic.registeredClosed >= 5 && traffic.registeredClosed * 2 >= before.devices && now.devices * 2 < before.devices ||
          before.nodes > 0 && now.nodes === 0 || before.storage && !now.storage) {
        throw new Error("Unhealthy");
      }
      await Promise.race([probe(version), sleep(1500).then(() => { throw new Error("Timeout"); })]);
      if (trial !== stage) return;
      consecutive = 0;
      if (elapsed >= probationMs) {
        log.save(active.id, previous.id, stage.issued, stage.bytes, "committed");
        lastEvent = "committed";
        phase = "idle";
        trial = undefined;
      }
    } catch {
      if (trial === stage && ++consecutive >= 2) rollback("automatic_rollback");
    } finally { checking = false; }
  }

  async function manualRollback() {
    phase = "rolling_back";
    try {
      if (!previous) previous = await restore(log.load().previous);
      rollback("manual_rollback");
    } catch {
      audit("rollback_failed");
      phase = trial ? "probation" : "idle";
    }
  }

  function action(command, bytes) {
    if (life.signal.aborted || pending || configJob || settings.RUNTIME_SETTINGS.status().busy) return 409;
    if (command === "reload") {
      configJob = reload().finally(() => { configJob = undefined; });
      return 202;
    }
    if (command === "apply" && phase === "idle" && key && bytes) pending = deploy(bytes);
    else if (command === "rollback" && (previous || log.load().previous)) pending = manualRollback();
    else return 409;
    pending = pending.finally(() => { pending = undefined; });
    return 202;
  }

  function http(req, res) {
    const canary = candidate && req.method === "GET" && req.url === "/assets/logo.png" && Math.random() < 0.1;
    const chosen = canary ? candidate : active;
    res.once("finish", () => {
      if (chosen === active) {
        traffic.requests++;
        if (res.statusCode >= 500) traffic.failures++;
      } else if (canary && res.statusCode !== 200) chosen.disabled = true;
    });
    return chosen.app;
  }

  function closed(ws) {
    traffic.closed++;
    const id = ws.deserializeAttachment()?.deviceId;
    if (id && signaling.devices.get(id)?.ws === ws) traffic.registeredClosed++;
  }

  const dispatcher = {
    async webSocketMessage(ws, text) {
      if (typeof text !== "string" || text.length > 131072) return;
      let parsed, owner;
      try { parsed = JSON.parse(text); } catch {}
      if (typeof parsed?.sessionId === "string") {
        const sid = parsed.sessionId.trim();
        const session = signaling.pendingSessions.get(sid) ?? signaling.activeSessions.get(sid);
        if (session) owner = owners.get(session);
      }
      const version = !owner || owner.disabled ? active : owner;
      traffic.messages++;
      try { return await version.app.hub.webSocketMessage(ws, text, parsed); }
      catch (error) {
        if (version === active) traffic.socketErrors++;
        throw error;
      }
    },
    webSocketClose(...args) { closed(args[0]); return active.app.hub.webSocketClose(...args); },
    webSocketError(...args) { closed(args[0]); return active.app.hub.webSocketError(...args); },
    alarm() { return active.app.hub.alarm(); }
  };
  signaling.ctx.attachHub(dispatcher);

  const file = settings.RUNTIME_SETTINGS.filename;
  let observed = stamp(file), changedAt;
  async function reload() {
    try {
      const status = await settings.RUNTIME_SETTINGS.reload();
      if (status !== 200) return;
      const count = config.renew();
      audit(count ? "tls_reloaded" : "reloaded");
    } catch { audit("reload_failed"); }
  }

  function every(ms, task) {
    timers.push(setInterval(() => {
      try { task(); } catch { console.error("[HotUpdate] Maintenance error"); }
    }, ms).unref());
  }
  every(500, () => {
    const current = stamp(file);
    if (current !== observed) {
      observed = current;
      changedAt = performance.now();
    } else if (changedAt && performance.now() - changedAt >= 500 && !configJob && !pending && !settings.RUNTIME_SETTINGS.status().busy) {
      changedAt = undefined;
      configJob = reload().finally(() => { configJob = undefined; });
    }
  });
  every(30_000, () => {
    try { if (config.renew()) audit("tls_reloaded"); } catch { audit("tls_rejected"); }
  });
  every(2000, () => void check().catch(() => audit("health_failed")));
  every(3000, () => active.app.exchange?.maintain());
  every(5000, () => active.app.release?.maintain());
  every(60_000, () => active.app.review?.prune());

  return {
    dispatcher, http, action,
    get current() { return active.app; },
    audit,
    status() {
      return { phase, lastEvent, revision, current: active.id, previous: previous?.id || log.load().previous,
        candidate: idOf(candidate), signatureReady: Boolean(key), kernel: baseline.kernel,
        remaining: trial ? Math.max(0, Math.ceil((probationMs - (performance.now() - trial.started)) / 1000)) : 0,
        config: settings.RUNTIME_SETTINGS.status(), metrics: { ...snapshot(), ...traffic },
        events: log.events() };
    },
    async stop() {
      life.abort();
      for (const timer of timers) clearInterval(timer);
      await Promise.allSettled([pending, configJob]);
      if (trial) audit("uncommitted");
      trial = undefined;
      active.app.contributor.close();
      log.close();
    }
  };
}
