import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createCoreSecurity } from "./security/core-security.mjs";
import { consentPaths, legalManifest } from "./legal.mjs";

const ERR = Object.freeze({
  OK: 0,
  CAPTCHA_REQUIRED: 100,
  INVALID_INPUT: 1001,
  INVALID_OTP_FORMAT: 1006,
  FORBIDDEN: 2001,
  TWO_FA_NOT_ENABLED: 2018,
  LOGIN_KEY_INVALID: 2019,
  TWO_FA_INVALID: 3019,
  TWO_FA_EXPIRED: 3020,
  TICKET_EXPIRED: 3006,
  CONCURRENT_OPERATION: 4003
});

if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (left, right) => {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
  };
}

class TestAppError extends Error {
  constructor(status, code) {
    super(`status=${status} code=${code}`);
    this.status = status;
    this.code = code;
  }
}

class TestTracker {
  recordResult(result) { return result; }
  recordBatch(result) { return result; }
}

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function errJson(status, code, headers = {}, data = undefined) {
  const body = { ok: false, code };
  if (data !== undefined) body.data = data;
  return jsonResponse(status, body, headers);
}

function okJson(code, data = {}, status = 200, headers = {}) {
  return jsonResponse(status, { ok: true, code, data }, headers);
}

function decodeBase32(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = input.toUpperCase().replace(/=+$/, "");
  let buffer = 0;
  let bits = 0;
  const out = [];
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error("invalid base32");
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 255);
    }
  }
  return Buffer.from(out);
}

function totpCode(secret, now = Date.now()) {
  const step = Math.floor(now / 1000 / 30);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const value = ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255);
  return String(value % 1_000_000).padStart(6, "0");
}

async function importKeys() {
  const authPepperKey = await crypto.subtle.importKey(
    "raw", new Uint8Array(32).fill(7), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
  const dataAesKey = await crypto.subtle.importKey(
    "raw", new Uint8Array(32).fill(9), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]
  );
  return { authPepperKey, dataAesKey };
}

