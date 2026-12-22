import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";

const maxReplayBytes = 2 * 1024 * 1024;
const uint = raw => /^(?:0|[1-9]\d{0,14})$/.test(raw) ? Number(raw) : -1;
const reply = (res, status) => res.writeHead(status).end();

class EventChannel extends EventEmitter {
  constructor(pool, owner, control) {
    super();
    this.pool = pool;
    this.owner = owner;
    this.control = control;
    this.token = randomBytes(32).toString("hex");
    this.readyState = 1;
    this.sequence = 0;
    this.received = 0;
    this.acked = 0;
    this.history = [];
    this.bytes = 0;
    this.updated = performance.now();
    this.lastAck = this.updated;
    this.detached = 0;
    this.response = null;
    this.poll = false;
    this.busy = false;
    pool.set(this.token, this);
  }

  get bufferedAmount() {
    return this.response?.writableLength ?? 0;
  }

  acknowledge(id) {
    if (id < 0 || id > this.sequence) return false;
    if (id > this.acked) {
      this.lastAck = performance.now();
      this.acked = id;
      while (this.history.length && this.history[0].id <= id) this.bytes -= this.history.shift().data.length;
    }
    return true;
  }

  attach(res, poll, initial) {
    const old = this.response;
    this.response = res;
    this.detached = 0;
    this.poll = poll;
    this.opened = performance.now();
    old?.end();
    res.on("error", () => res.destroy());
    res.on("close", () => {
      if (this.response !== res) return;
      this.response = null;
      if (this.control) return this.terminate();
      this.detached = performance.now();
    });
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Osmium-Channel": this.token,
      "X-Accel-Buffering": "no",
      "Cache-Control": "no-store, no-transform"
    });
    if (initial || !poll) res.write(": open\n\n");
    for (const item of this.history) res.write(item.data);
    if (poll && (initial || this.history.length)) res.end();
  }

  send(data, options, callback) {
    if (this.readyState !== 1) return callback?.(new Error("Channel closed"));
    const value = Buffer.from("id: " + (++this.sequence) + "\ndata: " + data + "\n\n");
    if (this.bytes + value.length > maxReplayBytes || this.history.length >= 1024 ||
        this.bufferedAmount > maxReplayBytes) return this.close(1013);
    if (!this.history.length) this.lastAck = performance.now();
    this.history.push({ id: this.sequence, data: value });
    this.bytes += value.length;
    const res = this.response;
    if (res && !res.writableEnded && !res.destroyed) {
      res.write(value);
      if (this.poll) res.end();
    }
    callback?.();
  }

  tick(now) {
    if ((this.detached && now - this.detached > 8000) || now - this.updated > 55000 ||
        (this.history.length && now - this.lastAck > 55000)) return this.terminate();
    const res = this.response;
    if (!res || res.writableEnded || res.destroyed || now - this.opened < 12000) return;
    this.opened = now;
    if (this.poll) res.end(": idle\n\n");
    else if (!res.writableNeedDrain) res.write(": idle\n\n");
  }

  terminate() { this.close(1006); }

  close(code = 1000) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.pool.delete(this.token);
    const res = this.response;
    this.response = null;
    if (res && !res.destroyed && !res.writableEnded) res.end("event: close\ndata: " + code + "\n\n");
    this.history.length = 0;
    this.emit("close", code, "");
  }
}

export function createEventChannels({ origins, open, readBody }) {
  const pool = new Map();
  const timer = setInterval(() => {
    const now = performance.now();
    for (const channel of pool.values()) channel.tick(now);
  }, 1000).unref();

  async function handle(req, res, ip, control) {
    const origin = req.headers.origin ?? "";
    if (origin) {
      if (control || !origins.has(origin)) return reply(res, 403);
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Timing-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Expose-Headers", "X-Osmium-Channel");
    }
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Client-Version,X-Osmium-Channel,X-Osmium-Seq,X-Osmium-Ack,X-Osmium-Poll");
      res.setHeader("Access-Control-Max-Age", "600");
      return reply(res, 204);
    }
    const owner = JSON.stringify([ip, origin, control, control ? null : req.headers["x-client-version"]]);
    const token = req.headers["x-osmium-channel"];
    const poll = req.headers["x-osmium-poll"] === "1";
    if (control && poll) return reply(res, 400);
    if (token == null) {
      if (req.method !== "GET") return reply(res, 401);
      if (pool.size >= 100000) return reply(res, 503);
      const create = () => {
        if (res.destroyed || res.writableEnded) return null;
        const channel = new EventChannel(pool, owner, control);
        channel.attach(res, poll, true);
        return channel;
      };
      return open(req, res, create, control);
    }
    const channel = pool.get(token);
    if (!channel || channel.owner !== owner) return reply(res, 410);
    if (req.method === "DELETE") {
      channel.close(1000);
      return reply(res, 204);
    }
    const ack = uint(req.headers["x-osmium-ack"]);
    if (ack < 0 || ack > channel.sequence) return reply(res, 400);
    if (req.method === "GET") {
      if (ack < channel.acked) return reply(res, 409);
      channel.acknowledge(ack);
      channel.attach(res, poll, false);
      return;
    }
    if (req.method !== "POST") return reply(res, 405);
    const sequence = uint(req.headers["x-osmium-seq"]);
    if (sequence < 1 || sequence > channel.received + 1 || channel.busy) return reply(res, 409);
    channel.busy = true;
    try {
      const body = await readBody(req, control ? 32768 : 262144);
      if (channel.readyState !== 1) return reply(res, 410);
      if (!body?.length) return reply(res, 400);
      channel.updated = performance.now();
      channel.acknowledge(ack);
      if (sequence > channel.received) {
        channel.received = sequence;
        channel.emit("message", body, false);
      }
      reply(res, 204);
    } finally {
      channel.busy = false;
    }
  }
  return { handle, close() {
    clearInterval(timer);
    for (const channel of pool.values()) channel.close(1012);
  } };
}
