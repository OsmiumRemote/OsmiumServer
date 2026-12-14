import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { sqliteTransaction } from "./storage-records.mjs";
import { reviewSupervisor } from "./review-supervisor.mjs";

const capacity = 512;
const leaseMs = 135_000;
const deadlineMs = 30 * 60_000;
const retries = [5, 15, 45, 120, 300, 600];
const kinds = new Map([["avatar", 92000], ["layout_icon", 131094]]);
const validImage = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

function evaluate(socketPath, kind, image, prohibited, signal) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath, signal });
    let buffer = "", checked = false, blocked = false, done = false;
    const timer = setTimeout(fail, 120_000);
    function finish(data) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (data) resolve(data);
      else reject(new Error("Image evaluation unavailable"));
    }
    function fail() { finish(null); }
    socket.setEncoding("utf8");
    socket.once("error", fail);
    socket.once("close", fail);
    socket.once("connect", () => socket.write(JSON.stringify({ kind, image }) + "\n"));
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 100_000) return fail();
      let offset;
      while (!done && (offset = buffer.indexOf("\n")) !== -1) {
        try {
          const response = JSON.parse(buffer.slice(0, offset));
          buffer = buffer.slice(offset + 1);
          const { stage, outcome } = response;
          if (!checked && stage === "text" && typeof response.text === "string" && response.text.length <= 4096) {
            blocked = prohibited(response.text);
            if (typeof blocked !== "boolean") return fail();
            checked = true;
            socket.write(JSON.stringify({ allow: !blocked }) + "\n");
          } else if (outcome === "rejected" && ["format", "exposure", "text", "guard"].includes(stage)) {
            finish({ state: "rejected" });
          } else if (checked && !blocked && stage === "guard" && outcome === "approved" &&
              typeof response.image === "string" && response.image.length <= 88000 && validImage.test(response.image)) {
            finish({ state: "approved", image: response.image });
          } else return fail();
        } catch { return fail(); }
      }
    });
  });
}