function createHarness({ totpEnabled = true } = {}) {
  const state = {
    sessions: new Map(),
    tickets: new Map(),
    failKeyUsageUpdate: false,
    failSessionIssue: false,
    keyRevoked: false,
    key: { id: "key-1", user_id: "user-1", key_prefix: "osmk_prefix...key1" },
    user: {
      id: "user-1",
      email_hmac: "email-hmac",
      email_enc: "email-enc",
      recovery_email_hmac: "",
      recovery_email_enc: null,
      has_recovery_email: 0,
      recovery_email_changed_at: 0,
      username_enc: "username-enc",
      avatar_enc: null,
      password_enc: "password-enc",
      token_version: 1,
      locked: 0,
      locked_at: 0,
      has_email: 1,
      has_password: 1,
      totp_enabled: totpEnabled ? 1 : 0,
      totp_secret_enc: totpEnabled ? "encrypted-totp-secret" : null,
      totp_last_step: 0,
      username_changed_at: 0,
      avatar_changed_at: 0,
      email_changed_at: 0,
      password_reset_at: 0
    }
  };

  const sql = {
    exec(query, ...args) {
      if (query.startsWith("SELECT ticket_hash FROM login_tickets")) {
        const active = [...state.tickets.entries()].filter(([, row]) =>
          row.user_id === String(args[0]) && Number(row.expires_at) > Number(args[1]) && Number(row.used_at || 0) === 0
        ).map(([ticket_hash]) => ({ ticket_hash }));
        return { toArray: () => active };
      }
      if (query.startsWith("SELECT * FROM login_tickets WHERE ticket_hash = ?")) {
        const row = state.tickets.get(String(args[0]));
        return { toArray: () => row ? [{ ...row }] : [] };
      }
      if (query.startsWith("DELETE FROM login_tickets WHERE expires_at <= ?")) {
        let count = 0;
        for (const [hash, row] of state.tickets) {
          if (Number(row.expires_at) <= Number(args[0])) {
            state.tickets.delete(hash);
            count++;
          }
        }
        return { rowsWritten: count };
      }
      if (query.startsWith("UPDATE login_tickets SET used_at")) {
        const row = state.tickets.get(String(args[1]));
        if (!row || Number(row.used_at || 0) !== 0 || Number(row.expires_at) <= Number(args[2])) return { rowsWritten: 0 };
        row.used_at = args[0];
        return { rowsWritten: 1 };
      }
      if (query.startsWith("UPDATE login_tickets SET consuming_at")) {
        if (query.includes("AND consuming_at = 0")) {
          const row = state.tickets.get(String(args[1]));
          if (!row || Number(row.used_at || 0) !== 0 || Number(row.consuming_at || 0) !== 0 ||
              Number(row.expires_at) <= Number(args[2])) return { rowsWritten: 0 };
          row.consuming_at = args[0];
          return { rowsWritten: 1 };
        }
        const row = state.tickets.get(String(args[0]));
        if (!row || Number(row.used_at || 0) !== 0 || Number(row.consuming_at || 0) !== Number(args[1])) {
          return { rowsWritten: 0 };
        }
        row.consuming_at = 0;
        return { rowsWritten: 1 };
      }
      if (query.startsWith("INSERT INTO login_tickets")) {
        const [ticket_hash, user_id, token_version, device_id, device_name, os_version, device_secret_hmac,
          token_scope, source_device_id, source_ip, created_at, expires_at] = args;
        state.tickets.set(String(ticket_hash), {
          ticket_hash: String(ticket_hash), user_id: String(user_id), token_version, device_id: String(device_id),
          device_name: String(device_name), os_version: String(os_version), device_secret_hmac: String(device_secret_hmac || ""),
          token_scope, source_device_id: String(source_device_id), source_ip: String(source_ip),
          created_at, expires_at, used_at: 0, consuming_at: 0
        });
        return { rowsWritten: 1 };
      }
      if (query.startsWith("SELECT * FROM two_fa_login_sessions WHERE token = ?")) {
        const row = state.sessions.get(String(args[0]));
        return { toArray: () => row ? [{ ...row }] : [] };
      }
      if (query.startsWith("SELECT failed_attempts FROM two_fa_login_sessions WHERE token = ?")) {
        const row = state.sessions.get(String(args[0]));
        return { toArray: () => row ? [{ failed_attempts: row.failed_attempts }] : [] };
      }
      if (query.startsWith("DELETE FROM two_fa_login_sessions WHERE token = ?")) {
        const deleted = state.sessions.delete(String(args[0]));
        return { rowsWritten: deleted ? 1 : 0 };
      }
      if (query.startsWith("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?")) {
        let count = 0;
        for (const [token, row] of state.sessions) {
          if (Number(row.expires_at) <= Number(args[0])) {
            state.sessions.delete(token);
            count++;
          }
        }
        return { rowsWritten: count };
      }
      if (query.startsWith("UPDATE two_fa_login_sessions SET failed_attempts")) {
        const row = state.sessions.get(String(args[1]));
        if (row) {
          row.failed_attempts++;
          if (row.failed_attempts >= Number(args[0])) row.captcha_required = 1;
        }
        return { rowsWritten: row ? 1 : 0 };
      }
      if (query.startsWith("INSERT INTO two_fa_login_sessions")) {
        const [login_method, token, user_id, device_id, device_name, os_version, ip,
          failed_attempts, captcha_required, token_scope, device_secret_hmac, created_at, expires_at] = args;
        state.sessions.set(String(token), {
          login_method, token: String(token), user_id: String(user_id), device_id: String(device_id),
          device_name: String(device_name), os_version: String(os_version), ip: String(ip),
          failed_attempts: Number(failed_attempts || 0), captcha_required: Number(captcha_required || 0), token_scope, device_secret_hmac,
          created_at, expires_at
        });
        return { rowsWritten: 1 };
      }
      return { toArray: () => [], rowsWritten: 0 };
    }
  };

  const db = {
    prepare(query) {
      const statement = {
        args: [],
        bind(...args) { statement.args = args; return statement; },
        async first() {
          if (query.includes("SELECT id, user_id, key_prefix FROM user_login_keys")) {
            return state.keyRevoked ? null : { ...state.key };
          }
          if (query.includes("SELECT id FROM user_login_keys WHERE id=?")) {
            return state.keyRevoked ? null : { id: state.key.id };
          }
          if (query.includes("FROM users WHERE id = ?") || query.includes("FROM users WHERE id=?")) {
            const user = { ...state.user };
            if (!query.includes("totp_secret_enc")) delete user.totp_secret_enc;
            return user;
          }
          if (query.includes("SELECT token_version, locked, totp_enabled, password_enc FROM users")) {
            return { ...state.user };
          }
          return null;
        },
        async run() {
          if (query.includes("UPDATE user_login_keys SET last_used_at")) {
            if (state.failKeyUsageUpdate) throw new Error("simulated key usage write failure");
            state.key.last_used_at = statement.args[0];
            return { meta: { changes: 1 } };
          }
          if (query.includes("UPDATE users SET totp_last_step")) {
            state.user.totp_last_step = statement.args[0];
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        },
        async all() { return { results: [] }; }
      };
      return statement;
    }
  };

  const dependencies = {
    API_SECURITY_HEADERS: { "content-type": "application/json" },
    OSMIUM_LOGO_PNG_B64: "",
    AppError: TestAppError,
    ERR,
    D1UsageTracker: TestTracker,
    DO_CACHE_TTL_MS: 60_000,
    EMAIL_RE: /^[^@]+@[^@]+$/,
    FORBIDDEN_KEYS: new Set(),
    MAX_AVATAR_BYTES: 1_000_000,
    MAX_USER_DEVICES: 5,
    QR_ANDROID_PACKAGE: "",
    QR_APP_SCHEME: "",
    SmtpLineReader: class {},
    __name2: fn => fn,
    connect: async () => {},
    decoder: new TextDecoder(),
    encoder: new TextEncoder(),
    encoder2: new TextEncoder(),
    errJson,
    jsonResponse,
    extractClientGeo: () => "",
    generateDefaultUsername: () => "Osmium User",
    getClientIp: () => "127.0.0.1",
    getUtcDateKey: () => "2027-01-01",
    isPlainObject: value => value !== null && typeof value === "object" && !Array.isArray(value),
    isLegacyClientVersion: () => false,
    isSupportedClientVersion: () => true,
    isWebOsVersion: value => String(value || "").toLowerCase() === "web",
    isWebClientOrigin: () => true,
    normalizeId: value => String(value || ""),
    okJson,
    readFormUrlEncodedBody: async () => new URLSearchParams(),
    readJsonBody: async request => ({ parsed: await request.json(), bytes: new Uint8Array() }),
    readOptionalJsonBody: async request => ({ parsed: await request.json() }),
    requireOptionalString: value => {
      if (value !== undefined && value !== null && typeof value !== "string") throw new TestAppError(400, ERR.INVALID_INPUT);
      return value ?? "";
    },
    requireValidDeviceId: value => {
      const id = String(value || "");
      if (!/^\d{6,12}$/.test(id)) throw new TestAppError(400, ERR.INVALID_INPUT);
      return id;
    },
    sanitizeDeviceText: (value, fallback) => String(value || fallback).slice(0, 64),
    sanitizeUsername: value => String(value || "Osmium User"),
    sendJson: () => true,
    validateAndCheckAvatarDataUri: value => value,
    validRelayPublicKey: () => true
  };
  const { helpers, methods } = createCoreSecurity(dependencies);
  const hub = Object.assign({}, methods, {
    env: { DB: db },
    ctx: { storage: { sql }, waitUntil: promise => promise },
    passkeySessions: new Map(),
    userProfileCache: new Map(),
    ipRateMap: new Map(),
    _execD1: async (_tracker, fn) => fn(),
    _recordTracker: () => {},
    _getUserLockState: () => ({ locked: false }),
    _withUserWriteLock: async (_userId, fn) => fn(),
    _issueSessionForDevice: async () => state.failSessionIssue
      ? { ok: false, status: 503, code: ERR.FORBIDDEN }
      : { ok: true, data: { stoken: "stoken", ltoken: "ltoken" } },
    _preFlightCheck: () => {},
    _checkLoginKeyNeedsCaptcha: () => false
  });
  return { hub, helpers, keysPromise: importKeys(), state };
}

function loginKeyArgs(code) {
  return {
    legacyClient: false,
    loginKey: "osmk_123456789012345678901234567890",
    deviceId: "123456",
    deviceName: "Test PC",
    osVersion: "Windows",
    clientIp: "127.0.0.1",
    tokenScope: "client",
    deviceSecretHmac: "device-secret-hmac",
    ...(code === undefined ? {} : { code })
  };
}

test("login key without code keeps the existing TOTP challenge response", async () => {
  const { hub, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const outcome = await hub._verifyLoginKeyAndIssueSession(new TestTracker(), {}, keys, loginKeyArgs());
  assert.equal(outcome.status, 202);
  assert.equal(outcome.body.code, ERR.TWO_FA_REQUIRED);
  assert.equal(typeof outcome.body.data.two_fa_token, "string");
  assert.equal(state.sessions.size, 1);
  assert.equal(Number(state.key.last_used_at || 0), 0);
});

test("login key endpoint fails closed when TOTP is enabled without a secret", async () => {
  const { hub, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  state.user.totp_secret_enc = null;
  const response = await hub._handleRestrictedHttpApi({
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Osmium-Terms": legalManifest.terms,
        "X-Osmium-Privacy": legalManifest.privacy
      },
      body: JSON.stringify({
        login_key: "osmk_123456789012345678901234567890",
        device_id: "123456"
      })
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, ERR.TWO_FA_NOT_ENABLED);
  assert.equal(state.sessions.size, 0);
  assert.equal(hub.passkeySessions.size, 0);
});

test("login ticket endpoint atomically redeems a device-bound ticket once", async () => {
  assert.equal(consentPaths.has("/api/account/login-tickets/create"), true);
  assert.equal(consentPaths.has("/api/auth/login/ticket"), true);
  const { hub, keysPromise, state } = createHarness({ totpEnabled: false });
  const keys = await keysPromise;
  const auth = { userId: "user-1", deviceId: "000000", scope: "web", lockState: { locked: false } };
  hub._authorizeSecurityOp = () => auth;
  hub._withAuthorizedWrite = (_request, _auth, fn) => fn();
  hub._getUserLockState = () => ({ locked: false });
  const createContext = {
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({
        token_scope: "client",
        device_id: "123456",
        os_version: "Windows",
        device_secret: "device-secret-123"
      })
    }),
    url: new URL("https://api.example/api/account/login-tickets/create"),
    pathname: "/api/account/login-tickets/create",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  };
  const created = await hub._handleRestrictedHttpApi(createContext);
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.match(createdBody.data.ticket, /^lticket_[A-Za-z0-9_-]{43}$/);
  assert.equal(state.tickets.size, 1);
  const redeem = async () => hub._handleRestrictedHttpApi({
    request: new Request("https://api.example/api/auth/login/ticket", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Osmium-Terms": legalManifest.terms,
        "X-Osmium-Privacy": legalManifest.privacy
      },
      body: JSON.stringify({
        ticket: createdBody.data.ticket,
        device_id: "123456",
        device_secret: "device-secret-123"
      })
    }),
    url: new URL("https://api.example/api/auth/login/ticket"),
    pathname: "/api/auth/login/ticket",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  });
  const redeemed = await redeem();
  assert.equal(redeemed.status, 200);
  assert.equal((await redeemed.json()).code, ERR.OK);
  const replay = await redeem();
  assert.equal(replay.status, 410);
  assert.equal((await replay.json()).code, ERR.TICKET_EXPIRED);
  const webCreated = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({ token_scope: "web" })
    })
  });
  assert.equal(webCreated.status, 201);
  const webTicket = (await webCreated.json()).data.ticket;
  const webRedeemed = await hub._handleRestrictedHttpApi({
    request: new Request("https://api.example/api/auth/login/ticket", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Osmium-Terms": legalManifest.terms,
        "X-Osmium-Privacy": legalManifest.privacy
      },
      body: JSON.stringify({ ticket: webTicket })
    }),
    url: new URL("https://api.example/api/auth/login/ticket"),
    pathname: "/api/auth/login/ticket",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  });
  assert.equal(webRedeemed.status, 200);
  const concurrentTicket = await hub._createLoginTicket(new TestTracker(), keys, auth, { token_scope: "web" }, "127.0.0.1");
  const concurrentRaw = (await concurrentTicket.json()).data.ticket;
  const concurrentResults = await Promise.all([
    hub._redeemLoginTicket(new TestTracker(), {}, keys, { ticket: concurrentRaw }, "127.0.0.1", true),
    hub._redeemLoginTicket(new TestTracker(), {}, keys, { ticket: concurrentRaw }, "127.0.0.1", true)
  ]);
  assert.deepEqual(concurrentResults.map(result => result.status).sort((a, b) => a - b), [200, 409]);
  const missingScope = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({ device_id: "123456", os_version: "Windows", device_secret: "device-secret-123" })
    })
  });
  assert.equal(missingScope.status, 400);
  const platformOnly = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({ platform: "client", device_id: "123456", os_version: "Windows", device_secret: "device-secret-123" })
    })
  });
  assert.equal(platformOnly.status, 400);
  const scopeConflict = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({ token_scope: "client", platform: "web", device_id: "123456", os_version: "Windows", device_secret: "device-secret-123" })
    })
  });
  assert.equal(scopeConflict.status, 400);
  const nonStringScope = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({ token_scope: null, device_id: "123456", os_version: "Windows", device_secret: "device-secret-123" })
    })
  });
  assert.equal(nonStringScope.status, 400);
  const mobileTarget = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({
        token_scope: "client", device_id: "123456", os_version: "Android", device_secret: "device-secret-123"
      })
    })
  });
  assert.equal(mobileTarget.status, 400);
  const sentinelTarget = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({
        token_scope: "client", device_id: "000000", os_version: "Windows", device_secret: "device-secret-123"
      })
    })
  });
  assert.equal(sentinelTarget.status, 400);
  while ([...state.tickets.values()].filter(row => Number(row.used_at || 0) === 0).length < 8) {
    state.tickets.set("cap-" + state.tickets.size, {
      user_id: "user-1", token_version: 1, device_id: "123456", device_name: "Test PC",
      os_version: "Windows", device_secret_hmac: "cap", token_scope: "client",
      expires_at: Date.now() + 120000, used_at: 0
    });
  }
  const capped = await hub._handleRestrictedHttpApi({
    ...createContext,
    request: new Request("https://api.example/api/account/login-tickets/create", {
      method: "POST",
      headers: { "content-type": "application/json", "X-LToken": "lt_test" },
      body: JSON.stringify({
        token_scope: "client", device_id: "123456", os_version: "Windows", device_secret: "device-secret-123"
      })
    })
  });
  assert.equal(capped.status, 429);
});

