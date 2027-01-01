import assert from "node:assert/strict";
import test from "node:test";
import { NodeWebSocketAdapter } from "./cf-compat.mjs";

test("NodeWebSocketAdapter logs caught error when webSocketMessage throws", async () => {
  const boom = new Error("signaling boom");
  const logged = [];
  const origError = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const adapter = new NodeWebSocketAdapter({ on() {}, close() {}, terminate() {}, readyState: 1 });
    adapter._inbox.push({ text: "hello", bytes: 5 });
    adapter._inboxBytes = 5;
    await adapter._dispatchMessages({
      async webSocketMessage() { throw boom; }
    });
  } finally {
    console.error = origError;
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0][0], "[OsmiumServer] Signaling message failed");
  assert.equal(logged[0][1], boom);
});

test("NodeWebSocketAdapter logs caught error when webSocketClose/webSocketError rejects", async () => {
  const closeBoom = new Error("close handler boom");
  const errBoom = new Error("error handler boom");
  const logged = [];
  const origError = console.error;
  console.error = (...args) => { logged.push(args); };
  try {
    const ctx = { _removeSocket() {} };
    const a1 = new NodeWebSocketAdapter({ on() {}, close() {}, terminate() {}, readyState: 1 });
    a1._notifyClosed({ webSocketClose: () => Promise.reject(closeBoom) }, ctx, false, 1000, "bye");
    const a2 = new NodeWebSocketAdapter({ on() {}, close() {}, terminate() {}, readyState: 1 });
    a2._notifyClosed({ webSocketError: () => Promise.reject(errBoom) }, ctx, true, 1006, "err");
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    console.error = origError;
  }
  assert.ok(logged.some((args) => args.includes(closeBoom)), "expected close rejection error to be logged");
  assert.ok(logged.some((args) => args.includes(errBoom)), "expected error rejection error to be logged");
});