export function openImageReviews(db, secret, getApp, sockets) {
  const key = hkdfSync("sha256", secret, "Osmium image review", "queue-v1", 32);
  const endpoints = [...new Set(sockets)];
  if (endpoints.length < 1 || endpoints.length > 3) throw new Error("Invalid review capacity");
  const workers = new Map();
  for (const path of endpoints) {
    const slot = /^(.*\/osmium-review-([1-3]))\/review\.sock$/.exec(path);
    if (slot) workers.set(path, reviewSupervisor(slot[1] + ".control", Number(slot[2])));
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS image_reviews (
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, subject TEXT NOT NULL,
      id TEXT NOT NULL UNIQUE, submitted INTEGER NOT NULL, finished INTEGER,
      state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','unavailable')),
      content BLOB, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner,kind,subject)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS image_reviews_due ON image_reviews(due,submitted) WHERE state='pending';
  `);
  const statusQuery = db.prepare("SELECT id,state,submitted,finished FROM image_reviews WHERE owner=? AND kind=? AND subject=?");
  const waiting = db.prepare("SELECT count(*) n FROM image_reviews WHERE state='pending'");
  const cancel = db.prepare("DELETE FROM image_reviews WHERE owner=? AND kind=? AND subject=?");
  const add = db.prepare(`INSERT INTO image_reviews(owner,kind,subject,id,submitted,state,content,due)
    VALUES(?,?,?,?,?,'pending',?,?) ON CONFLICT(owner,kind,subject) DO UPDATE SET id=excluded.id,submitted=excluded.submitted,
    state='pending',finished=NULL,content=excluded.content,due=excluded.due,attempts=0`);
  const claim = db.prepare(`UPDATE image_reviews SET due=?,attempts=attempts+1 WHERE id=(
      SELECT id FROM image_reviews WHERE state='pending' AND due<=? ORDER BY due,submitted LIMIT 1)
    RETURNING id,owner,kind,subject,submitted,content,attempts`);
  const again = db.prepare("UPDATE image_reviews SET due=? WHERE id=? AND state='pending' AND attempts=?");
  const expired = db.prepare(`SELECT id,owner,kind,subject,attempts FROM image_reviews
    WHERE state='pending' AND due<=? AND submitted<=? LIMIT 16`);
  const complete = db.prepare(`UPDATE image_reviews SET state=?,finished=?,content=NULL
    WHERE id=? AND owner=? AND kind=? AND state='pending' AND attempts=?`);
  const applyAvatar = db.prepare("UPDATE users SET avatar_enc=?,updated_at=? WHERE id=? AND locked=0");
  const active = new Map();
  const life = new AbortController();
  let interval, cursor = 0;
  const cooldowns = new Map();
  let nextExpiry = 0;

  function status(owner, kind = "avatar", subject = "") {
    const row = statusQuery.get(owner, kind, subject);
    return row ? { ...row, server_time: Date.now() } : null;
  }

  function remove(owner, kind, subject = "") {
    cancel.run(owner, kind, subject);
  }

  function enqueue(owner, kind, image, now, subject = "", context = null) {
    if (!kinds.has(kind) || typeof image !== "string" || image.length > kinds.get(kind) ||
        (kind === "avatar") !== (subject === "")) throw new Error("Invalid image job");
    if (waiting.get().n >= capacity && status(owner, kind, subject)?.state !== "pending") return false;
    const id = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([owner, kind, subject, id])));
    const body = Buffer.concat([cipher.update(JSON.stringify({ image, context }), "utf8"), cipher.final()]);
    add.run(owner, kind, subject, id, now, Buffer.concat([iv, cipher.getAuthTag(), body]), now);
    return true;
  }

  function saveProfile(owner, username, usernameAt, image, avatarChanged, now) {
    return sqliteTransaction(db, () => {
      if (avatarChanged) {
        if (image && !enqueue(owner, "avatar", image, now)) return false;
        if (!image) remove(owner, "avatar");
        db.prepare(`UPDATE users SET avatar_enc=CASE WHEN ? THEN avatar_enc ELSE NULL END,
          avatar_changed_at=? WHERE id=?`).run(image ? 1 : 0, now, owner);
      }
      db.prepare("UPDATE users SET username_enc=?, username_changed_at=?, updated_at=? WHERE id=?")
        .run(username, usernameAt, now, owner);
      return true;
    });
  }

  function commit(job, state, output) {
    return sqliteTransaction(db, () => {
      const now = Date.now();
      if (!complete.run(state, now, job.id, job.owner, job.kind, job.attempts).changes) return false;
      if (job.kind === "avatar" && state === "approved") {
        if (!output || !applyAvatar.run(output, now, job.owner).changes)
          throw new Error("Account no longer available");
      }
      if (job.kind === "layout_icon") getApp().exchange.completeIcon(job, state, output);
      if (state === "rejected") {
        db.prepare(`INSERT INTO account_notices(recipient,kind,ref,created,expires)
          VALUES(?,?,?,?,?)`).run(job.owner, job.kind + "_rejected", job.id, now, now + 30 * 86400_000);
      }
      return true;
    });
  }

  async function run(path, job) {
    try {
      const bytes = Buffer.from(job.content);
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(JSON.stringify([job.owner, job.kind, job.subject, job.id])));
      cipher.setAuthTag(bytes.subarray(12, 28));
      const { image, context } = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"));
      job.context = context;
      if (Date.now() - job.submitted > deadlineMs) throw new Error("Review expired");
      const finish = workers.get(path)?.begin();
      let result;
      try {
        result = await evaluate(path, job.kind, image, text => getApp().exchange.rejectedText(text), life.signal);
      } finally {
        finish?.(Boolean(result));
      }
      cooldowns.delete(path);
      if (!life.signal.aborted) await getApp().hub._finishImageReview(job, result, commit);
      else again.run(Date.now(), job.id, job.attempts);
    } catch {
      const now = Date.now();
      cooldowns.set(path, now + 5_000);
      const delay = retries[job.attempts - 1];
      if (life.signal.aborted) again.run(now, job.id, job.attempts);
      else if (delay && now + delay * 1000 < job.submitted + deadlineMs) {
        again.run(now + delay * 1000, job.id, job.attempts);
      } else if (commit(job, "unavailable") && job.kind === "avatar") getApp().hub._notifyImageReview(job.owner);
    }
  }

  function pump() {
    if (life.signal.aborted) return;
    const time = Date.now();
    if (time >= nextExpiry) {
      nextExpiry = time + 5_000;
      for (const job of expired.all(time, time - deadlineMs)) {
        if (commit(job, "unavailable") && job.kind === "avatar") getApp().hub._notifyImageReview(job.owner);
      }
    }
    const start = cursor;
    for (let i = 0; i < endpoints.length; i++) {
      const index = (start + i) % endpoints.length;
      const path = endpoints[index];
      const now = Date.now();
      if (active.has(path) || cooldowns.get(path) > now || workers.get(path)?.ready === false) continue;
      const job = claim.get(now + leaseMs, now);
      if (!job) break;
      cursor = (index + 1) % endpoints.length;
      const task = run(path, job).catch(() => console.error("[ImageReview] Queue write failed"))
        .finally(() => active.delete(path));
      active.set(path, task);
    }
  }

  return {
    status, saveProfile, enqueue, remove,
    start() {
      if (interval || life.signal.aborted) return;
      db.prepare("UPDATE image_reviews SET due=? WHERE state='pending' AND due>? AND attempts>0").run(Date.now(), Date.now());
      for (const worker of workers.values()) worker.start();
      interval = setInterval(() => {
        try { pump(); } catch { console.error("[ImageReview] Queue unavailable"); }
      }, 500).unref();
    },
    async close() {
      clearInterval(interval);
      life.abort();
      for (const worker of workers.values()) worker.close();
      await Promise.allSettled(active.values());
    }
  };
}
