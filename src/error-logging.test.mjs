import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { NodeWebSocketAdapter } from "./cf-compat.mjs";
import worker from "./core.mjs";
import { createRuntimeSettings } from "./runtime-settings.mjs";

function capture(t, level = "error") {
  const entries = [];
  t.mock.method(console, level, (...args) => {
    assert.equal(args.length, 1);
    entries.push(JSON.parse(args[0]));
  });
  return entries;
}

test("message errors keep diagnostic frames and a bounded cause without logging payloads", async t => {
  const logs = capture(t);
  const cause = Object.assign(new Error("private-file-path"), { code: "ENOENT" });
  const failure = new TypeError("private-message", { cause });
  failure.request = { payload: "private-payload" };
  cause.cause = failure;
  const adapter = new NodeWebSocketAdapter();
  adapter._inbox.push({ text: "one", bytes: 3 }, { text: "two", bytes: 3 });
  adapter._inboxBytes = 6;
  const received = [];
  await adapter._dispatchMessages({
    async webSocketMessage(_, text) {
      received.push(text);
      if (text === "one") throw failure;
    }
  });
  assert.deepEqual(received, ["one", "two"]);
  assert.equal(adapter._inboxBytes, 0);
  assert.equal(logs.length, 1);
  const [entry] = logs;
  assert.equal(entry.module, "signaling");
  assert.equal(entry.operation, "message");
  assert.equal(entry.exception.name, "TypeError");
  assert.equal(entry.exception.cause.code, "ENOENT");
  assert.equal(entry.exception.cause.cause.cause, undefined);
  assert.match(entry.exception.stack[0], /^error-logging\.test\.mjs:\d+:\d+$/);
  assert.doesNotMatch(JSON.stringify(entry), /private-/);
});

test("synchronous throws and rejected close callbacks are handled once per socket", async t => {
  const logs = capture(t);
  const removed = [];
  const ctx = { _removeSocket(socket) { removed.push(socket); } };
  const hub = {
    webSocketClose() { throw new Error("private-close"); },
    async webSocketError() { throw new RangeError("private-error"); }
  };
  const first = new NodeWebSocketAdapter();
  const second = new NodeWebSocketAdapter();
  await first._notifyClosed(hub, ctx, false, 1000, "private-reason");
  await first._notifyClosed(hub, ctx, true);
  await second._notifyClosed(hub, ctx, true);
  assert.deepEqual(removed, [first, second]);
  assert.deepEqual(logs.map(e => [e.operation, e.exception.name]), [["close", "Error"], ["error", "RangeError"]]);
  assert.doesNotMatch(JSON.stringify(logs), /private-/);
});

test("failed public responses have trace IDs and preserve their generic error contract", async t => {
  const logs = capture(t);
  const env = {
    COMMUNITY_RELAY: { clock: () => 0, publicNodeTraffic() { throw new Error("private-relay"); } },
    OSMIUM_UPDATE_MANIFEST_JSON: "private-manifest"
  };
  for (const [path, operation] of [
    ["/api/community-relay/nodes", "relay-nodes"], ["/api/downloads", "downloads"], ["/api/update?platform=windows", "update-manifest"]
  ]) {
    const response = await worker.fetch(new Request("https://test.invalid" + path), env);
    assert.equal(response.status, 503);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const id = response.headers.get("x-osmium-request-id");
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(logs.at(-1).requestId, id);
    assert.equal(logs.at(-1).operation, operation);
    assert.deepEqual(await response.json(), { ok: false, code: logs.at(-1).code });
  }
  assert.equal(new Set(logs.map(e => e.requestId)).size, 3);
  assert.doesNotMatch(JSON.stringify(logs), /private-/);
});

test("rejected settings updates log known validation errors without exposing values", async t => {
  const logs = capture(t, "warn");
  const file = join(tmpdir(), randomUUID() + ".env");
  const env = {};
  const settings = createRuntimeSettings(env, { file, prepare() { throw new Error("Invalid setting"); } });
  assert.equal(await settings.update({ SMTP_PASS: "private-pass" }), 400);
  assert.equal(env.SMTP_PASS, undefined);
  assert.equal(settings.status().busy, false);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].exception.message, "Invalid setting");
  assert.equal(logs[0].operation, "apply");
  assert.doesNotMatch(JSON.stringify(logs), /private-/);
});