test("login ticket AgreementGate rejects missing consent on the prepared endpoint", async () => {
  const { hub } = createHarness({ totpEnabled: false });
  hub.env.APP_SECRET = "agreement-test-secret-32-bytes-minimum";
  const prepared = await hub._prepareHttpApi(
    new Request("https://api.example/api/auth/login/ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Client-Version": "1.0.0" },
      body: JSON.stringify({ ticket: "lticket_" + "A".repeat(43) })
    }),
    new URL("https://api.example/api/auth/login/ticket")
  );
  assert.equal(prepared.status, 428);
  assert.equal((await prepared.json()).code, ERR.AGREEMENTS_REQUIRED);
});

test("legacy login ticket rows default to client scope and retain secret binding", async () => {
  const { hub, helpers, keysPromise, state } = createHarness({ totpEnabled: false });
  const keys = await keysPromise;
  let issuedOptions;
  hub._issueSessionForDevice = async (...args) => {
    issuedOptions = args[4];
    return { ok: true, data: { stoken: "stoken", ltoken: "ltoken" } };
  };
  const rawTicket = "lticket_" + "B".repeat(43);
  const secret = "legacy-device-secret";
  const ticketHash = createHash("sha256").update(rawTicket).digest("hex");
  const secretHmac = await helpers.hmacHex(keys.authPepperKey, secret);
  state.tickets.set(ticketHash, {
    ticket_hash: ticketHash, user_id: "user-1", token_version: 1,
    device_id: "123456", device_name: "Legacy PC", os_version: "Windows",
    device_secret_hmac: secretHmac, source_device_id: "123456", source_ip: "127.0.0.1",
    created_at: Date.now(), expires_at: Date.now() + 120000, used_at: 0
  });
  const redeemed = await hub._redeemLoginTicket(new TestTracker(), {}, keys, {
    ticket: rawTicket, device_id: "123456", device_secret: secret
  }, "127.0.0.1", false, true);
  assert.equal(redeemed.status, 200);
  assert.equal((await redeemed.json()).code, ERR.OK);
  assert.equal(issuedOptions.agreementsAccepted, false);
});

