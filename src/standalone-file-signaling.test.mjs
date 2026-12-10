import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import test from "node:test";
import { OsmiumSignalingHub } from "./core.mjs";

function makePeer(deviceId) {
  return {
    readyState: 1,
    messages: [],
    info: {
      deviceId, userId: "owner", userName: "owner", clientVersion: "1.3.1.0",
      osVersion: "Windows", deviceName: deviceId, observedIp: "127.0.0.1",
      accountLocked: false, tokenScope: null
    },
    send(data) { this.messages.push(JSON.parse(data)); },
    deserializeAttachment() { return structuredClone(this.info); },
    serializeAttachment(info) { this.info = structuredClone(info); }
  };
}

function publicKey() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey
    .export({ type: "spki", format: "der" }).toString("base64");
}

function makeFixture() {
  const controller = makePeer("101000001");
  const target = makePeer("202000002");
  target.info.allowRemote = false;
  target.info.allowStandaloneFileTransfer = true;
  const hub = Object.assign(Object.create(OsmiumSignalingHub.prototype), {
    env: {},
    startupPolicy: { controllers: true, hosts: true, direct: true, relay: true },
    devices: new Map([controller, target].map(ws => [ws.info.deviceId, { ws, info: ws.info }])),
    offlineDevices: new Map(),
    userOnlineDevices: new Map(),
    pendingSessions: new Map(),
    activeSessions: new Map(),
    _pruneTimedOutDevices() {},
    _purgeExpiredCooldowns() {},
    _purgeExpiredPendingSessions() {},
    _checkIpRate: () => ({ ok: true }),
    _limitSignaling: () => ({ ok: true }),
    _getControllerCooldownRemainingMs: () => 0,
    _canAdmitOnline: () => true,
    _resolveWsAuthenticatedUser: async (_, token, id) => ({ id, username: id, locked: false, tokenScope: null }),
    _peerVersionCompatibility: () => ({ compatible: true }),
    _isBlacklisted: async () => false,
    _recordTracker() {},
    _recordDeviceRtt() {},
    _upsertSeenUserDevice() {},
    async _broadcastAccountDevicesSync() {},
    _computePunchDelays: () => ({ clientDelayMs: 0, hostDelayMs: 0 }),
    _savePendingSession(session) { this.pendingSessions.set(session.sessionId, session); },
    _deletePendingSession(id) { this.pendingSessions.delete(id); },
    _saveActiveSession(session) { this.activeSessions.set(session.sessionId, session); }
  });
  const sessionId = randomBytes(16).toString("hex");
  const send = (peer, type, fields = {}) =>
    hub.webSocketMessage(peer, JSON.stringify({ type, sessionId, ...fields }));
  return {
    hub, controller, target, sessionId, send,
    async request(fields = {}) {
      await send(controller, "connect_request", {
        targetDeviceId: target.info.deviceId, fileTransferOnly: true, boundAuth: true,
        enableEncryption: true, clientPublicKey: publicKey(), ...fields
      });
      assert.equal(target.messages.at(-1)?.type, "incoming_connect");
    },
    async challenge(expectBoundAuth = true) {
      await send(target, "connect_challenge", {
        boundAuth: true, enableEncryption: true, hostPublicKey: publicKey(),
        hostChallengeNonce: randomBytes(16).toString("base64")
      });
      assert.equal(controller.messages.at(-1)?.boundAuth, expectBoundAuth);
    },
    revoke: () => send(target, "update_status", { allowStandaloneFileTransfer: false })
  };
}

function assertRejected({ hub, controller, target, sessionId }) {
  assert.equal(controller.messages.at(-1)?.code, "FILE_TRANSFER_NOT_ALLOWED");
  assert.equal(target.messages.at(-1)?.type, "session_end");
  assert.equal(hub.pendingSessions.has(sessionId), false);
  assert.equal(hub.activeSessions.has(sessionId), false);
}

test("authorized file transfer bridges with remote control disabled", async () => {
  const f = makeFixture();
  await f.request();
  await f.challenge();
  await f.send(f.controller, "connect_auth", { candidates: [] });
  await f.send(f.target, "connect_auth_verified", { candidates: [] });
  assert.equal(f.controller.messages.at(-1)?.type, "bridge_ready");
  assert.equal(f.hub.activeSessions.get(f.sessionId)?.fileTransferOnly, true);
});

test("revocation after the challenge prevents bridging", async () => {
  const f = makeFixture();
  await f.request();
  await f.challenge();
  await f.send(f.controller, "connect_auth", { candidates: [] });
  await f.revoke();
  await f.send(f.target, "connect_auth_verified", { candidates: [] });
  assertRejected(f);
});

test("revocation after authentication prevents delayed bridge dispatch", async () => {
  const f = makeFixture();
  await f.request();
  await f.challenge();
  await f.send(f.controller, "connect_auth");
  await f.send(f.target, "connect_auth_verified", { candidates: [] });
  assert.equal(f.hub.pendingSessions.get(f.sessionId)?.authVerified, true);
  await f.revoke();
  await f.send(f.controller, "bridge_candidates", { candidates: [] });
  assertRejected(f);
});

test("an authenticated file session requires a completed bound challenge", async () => {
  const f = makeFixture();
  await f.request();
  await f.send(f.target, "connect_auth_verified", { candidates: [] });
  assertRejected(f);
});

test("changing the controller account before bridging invalidates the file request", async () => {
  const f = makeFixture();
  await f.request();
  await f.challenge();
  await f.send(f.controller, "connect_auth", { candidates: [] });
  const entry = f.hub.devices.get(f.controller.info.deviceId);
  entry.info.userId = "different-owner";
  f.controller.serializeAttachment(entry.info);
  await f.send(f.target, "connect_auth_verified", { candidates: [] });
  assertRejected(f);
});

test("remote control still bridges with standalone file transfer disabled", async () => {
  const f = makeFixture();
  f.target.info.allowRemote = true;
  f.target.info.allowStandaloneFileTransfer = false;
  await f.request({ fileTransferOnly: false });
  await f.challenge(false);
  await f.send(f.controller, "connect_auth", { candidates: [] });
  await f.send(f.target, "connect_auth_verified", { candidates: [] });
  assert.equal(f.controller.messages.at(-1)?.type, "bridge_ready");
  assert.equal(f.hub.activeSessions.get(f.sessionId)?.fileTransferOnly, false);
});
