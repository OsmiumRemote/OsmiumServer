import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { SqliteD1Adapter } from "./db-sqlite.mjs";
import { OsmiumSignalingHub } from "./core.mjs";

test("web shortcuts are encrypted, account-specific and reject stale writes", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE web_shortcuts (user_id TEXT PRIMARY KEY, shortcuts_enc TEXT NOT NULL, revision INTEGER NOT NULL)");
  const aes = await webcrypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  let userId = "one";
  const hub = Object.create(OsmiumSignalingHub.prototype);
  hub.env = { DB: new SqliteD1Adapter(db) };
  hub._prepareHttpApi = async (request, url) => ({ pathname: url.pathname, method: request.method, clientIp: "127.0.0.1", cfg: {}, keys: { dataAesKey: aes }, now: Date.now() });
  hub._handleRestrictedHttpApi = async () => null;
  hub._authorizeAccountOperation = () => ({ userId });
  hub._ensureD1Initialized = async () => {};
  hub._execD1 = async (_tracker, action) => action();
  hub._recordTracker = () => {};
  const url = new URL("https://example.test/api/account/web-shortcuts");
  const request = async (method, body) => {
    const response = await hub._handleHttpApi(new Request(url, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }), url);
    return { status: response.status, body: await response.json() };
  };
  try {
    const shortcuts = [{ name: "双击Alt", keys: ["AltLeft", "AltLeft"] }];
    assert.deepEqual((await request("GET")).body.data, { shortcuts: [], revision: 0 });
    assert.equal((await request("POST", { shortcuts, revision: 0 })).status, 200);
    assert.deepEqual((await request("GET")).body.data, { shortcuts, revision: 1 });
    assert.ok(!db.prepare("SELECT shortcuts_enc FROM web_shortcuts WHERE user_id=?").get(userId).shortcuts_enc.includes("双击Alt"));
    assert.equal((await request("POST", { shortcuts: [], revision: 0 })).status, 409);
    assert.equal((await request("POST", { shortcuts: [{ name: "X", keys: Array(5).fill("KeyA") }], revision: 1 })).status, 400);
    userId = "two";
    assert.deepEqual((await request("GET")).body.data, { shortcuts: [], revision: 0 });
  } finally { db.close(); }
});