test("login ticket downstream session failure releases its claim for a safe retry", async () => {
  const { hub, keysPromise, state } = createHarness({ totpEnabled: false });
  const keys = await keysPromise;
  const auth = { userId: "user-1", deviceId: "123456", scope: "client", lockState: { locked: false } };
  const created = await hub._createLoginTicket(new TestTracker(), keys, auth, {
    token_scope: "client", device_id: "123456", os_version: "Windows", device_secret: "device-secret-123"
  }, "127.0.0.1", true);
  const ticket = (await created.json()).data.ticket;
  state.failSessionIssue = true;
  const failed = await hub._redeemLoginTicket(new TestTracker(), {}, keys, {
    ticket, device_id: "123456", device_secret: "device-secret-123"
  }, "127.0.0.1", true);
  assert.equal(failed.status, 503);
  const rowAfterFailure = [...state.tickets.values()][0];
  assert.equal(Number(rowAfterFailure.used_at || 0), 0);
  assert.equal(Number(rowAfterFailure.consuming_at || 0), 0);
  state.failSessionIssue = false;
  const retried = await hub._redeemLoginTicket(new TestTracker(), {}, keys, {
    ticket, device_id: "123456", device_secret: "device-secret-123"
  }, "127.0.0.1", true);
  assert.equal(retried.status, 200);
});

test("login key with a TOTP code verifies the same login session and returns a session", async () => {
  const { hub, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  let verified;
  hub._verifyTwoFaLoginCode = async (...args) => {
    verified = args;
    return { status: 200, body: { ok: true, code: ERR.OK, data: { stoken: "stoken" } } };
  };
  const outcome = await hub._verifyLoginKeyAndIssueSession(new TestTracker(), {}, keys, loginKeyArgs("123456"));
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.code, ERR.OK);
  assert.equal(verified[4], "123456");
  assert.equal(state.sessions.size, 1);
  assert.equal(verified[3], [...state.sessions.keys()][0]);
});

test("a code is rejected explicitly when TOTP is disabled", async () => {
  const { hub, keysPromise } = createHarness({ totpEnabled: false });
  const keys = await keysPromise;
  const outcome = await hub._verifyLoginKeyAndIssueSession(new TestTracker(), {}, keys, loginKeyArgs("123456"));
  assert.equal(outcome.status, 409);
  assert.equal(outcome.body.code, ERR.TWO_FA_NOT_ENABLED);
});

test("login key route accepts code, normalizes whitespace, and rejects malformed code", async () => {
  const { hub, keysPromise } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const cfg = { ttl: {} };
  let args;
  hub._verifyLoginKeyAndIssueSession = async (_tracker, _cfg, _keys, value) => {
    args = value;
    return { status: 202, body: { ok: true, code: ERR.TWO_FA_REQUIRED, data: {} } };
  };
  const makeContext = body => ({
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg,
    keys,
    now: Date.now(),
    legacyClient: false
  });
  const valid = await hub._handleRestrictedHttpApi(makeContext({
    login_key: "osmk_123456789012345678901234567890",
    device_id: "123456",
    code: " 123 456 "
  }));
  assert.equal(valid.status, 202);
  assert.equal(args.code, "123456");
  const invalid = await hub._handleRestrictedHttpApi(makeContext({
    login_key: "osmk_123456789012345678901234567890",
    device_id: "123456",
    code: "12345"
  }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, ERR.INVALID_OTP_FORMAT);
});

test("malformed login key plus code does not reserve an inline failure bucket", async () => {
  const { hub, keysPromise } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const response = await hub._handleRestrictedHttpApi({
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login_key: "bad", device_id: "123456", code: "123456" })
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, ERR.LOGIN_KEY_INVALID);
  assert.equal(hub.inlineTotpFailMap?.size || 0, 0);
});

test("login key plus a valid TOTP completes the existing session flow in one request", async () => {
  const { hub, helpers, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const secret = "JBSWY3DPEHPK3PXP";
  state.user.totp_secret_enc = await helpers.encryptField(keys.dataAesKey, secret, state.user.id);
  const context = {
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        login_key: "osmk_123456789012345678901234567890",
        device_id: "123456",
        code: totpCode(secret)
      })
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  };
  const response = await hub._handleRestrictedHttpApi(context);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).code, ERR.OK);
  assert.equal(state.sessions.size, 0);
  assert.ok(Number(state.key.last_used_at || 0) > 0);
});

test("inline success remains 200 when post-session key usage bookkeeping fails", async () => {
  const { hub, helpers, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const secret = "JBSWY3DPEHPK3PXP";
  state.user.totp_secret_enc = await helpers.encryptField(keys.dataAesKey, secret, state.user.id);
  state.failKeyUsageUpdate = true;
  const response = await hub._handleRestrictedHttpApi({
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        login_key: "osmk_123456789012345678901234567890",
        device_id: "123456",
        code: totpCode(secret)
      })
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).code, ERR.OK);
});

test("inline TOTP failures persist across login key requests and reach CAPTCHA and expiration", async () => {
  const { hub, helpers, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const secret = "JBSWY3DPEHPK3PXP";
  state.user.totp_secret_enc = await helpers.encryptField(keys.dataAesKey, secret, state.user.id);
  const wrongCode = String((Number(totpCode(secret)) + 1) % 1_000_000).padStart(6, "0");
  const cfg = { ttl: {} };
  const makeContext = (clientIp = "127.0.0.1", code = wrongCode) => ({
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        login_key: "osmk_123456789012345678901234567890",
        device_id: "123456",
        code
      })
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp,
    cfg,
    keys,
    now: Date.now(),
    legacyClient: false
  });
  let challengePayload;
  hub._challengeOrExecute = async (_origin, _cfg, _keys, _action, payload) => {
    challengePayload = payload;
    return jsonResponse(202, { ok: true, code: ERR.CAPTCHA_REQUIRED, data: { challenge: true } });
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await hub._handleRestrictedHttpApi(makeContext());
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, ERR.TWO_FA_INVALID);
  }
  const differentIp = await hub._handleRestrictedHttpApi(makeContext("127.0.0.2"));
  assert.equal(differentIp.status, 401);
  assert.equal((await differentIp.json()).code, ERR.TWO_FA_INVALID);
  const thirdFailure = await hub._handleRestrictedHttpApi(makeContext());
  assert.equal(thirdFailure.status, 401);
  const thirdBody = await thirdFailure.json();
  assert.equal(thirdBody.code, ERR.TWO_FA_INVALID);
  assert.equal(thirdBody.data.captcha_next, true);
  const noCodeChallenge = await hub._handleRestrictedHttpApi(makeContext("127.0.0.1", undefined));
  assert.equal(noCodeChallenge.status, 202);
  assert.equal((await noCodeChallenge.json()).code, ERR.CAPTCHA_REQUIRED);
  const challenge = await hub._handleRestrictedHttpApi(makeContext());
  assert.equal(challenge.status, 202);
  assert.equal((await challenge.json()).code, ERR.CAPTCHA_REQUIRED);
  assert.equal(challengePayload.code, wrongCode);

  hub._challengeOrExecute = async (_origin, challengeCfg, challengeKeys, action, payload) => {
    const outcome = await hub._verifyLoginKeyAndIssueSession(new TestTracker(), challengeCfg, challengeKeys, {
      legacyClient: payload.legacyClient,
      loginKey: payload.loginKey,
      deviceId: payload.deviceId,
      deviceName: payload.deviceName,
      osVersion: payload.osVersion,
      clientIp: payload.ip,
      tokenScope: payload.tokenScope,
      deviceSecretHmac: payload.deviceSecretHmac,
      code: payload.code
    });
    return jsonResponse(outcome.status, outcome.body);
  };
  for (let attempt = 4; attempt <= 11; attempt++) {
    const response = await hub._handleRestrictedHttpApi(makeContext());
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, ERR.TWO_FA_INVALID);
  }
  const expired = await hub._handleRestrictedHttpApi(makeContext());
  assert.equal(expired.status, 410);
  assert.equal((await expired.json()).code, ERR.TWO_FA_EXPIRED);
  const terminal = await hub._handleRestrictedHttpApi(makeContext("127.0.0.1", totpCode(secret)));
  assert.equal(terminal.status, 410);
  assert.equal((await terminal.json()).code, ERR.TWO_FA_EXPIRED);
});

test("inline login key attempts reserve the failure bucket before verification and defer key usage", async () => {
  const { hub, helpers, keysPromise, state } = createHarness({ totpEnabled: true });
  const keys = await keysPromise;
  const secret = "JBSWY3DPEHPK3PXP";
  state.user.totp_secret_enc = await helpers.encryptField(keys.dataAesKey, secret, state.user.id);
  const wrongCode = String((Number(totpCode(secret)) + 1) % 1_000_000).padStart(6, "0");
  const makeContext = () => ({
    request: new Request("https://api.example/api/auth/login/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login_key: "osmk_123456789012345678901234567890", device_id: "123456", code: wrongCode })
    }),
    url: new URL("https://api.example/api/auth/login/key"),
    pathname: "/api/auth/login/key",
    method: "POST",
    clientIp: "127.0.0.1",
    cfg: { ttl: {} },
    keys,
    now: Date.now(),
    legacyClient: false
  });
  let unblock;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const verify = hub._verifyTwoFaLoginCode;
  hub._verifyTwoFaLoginCode = async (...args) => {
    await blocked;
    return verify.apply(hub, args);
  };
  const first = hub._handleRestrictedHttpApi(makeContext());
  await Promise.resolve();
  const concurrent = await hub._handleRestrictedHttpApi(makeContext());
  assert.equal(concurrent.status, 409);
  assert.equal((await concurrent.json()).code, ERR.CONCURRENT_OPERATION);
  unblock();
  const failed = await first;
  assert.equal(failed.status, 401);
  assert.equal((await failed.json()).code, ERR.TWO_FA_INVALID);
  assert.equal(Number(state.key.last_used_at || 0), 0);
});

async function createTotpSessionHarness() {
  const harness = createHarness({ totpEnabled: true });
  const keys = await harness.keysPromise;
  const secret = "JBSWY3DPEHPK3PXP";
  harness.state.user.totp_secret_enc = await harness.helpers.encryptField(keys.dataAesKey, secret, harness.state.user.id);
  const token = "totp-session-token-1";
  const now = Date.now();
  harness.state.sessions.set(token, {
    token,
    user_id: harness.state.user.id,
    device_id: "123456",
    device_name: "Test PC",
    os_version: "Windows",
    ip: "127.0.0.1",
    failed_attempts: 0,
    captcha_required: 0,
    token_scope: "client",
    device_secret_hmac: "device-secret-hmac",
    login_method: "login_key",
    created_at: now,
    expires_at: now + 300_000
  });
  harness.hub.passkeySessions.set(token, {
    owner: harness.state.user.id,
    id: harness.state.key.id,
    prefix: harness.state.key.key_prefix,
    version: harness.state.user.token_version,
    expires: now + 300_000
  });
  return { ...harness, keys, secret, token, now };
}

test("TOTP failures retain the existing CAPTCHA and expiration thresholds", async () => {
  const { hub, keys, token, now, secret } = await createTotpSessionHarness();
  const wrong = String((Number(totpCode(secret, now)) + 1) % 1_000_000).padStart(6, "0");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const outcome = await hub._verifyTwoFaLoginCode(new TestTracker(), {}, keys, token, wrong, false, now);
    assert.equal(outcome.status, 401);
    assert.equal(outcome.body.code, ERR.TWO_FA_INVALID);
    assert.equal(outcome.body.data.captcha_next, attempt >= 3);
  }
  for (let attempt = 4; attempt <= 11; attempt++) {
    const outcome = await hub._verifyTwoFaLoginCode(new TestTracker(), {}, keys, token, wrong, false, now);
    assert.equal(outcome.status, 401);
  }
  const final = await hub._verifyTwoFaLoginCode(new TestTracker(), {}, keys, token, wrong, false, now);
  assert.equal(final.status, 410);
  assert.equal(final.body.code, ERR.TWO_FA_EXPIRED);
});

test("email factor verification remains available for an existing login session", async () => {
  const { hub, keys, token } = await createTotpSessionHarness();
  hub._verifyAndConsumeOtp = () => ({ ok: true });
  const outcome = await hub._verifyTwoFaLoginCode(new TestTracker(), {}, keys, token, "123456", false, Date.now(), "email");
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.code, ERR.OK);
});

test("a login factor session is single-use and rejects concurrent verification", async () => {
  const first = await createTotpSessionHarness();
  const code = totpCode(first.secret, first.now);
  let release;
  let enterLock;
  const lockEntered = new Promise(resolve => { enterLock = resolve; });
  first.hub._withUserWriteLock = async (_id, fn) => {
    enterLock();
    await new Promise(resolve => { release = resolve; });
    return fn();
  };
  const pending = first.hub._verifyTwoFaLoginCode(new TestTracker(), {}, first.keys, first.token, code, false, first.now);
  await lockEntered;
  const concurrent = await first.hub._verifyTwoFaLoginCode(new TestTracker(), {}, first.keys, first.token, code, false, first.now);
  assert.equal(concurrent.status, 409);
  release();
  const issued = await pending;
  assert.equal(issued.status, 200);
  const replay = await first.hub._verifyTwoFaLoginCode(new TestTracker(), {}, first.keys, first.token, code, false, first.now);
  assert.equal(replay.status, 410);
});

test("a revoked login key cannot complete its pending TOTP session", async () => {
  const harness = await createTotpSessionHarness();
  harness.state.keyRevoked = true;
  await assert.rejects(
    harness.hub._verifyTwoFaLoginCode(new TestTracker(), {}, harness.keys, harness.token,
      totpCode(harness.secret, harness.now), false, harness.now),
    error => error?.code === ERR.TWO_FA_EXPIRED
  );
});
