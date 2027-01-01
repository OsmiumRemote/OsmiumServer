import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { createCipheriv, createHash, createHmac, createPrivateKey, createPublicKey, randomBytes as secureRandom, randomInt, sign as signData, verify as verifySignature } from "node:crypto";
import { parseEnv } from "node:util";
import { lookup } from "node:dns/promises";
import https from "node:https";
import { readServiceText, verificationState } from "../hot/shared.mjs";
import { diagnosticLabel, requestFailure } from "../relay-observation.mjs";
import { acceptedAgreements, consentActions, consentPaths, legalManifest, legalRevision } from "../legal.mjs";
import { qrLoginLocation } from "../login-alerts.mjs";
import { readContributorOrigin, readPublicOrigin, readServicePolicy } from "../service-policy.mjs";
import { captchaLanguage, matchLanguage, preferredLanguage, t } from "../i18n.mjs";
import { passwordMatchesAccount } from "./password-policy.mjs";
import { openLayoutModeration } from "../layout-exchange/moderation.mjs";

const optimizedOrigin = "https://api.osmium.org.cn";
const internationalOrigin = "https://api.osmiumremote.org";

function officialApiOrigin(env, origin) {
  return (origin === optimizedOrigin || origin === internationalOrigin) &&
    readPublicOrigin(env) === optimizedOrigin &&
    (!env.OSMIUM_LEGACY_API_ORIGIN || env.OSMIUM_LEGACY_API_ORIGIN === internationalOrigin);
}

export function supportsLegacyApi(env, origin) {
  return origin === env.OSMIUM_LEGACY_API_ORIGIN || officialApiOrigin(env, origin);
}

function loginOrigin(env, origin) {
  return officialApiOrigin(env, origin) ? optimizedOrigin : origin;
}

const oauthLabels = new Map([["google", "Google"], ["github", "GitHub"], ["microsoft", "Microsoft"], ["apple", "Apple"], ["qq", "QQ"], ["wechat", "\u5FAE\u4FE1"]]);
const oauthCallbacks = new Map([...oauthLabels.keys()].map(provider => [`/api/auth/oauth/${provider}/callback`, provider]));
const microsoftTenant = "9188040d-6c67-4c5b-b112-36a304b66dad";
const microsoftAuthority = "https://login.microsoftonline.com/consumers";
const googleAndroidPresenter = "751441079329-9el59emui2fvkor9dtv2f1n8vq89rv0l.apps.googleusercontent.com";
const googleWebAudience = "751441079329-uhjvg9rpsp9f4de4cvj0q30iffuupop6.apps.googleusercontent.com";
class GoogleKeysUnavailable extends Error {}
const oidcIssuers = {
  google: { issuer: "https://accounts.google.com", keys: "https://www.googleapis.com/oauth2/v3/certs" },
  apple: { issuer: "https://appleid.apple.com", keys: "https://appleid.apple.com/auth/keys" },
  microsoft: {
    issuer: "https://login.microsoftonline.com/" + microsoftTenant + "/v2.0",
    keys: microsoftAuthority + "/discovery/v2.0/keys"
  }
};
const oidcKeys = new Map();

const legacyFlowPrefix = "legacy_";
const currentFlowPrefix = legalRevision + "_";
const validLoginFlow = id => id.startsWith(currentFlowPrefix) || id.startsWith(legacyFlowPrefix);

export function createCoreSecurity(dependencies) {
  const {
    API_SECURITY_HEADERS,
    OSMIUM_LOGO_PNG_B64,
    AppError,
    D1UsageTracker,
    DO_CACHE_TTL_MS,
    EMAIL_RE,
    ERR,
    FORBIDDEN_KEYS,
    MAX_AVATAR_BYTES,
    MAX_USER_DEVICES,
    QR_ANDROID_PACKAGE,
    QR_APP_SCHEME,
    SmtpLineReader,
    __name2,
    connect,
    decoder,
    encoder,
    encoder2,
    errJson,
    jsonResponse,
    extractClientGeo,
    generateDefaultUsername,
    getClientIp,
    getUtcDateKey,
    isPlainObject,
    isLegacyClientVersion,
    isSupportedClientVersion,
    isWebOsVersion,
    isWebClientOrigin,
    normalizeId,
    okJson,
    readFormUrlEncodedBody,
    readJsonBody,
    readOptionalJsonBody,
    requireOptionalString,
    requireValidDeviceId,
    sanitizeDeviceText,
    sanitizeUsername,
    sendJson,
    validateAndCheckAvatarDataUri,
    validRelayPublicKey
  } = dependencies;

  const OPAQUE_ID_RE = /^[a-zA-Z0-9_-]{16,128}$/;

  const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

  const PASSWORD_RESET_COOLDOWN_MS = 24 * 3600 * 1e3;

  const EMAIL_CONFIRM_MAX_ATTEMPTS = 5;

  const EMAIL_CONFIRM_FAIL_WINDOW_MS = 15 * 60 * 1e3;

  const EMAIL_CHANGE_COOLDOWN_MS = 24 * 3600 * 1e3;

  function toBase64Url(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = "";
    const chunkSize = 32768;
    for (let i = 0; i < arr.length; i += chunkSize) {
      binary += String.fromCharCode(...arr.subarray(i, i + chunkSize));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromBase64Url(str) {
    const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function toHex(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let out = "";
    for (let i = 0; i < arr.length; i++) {
      out += arr[i].toString(16).padStart(2, "0");
    }
    return out;
  }

  function randomBytes(length) {
    const buf = new Uint8Array(length);
    crypto.getRandomValues(buf);
    return buf;
  }

  function generateRandomToken(byteLength = 32) {
    return toBase64Url(randomBytes(byteLength));
  }

  function generateToken(prefix, byteLength = 32) {
    return `${prefix}${toBase64Url(randomBytes(byteLength))}`;
  }

  function generateNumericOtp6() {
    const limit = 4294e6;
    const buf = new Uint32Array(1);
    while (true) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) {
        return String(buf[0] % 1e6).padStart(6, "0");
      }
    }
  }

  function timingSafeEqualStr(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const bufA = encoder.encode(a);
    const bufB = encoder.encode(b);
    if (bufA.byteLength !== bufB.byteLength) {
      crypto.subtle.timingSafeEqual(bufA, bufA);
      return false;
    }
    return crypto.subtle.timingSafeEqual(bufA, bufB);
  }

  function maskEmailForDisplay(rawEmail) {
    if (typeof rawEmail !== "string") return "";
    const trimmed = rawEmail.trim().toLowerCase();
    const atIdx = trimmed.lastIndexOf("@");
    if (atIdx <= 0 || atIdx >= trimmed.length - 1) return "";
    const local = trimmed.slice(0, atIdx);
    const domain = trimmed.slice(atIdx + 1);
    const maskSeg = (seg) => {
      if (seg.length <= 1) return "*";
      if (seg.length === 2) return `${seg[0]}*`;
      return `${seg.slice(0, 2)}***`;
    };
    const maskedLocal = maskSeg(local);
    const dotIdx = domain.lastIndexOf(".");
    if (dotIdx <= 0 || dotIdx >= domain.length - 1) {
      return `${maskedLocal}@${maskSeg(domain)}`;
    }
    const host = domain.slice(0, dotIdx);
    const tld = domain.slice(dotIdx + 1);
    return `${maskedLocal}@${maskSeg(host)}.${tld}`;
  }

  function base32Encode(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let bits = 0;
    let value = 0;
    let out = "";
    for (let i = 0; i < arr.length; i++) {
      value = (value << 8) | arr[i];
      bits += 8;
      while (bits >= 5) {
        out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) {
      out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }
    return out;
  }

  function base32Decode(str) {
    const clean = String(str || "").toUpperCase().replace(/[\s=-]+/g, "");
    let bits = 0;
    let value = 0;
    const out = [];
    for (let i = 0; i < clean.length; i++) {
      const idx = BASE32_ALPHABET.indexOf(clean[i]);
      if (idx < 0) return null;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        out.push((value >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }
    return new Uint8Array(out);
  }

  async function computeTotpAtStep(secretBytes, step) {
    const counter = new Uint8Array(8);
    const hi = Math.floor(step / 4294967296);
    const lo = step >>> 0;
    counter[0] = (hi >>> 24) & 255;
    counter[1] = (hi >>> 16) & 255;
    counter[2] = (hi >>> 8) & 255;
    counter[3] = hi & 255;
    counter[4] = (lo >>> 24) & 255;
    counter[5] = (lo >>> 16) & 255;
    counter[6] = (lo >>> 8) & 255;
    counter[7] = lo & 255;
    const key = await crypto.subtle.importKey(
      "raw",
      secretBytes,
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"]
    );
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
    const offset = sig[sig.length - 1] & 15;
    const binCode = ((sig[offset] & 127) << 24) |
      ((sig[offset + 1] & 255) << 16) |
      ((sig[offset + 2] & 255) << 8) |
      (sig[offset + 3] & 255);
    return String(binCode % 1e6).padStart(6, "0");
  }

  async function verifyTotpCode(secretBase32, rawCode, nowMs = Date.now(), minStepExclusive = 0) {
    const code = String(rawCode || "").replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) return { ok: false, matchedStep: 0 };
    const secretBytes = base32Decode(secretBase32);
    if (!secretBytes || secretBytes.length < 10) return { ok: false, matchedStep: 0 };
    const curStep = Math.floor(nowMs / 1e3 / 30);
    for (const delta of [0, -1, 1]) {
      const step = curStep + delta;
      if (step <= minStepExclusive) continue;
      const expected = await computeTotpAtStep(secretBytes, step);
      if (timingSafeEqualStr(expected, code)) {
        return { ok: true, matchedStep: step };
      }
    }
    return { ok: false, matchedStep: 0 };
  }

  function buildOtpAuthUri(accountLabel, secretBase32) {
    const issuer = "Osmium";
    const cleanLabel = String(accountLabel || "User").trim().slice(0, 128) || "User";
    const label = encodeURIComponent(`${issuer}:${cleanLabel}`);
    return `otpauth://totp/${label}?secret=${encodeURIComponent(secretBase32)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  }

  function sanitizeLoginKeyName(raw, language) {
    if (raw !== void 0 && raw !== null && typeof raw !== "string") {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    const s = typeof raw === "string" ? raw.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 40) : "";
    return s || t(language, "loginKey");
  }

  const phoneOs = /^(?:ios|android|harmonyos|ohos)(?:$|\s)/i;
  const desktopOs = /^(?:(?:Microsoft )?Windows|macOS|Linux)(?:$|\s)/i;
  const validTicketState = state => typeof state === "string" && /^[A-Za-z0-9_-]{22,128}$/.test(state);
  const ticketDigest = value => createHash("sha256").update(value).digest("hex");
  function ticketPlatform(os) {
    if (typeof os !== "string" || os.length > 256 || /[\u0000-\u001f\u007f]/.test(os)) return "";
    if (os === "Web") return "web";
    if (!desktopOs.test(os) && !phoneOs.test(os)) return "";
    const name = os.replace(/^Microsoft /i, "").split(/\s/, 1)[0].toLowerCase();
    return name === "ohos" || name === "harmonyos" ? "harmony" : name;
  }
  const phoneLifetime = 120000;
  const passkeyPrefix = "Passkey";
  const passkeyOrigin = "https://web.osmium.org.cn";

  function boundedChallenges(hub, field, now) {
    const entries = hub[field] ??= new Map();
    if (!entries.sweepAt || now >= entries.sweepAt || entries.size >= 4096) {
      for (const [key, entry] of entries) {
        if (entry.expires <= now) entries.delete(key);
      }
      entries.sweepAt = now + 15000;
    }
    return entries;
  }

  function loginChallenge(hub, token, now) {
    const row = hub.ctx.storage.sql.exec("SELECT * FROM two_fa_login_sessions WHERE token = ?", token).toArray()[0];
    if (!row || row.expires_at <= now) throw new AppError(410, ERR.TWO_FA_EXPIRED);
    return row;
  }

  function limitCredentialAction(hub, key, max, duration, now) {
    const rate = hub._checkIpRate(key, max, duration, now);
    if (rate.ok) return;
    const err = new AppError(429, ERR.RATE_LIMITED);
    err.retryAfterSec = rate.retryAfterSec;
    throw err;
  }

  async function securityUser(hub, tracker, id) {
    const user = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare(
        "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, password_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, totp_last_step, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE id = ?"
      ).bind(id).first()
    ));
    if (!user) throw new AppError(403, ERR.FORBIDDEN);
    if (user.locked || hub._getUserLockState(id).locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
    return user;
  }

  async function verifySetupFactor(hub, tracker, keys, user, raw, now) {
    if (!user.totp_enabled || !user.totp_secret_enc) throw new AppError(409, ERR.TWO_FA_NOT_ENABLED);
    limitCredentialAction(hub, "enrollment-totp:" + user.id, 6, 300000, now);
    if (typeof raw !== "string" || !/^\d{6}$/.test(raw)) throw new AppError(400, ERR.INVALID_OTP_FORMAT);
    const secret = await decryptField(keys.dataAesKey, user.totp_secret_enc, user.id);
    const result = await verifyTotpCode(secret, raw, now, Number(user.totp_last_step || 0));
    if (!result.ok) throw new AppError(401, ERR.TWO_FA_INVALID);
    const written = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare(
        "UPDATE users SET totp_last_step=?, updated_at=? WHERE id=? AND totp_last_step<? AND totp_enabled=1 AND totp_secret_enc=? AND token_version=? AND locked=0"
      ).bind(result.matchedStep, now, user.id, result.matchedStep, user.totp_secret_enc, user.token_version).run()
    ));
    if (!written?.meta?.changes) throw new AppError(401, ERR.TWO_FA_INVALID);
  }

  function forgetPhone(hub, id, deviceId) {
    if (deviceId && hub._getKv("approval-phone:" + id) !== String(deviceId)) return;
    hub.ctx.storage.sql.exec("DELETE FROM system_kv WHERE k = ?", "approval-phone:" + id);
    hub.ctx.storage.sql.exec("DELETE FROM system_kv WHERE k = ?", "approval-proof:" + id);
    hub.phoneRequests?.delete(id);
  }

  async function mobileBinding(hub, tracker, keys, user, deviceId) {
    if (!deviceId || deviceId === "000000" || !user.totp_enabled || !user.totp_secret_enc) return null;
    const device = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare(
        "SELECT stoken_hmac, os_version FROM user_devices WHERE user_id=? AND device_id=? AND token_scope='client' AND stoken_expires_at>?"
      ).bind(user.id, deviceId, Math.floor(Date.now() / 1000)).first()
    ));
    if (!device?.stoken_hmac || !phoneOs.test(device.os_version)) return null;
    const claim = await hub._getOrLoadDeviceClaim(tracker, deviceId);
    if (!claim?.secretHmac || claim.ownerUserId !== user.id) return null;
    const proof = await hmacHex(keys.authPepperKey, JSON.stringify([
      "phone-approval-v1", user.id, user.token_version, user.totp_secret_enc, deviceId, device.stoken_hmac, claim.secretHmac
    ]));
    return { deviceId, secret: claim.secretHmac, proof };
  }

  async function pairedPhone(hub, tracker, keys, user) {
    const deviceId = hub._getKv("approval-phone:" + user.id);
    const phone = await mobileBinding(hub, tracker, keys, user, deviceId);
    return phone && timingSafeEqualStr(phone.proof, hub._getKv("approval-proof:" + user.id) || "") ? phone : null;
  }

  async function deviceProof(keys, value) {
    const secret = requireOptionalDeviceSecret(value);
    if (!secret) throw new AppError(403, ERR.FORBIDDEN);
    return hmacHex(keys.authPepperKey, secret);
  }

  async function secondFactorEmailScope(keys, user, session, token) {
    if (!user.totp_enabled || !user.totp_secret_enc || user.id !== session.user_id ||
        Number(user.password_reset_at || 0) > Number(session.created_at) ||
        Number(user.email_changed_at || 0) > Number(session.created_at)) throw new AppError(410, ERR.TWO_FA_EXPIRED);
    if (!user.has_email || !user.email_hmac || !user.email_enc) throw new AppError(409, ERR.ACCOUNT_EMAIL_REQUIRED);
    if (session.login_method === "recovery_login" && (!user.recovery_email_hmac ||
        timingSafeEqualStr(user.recovery_email_hmac, user.email_hmac))) throw new AppError(403, ERR.FORBIDDEN);
    const scope = await hmacHex(keys.authPepperKey, JSON.stringify(["login-email-factor-v1", token, user.id,
      user.email_hmac, user.token_version, user.totp_secret_enc, session.token_scope, session.device_id, session.created_at]));
    return "login-factor:" + scope;
  }

  async function sendSecondFactorEmail(hub, tracker, cfg, keys, payload) {
    const token = validateOpaqueId(payload.twoFaToken);
    const session = loginChallenge(hub, token, Date.now());
    if (session.token_scope !== payload.scope || Number(session.failed_attempts) >= 12)
      throw new AppError(403, ERR.FORBIDDEN);
    const user = await securityUser(hub, tracker, session.user_id);
    await requirePasskeySession(hub, tracker, session, token, user);
    const scopeKey = await secondFactorEmailScope(keys, user, session, token);
    const toEmail = await decryptField(keys.dataAesKey, user.email_enc, user.id);
    const now = Date.now();
    const fresh = loginChallenge(hub, token, now);
    const otpMs = Math.min(180000, cfg.ttl.otpMs, Number(fresh.expires_at) - now);
    if (otpMs < 10000 || fresh.user_id !== user.id) throw new AppError(410, ERR.TWO_FA_EXPIRED);
    limitCredentialAction(hub, "send-login-factor:" + user.id, 1, Math.max(60000, cfg.ttl.otpCooldownMs), now);
    const outcome = await hub._sendOtpEmailAfterCaptcha({ ...cfg, ttl: { ...cfg.ttl, otpMs } }, keys, {
      purpose: "login_second_factor", scopeKey, toEmail, now
    });
    if (outcome.body?.ok) {
      outcome.body.data.masked_email = maskEmailForDisplay(toEmail);
      outcome.body.data.retry_after = Math.ceil(Math.max(60000, cfg.ttl.otpCooldownMs) / 1000);
    }
    return outcome;
  }

  function activePhoneRequest(hub, userId, now) {
    const pending = hub.phoneRequests?.get(userId);
    if (!pending) return null;
    if (pending.expires <= now || pending.proof !== hub._getKv("approval-proof:" + userId)) {
      hub.phoneRequests.delete(userId);
      return null;
    }
    return pending;
  }

  async function handlePhoneAccount(hub, ctx, action, tracker) {
    const { request, cfg, keys, now } = ctx;
    const auth = hub._authorizeSecurityOp(request, cfg, {
      allowWebScope: action === "status" || action === "disable", requireUnlocked: true, countDailyOp: action !== "pending"
    });
    const { parsed } = await readJsonBody(request, 2048);
    const fields = { status: [], enable: ["device_secret", "code"], disable: ["code"],
      pending: ["device_secret"], respond: ["device_secret", "request_id", "accept", "code"] };
    validateAuthBody(parsed, fields[action]);
    const id = auth.userId;
    limitCredentialAction(hub, "phone-account:" + id + ":" + action, action === "pending" ? 60 : 20, 60000, now);
    const none = () => okJson(ERR.OK, { pending: false });
    if (action === "pending" && !activePhoneRequest(hub, id, now)) return none();
    return hub._withAuthorizedWrite(request, auth, async () => {
      const user = await securityUser(hub, tracker, id);
      if (action === "enable" || action === "disable") {
        const phone = action === "enable" ? await mobileBinding(hub, tracker, keys, user, auth.deviceId) : null;
        if (!user.totp_enabled) throw new AppError(409, ERR.TWO_FA_NOT_ENABLED);
        if (action === "enable" && (!phone || !timingSafeEqualStr(phone.secret, await deviceProof(keys, parsed.device_secret)))) {
          throw new AppError(403, ERR.FORBIDDEN);
        }
        await verifySetupFactor(hub, tracker, keys, user, parsed.code, now);
        hub._requireCurrentAuthorization(request, auth);
        forgetPhone(hub, id);
        if (phone) {
          hub._setKv("approval-proof:" + id, phone.proof);
          hub._setKv("approval-phone:" + id, phone.deviceId);
        }
        return okJson(ERR.OK, { configured: !!phone, this_device: !!phone, two_fa_enabled: true });
      }
      const phone = await pairedPhone(hub, tracker, keys, user);
      const mine = !!phone && auth.scope === "client" && auth.deviceId === phone.deviceId;
      if (action === "status") return okJson(ERR.OK, {
        configured: !!phone, this_device: mine, two_fa_enabled: !!user.totp_enabled
      });
      if (!mine || !timingSafeEqualStr(phone.secret, await deviceProof(keys, parsed.device_secret))) {
        if (action === "pending") return none();
        throw new AppError(403, ERR.FORBIDDEN);
      }
      const pending = activePhoneRequest(hub, id, Date.now());
      if (!pending || pending.state !== "pending" || pending.proof !== phone.proof) {
        if (action === "pending") return none();
        throw new AppError(410, ERR.TWO_FA_EXPIRED);
      }
      const session = loginChallenge(hub, pending.token, Date.now());
      if (session.user_id !== id || session.device_id === phone.deviceId || session.captcha_required) {
        throw new AppError(403, ERR.FORBIDDEN);
      }
      if (action === "pending") return okJson(ERR.OK, {
        pending: true, request_id: pending.id, expires_in: Math.ceil((pending.expires - Date.now()) / 1000),
        device_name: session.device_name, os_version: session.os_version,
        method: session.login_method, ip_hint: maskIpForDisplay(session.ip)
      });
      if (parsed.request_id !== pending.id || typeof parsed.accept !== "boolean") throw new AppError(400, ERR.INVALID_INPUT);
      const valid = parsed.accept && typeof parsed.code === "string" && /^\d{6}$/.test(parsed.code) &&
        timingSafeEqualStr(await hmacHex(keys.authPepperKey, "phone-number:" + pending.id + ":" + parsed.code), pending.codeHash);
      hub._requireCurrentAuthorization(request, auth);
      if (activePhoneRequest(hub, id, Date.now()) !== pending || pending.state !== "pending") {
        throw new AppError(410, ERR.TWO_FA_EXPIRED);
      }
      if (parsed.accept && !valid && ++pending.failures < 3) {
        return errJson(401, ERR.TWO_FA_INVALID, {}, { attempts_left: 3 - pending.failures });
      }
      pending.state = valid ? "approved" : "denied";
      pending.codeHash = "";
      return okJson(ERR.OK, { state: pending.state });
    });
  }

  async function handlePhoneLogin(hub, ctx, action, tracker) {
    const { request, cfg, keys, clientIp, now } = ctx;
    const { parsed } = await readJsonBody(request, 2048);
    validateAuthBody(parsed, ["two_fa_token", "device_id", "device_secret", "request_id"]);
    const token = validateOpaqueId(parsed.two_fa_token);
    const session = loginChallenge(hub, token, now);
    const id = session.user_id;
    const web = session.token_scope === "web";
    const scope = resolveRequestTokenScope(request);
    const unavailable = () => action === "options" ? okJson(ERR.OK, { available: false }) : errJson(403, ERR.FORBIDDEN);
    if (scope !== session.token_scope || requireValidDeviceId(parsed.device_id) !== session.device_id ||
        Number(session.captcha_required) || Number(session.failed_attempts) >= TWO_FA_CAPTCHA_THRESHOLD) return unavailable();
    if (web) {
      if (request.headers.get("X-Osmium-Web-Device") !== "desktop" || !isWebOsVersion(session.os_version)) return unavailable();
    } else if (!desktopOs.test(session.os_version) || session.device_id === "000000" || !session.device_secret_hmac ||
        !timingSafeEqualStr(session.device_secret_hmac, await deviceProof(keys, parsed.device_secret))) return unavailable();
    if (!hub._getKv("approval-phone:" + id)) return unavailable();
    limitCredentialAction(hub, "phone-check:" + token, 100, 60000, now);
    if (action === "cancel" || action === "status") {
      const pending = activePhoneRequest(hub, id, now);
      if (!pending || pending.token !== token || pending.id !== parsed.request_id) {
        return okJson(ERR.OK, { state: "expired" });
      }
      if (action === "cancel") {
        hub.phoneRequests.delete(id);
        return okJson(ERR.OK, { state: "cancelled" });
      }
      if (pending.state !== "approved") return okJson(ERR.OK, { state: pending.state });
      if (hub.inFlightTwoFaTokens?.has(token)) return errJson(409, ERR.CONCURRENT_OPERATION);
      (hub.inFlightTwoFaTokens ??= new Set()).add(token);
      try {
        return await hub._withUserWriteLock(id, async () => {
          const user = await securityUser(hub, tracker, id);
          const phone = await pairedPhone(hub, tracker, keys, user);
          const row = loginChallenge(hub, token, Date.now());
          if (!phone || phone.proof !== pending.proof || row.captcha_required || row.device_id === phone.deviceId ||
              activePhoneRequest(hub, id, Date.now()) !== pending || row.user_id !== id) throw new AppError(410, ERR.TWO_FA_EXPIRED);
          await requirePasskeySession(hub, tracker, row, token, user);
          if (activePhoneRequest(hub, id, Date.now()) !== pending || pending.state !== "approved") {
            throw new AppError(410, ERR.TWO_FA_EXPIRED);
          }
          consumeLogin(hub, token, row);
          const outcome = await completeTwoFa(hub, tracker, cfg, keys, row, user, false, () => {
            if (pending.expires <= Date.now() || hub._getKv("approval-proof:" + id) !== phone.proof) {
              throw new AppError(410, ERR.TWO_FA_EXPIRED);
            }
          });
          return new Response(JSON.stringify(outcome.body), { status: outcome.status, headers: API_SECURITY_HEADERS });
        });
      } finally {
        hub.inFlightTwoFaTokens.delete(token);
      }
    }
    if (action === "options") limitCredentialAction(hub, "phone-options:" + id, 20, 60000, now);
    return hub._withUserWriteLock(id, async () => {
      const user = await securityUser(hub, tracker, id);
      const phone = await pairedPhone(hub, tracker, keys, user);
      if (!phone || phone.deviceId === session.device_id || phone.secret === session.device_secret_hmac) return unavailable();
      if (action === "options") return okJson(ERR.OK, { available: true });
      const existing = activePhoneRequest(hub, id, Date.now());
      if (existing?.state === "denied" && existing.token === token) throw new AppError(403, ERR.FORBIDDEN);
      if (existing && existing.state !== "denied") throw new AppError(409, ERR.CONCURRENT_OPERATION);
      limitCredentialAction(hub, "phone-prompt:" + id, 1, 30000, now);
      limitCredentialAction(hub, "phone-daily:" + id, 6, 900000, now);
      limitCredentialAction(hub, "phone-origin:" + clientIp, 120, 60000, now);
      const code = randomInt(1000000).toString().padStart(6, "0");
      const requestId = toBase64Url(randomBytes(24));
      const codeHash = await hmacHex(keys.authPepperKey, "phone-number:" + requestId + ":" + code);
      const fresh = loginChallenge(hub, token, Date.now());
      if (fresh.captcha_required || fresh.user_id !== id || fresh.expires_at <= Date.now() + 5000) {
        throw new AppError(410, ERR.TWO_FA_EXPIRED);
      }
      const requests = boundedChallenges(hub, "phoneRequests", now);
      if (requests.size >= 4096) throw new AppError(429, ERR.RATE_LIMITED);
      const expires = Math.min(Number(fresh.expires_at), now + phoneLifetime);
      requests.set(id, { id: requestId, token, proof: phone.proof, codeHash, state: "pending", failures: 0, expires });
      const entry = hub.devices.get(phone.deviceId);
      if (entry?.ws && entry.info?.userId === id && !entry.info.accountLocked && entry.info.tokenScope !== "web") {
        sendJson(entry.ws, { type: "phone_approval_requested" });
      }
      return okJson(ERR.OK, { request_id: requestId, code, expires_in: Math.ceil((expires - Date.now()) / 1000) });
    });
  }

  function consumeLogin(hub, token, session) {
    if (Number(session.expires_at) <= Date.now()) throw new AppError(410, ERR.TWO_FA_EXPIRED);
    const deleted = hub.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE token = ?", token);
    if (!Number(deleted.rowsWritten)) throw new AppError(410, ERR.TWO_FA_EXPIRED);
    if (hub.phoneRequests?.get(session.user_id)?.token === token) hub.phoneRequests.delete(session.user_id);
    hub.passkeySessions?.delete(token);
  }

  async function completeTwoFa(hub, tracker, cfg, keys, sess, user, legacyClient, authorize) {
    const scope = sess.token_scope === "web" || isWebOsVersion(sess.os_version) ? "web" : "client";
    const result = await hub._issueSessionForDevice(tracker, cfg, keys, user, {
      agreementsAccepted: !legacyClient, deviceId: String(sess.device_id || "000000"),
      deviceName: String(sess.device_name || "Osmium PC"), osVersion: String(sess.os_version || "Windows"),
      ip: String(sess.ip || "unknown"), eventType: "login_2fa", loginMethod: sess.login_method || "login_2fa",
      tokenScope: scope, deviceSecretHmac: String(sess.device_secret_hmac || ""), authorize
    });
    if (!result.ok) return { status: result.status, body: { ok: false, code: result.code } };
    if (sess.login_method === "login_key" && sess.login_key_id) {
      hub.ipRateMap.delete("login-key-factor:" + user.id);
      hub.loginKeyFailMap?.delete(sess.ip);
      if (sess.login_key_hmac) hub._clearInlineTotpFailure(sess.login_key_hmac);
      try {
        await hub._execD1(
          tracker,
          async () => tracker.recordResult(
            await hub.env.DB.prepare("UPDATE user_login_keys SET last_used_at = ? WHERE id = ? AND user_id = ?")
              .bind(Date.now(), String(sess.login_key_id), String(user.id)).run()
          )
        );
      } catch (error) {
        console.warn("[LoginTicket] login key usage update failed after issued session", diagnosticLabel(error));
      }
    }
    return { status: 200, body: { ok: true, code: ERR.OK, data: result.data } };
  }

  function credentialBytes(input, min, max) {
    if (typeof input !== "string" || input.length > Math.ceil(max * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(input)) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    const data = Buffer.from(input, "base64url");
    if (data.length < min || data.length > max || data.toString("base64url") !== input) throw new AppError(400, ERR.INVALID_INPUT);
    return data;
  }

  function checkedKey(key) {
    if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") return key;
    if (key.asymmetricKeyType === "rsa" && [2048, 3072, 4096].includes(key.asymmetricKeyDetails?.modulusLength) &&
        key.asymmetricKeyDetails?.publicExponent === 65537n) return key;
    throw new AppError(400, ERR.INVALID_INPUT);
  }

  function devicePublicKey(input) {
    const data = credentialBytes(input, 65, 128);
    if (data.length === 65 && data[0] === 4) {
      return checkedKey(createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256",
        x: data.subarray(1, 33).toString("base64url"), y: data.subarray(33).toString("base64url") } }));
    }
    const key = checkedKey(createPublicKey({ format: "der", type: "spki", key: data }));
    if (key.asymmetricKeyType !== "ec" || !key.export({ type: "spki", format: "der" }).equals(data)) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    return key;
  }

  function webauthnPublicKey(data, extensions) {
    const invalid = () => { throw new AppError(400, ERR.INVALID_INPUT); };
    let offset = 0;
    function take(count) {
      if (offset + count > data.length) invalid();
      offset += count;
      return data.subarray(offset - count, offset);
    }
    function parameter() {
      const head = take(1)[0];
      const type = head >> 5;
      const size = head & 31;
      if (type > 2 || size > 25) invalid();
      const n = size < 24 ? size : size === 24 ? take(1)[0] : take(2).readUInt16BE();
      if (type === 2) return take(n);
      return type === 1 ? -1 - n : n;
    }
    const first = take(1)[0];
    if (first !== 0xa4 && first !== 0xa5) invalid();
    const params = new Map();
    for (let i = 0; i < (first & 31); i++) {
      const label = parameter();
      if (![1, 3, -1, -2, -3].includes(label) || params.has(label)) invalid();
      params.set(label, parameter());
    }
    if (extensions ? offset >= data.length || data[offset] >> 5 !== 5 : offset !== data.length) invalid();
    const encoded = (label, lengths) => {
      const value = params.get(label);
      if (!Buffer.isBuffer(value) || !lengths.includes(value.length)) invalid();
      return value.toString("base64url");
    };
    if (params.get(1) === 2 && params.get(3) === -7 && params.get(-1) === 1) {
      return checkedKey(createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256",
        x: encoded(-2, [32]), y: encoded(-3, [32]) } }));
    }
    if (params.get(1) === 3 && params.get(3) === -257 && first === 0xa4) {
      return checkedKey(createPublicKey({ format: "jwk", key: { kty: "RSA",
        n: encoded(-1, [256, 384, 512]), e: encoded(-2, [3]) } }));
    }
    invalid();
  }

  function webauthnData(flow, body, registration) {
    const client = credentialBytes(body.client_data, 16, 4096);
    const info = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(client));
    const auth = credentialBytes(body.authenticator_data, 37, 4096);
    const rpHash = createHash("sha256").update(flow.rpId).digest();
    const flags = auth[32];
    if (!isPlainObject(info) || info.origin !== flow.origin || info.challenge !== flow.challenge ||
        info.type !== (registration ? "webauthn.create" : "webauthn.get") ||
        (info.crossOrigin !== undefined && info.crossOrigin !== false) || info.topOrigin !== undefined ||
        !rpHash.equals(auth.subarray(0, 32)) || (flags & 5) !== 5 || !!(flags & 64) !== registration ||
        ((flags & 16) && !(flags & 8))) throw new AppError(403, ERR.FORBIDDEN);
    const output = { counter: auth.readUInt32BE(33), backupEligible: !!(flags & 8), backedUp: !!(flags & 16) };
    if (registration) {
      if (auth.length < 56) throw new AppError(400, ERR.INVALID_INPUT);
      const length = auth.readUInt16BE(53);
      const id = credentialBytes(body.credential_id, 1, 1023);
      if (length !== id.length || !auth.subarray(55, 55 + length).equals(id)) throw new AppError(400, ERR.INVALID_INPUT);
      output.key = webauthnPublicKey(auth.subarray(55 + length), !!(flags & 128));
    } else {
      if (flags & 128 ? auth.length < 38 || auth[37] >> 5 !== 5 : auth.length !== 37) throw new AppError(400, ERR.INVALID_INPUT);
      output.message = Buffer.concat([auth, createHash("sha256").update(client).digest()]);
    }
    return output;
  }

  function checkDeviceSignature(flow, key, signature) {
    const bytes = credentialBytes(signature, 64, 80);
    const options = bytes.length === 64 ? { key, dsaEncoding: "ieee-p1363" } : key;
    return verifySignature("sha256", Buffer.from(flow.input, "base64url"), options, bytes);
  }

  function getEnrollment(flow, parsed) {
    try {
      let info;
      if (flow.kind === "device") {
        const key = devicePublicKey(parsed.public_key);
        if (flow.credential !== parsed.credential_id || !checkDeviceSignature(flow, key, parsed.signature)) {
          throw new AppError(403, ERR.FORBIDDEN);
        }
        info = { key };
      } else {
        info = webauthnData(flow, parsed, true);
      }
      return {
        kind: flow.kind, name: flow.name, id: parsed.credential_id, handle: flow.handle, rp: flow.rpId,
        spki: info.key.export({ type: "spki", format: "der" }).toString("base64url"),
        counter: info.counter || 0, backupEligible: !!info.backupEligible, backedUp: !!info.backedUp
      };
    } catch {
      throw new AppError(400, ERR.LOGIN_KEY_INVALID);
    }
  }

  function verifyPasskey(flow, parsed, record) {
    try {
      if (flow.kind !== record.kind || record.id !== parsed.credential_id || flow.rpId !== record.rp) return false;
      const key = checkedKey(createPublicKey({ type: "spki", format: "der", key: Buffer.from(record.spki, "base64url") }));
      if (flow.kind === "device") return checkDeviceSignature(flow, key, parsed.signature);
      const result = webauthnData(flow, parsed, false);
      if (record.handle !== parsed.user_handle || result.backupEligible !== record.backupEligible ||
          ((result.counter || record.counter) && result.counter <= record.counter)) return false;
      if (!verifySignature("sha256", result.message, key, credentialBytes(parsed.signature, 8, 512))) return false;
      record.counter = result.counter;
      record.backedUp = result.backedUp;
      return true;
    } catch {
      return false;
    }
  }

  function passkeyMode(request, scope, parsed) {
    if (scope === "client" && parsed.kind === "device") return { kind: "device", rpId: "", origin: "" };
    if (parsed.kind !== "webauthn") throw new AppError(400, ERR.INVALID_INPUT);
    const origin = scope === "web" ? request.headers.get("X-Osmium-Passkey-Origin") : passkeyOrigin;
    if (!isWebClientOrigin(origin)) throw new AppError(403, ERR.FORBIDDEN);
    return { kind: "webauthn", rpId: new URL(origin).hostname, origin };
  }

  function beginPasskey(hub, now, flow) {
    const entries = boundedChallenges(hub, "passkeyChallenges", now);
    if (entries.size >= 4096) throw new AppError(429, ERR.RATE_LIMITED);
    const challengeId = toBase64Url(randomBytes(24));
    const challenge = toBase64Url(randomBytes(32));
    const input = Buffer.from("Osmium device key v1\n" + flow.action + "\n" + challenge).toString("base64url");
    entries.set(challengeId, { ...flow, challenge, input, expires: now + 120000 });
    return okJson(ERR.OK, {
      challenge_id: challengeId, challenge, signing_input: flow.kind === "device" ? input : undefined,
      user_handle: flow.handle, user_name: flow.userName, credential_id: flow.credential, exclude: flow.exclude,
      rp_id: flow.rpId, origin: flow.origin, expires_in: 120
    });
  }

  function takePasskey(hub, ctx, body, scope, action, auth) {
    const challengeId = validateOpaqueId(body.challenge_id);
    const flow = hub.passkeyChallenges?.get(challengeId);
    if (!flow || flow.expires <= Date.now() || flow.action !== action || flow.scope !== scope ||
        (scope === "web" && ctx.request.headers.get("X-Osmium-Passkey-Origin") !== flow.origin) ||
        (auth && (flow.owner !== auth.userId || flow.deviceId !== auth.deviceId))) throw new AppError(410, ERR.LOGIN_KEY_INVALID);
    hub.passkeyChallenges.delete(challengeId);
    credentialBytes(body.credential_id, 1, 1023);
    return flow;
  }

  async function credentialIndex(keys, kind, id) {
    return "pk1:" + await hmacHex(keys.authPepperKey, "passkey:" + kind + ":" + id);
  }

  async function requirePasskeySession(hub, tracker, session, token, user) {
    if (session.login_method !== "passkey" && session.login_method !== "login_key") return;
    const grant = hub.passkeySessions?.get(token);
    if (!grant || grant.expires <= Date.now() || grant.version !== user.token_version || grant.owner !== user.id) {
      throw new AppError(410, ERR.TWO_FA_EXPIRED);
    }
    const row = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare("SELECT id FROM user_login_keys WHERE id=? AND user_id=? AND key_prefix=?")
        .bind(grant.id, user.id, grant.prefix ?? passkeyPrefix).first()
    ));
    if (!row) throw new AppError(410, ERR.TWO_FA_EXPIRED);
    if (session.login_method === "login_key") {
      session.login_key_id = String(grant.id);
      session.login_key_hmac = grant.keyHmac;
    }
  }

  async function passkeyRows(hub, tracker, keys, id) {
    const rows = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare(
        "SELECT id, name_enc, created_at, last_used_at FROM user_login_keys WHERE user_id=? AND key_prefix=? ORDER BY created_at DESC"
      ).bind(id, passkeyPrefix).all()
    ));
    const result = [];
    for (const row of rows.results || []) {
      const record = JSON.parse(await decryptField(keys.dataAesKey, row.name_enc, id + ":" + row.id));
      result.push({ id: row.id, name: record.name, kind: record.kind, credential_id: record.id, rp: record.rp,
        backup_eligible: record.backupEligible, created_at: Number(row.created_at), last_used_at: Number(row.last_used_at) });
    }
    return result;
  }

  async function renamePasskey(hub, tracker, request, auth, keys, parsed) {
    const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
    if (!name || name.length > 40 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name))
      throw new AppError(400, ERR.INVALID_INPUT);
    const owner = auth.userId;
    const row = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare("SELECT name_enc FROM user_login_keys WHERE id=? AND user_id=? AND key_prefix=?")
        .bind(parsed.id, owner, passkeyPrefix).first()
    ));
    if (!row) throw new AppError(404, ERR.LOGIN_KEY_INVALID);
    const context = owner + ":" + parsed.id;
    const record = JSON.parse(await decryptField(keys.dataAesKey, row.name_enc, context));
    if (record.name !== name) {
      record.name = name;
      const encrypted = await encryptField(keys.dataAesKey, JSON.stringify(record), context);
      hub._requireCurrentAuthorization(request, auth);
      const updated = await hub._execD1(tracker, async () => tracker.recordResult(
        await hub.env.DB.prepare("UPDATE user_login_keys SET name_enc=? WHERE id=? AND user_id=? AND key_prefix=? AND name_enc=?")
          .bind(encrypted, parsed.id, owner, passkeyPrefix, row.name_enc).run()
      ));
      if (!updated?.meta?.changes) throw new AppError(409, ERR.LOGIN_KEY_INVALID);
    }
    return okJson(ERR.OK, { id: parsed.id, name });
  }

  async function handlePasskeyAccount(hub, ctx, action, tracker) {
    const { request, cfg, keys, now } = ctx;
    const auth = hub._authorizeSecurityOp(request, cfg, { allowWebScope: true, requireUnlocked: true });
    const id = auth.userId;
    const { parsed } = await readJsonBody(request, 16384);
    const fields = { options: ["name", "kind", "password", "code"],
      register: ["challenge_id", "credential_id", "public_key", "signature", "client_data", "authenticator_data"],
      list: [], rename: ["id", "name"], remove: ["id"] };
    validateAuthBody(parsed, fields[action]);
    if ((action === "rename" || action === "remove") && (typeof parsed.id !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(parsed.id)))
      throw new AppError(400, ERR.INVALID_INPUT);
    limitCredentialAction(hub, "passkey-account:" + action + ":" + id, action === "list" ? 60 : 12, 60000, now);
    return hub._withAuthorizedWrite(request, auth, async () => {
      const user = await securityUser(hub, tracker, id);
      if (action === "list") {
        const items = await passkeyRows(hub, tracker, keys, id);
        return okJson(ERR.OK, { keys: items, two_fa_enabled: !!user.totp_enabled });
      }
      if (action === "rename") return renamePasskey(hub, tracker, request, auth, keys, parsed);
      if (action === "remove") {
        await hub._execD1(tracker, async () => tracker.recordResult(
          await hub.env.DB.prepare("DELETE FROM user_login_keys WHERE user_id=? AND id=? AND key_prefix=?")
            .bind(id, parsed.id, passkeyPrefix).run()
        ));
        return okJson(ERR.OK, { deleted: true });
      }
      const count = await hub._execD1(tracker, async () => tracker.recordResult(
        await hub.env.DB.prepare("SELECT COUNT(*) AS n FROM user_login_keys WHERE user_id=?").bind(id).first()
      ));
      if (Number(count.n) >= LOGIN_KEY_MAX_COUNT) throw new AppError(403, ERR.LOGIN_KEY_LIMIT_EXCEEDED);
      const account = await hmacHex(keys.authPepperKey, JSON.stringify([
        id, auth.deviceId, user.token_version, user.password_enc, user.totp_secret_enc
      ]));
      if (action === "options") {
        const mode = passkeyMode(request, auth.scope, parsed);
        const name = sanitizeLoginKeyName(parsed.name || "Osmium", cfg.locale);
        if (!user.password_enc || !user.has_password) throw new AppError(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
        const password = validatePassword(parsed.password);
        const stored = await decryptField(keys.dataAesKey, user.password_enc, id);
        const check = await hub._verifyAccountPasswordWithLimit(id, password, stored, keys.authPepperKey, now);
        if (!check.ok) return errJson(check.status, check.code, check.retryAfterSec ? { "Retry-After": String(check.retryAfterSec) } : {});
        if (user.totp_enabled) await verifySetupFactor(hub, tracker, keys, user, parsed.code, now);
        const exclude = (await passkeyRows(hub, tracker, keys, id))
          .filter(key => key.kind === "webauthn" && key.rp === mode.rpId).map(key => key.credential_id);
        const handle = Buffer.from(await hmacHex(keys.authPepperKey, "passkey-owner:" + mode.rpId + ":" + id), "hex").toString("base64url");
        const label = await decryptField(keys.dataAesKey, user.username_enc, id);
        hub._requireCurrentAuthorization(request, auth);
        return beginPasskey(hub, now, { ...mode, action: "register", name, owner: id, handle, exclude,
          scope: auth.scope, deviceId: auth.deviceId, account, userName: String(label).slice(0, 36) + " - " + handle.slice(0, 6),
          credential: mode.kind === "device" ? toBase64Url(randomBytes(32)) : undefined });
      }
      const flow = takePasskey(hub, ctx, parsed, auth.scope, "register", auth);
      if (!timingSafeEqualStr(flow.account, account)) throw new AppError(403, ERR.FORBIDDEN);
      const record = getEnrollment(flow, parsed);
      const keyId = crypto.randomUUID();
      const encrypted = await encryptField(keys.dataAesKey, JSON.stringify(record), id + ":" + keyId);
      const index = await credentialIndex(keys, flow.kind, record.id);
      hub._requireCurrentAuthorization(request, auth);
      const wrote = await hub._execD1(tracker, async () => tracker.recordResult(
        await hub.env.DB.prepare(
          "INSERT INTO user_login_keys (id,user_id,name_enc,key_hmac,key_prefix,created_at,last_used_at) VALUES (?,?,?,?,?,?,0) ON CONFLICT(key_hmac) DO NOTHING"
        ).bind(keyId, id, encrypted, index, passkeyPrefix, now).run()
      ));
      if (!wrote?.meta?.changes) throw new AppError(409, ERR.LOGIN_KEY_INVALID);
      return okJson(ERR.OK, { id: keyId, name: record.name, backup_eligible: record.backupEligible }, 201);
    });
  }

  async function handlePasskeyLogin(hub, ctx, action, tracker) {
    const { request, cfg, keys, clientIp, now } = ctx;
    const { parsed } = await readJsonBody(request, 16384);
    if (action === "options") {
      validateAuthBody(parsed, ["kind", "device_id", "device_name", "os_version", "device_secret"]);
      const deviceId = requireValidDeviceId(parsed.device_id);
      const scope = resolveRequestTokenScope(request, requireOptionalString(parsed.os_version));
      const mode = passkeyMode(request, scope, parsed);
      const osVersion = scope === "web" ? "Web" : sanitizeDeviceText(requireOptionalString(parsed.os_version), "", 64);
      if (scope === "client" && !desktopOs.test(osVersion) && !phoneOs.test(osVersion)) throw new AppError(400, ERR.INVALID_INPUT);
      const deviceName = sanitizeDeviceText(requireOptionalString(parsed.device_name), "Osmium", 64);
      const deviceSecretHmac = scope === "web" ? "" : await deviceProof(keys, parsed.device_secret);
      return beginPasskey(hub, now, { ...mode, action: "login", deviceId, deviceName, osVersion, scope, deviceSecretHmac });
    }
    validateAuthBody(parsed, ["challenge_id", "credential_id", "client_data", "authenticator_data", "signature", "user_handle"]);
    const flow = takePasskey(hub, ctx, parsed, resolveRequestTokenScope(request), "login");
    const index = await credentialIndex(keys, flow.kind, parsed.credential_id);
    const owner = await hub._execD1(tracker, async () => tracker.recordResult(
      await hub.env.DB.prepare("SELECT user_id FROM user_login_keys WHERE key_hmac=? AND key_prefix=?")
        .bind(index, passkeyPrefix).first()
    ));
    if (!owner) throw new AppError(401, ERR.LOGIN_KEY_INVALID);
    const id = owner.user_id;
    return hub._withUserWriteLock(id, async () => {
      const row = await hub._execD1(tracker, async () => tracker.recordResult(
        await hub.env.DB.prepare("SELECT id, name_enc FROM user_login_keys WHERE key_hmac=? AND key_prefix=? AND user_id=?")
          .bind(index, passkeyPrefix, id).first()
      ));
      if (!row) throw new AppError(401, ERR.LOGIN_KEY_INVALID);
      const record = JSON.parse(await decryptField(keys.dataAesKey, row.name_enc, id + ":" + row.id));
      if (!verifyPasskey(flow, parsed, record)) throw new AppError(401, ERR.LOGIN_KEY_INVALID);
      const user = await securityUser(hub, tracker, id);
      const encrypted = await encryptField(keys.dataAesKey, JSON.stringify(record), id + ":" + row.id);
      const updated = await hub._execD1(tracker, async () => tracker.recordResult(
        await hub.env.DB.prepare("UPDATE user_login_keys SET last_used_at=?, name_enc=? WHERE id=? AND user_id=? AND name_enc=?")
          .bind(now, encrypted, row.id, id, row.name_enc).run()
      ));
      if (!updated?.meta?.changes || flow.expires <= Date.now()) throw new AppError(401, ERR.LOGIN_KEY_INVALID);
      if (user.totp_enabled) {
        if (!user.totp_secret_enc) throw new AppError(403, ERR.FORBIDDEN);
        const grants = boundedChallenges(hub, "passkeySessions", now);
        if (grants.size >= 4096) throw new AppError(429, ERR.RATE_LIMITED);
        const token = toBase64Url(randomBytes(24));
        const expires = now + TWO_FA_LOGIN_TTL_MS;
        hub.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?", now);
        hub.ctx.storage.sql.exec(
          "INSERT INTO two_fa_login_sessions (login_method, token, user_id, device_id, device_name, os_version, ip, failed_attempts, captcha_required, token_scope, device_secret_hmac, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)",
          "passkey", token, id, flow.deviceId, flow.deviceName, flow.osVersion, clientIp, flow.scope, flow.deviceSecretHmac, now, expires
        );
        grants.set(token, { owner: id, id: row.id, version: user.token_version, expires });
        return okJson(ERR.TWO_FA_REQUIRED, { two_fa_token: token, expires_in: TWO_FA_LOGIN_TTL_MS / 1000 }, 202);
      }
      const issued = await hub._issueSessionForDevice(tracker, cfg, keys, user, {
        agreementsAccepted: true, deviceId: flow.deviceId, deviceName: flow.deviceName, osVersion: flow.osVersion,
        deviceSecretHmac: flow.deviceSecretHmac, ip: clientIp, eventType: "passkey", tokenScope: flow.scope
      });
      return issued.ok ? okJson(ERR.OK, issued.data) : errJson(issued.status, issued.code);
    });
  }

  const factorRoutes = [
    [/^\/api\/account\/2fa\/phone\/(status|enable|disable|pending|respond)$/, handlePhoneAccount],
    [/^\/api\/auth\/login\/2fa\/phone\/(options|request|status|cancel)$/, handlePhoneLogin],
    [/^\/api\/account\/passkeys\/(list|options|register|rename|remove)$/, handlePasskeyAccount],
    [/^\/api\/auth\/login\/passkey\/(options|verify)$/, handlePasskeyLogin]
  ];

  async function handleFactorRoute(hub, context) {
    const { pathname, method, cfg, clientIp, now, legacyClient } = context;
    for (const [pattern, handler] of factorRoutes) {
      const match = pattern.exec(pathname);
      if (!match) continue;
      if (method !== "POST") return errJson(405, ERR.INVALID_INPUT);
      if (legacyClient) return errJson(426, ERR.VERSION_UNSUPPORTED);
      if (handler === handlePasskeyLogin || handler === handlePhoneLogin) {
        hub._preFlightCheck(cfg, "factor:" + pathname + ":" + clientIp, handler === handlePasskeyLogin ? 90 : 1200, 60000, now);
      }
      const tracker = new D1UsageTracker();
      try {
        return await handler(hub, context, match[1], tracker);
      } finally {
        hub._recordTracker(tracker, false);
      }
    }
    return null;
  }

  var isolateKeyCache =   new Map();

  async function getKeyRing(appSecret) {
    const cached = isolateKeyCache.get(appSecret);
    if (cached) return cached;
    const baseKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(appSecret),
      "HKDF",
      false,
      ["deriveKey"]
    );
    const derive =   __name2((info, algorithm, usages) => crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode("osmium-worker:salt:v1"),
        info: encoder.encode(info)
      },
      baseKey,
      algorithm,
      false,
      usages
    ), "derive");
    const [dataAesKey, emailHmacKey, authPepperKey, qrSignKey] = await Promise.all([
      derive("d1-field-aes-gcm-256", {
        name: "AES-GCM",
        length: 256
      }, ["encrypt", "decrypt"]),
      derive("d1-email-blind-index-hmac", {
        name: "HMAC",
        hash: "SHA-256",
        length: 256
      }, ["sign", "verify"]),
      derive("auth-pepper-hmac-sha256", {
        name: "HMAC",
        hash: "SHA-256",
        length: 256
      }, ["sign", "verify"]),
      derive("qr-login-url-hmac-sha256", {
        name: "HMAC",
        hash: "SHA-256",
        length: 256
      }, ["sign", "verify"])
    ]);
    const ring = {
      dataAesKey,
      emailHmacKey,
      authPepperKey,
      qrSignKey
    };
    if (isolateKeyCache.size > 4) isolateKeyCache.clear();
    isolateKeyCache.set(appSecret, ring);
    return ring;
  }

  async function hmacHex(hmacKey, data) {
    const sig = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(data));
    return toHex(new Uint8Array(sig));
  }

  async function hmacBase64Url(hmacKey, data) {
    const sig = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(data));
    return toBase64Url(new Uint8Array(sig));
  }

  async function hmacSha256RawHex(secret, data) {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      {
        name: "HMAC",
        hash: "SHA-256"
      },
      false,
      ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
    return toHex(new Uint8Array(sig));
  }

  async function encryptField(aesKey, plaintext, aad = "") {
    const iv = randomBytes(12);
    const cipherBuf = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: aad ? encoder.encode(aad) : void 0,
        tagLength: 128
      },
      aesKey,
      encoder.encode(String(plaintext))
    );
    return `v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(cipherBuf))}`;
  }

  async function decryptField(aesKey, encoded, aad = "") {
    if (typeof encoded !== "string") throw new Error("Invalid ciphertext.");
    const parts = encoded.split(":");
    if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Unsupported ciphertext format.");
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64Url(parts[1]),
        additionalData: aad ? encoder.encode(aad) : void 0,
        tagLength: 128
      },
      aesKey,
      fromBase64Url(parts[2])
    );
    return decoder.decode(plainBuf);
  }

  async function derivePassword(password, pepperKey, salt, iterations) {
    if (verificationState.passwordChecks >= 64) throw new AppError(429, ERR.RATE_LIMITED);
    verificationState.passwordChecks++;
    try {
      const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
      const derived = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
      return new Uint8Array(await crypto.subtle.sign("HMAC", pepperKey, derived));
    } finally {
      verificationState.passwordChecks--;
    }
  }

  async function hashPassword(password, pepperKey, iterations = 1e5) {
    const salt = randomBytes(16);
    const peppered = await derivePassword(password, pepperKey, salt, iterations);
    return `v1$${iterations}$${toBase64Url(salt)}$${toBase64Url(peppered)}`;
  }

  const DUMMY_PASSWORD_HASH = `v1$100000$${toBase64Url(new Uint8Array(16))}$${toBase64Url(new Uint8Array(32))}`;

  function evictOldestEntries(map, maxSize) {
    if (map.size <= maxSize) return;
    const drop = Math.max(1, Math.floor(map.size / 4));
    let removed = 0;
    for (const k of map.keys()) {
      map.delete(k);
      if (++removed >= drop) break;
    }
  }

  async function verifyPassword(password, storedHash, pepperKey) {
    if (typeof storedHash !== "string") return false;
    const parts = storedHash.split("$");
    if (parts.length !== 4 || parts[0] !== "v1") return false;
    const iterations = Number(parts[1]);
    if (!Number.isSafeInteger(iterations) || iterations < 1e3 || iterations > 1e5) return false;
    let salt, expected;
    try {
      salt = fromBase64Url(parts[2]);
      expected = fromBase64Url(parts[3]);
    } catch {
      return false;
    }
    if (salt.byteLength !== 16 || expected.byteLength !== 32) return false;
    const actual = await derivePassword(password, pepperKey, salt, iterations);
    return actual.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(actual, expected);
  }

  function escapeHtmlAttr(val) {
    return String(val).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function safeJsonForScript(val) {
    return JSON.stringify(val).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  }

  const incomingActions = new Set(["register_send_code", "reset_send_code", "recovery_login_send_code",
    "login_2fa_send_code", "login_key_send_code", "change_email_send_code", "set_password_send_code",
    "bind_recovery_email_send_code", "remove_recovery_email_send_code", "account_lock_send_code", "account_unlock_send_code"]);

  function incomingPage(challengeId, token, session) {
    const nonce = toBase64Url(randomBytes(16));
    const address = "verify@mail.osmiumremote.org";
    const language = matchLanguage(session.language) ?? "zh-CN";
    const label = key => escapeHtmlAttr(t(language, key));
    const purpose = t(language, otpPurpose(session.data.purpose));
    const sender = escapeHtmlAttr(maskEmailForDisplay(session.email));
    const instructions = label("mailHow").replace("{sender}", () => "<b>" + sender + "</b>");
    const clientLabels = keys => safeJsonForScript(Object.fromEntries(keys.map(key => [key, t(language, key)])));
    const html = `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${label("mailCheck")} - Osmium</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--fg:#16202b;--bg:#fff;--sub:#52606f;--accent:#1262a0;--soft:#eef5fb;--error:#b22726}
@media(prefers-color-scheme:dark){:root{--fg:#f5f6fc;--bg:#1c1d22;--sub:#bec6d1;--accent:#9bccff;--soft:#2b3544;--error:#ffadab}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 system-ui,sans-serif}
main{padding:18px 20px;max-width:450px;margin:auto}h1{font-size:19px;margin:0 0 7px}p{margin:7px 0;color:var(--sub)}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--soft);margin:9px 0;padding:8px 10px;border-radius:11px}
b{font-weight:600;overflow-wrap:anywhere;user-select:all}#digits{font:600 24px/1.3 ui-monospace,monospace;letter-spacing:.12em}
button{cursor:pointer;font:inherit;border:0;color:var(--accent);background:transparent;min-height:36px;max-width:48%;overflow-wrap:anywhere;font-weight:600}
button:disabled{opacity:.55}#next{background:#1469ad;border-radius:10px;color:white;width:100%;max-width:none;min-height:41px}
#error{color:var(--error)}#status{font-weight:500}small{color:var(--sub)}[hidden]{display:none!important}
</style></head><body><main>
<h1>${escapeHtmlAttr(purpose)}</h1>
<p>${instructions}</p>
<div class="row"><b id="receiver">${address}</b><button data-copy="receiver">${label("copyAddress")}</button></div>
<div class="row"><b id="digits">${session.digits}</b><button data-copy="digits">${label("copyDigits")}</button></div>
<small>${label("mailCaution")} <span id="remaining"></span></small>
<p role="status" id="status">${label("waitMail")}</p>
<p id="error" role="alert" hidden></p>
<form id="mail" method="post" action="/captcha/${escapeHtmlAttr(challengeId)}/mail">
<input type="hidden" name="token" value="${escapeHtmlAttr(token)}"><input id="action" type="hidden" name="action" value="status">
<button id="next" type="submit" disabled>${label("waiting")}</button>
</form>
</main><script nonce="${nonce}">
const form=document.getElementById("mail"), next=document.getElementById("next"), op=document.getElementById("action");
const info=document.getElementById("status"), error=document.getElementById("error");
const until=Date.now()+${Math.max(0, session.until - Date.now())};
const messages=${clientLabels(["empty", "length", "format", "multiple", "wrong"])};
const ui=${clientLabels(["copied", "holdCopy", "expired", "again", "copyReturn", "gotMail", "retryCaptcha", "retryMail",
      "notReceived", "waitError", "writeDown", "returnNow"])};
let done=false, timer, busy=false;
async function copy(id){
  const el=document.getElementById(id);
  try {await navigator.clipboard.writeText(el.textContent);return true;} catch {}
  const selection=window.getSelection(),range=document.createRange();
  range.selectNodeContents(el);selection.removeAllRanges();selection.addRange(range);
  try{return document.execCommand("copy");}catch{return false;}
}
document.querySelectorAll("[data-copy]").forEach(btn=>btn.onclick=async()=>{
  const label=btn.textContent;btn.textContent=await copy(btn.dataset.copy)?ui.copied:ui.holdCopy;
  setTimeout(()=>btn.textContent=label,1500);
});
function expire(){
  done=true;clearTimeout(timer);next.disabled=true;next.textContent=ui.expired;
  error.hidden=true;info.textContent=ui.again;
}
function clock(){
  const n=Math.max(0,Math.ceil((until-Date.now())/1000));
  document.getElementById("remaining").textContent=Math.floor(n/60)+":"+String(n%60).padStart(2,"0");
  if(!n) expire();
}
async function poll(){
  if(done || busy)return;
  busy=true;
  try{
    const r=await fetch(form.getAttribute("action"),{method:"POST",cache:"no-store",credentials:"omit",body:new URLSearchParams(new FormData(form))});
    if(r.status===410||r.status===403)return expire();
    if(!r.ok)throw Error();
    const state=(await r.json()).data.state;
    if(done)return;
    if(state==="verified"){
      done=true;op.value="finish";next.disabled=false;next.textContent=ui.copyReturn;
      info.textContent=ui.gotMail;
    }else if(Object.prototype.hasOwnProperty.call(messages,state)){
      done=true;op.value="retry";next.disabled=false;next.textContent=ui.retryCaptcha;
      info.textContent=ui.retryMail;
      error.textContent=messages[state];error.hidden=false;
    }else info.textContent=ui.notReceived;
  }catch{if(!done)info.textContent=ui.waitError;}
  finally{busy=false;if(!done)timer=setTimeout(poll,3000);}
}
form.onsubmit=async e=>{
  e.preventDefault();if(next.disabled||op.value==="status")return;
  next.disabled=true;
  if(op.value==="finish"&&!(await copy("digits"))&&next.dataset.ready!=="1"){
    info.textContent=ui.writeDown;next.textContent=ui.returnNow;
    next.dataset.ready="1";next.disabled=false;return;
  }
  form.submit();
};
clock();setInterval(clock,1000);timer=setTimeout(poll,1500);
document.addEventListener("visibilitychange",()=>{if(!document.hidden){clearTimeout(timer);poll();}});
</script></body></html>`;
    return new Response(html, { headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY"
    } });
  }

  async function issueIncoming(hub, keys, challenge, session, previous = null) {
    for (let i = 0; i < 4; i++) {
      const digits = generateNumericOtp6();
      if (session.digits === digits) continue;
      session.digits = digits;
      const sealed = await encryptField(keys.dataAesKey, JSON.stringify(session), "inbound:" + challenge);
      const token = hub.env.INBOUND_MAIL.begin(session.email, session.digits, challenge, session.until, sealed, previous);
      if (token) return incomingPage(challenge, token, session);
      if (previous && previous.item.until <= Date.now()) break;
    }
    return errJson(410, ERR.CHALLENGE_EXPIRED);
  }

  function finishCaptcha(hub, challengeId, secretHash, outcome, web, language) {
    const ticket = web ? "" : toBase64Url(randomBytes(24));
    hub._storeChallengeOutcome(challengeId, secretHash, outcome.status, outcome.body, ticket);
    if (web) return renderWebCaptchaDonePage({
      language,
      ok: outcome.status >= 200 && outcome.status < 300,
      delivery: outcome.body?.data?.delivery,
      challengeId
    });
    return new Response(null, {
      status: 303,
      headers: {
        Location: "/api/auth/result?ticket=" + encodeURIComponent(ticket),
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  async function incomingRequest(hub, context, challengeId, retrySubmit) {
    const { cfg, keys, request, clientIp, now } = context;
    const mail = hub.env.INBOUND_MAIL;
    const expired = () => errJson(410, ERR.CHALLENGE_EXPIRED);
    if (!mail || !hub.policy.sendEmailCodes || !cfg.geetestId || !cfg.geetestKey) return expired();
    const form = await readFormUrlEncodedBody(request, retrySubmit ? 16384 : 512);
    const action = retrySubmit ? "retry-submit" : form.get("action");
    const token = form.get(retrySubmit ? "csrf_token" : "token") || "";
    hub._preFlightCheck(cfg, "incoming:" + clientIp + ":" + challengeId, 90, 60000, now);
    const pending = mail.readSession(challengeId, token);
    if (!pending || pending.item.state === "used") return expired();
    const state = pending.item.state;
    if (action === "status") return okJson(ERR.OK, { state }, 200, { "Cache-Control": "private, no-store" });
    const sql = hub.ctx.storage.sql;
    const challenge = sql.exec("SELECT action, secret_hash, status, expires_at FROM challenges WHERE id = ?", challengeId).toArray()[0];
    if (!challenge || challenge.status !== "consumed" || Number(challenge.expires_at) <= now ||
        !incomingActions.has(challenge.action)) return expired();
    const session = JSON.parse(await decryptField(keys.dataAesKey, pending.item.sealed, "inbound:" + challengeId));
    const slot = sql.exec("SELECT code_hash, expires_at FROM otp_codes WHERE scope_key = ?", session.scopeKey).toArray()[0];
    if (!slot || session.until <= Date.now() || Number(slot.expires_at) <= Date.now() ||
        !timingSafeEqualStr(slot.code_hash, session.marker)) return expired();
    if (action === "finish" && state === "verified") {
      const codeHash = await hmacHex(keys.authPepperKey, session.scopeKey + ":" + session.digits);
      if (!mail.consume(pending)) return expired();
      const changed = sql.exec("UPDATE otp_codes SET code_hash = ? WHERE scope_key = ? AND code_hash = ? AND expires_at > ?",
        codeHash, session.scopeKey, session.marker, Date.now());
      if (Number(changed.rowsWritten) !== 1) return expired();
      const data = { ...session.data, expires_in: Math.max(1, Math.floor((slot.expires_at - Date.now()) / 1000)) };
      return finishCaptcha(hub, challengeId, challenge.secret_hash, { status: 200, body: { ok: true, code: ERR.OK, data } }, session.web, session.language);
    }
    if (state === "waiting" || state === "verified" || !["retry", "retry-submit"].includes(action)) {
      return errJson(403, ERR.FORBIDDEN);
    }
    const page = () => renderMinimalGeetestPage({ language: session.language, challengeId, csrfToken: token, captchaId: cfg.geetestId, retry: true });
    if (!retrySubmit) return page();
    hub._preFlightCheck(cfg, "captcha_submit:" + clientIp, 60, 15 * 6e4, now);
    try {
      await verifyGeetestV4(cfg.geetestId, cfg.geetestKey, {
        lot_number: form.get("lot_number") || "", captcha_output: form.get("captcha_output") || "",
        pass_token: form.get("pass_token") || "", gen_time: form.get("gen_time") || ""
      });
    } catch { return page(); }
    return issueIncoming(hub, keys, challengeId, session, pending);
  }

  function renderMinimalGeetestPage({
    language = "zh-CN",
    challengeId,
    csrfToken,
    captchaId,
    mode = "",
    incoming = false,
    retry = false
  }) {
    const nonce = toBase64Url(randomBytes(16));
    const safeChallengeId = escapeHtmlAttr(challengeId);
    const safeCsrfToken = escapeHtmlAttr(csrfToken);
    const safeCaptchaId = safeJsonForScript(captchaId);
    const isWebMode = mode === "web";
    const label = key => escapeHtmlAttr(t(language, key));
    const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/png" href="/assets/logo.png?v=2">
<title>Osmium - ${label("checkTitle")}</title>
<style nonce="${nonce}">
html,body{margin:0;padding:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#fff}
#gt-box{min-height:44px}
main{display:grid;gap:18px;justify-items:center;padding:16px;max-width:100%;box-sizing:border-box;font:14px/1.5 system-ui,sans-serif;color:#263247}
fieldset{display:flex;flex-wrap:wrap;justify-content:center;border:none;background:#eff2f7;padding:4px;border-radius:12px;margin:0;gap:4px}
fieldset label{position:relative;cursor:pointer}
fieldset label span{display:block;padding:8px 12px;border-radius:9px}
fieldset label input{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
fieldset label input:checked+span{color:#1261a1;background:white;box-shadow:0 1px 4px #22335220;font-weight:600}
fieldset label input:focus-visible+span{outline:2px solid #1261a1}
p{margin:0;text-align:center}
</style>
</head>
<body>
<main>
${incoming ? `<fieldset aria-label="${label("verifyMode")}">
<label><input form="gt-form" type="radio" name="mail_mode" value="receive" checked><span>${label("receive")}</span></label>
<label><input form="gt-form" type="radio" name="mail_mode" value="send"><span>${label("send")}</span></label>
</fieldset>` : ""}
${retry ? `<p>${label("newDigits")}</p>` : ""}
<div id="gt-box"></div>
</main>
<form id="gt-form" method="POST" action="/captcha/${safeChallengeId}/${retry ? "mail-retry" : "submit"}?locale=${language}">
<input type="hidden" name="csrf_token" value="${safeCsrfToken}">
${isWebMode ? '<input type="hidden" name="mode" value="web">' : ""}
<input type="hidden" name="lot_number" id="f-lot">
<input type="hidden" name="captcha_output" id="f-out">
<input type="hidden" name="pass_token" id="f-pass">
<input type="hidden" name="gen_time" id="f-time">
</form>
<script nonce="${nonce}" src="https://static.geetest.com/v4/gt4.js"><\/script>
<script nonce="${nonce}">
(function(){
  if(typeof initGeetest4!=='function')return;
  let submitted=false;
  initGeetest4({captchaId:${safeCaptchaId},product:'float',language:${safeJsonForScript(captchaLanguage(language))}},function(captcha){
    captcha.onSuccess(function(){
      var r=captcha.getValidate();
      if(submitted||!r||!r.lot_number||!r.captcha_output||!r.pass_token||!r.gen_time)return;
      submitted=true;
      document.getElementById('f-lot').value=r.lot_number;
      document.getElementById('f-out').value=r.captcha_output;
      document.getElementById('f-pass').value=r.pass_token;
      document.getElementById('f-time').value=r.gen_time;
      document.getElementById('gt-form').submit();
    });
    captcha.appendTo('#gt-box');
  });
})();
<\/script>
</body>
</html>`;
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}' https://static.geetest.com https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com`,
      `style-src 'nonce-${nonce}' 'unsafe-inline' https://static.geetest.com https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com`,
      "img-src data: blob: https://static.geetest.com https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com",
      "connect-src https://gcaptcha4.geetest.com https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com",
      "frame-src https://gcaptcha4.geetest.com https://*.geetest.com https://*.geevisit.com https://*.gsensebot.com",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp,
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
      }
    });
  }

  function renderWebCaptchaDonePage({
    language = "zh-CN",
    ok,
    delivery,
    challengeId = ""
  }) {
    const nonce = toBase64Url(randomBytes(16));
    const title = escapeHtmlAttr(t(language, ok ? "checkDone" : "checkFailed"));
    const desc = escapeHtmlAttr(t(language, ok ? "returnWeb" : "returnRetry", { app: "Osmium Web" }));
    const statusIconSvg = ok ? `<svg class="icon ok" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8.5 12.5l2.5 2.5 5-5.5"/></svg>` : `<svg class="icon err" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>`;
    const payloadJson = safeJsonForScript({
      type: "osmium-captcha-done",
      challengeId: String(challengeId || ""),
      delivery,
      ok: Boolean(ok)
    });
    const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="icon" type="image/png" href="/assets/logo.png?v=2">
<title>${title} - Osmium Web</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#ffffff;--text:#181b20;--sub:#646b77;--ok:#107c10;--err:#d13438}
@media(prefers-color-scheme:dark){:root{--bg:#111315;--text:#f3f5f8;--sub:#9ba3af;--ok:#6ccb5f;--err:#ff6b72}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;background:var(--bg);color:var(--text)}
body{display:flex;align-items:center;justify-content:center;padding:32px 24px;text-align:center}
main{max-width:380px}
.icon{display:block;margin:0 auto 14px}
.icon.ok{color:var(--ok)}
.icon.err{color:var(--err)}
h1{margin:0 0 8px;font-size:20px;font-weight:600;line-height:1.35}
p{margin:0;font-size:14px;line-height:1.55;color:var(--sub)}
</style>
</head>
<body>
<main>
${statusIconSvg}
<h1>${title}</h1>
<p>${desc}</p>
</main>
<script nonce="${nonce}">
(function(){
  try{if(window.opener){window.opener.postMessage(${payloadJson},'https://web.osmium.org.cn');}}catch(_){}
  setTimeout(function(){try{window.close();}catch(_){}},450);
})();
<\/script>
</body>
</html>`;
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "img-src 'self' data:",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
    return new Response(html, {
      status: ok ? 200 : 400,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp,
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
      }
    });
  }

  async function buildQrUrlSignature(qrSignKey, {
    qrId,
    tsSec,
    expSec,
    nonce
  }) {
    return hmacBase64Url(qrSignKey, `v1|qr|${qrId}|${tsSec}|${expSec}|${nonce}`);
  }

  async function buildQrExternalSignature(qrSignKey, {
    qrId,
    extTsSec,
    expSec,
    extNonce
  }) {
    return hmacBase64Url(qrSignKey, `v1|qr-ext|${qrId}|${extTsSec}|${expSec}|${extNonce}`);
  }

  async function parseAndVerifyQrParams(qrSignKey, searchParams, nowMs = Date.now()) {
    const ver = (searchParams.get("v") || "").trim();
    const qrId = (searchParams.get("qid") || "").trim();
    const tsRaw = (searchParams.get("ts") || "").trim();
    const expRaw = (searchParams.get("exp") || "").trim();
    const nonce = (searchParams.get("nonce") || "").trim();
    const sig = (searchParams.get("sig") || "").trim();
    if (ver !== "1" || !OPAQUE_ID_RE.test(qrId) || !/^\d{10,13}$/.test(tsRaw) || !/^\d{10,13}$/.test(expRaw) || !OPAQUE_ID_RE.test(nonce) || !sig || sig.length > 128) {
      return {
        ok: false,
        status: 400,
        code: ERR.QR_INVALID_SIGNATURE
      };
    }
    const tsSec = Number.parseInt(tsRaw, 10);
    const expSec = Number.parseInt(expRaw, 10);
    if (!Number.isFinite(tsSec) || !Number.isFinite(expSec) || expSec <= tsSec) {
      return {
        ok: false,
        status: 400,
        code: ERR.QR_INVALID_SIGNATURE
      };
    }
    const expectedSig = await buildQrUrlSignature(qrSignKey, {
      qrId,
      tsSec,
      expSec,
      nonce
    });
    if (!timingSafeEqualStr(sig, expectedSig)) {
      return {
        ok: false,
        status: 403,
        code: ERR.QR_INVALID_SIGNATURE
      };
    }
    if (expSec * 1e3 <= nowMs) {
      return {
        ok: false,
        status: 410,
        code: ERR.QR_EXPIRED
      };
    }
    return {
      ok: true,
      qrId,
      tsSec,
      expSec,
      nonce,
      sig
    };
  }

  async function parseAndVerifyQrUrl(qrSignKey, rawUrl, expectedOrigin, env, nowMs = Date.now()) {
    if (typeof rawUrl !== "string" || rawUrl.length < 24 || rawUrl.length > 1024) {
      return {
        ok: false,
        status: 400,
        code: ERR.QR_INVALID_SIGNATURE
      };
    }
    let parsed;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return {
        ok: false,
        status: 400,
        code: ERR.QR_INVALID_SIGNATURE
      };
    }
    if (parsed.username || parsed.password || parsed.hash || parsed.pathname !== "/qr/login" ||
        loginOrigin(env, parsed.origin) !== loginOrigin(env, expectedOrigin)) {
      return {
        ok: false,
        status: 403,
        code: ERR.QR_INVALID_SIGNATURE
      };
    }
    const res = await parseAndVerifyQrParams(qrSignKey, parsed.searchParams, nowMs);
    if (!res.ok) return res;
    return {
      ...res,
      canonicalUrl: `${expectedOrigin}/qr/login?v=1&qid=${encodeURIComponent(res.qrId)}&ts=${res.tsSec}&exp=${res.expSec}&nonce=${encodeURIComponent(res.nonce)}&sig=${encodeURIComponent(res.sig)}`
    };
  }

  function renderQrExternalLandingPage({
    language,
    valid,
    statusCode = 200,
    reason = "",
    appSchemeUrl = "",
    androidIntentUrl = "",
    pcDeviceName = "",
    pcLocation = "",
    expiresInSec = 0
  }) {
    const nonce = toBase64Url(randomBytes(16));
    const safeDevice = escapeHtmlAttr(pcDeviceName || "Osmium PC");
    const safeLoc = escapeHtmlAttr(pcLocation || "");
    const label = (key, params) => escapeHtmlAttr(t(language, key, params));
    const safeReason = label(reason || "qrRefresh");
    const safeIntentHref = escapeHtmlAttr(androidIntentUrl || appSchemeUrl || "#");
    const safeSchemeHref = escapeHtmlAttr(appSchemeUrl || "#");
    const jsonIntent = safeJsonForScript(androidIntentUrl || "");
    const jsonScheme = safeJsonForScript(appSchemeUrl || "");
    const metaLine = safeLoc ? `${safeDevice} - ${safeLoc}` : safeDevice;
    const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="icon" type="image/png" href="/assets/logo.png?v=2">
<title>Osmium - ${label("scan")}</title>
<style nonce="${nonce}">
:root{color-scheme:light;--bg:#ffffff;--text:#1b1b1b;--sub:#5f6368;--divider:rgba(0,0,0,.08);--accent:#0067c0;--accent-hover:#1975c5;--accent-active:#3183ca;--accent-fg:#ffffff;--ctrl-bg:#ffffff;--ctrl-border:rgba(0,0,0,.12);--ctrl-bottom:rgba(0,0,0,.35);--hover:rgba(0,0,0,.038);--pressed:rgba(0,0,0,.065);--err:#c42b1c;--ease:cubic-bezier(.1,.9,.2,1)}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%;font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif;background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 24px}
main{width:100%;max-width:360px;text-align:center;animation:enter 220ms var(--ease) both}
@keyframes enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
.brand{display:inline-flex;align-items:center;justify-content:center;gap:10px;margin-bottom:24px}
.logo{width:28px;height:28px;border-radius:4px;display:block}
.brand-name{font-size:18px;font-weight:600;color:var(--text);letter-spacing:-.01em}
.err-icon{display:block;margin:0 auto 16px;color:var(--err)}
h1{margin:0 0 8px;font-size:22px;font-weight:600;line-height:1.3;color:var(--text)}
.desc{margin:0;font-size:14px;line-height:1.55;color:var(--sub)}
.meta{display:flex;align-items:center;justify-content:center;gap:6px;margin:20px 0 24px;padding:10px 0;border-top:1px solid var(--divider);border-bottom:1px solid var(--divider);font-size:13px;color:var(--sub)}
.meta span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.actions{display:flex;flex-direction:column;gap:8px}
.win-btn{display:flex;align-items:center;justify-content:center;width:100%;height:38px;padding:0 16px;border-radius:4px;border:1px solid var(--ctrl-border);border-bottom-color:var(--ctrl-bottom);background:var(--ctrl-bg);color:var(--text);font-family:inherit;font-size:14px;font-weight:500;text-decoration:none;cursor:pointer;transition:background 140ms var(--ease),border-color 140ms var(--ease)}
.win-btn:hover{background:var(--hover)}
.win-btn:active{background:var(--pressed)}
.win-btn.accent{background:var(--accent);border-color:transparent;color:var(--accent-fg);font-weight:600}
.win-btn.accent:hover{background:var(--accent-hover)}
.win-btn.accent:active{background:var(--accent-active)}
.foot{margin:18px 0 0;font-size:12px;color:var(--sub);line-height:1.5}
</style>
</head>
<body>
<main>
<div class="brand">
<img class="logo" src="/assets/logo.png?v=2" alt="Osmium">
<span class="brand-name">Osmium</span>
</div>
${valid ? `
<h1>${label("qrConfirm")}</h1>
<div class="meta"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg><span>${metaLine}</span></div>
<div class="actions">
<a id="open-app" class="win-btn accent" href="${safeIntentHref}">${label("openApp")}</a>
<a id="open-scheme" class="win-btn" href="${safeSchemeHref}">${label("openBackup")}</a>
</div>
<p class="foot">${label("qrTimeout", { seconds: Math.max(1, Math.floor(expiresInSec)) })}</p>
` : `
<svg class="err-icon" viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>
<h1>${label("qrExpired")}</h1>
<p class="desc">${safeReason}</p>
`}
</main>
${valid ? `<script nonce="${nonce}">
(function(){
  var isAndroid=/Android/i.test(navigator.userAgent||'');
  var intentUrl=${jsonIntent};
  var schemeUrl=${jsonScheme};
  var btn=document.getElementById('open-app');
  if(btn){btn.setAttribute('href',isAndroid&&intentUrl?intentUrl:schemeUrl);}
  setTimeout(function(){
    try{window.location.href=isAndroid&&intentUrl?intentUrl:schemeUrl;}catch(_){}
  },220);
})();
<\/script>` : ""}
</body>
</html>`;
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "img-src 'self' data:",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
    return new Response(html, {
      status: statusCode,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp,
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
      }
    });
  }

  var OAUTH_BIND_COOKIE_NAME = "__Host-osmium_oauth_bind";

  function parseCookieHeader(request) {
    const raw = request?.headers?.get("Cookie") || "";
    const map = Object.create(null);
    if (!raw) return map;
    for (const part of raw.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) map[k] = Object.hasOwn(map, k) ? "" : v;
    }
    return map;
  }

  function formatOAuthBindCookie(state, nonce, maxAgeSec = 600) {
    return `${OAUTH_BIND_COOKIE_NAME}=${state}.${nonce}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`;
  }

  function clearOAuthBindCookie() {
    return `${OAUTH_BIND_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  }

  async function computePkceChallenge(verifier) {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(verifier || "")));
    return toBase64Url(new Uint8Array(digest));
  }

  async function webQrSecretHash(key, challenge) {
    return "webqr:" + await hmacHex(key, challenge);
  }

  async function createPollCredential(key, webQrChallenge) {
    if (webQrChallenge) return { hash: await webQrSecretHash(key, webQrChallenge) };
    const secret = toBase64Url(randomBytes(24));
    return { secret, hash: await hmacHex(key, secret) };
  }

  async function pollCredentialHash(key, secret) {
    if (/^webqr\.[A-Za-z0-9_-]{43}$/.test(secret)) {
      return webQrSecretHash(key, await computePkceChallenge(secret));
    }
    return hmacHex(key, secret);
  }

  function renderOAuthResultPage({
    language,
    ok,
    provider = "",
    platform = "",
    state = "",
    intent = "login",
    message = "",
    clearBindCookie = false
  }) {
    const nonce = toBase64Url(randomBytes(16));
    const providerLabel = provider === "wechat" ? t(language, "wechat") : oauthLabels.get(provider) || t(language, "account");
    const isBind = intent === "bind";
    const titleKey = isBind ? (ok ? "bindDone" : "bindError") : (ok ? "signDone" : "signError");
    const safeTitle = escapeHtmlAttr(t(language, titleKey, { provider: providerLabel }));
    const isWebHint = platform === "web";
    const safeDesc = escapeHtmlAttr(
      message || t(language, ok ? "returnContinue" : "returnRetry", { app: isWebHint ? "Osmium Web" : "Osmium" })
    );
    const appReturnUrl = `${QR_APP_SCHEME}://oauth-done?state=${encodeURIComponent(state || "")}&ok=${ok ? "1" : "0"}&intent=${encodeURIComponent(intent || "login")}`;
    const safeReturnHref = escapeHtmlAttr(appReturnUrl);
    const jsonReturnUrl = safeJsonForScript(appReturnUrl);
    const webPostPayload = safeJsonForScript({
      type: "osmium-oauth-done",
      state: String(state || ""),
      ok: Boolean(ok)
    });
    const isAndroidHint = platform === "android";
    const statusIconSvg = ok ? `<svg class="icon ok" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8.5 12.5l2.5 2.5 5-5.5"/></svg>` : `<svg class="icon err" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>`;
    const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="icon" type="image/png" href="/assets/logo.png?v=2">
<title>${safeTitle} - Osmium</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#ffffff;--text:#181b20;--sub:#646b77;--accent:#0067c0;--ok:#107c10;--err:#d13438}
@media(prefers-color-scheme:dark){:root{--bg:#111315;--text:#f3f5f8;--sub:#9ba3af;--accent:#4cc2ff;--ok:#6ccb5f;--err:#ff6b72}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;background:var(--bg);color:var(--text)}
body{display:flex;align-items:center;justify-content:center;padding:32px 24px;text-align:center}
main{max-width:380px}
.icon{display:block;margin:0 auto 14px}
.icon.ok{color:var(--ok)}
.icon.err{color:var(--err)}
h1{margin:0 0 8px;font-size:20px;font-weight:600;line-height:1.35}
p{margin:0;font-size:14px;line-height:1.55;color:var(--sub)}
a{display:inline-block;margin-top:16px;font-size:14px;font-weight:500;color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
</style>
</head>
<body>
<main>
${statusIconSvg}
<h1>${safeTitle}</h1>
<p>${safeDesc}</p>
${isAndroidHint ? `<a href="${safeReturnHref}">${escapeHtmlAttr(t(language, "returnApp"))}</a>` : ""}
</main>
${isAndroidHint ? `<script nonce="${nonce}">
(function(){
  setTimeout(function(){
    try{window.location.href=${jsonReturnUrl};}catch(_){}
  },250);
})();
<\/script>` : isWebHint ? `<script nonce="${nonce}">
(function(){
  try{if(window.opener){window.opener.postMessage(${webPostPayload},'https://web.osmium.org.cn');}}catch(_){}
  setTimeout(function(){try{window.close();}catch(_){}},450);
})();
<\/script>` : ""}
</body>
</html>`;
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "img-src 'self' data:",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
    const respHeaders = {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
    };
    if (clearBindCookie) {
      respHeaders["Set-Cookie"] = clearOAuthBindCookie();
    }
    return new Response(html, {
      status: ok ? 200 : 400,
      headers: respHeaders
    });
  }

  function parseQqJsonOrForm(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return null;
    if (text.startsWith("{")) {
      try {
        return JSON.parse(text);
      } catch {
      }
    }
    const cbMatch = text.match(/callback\s*\(\s*(\{[\s\S]*\})\s*\)/i);
    if (cbMatch) {
      try {
        return JSON.parse(cbMatch[1]);
      } catch {
      }
    }
    if (text.includes("=")) {
      const params = new URLSearchParams(text);
      const obj = {};
      for (const [k, v] of params.entries()) obj[k] = v;
      return obj;
    }
    return null;
  }

  async function readRemoteAvatar(response) {
    if (!response.body) return null;
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    const mime = type === "image/jpg" ? "image/jpeg" : type;
    const length = response.headers.get("content-length");
    if (response.status !== 200 || !["image/jpeg", "image/png", "image/webp"].includes(mime) ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_AVATAR_BYTES))) {
      await response.body.cancel();
      return null;
    }
    const data = Buffer.alloc(MAX_AVATAR_BYTES);
    let offset = 0;
    for await (const chunk of response.body) {
      if (offset + chunk.byteLength > data.length) return null;
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (offset < 16 || (length !== null && !response.headers.has("content-encoding") && Number(length) !== offset)) {
      return null;
    }
    const uri = "data:" + mime + ";base64," + data.toString("base64", 0, offset);
    return validateAndCheckAvatarDataUri(uri).value ?? null;
  }

  function isAllowedOAuthAvatarUrl(rawUrl) {
    if (rawUrl.length > 2048) return null;
    let u;
    try {
      u = new URL(rawUrl);
    } catch {
      return null;
    }
    if (u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    if (u.port && u.port !== "443") return null;
    const host = u.hostname.toLowerCase();
    const allowedSuffixes = [
      ".googleusercontent.com",
      ".ggpht.com",
      ".qlogo.cn",
      ".qpic.cn"
    ];
    const allowedExact = new Set([
      "avatars.githubusercontent.com",
      "googleusercontent.com",
      "ggpht.com",
      "qlogo.cn",
      "qpic.cn"
    ]);
    const hostAllowed = allowedExact.has(host) || allowedSuffixes.some((s) => host.endsWith(s));
    if (!hostAllowed) return null;
    return u.toString();
  }

  async function fetchOAuthAvatarDataUri(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 1024) return null;
    let current = isAllowedOAuthAvatarUrl(rawUrl.trim().replace(/^http:\/\//i, "https://"));
    if (!current) return null;
    const host = new URL(current).hostname;
    if (host === "googleusercontent.com" || host.endsWith(".googleusercontent.com")) {
      current = current.replace(/=s\d+(-c)?$/, "=s128-c");
    } else if (host === "thirdwx.qlogo.cn" && current.endsWith("/0")) {
      current = current.slice(0, -2) + "/132";
    }
    const signal = AbortSignal.timeout(10000);
    try {
      for (let hop = 0; hop < 3; hop++) {
        const response = await fetch(current, { redirect: "manual", signal });
        if (![301, 302, 303, 307, 308].includes(response.status)) return await readRemoteAvatar(response);
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location || location.length > 2048) return null;
        const url = new URL(location, current);
        if (url.protocol === "http:") url.protocol = "https:";
        current = isAllowedOAuthAvatarUrl(url.href);
        if (!current) return null;
      }
    } catch {
      return null;
    }
    return null;
  }

  const oauthOsNames = { windows: "Windows", macos: "macOS", linux: "Linux", android: "Android", ios: "iOS", web: "Web" };

  function resolveOAuthPlatform(value, intent) {
    const platform = requireOptionalString(value).trim().toLowerCase() || "windows";
    if (!Object.hasOwn(oauthOsNames, platform) || (intent === "bind" && platform === "web")) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    return platform;
  }

  function configuredOAuthProviders(cfg, origin, platform, nativeApple) {
    return Object.fromEntries([...oauthLabels.keys()].map(provider =>
      [provider, getOAuthProviderRuntimeConfig(cfg, provider, origin, platform, nativeApple).configured]));
  }

  async function buildOAuthAuthorizeUrl(provider, provCfg, platform, state, codeVerifier) {
    const codeChallenge = codeVerifier && ["google", "github", "microsoft"].includes(provider)
      ? await computePkceChallenge(codeVerifier) : "";
    if (provider === "apple") {
      if (!codeVerifier || provCfg.native) throw new AppError(400, ERR.OAUTH_FAILED);
      return oidcIssuers.apple.issuer + "/auth/authorize?" + new URLSearchParams({
        client_id: provCfg.clientId,
        redirect_uri: provCfg.redirectUri,
        response_type: "code",
        response_mode: "query",
        state,
        nonce: await computePkceChallenge("apple:" + codeVerifier)
      });
    }
    if (provider === "microsoft") {
      if (!codeChallenge) throw new AppError(400, ERR.OAUTH_FAILED);
      const query = new URLSearchParams({
        client_id: provCfg.clientId,
        redirect_uri: provCfg.redirectUri,
        response_type: "code",
        response_mode: "query",
        scope: "openid profile",
        state,
        nonce: await computePkceChallenge("microsoft:" + codeVerifier),
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        prompt: "select_account"
      });
      return microsoftAuthority + "/oauth2/v2.0/authorize?" + query;
    }
    if (provider === "github") {
      if (!codeChallenge) throw new AppError(400, ERR.OAUTH_FAILED);
      const query = new URLSearchParams({
        client_id: provCfg.clientId,
        redirect_uri: provCfg.redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256"
      });
      return "https://github.com/login/oauth/authorize?" + query;
    }
    if (provider === "google") {
      const qp2 = new URLSearchParams({
        client_id: provCfg.clientId,
        redirect_uri: provCfg.redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
        prompt: "select_account"
      });
      if (codeChallenge) {
        qp2.set("code_challenge", codeChallenge);
        qp2.set("code_challenge_method", "S256");
      }
      return `https://accounts.google.com/o/oauth2/v2/auth?${qp2.toString()}`;
    }
    if (provider === "qq") {
      const qp2 = new URLSearchParams({
        response_type: "code",
        client_id: provCfg.clientId,
        redirect_uri: provCfg.redirectUri,
        scope: "get_user_info",
        state
      });
      if (platform === "android" || platform === "ios") qp2.set("display", "mobile");
      return `https://graph.qq.com/oauth2.0/authorize?${qp2.toString()}`;
    }
    const qp = new URLSearchParams({
      appid: provCfg.clientId,
      redirect_uri: provCfg.redirectUri,
      response_type: "code",
      scope: provCfg.useMobile ? "snsapi_userinfo" : "snsapi_login",
      state
    });
    const wxBase = provCfg.useMobile ? "https://open.weixin.qq.com/connect/oauth2/authorize" : "https://open.weixin.qq.com/connect/qrconnect";
    return `${wxBase}?${qp.toString()}#wechat_redirect`;
  }

  const providerFiles = new Map();

  function oauthFile(file) {
    if (!file) return {};
    const cached = providerFiles.get(file);
    const now = Date.now();
    if (cached && cached.until > now) return cached.data;
    let data = {};
    try {
      data = parseEnv(readFileSync(file, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") console.warn("[OAuth] Cannot load credentials");
    }
    providerFiles.set(file, { data, until: now + 15000 });
    return data;
  }

  function clientCredentials(settings, prefix) {
    const { clientId, clientSecret, file } = settings;
    if (clientId || clientSecret || !file) return { clientId, clientSecret };
    const data = oauthFile(file);
    return {
      clientId: data[prefix + "_CLIENT_ID"]?.trim(),
      clientSecret: data[prefix + "_CLIENT_SECRET"]?.trim()
    };
  }

  const appleKeyCache = new WeakMap();

  function appleSettings(settings) {
    const data = settings.values ?? oauthFile(settings.file);
    if (appleKeyCache.has(data)) return appleKeyCache.get(data);
    let result;
    try {
      const team = data.APPLE_TEAM_ID?.trim();
      const kid = data.APPLE_KEY_ID?.trim();
      const bundle = data.APPLE_BUNDLE_ID?.trim();
      const service = data.APPLE_SERVICE_ID?.trim();
      if (!/^[A-Z0-9]{10}$/.test(team || "") || !/^[A-Z0-9]{10}$/.test(kid || "") ||
          !/^[\w-]+(?:\.[\w-]+)+$/.test(bundle || "") || !data.APPLE_PRIVATE_KEY_BASE64) return null;
      const privateKey = createPrivateKey(Buffer.from(data.APPLE_PRIVATE_KEY_BASE64, "base64"));
      if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails.namedCurve !== "prime256v1") return null;
      result = { team, kid, bundle, service, privateKey, webEnabled: data.APPLE_WEB_ENABLED === "1" };
    } catch {
      console.warn("[AppleOAuth] Invalid signing configuration");
    }
    appleKeyCache.set(data, result);
    return result;
  }

  function appleSecret(settings, clientId) {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const header = encode({ alg: "ES256", kid: settings.kid });
    const payload = encode({
      iss: settings.team,
      iat: now - 15,
      exp: now + 300,
      aud: oidcIssuers.apple.issuer,
      sub: clientId
    });
    const data = header + "." + payload;
    const signature = signData("sha256", Buffer.from(data), {
      key: settings.privateKey,
      dsaEncoding: "ieee-p1363"
    });
    return data + "." + signature.toString("base64url");
  }

  function appleRequest(action, settings, clientId, parameters) {
    return fetchOAuth(oidcIssuers.apple.issuer + "/auth/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: appleSecret(settings, clientId),
        ...parameters
      }).toString()
    }, action === "revoke" ? () => true : JSON.parse);
  }

  function appleGrantKey(userId, native) {
    return "apple-grant:" + userId + (native ? ":app" : ":web");
  }

  async function saveAppleGrant(hub, keys, userId, profile) {
    if (!profile.appleGrant) return;
    const { native, clientId, token } = profile.appleGrant;
    const key = appleGrantKey(userId, native);
    const value = await encryptField(keys.dataAesKey, JSON.stringify({ clientId, token }), key);
    hub._setKv(key, value);
  }

  async function revokeAppleGrants(hub, cfg, keys, userId) {
    for (const native of [true, false]) {
      const key = appleGrantKey(userId, native);
      const value = hub._getKv(key);
      if (!value) continue;
      const settings = appleSettings(cfg.oauth.apple);
      const grant = JSON.parse(await decryptField(keys.dataAesKey, value, key));
      if (!settings || !grant.token || grant.clientId !== (native ? settings.bundle : settings.service)) {
        throw new AppError(503, ERR.OAUTH_NOT_CONFIGURED);
      }
      await appleRequest("revoke", settings, grant.clientId, { token: grant.token, token_type_hint: "refresh_token" });
      hub.ctx.storage.sql.exec("DELETE FROM system_kv WHERE k = ? AND v = ?", key, value);
    }
  }

  function appleNativeSession(provider, platform, requested) {
    if (requested === undefined || requested === false) return false;
    if (requested !== true || provider !== "apple" || !["ios", "macos"].includes(platform)) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    return true;
  }

  function getOAuthProviderRuntimeConfig(cfg, provider, origin, platform, nativeApple = false) {
    if (provider === "apple") {
      const settings = appleSettings(cfg.oauth.apple);
      const native = nativeApple && ["ios", "macos"].includes(platform);
      const clientId = native ? settings?.bundle : settings?.service;
      const redirectUri = cfg.oauth.apple.redirectUri;
      const configured = Boolean(settings && clientId && origin.startsWith("https://") &&
        redirectUri === origin + "/api/auth/oauth/apple/callback" && (native || settings.webEnabled));
      return { configured, clientId, redirectUri, settings, native };
    }
    if (provider === "github" || provider === "microsoft") {
      const settings = cfg.oauth[provider];
      const { clientId, clientSecret } = clientCredentials(settings, provider.toUpperCase());
      const { redirectUri } = settings;
      const configured = Boolean(clientId && clientSecret && origin.startsWith("https://") &&
        redirectUri === origin + "/api/auth/oauth/" + provider + "/callback" &&
        (provider !== "microsoft" || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(clientId)));
      return { configured, clientId, clientSecret, redirectUri };
    }
    if (provider === "google") {
      const clientId = cfg.oauth.google.clientId;
      const clientSecret = cfg.oauth.google.clientSecret;
      const redirectUri = cfg.oauth.google.redirectUri || `${origin}/api/auth/oauth/google/callback`;
      return {
        configured: Boolean(clientId && clientSecret),
        clientId,
        clientSecret,
        redirectUri
      };
    }
    if (provider === "qq") {
      const clientId = cfg.oauth.qq.appId;
      const clientSecret = cfg.oauth.qq.appKey;
      const redirectUri = cfg.oauth.qq.redirectUri || `${origin}/api/auth/oauth/qq/callback`;
      return {
        configured: Boolean(clientId && clientSecret),
        clientId,
        clientSecret,
        redirectUri
      };
    }
    if (provider === "wechat") {
      const useMobile = platform === "android" && cfg.oauth.wechat.mobileAppId && cfg.oauth.wechat.mobileAppSecret;
      const clientId = useMobile ? cfg.oauth.wechat.mobileAppId : cfg.oauth.wechat.appId;
      const clientSecret = useMobile ? cfg.oauth.wechat.mobileAppSecret : cfg.oauth.wechat.appSecret;
      const redirectUri = cfg.oauth.wechat.redirectUri || `${origin}/api/auth/oauth/wechat/callback`;
      return {
        configured: Boolean(clientId && clientSecret),
        clientId,
        clientSecret,
        redirectUri,
        useMobile: Boolean(useMobile)
      };
    }
    return {
      configured: false,
      clientId: "",
      clientSecret: "",
      redirectUri: ""
    };
  }

  async function fetchOAuth(url, options = {}, parse = JSON.parse) {
    let status;
    try {
      const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10000) });
      status = response.status;
      return parse(await readServiceText(response));
    } catch (error) {
      const endpoint = new URL(url);
      const stage = endpoint.hostname === "oauth2.googleapis.com" ? "token" :
        endpoint.hostname === "openidconnect.googleapis.com" ? "userinfo" : null;
      if (stage) {
        const reason = diagnosticLabel(error.cause ?? error);
        console.warn("[GoogleOAuth] Request failed", { stage, status, reason });
      }
      throw new AppError(502, ERR.OAUTH_FAILED);
    }
  }

  function supportsGoogleNative(provider, platform, settings) {
    return provider === "google" && platform === "android" && settings.clientId === googleWebAudience;
  }

  async function googleGrant(provider, platform, settings, verifier) {
    return supportsGoogleNative(provider, platform, settings)
      ? { google_nonce: await computePkceChallenge("google:" + verifier) }
      : {};
  }

  async function googleSigningKeys() {
    const url = oidcIssuers.google.keys;
    const route = await lookup("oauth2.googleapis.com", { family: 4 }).catch(() => null);
    const signal = AbortSignal.timeout(8000);
    let response;
    if (route?.address.startsWith("127.")) {
      const stream = await new Promise((resolve, reject) => {
        https.get(url, {
          agent: false,
          family: 4,
          lookup: (_host, _options, callback) => callback(null, route.address, 4),
          signal
        }, resolve).once("error", reject);
      });
      response = new Response(stream, { status: stream.statusCode, headers: stream.headers });
    } else {
      response = await fetch(url, { redirect: "error", signal });
    }
    const cache = response.headers.get("cache-control") ?? "";
    const maxAge = Number(cache.match(/(?:^|,\s*)max-age=(\d+)/i)?.[1] ?? 300);
    const age = Number(response.headers.get("age") ?? 0);
    const ttl = Math.min(3600, maxAge - age);
    const jwks = JSON.parse(await readServiceText(response));
    if (!Number.isFinite(ttl) || ttl <= 0) throw new GoogleKeysUnavailable();
    return { jwks, ttl };
  }

  async function oidcSigningKey(provider, kid) {
    const source = oidcIssuers[provider];
    const now = Date.now();
    const cache = oidcKeys.get(provider) ?? { byId: new Map(), until: 0, retryAt: 0 };
    if (now < cache.until && cache.byId.has(kid)) return cache.byId.get(kid);
    if (!cache.pending && now >= cache.retryAt) {
      cache.retryAt = now + 30000;
      oidcKeys.set(provider, cache);
      cache.pending = (async () => {
        const { jwks, ttl } = provider === "google"
          ? await googleSigningKeys()
          : { jwks: await fetchOAuth(source.keys), ttl: 3600 };
        if (!Array.isArray(jwks?.keys) || jwks.keys.length > 100) throw new AppError(502, ERR.OAUTH_FAILED);
        const byId = new Map();
        for (const key of jwks.keys) {
          if (key?.kty !== "RSA" || (key.use && key.use !== "sig") || (key.alg && key.alg !== "RS256") ||
              typeof key.kid !== "string" || !key.n || !key.e || key.d) continue;
          if (key.issuer && key.issuer.replace("{tenantid}", microsoftTenant) !== source.issuer) continue;
          const publicKey = createPublicKey({ key, format: "jwk" });
          if (publicKey.asymmetricKeyDetails.modulusLength >= 2048) byId.set(key.kid, publicKey);
        }
        if (!byId.size) throw new AppError(502, ERR.OAUTH_FAILED);
        cache.byId = byId;
        cache.until = Date.now() + ttl * 1000;
      })().finally(() => { cache.pending = null; });
    }
    if (cache.pending) {
      try {
        await cache.pending;
      } catch (error) {
        if (provider === "google") {
          console.warn("[GoogleOAuth] Signing keys unavailable");
          throw new GoogleKeysUnavailable();
        }
        throw error;
      }
    }
    if (provider === "google" && Date.now() >= cache.until) throw new GoogleKeysUnavailable();
    if (Date.now() >= cache.until || !cache.byId.has(kid)) throw new AppError(502, ERR.OAUTH_FAILED);
    return cache.byId.get(kid);
  }

  async function verifiedIdentity(provider, token, clientId, nonce, verifiedNativeSubject) {
    const failed = () => new AppError(502, ERR.OAUTH_FAILED);
    if (typeof token !== "string" || token.length > 16384 || !nonce ||
        !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw failed();
    const [header, payload, signature] = token.split(".");
    const metadata = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
    if (metadata?.alg !== "RS256" || metadata.crit !== undefined || typeof metadata.kid !== "string" ||
        !/^[\w-]{1,160}$/.test(metadata.kid)) throw failed();
    const key = await oidcSigningKey(provider, metadata.kid);
    if (!verifySignature("RSA-SHA256", Buffer.from(header + "." + payload), key,
        Buffer.from(signature, "base64url"))) throw failed();
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    const google = provider === "google" && clientId === googleWebAudience;
    const issuerOk = claims?.iss === oidcIssuers[provider].issuer || (google && claims?.iss === "accounts.google.com");
    const presenterOk = claims?.azp === undefined || claims.azp === clientId ||
      (google && claims.azp === googleAndroidPresenter);
    if (!issuerOk || !presenterOk || claims.aud !== clientId ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
        !Number.isSafeInteger(claims.iat) || claims.iat > now + 60 || claims.iat < now - 1800 ||
        (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + 60)) ||
        typeof claims.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(claims.sub) ||
        (verifiedNativeSubject && claims.sub !== verifiedNativeSubject)) throw failed();
    if ((!verifiedNativeSubject || claims.nonce !== undefined) && !timingSafeEqualStr(claims.nonce, nonce)) throw failed();
    return claims;
  }

  async function exchangeOAuthCodeForProfile(provider, code, provCfg, codeVerifier = "", nativeToken = "") {
    if (provider === "apple") {
      if (!/^[A-Za-z0-9_-]{43}$/.test(codeVerifier)) throw new AppError(400, ERR.OAUTH_FAILED);
      const nonce = await computePkceChallenge("apple:" + codeVerifier);
      const { settings, native, clientId, redirectUri } = provCfg;
      let nativeSubject;
      if (native) {
        const identity = await verifiedIdentity(provider, nativeToken, clientId, nonce);
        if (identity.c_hash !== undefined && identity.c_hash !== createHash("sha256").update(code).digest().subarray(0, 16).toString("base64url")) {
          throw new AppError(403, ERR.OAUTH_FAILED);
        }
        nativeSubject = identity.sub;
      }
      const result = await appleRequest("token", settings, clientId, {
        code,
        grant_type: "authorization_code",
        ...(!native && { redirect_uri: redirectUri })
      });
      if (result?.error || typeof result?.refresh_token !== "string" || !result.refresh_token ||
          result.refresh_token.length > 8192) throw new AppError(502, ERR.OAUTH_FAILED);
      const identity = await verifiedIdentity(provider, result.id_token, clientId, nonce, nativeSubject);
      return {
        providerUid: identity.sub,
        username: generateDefaultUsername(),
        email: "",
        hasEmail: false,
        avatarUrl: "",
        appleGrant: { native, clientId, token: result.refresh_token }
      };
    }
    if (provider === "microsoft") {
      if (!/^[A-Za-z0-9_-]{43}$/.test(codeVerifier)) throw new AppError(400, ERR.OAUTH_FAILED);
      const token = await fetchOAuth(microsoftAuthority + "/oauth2/v2.0/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: provCfg.clientId,
          client_secret: provCfg.clientSecret,
          code,
          redirect_uri: provCfg.redirectUri,
          code_verifier: codeVerifier
        }).toString()
      });
      if (token?.error) throw new AppError(502, ERR.OAUTH_FAILED);
      const claims = await verifiedIdentity(provider, token?.id_token, provCfg.clientId,
        await computePkceChallenge("microsoft:" + codeVerifier));
      if (claims.tid !== microsoftTenant) throw new AppError(403, ERR.OAUTH_FAILED);
      return { providerUid: claims.sub, username: typeof claims.name === "string" ? claims.name : "",
        email: "", hasEmail: false, avatarUrl: "" };
    }
    if (provider === "github") {
      if (!/^[A-Za-z0-9_-]{43}$/.test(codeVerifier)) throw new AppError(400, ERR.OAUTH_FAILED);
      const headers = { Accept: "application/json", "User-Agent": "OsmiumRemote" };
      const token = await fetchOAuth("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: provCfg.clientId,
          client_secret: provCfg.clientSecret,
          redirect_uri: provCfg.redirectUri,
          code,
          code_verifier: codeVerifier
        }).toString()
      });
      if (token?.error || typeof token?.access_token !== "string" || !token.access_token ||
          token.token_type?.toLowerCase() !== "bearer") throw new AppError(502, ERR.OAUTH_FAILED);
      const user = await fetchOAuth("https://api.github.com/user", {
        headers: { ...headers, Authorization: "Bearer " + token.access_token }
      });
      if (!Number.isSafeInteger(user?.id) || user.id <= 0 || user.type !== "User" ||
          typeof user.login !== "string" || !user.login.trim()) throw new AppError(502, ERR.OAUTH_FAILED);
      return {
        providerUid: String(user.id),
        email: "",
        hasEmail: false,
        username: user.login.trim(),
        avatarUrl: "https://avatars.githubusercontent.com/u/" + user.id + "?s=128"
      };
    }
    if (provider === "google") {
      let info;
      if (nativeToken) {
        if (provCfg.clientId !== googleWebAudience || !/^[A-Za-z0-9_-]{43}$/.test(codeVerifier)) {
          throw new AppError(403, ERR.OAUTH_FAILED);
        }
        info = await verifiedIdentity(provider, nativeToken, provCfg.clientId,
          await computePkceChallenge("google:" + codeVerifier));
      } else {
        const tokenParams = {
          code,
          client_id: provCfg.clientId,
          client_secret: provCfg.clientSecret,
          redirect_uri: provCfg.redirectUri,
          grant_type: "authorization_code"
        };
        if (codeVerifier) {
          tokenParams.code_verifier = codeVerifier;
        }
        const tokenBody = new URLSearchParams(tokenParams);
        const tokJson = await fetchOAuth("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: tokenBody.toString()
        });
        const accessToken = typeof tokJson?.access_token === "string" ? tokJson.access_token : "";
        if (!accessToken) throw new AppError(502, ERR.OAUTH_FAILED);
        info = await fetchOAuth("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: {
            Authorization: `Bearer ${accessToken}`
          }
        });
      }
      const sub = typeof info?.sub === "string" ? info.sub.trim() : "";
      if (!sub) throw new AppError(502, ERR.OAUTH_FAILED);
      const rawEmail = typeof info?.email === "string" ? info.email.trim().toLowerCase() : "";
      const emailVerified = info?.email_verified === true || info?.email_verified === "true";
      const validEmail = emailVerified && EMAIL_RE.test(rawEmail) ? rawEmail : "";
      const rawName = typeof info?.name === "string" ? info.name.trim() : "";
      const rawPicture = typeof info?.picture === "string" ? info.picture.trim() : "";
      const authoritativeEmail = validEmail.endsWith("@gmail.com") || validEmail.endsWith("@googlemail.com") ||
        (typeof info?.hd === "string" && info.hd.trim().length > 0);
      return {
        providerUid: sub,
        authoritativeEmail,
        email: validEmail,
        hasEmail: Boolean(validEmail),
        username: rawName,
        avatarUrl: rawPicture
      };
    }
    if (provider === "qq") {
      const tokUrl = `https://graph.qq.com/oauth2.0/token?grant_type=authorization_code&client_id=${encodeURIComponent(provCfg.clientId)}&client_secret=${encodeURIComponent(provCfg.clientSecret)}&code=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(provCfg.redirectUri)}&fmt=json`;
      const tokData = await fetchOAuth(tokUrl, {}, parseQqJsonOrForm);
      const accessToken = typeof tokData?.access_token === "string" ? tokData.access_token.trim() : "";
      if (!accessToken) throw new AppError(502, ERR.OAUTH_FAILED);
      const meData = await fetchOAuth(`https://graph.qq.com/oauth2.0/me?access_token=${encodeURIComponent(accessToken)}&unionid=1&fmt=json`, {}, parseQqJsonOrForm);
      const openid = typeof meData?.openid === "string" ? meData.openid.trim() : "";
      const unionid = typeof meData?.unionid === "string" ? meData.unionid.trim() : "";
      if (!openid) throw new AppError(502, ERR.OAUTH_FAILED);
      let nickname = "";
      let avatarUrl = "";
      try {
        const uJson = await fetchOAuth(
          `https://graph.qq.com/user/get_user_info?access_token=${encodeURIComponent(accessToken)}&oauth_consumer_key=${encodeURIComponent(provCfg.clientId)}&openid=${encodeURIComponent(openid)}`
        );
        if (uJson) {
          nickname = typeof uJson?.nickname === "string" ? uJson.nickname.trim() : "";
          avatarUrl = typeof uJson?.figureurl_qq_2 === "string" && uJson.figureurl_qq_2.trim() ? uJson.figureurl_qq_2.trim() : typeof uJson?.figureurl_qq_1 === "string" ? uJson.figureurl_qq_1.trim() : "";
        }
      } catch {
      }
      return {
        providerUid: unionid || openid,
        email: "",
        hasEmail: false,
        username: nickname,
        avatarUrl
      };
    }
    if (provider === "wechat") {
      const tokUrl = `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${encodeURIComponent(provCfg.clientId)}&secret=${encodeURIComponent(provCfg.clientSecret)}&code=${encodeURIComponent(code)}&grant_type=authorization_code`;
      const tokJson = await fetchOAuth(tokUrl);
      const accessToken = typeof tokJson?.access_token === "string" ? tokJson.access_token.trim() : "";
      const openid = typeof tokJson?.openid === "string" ? tokJson.openid.trim() : "";
      const unionid = typeof tokJson?.unionid === "string" ? tokJson.unionid.trim() : "";
      if (!accessToken || !openid) throw new AppError(502, ERR.OAUTH_FAILED);
      let nickname = "";
      let avatarUrl = "";
      let resolvedUid = unionid || openid;
      try {
        const uJson = await fetchOAuth(
          `https://api.weixin.qq.com/sns/userinfo?access_token=${encodeURIComponent(accessToken)}&openid=${encodeURIComponent(openid)}&lang=zh_CN`
        );
        if (uJson) {
          if (typeof uJson?.unionid === "string" && uJson.unionid.trim()) {
            resolvedUid = uJson.unionid.trim();
          }
          nickname = typeof uJson?.nickname === "string" ? uJson.nickname.trim() : "";
          avatarUrl = typeof uJson?.headimgurl === "string" ? uJson.headimgurl.trim() : "";
        }
      } catch {
      }
      return {
        providerUid: resolvedUid,
        email: "",
        hasEmail: false,
        username: nickname,
        avatarUrl
      };
    }
    throw new AppError(400, ERR.OAUTH_PROVIDER_INVALID);
  }

  const { usedGeetestLots, inFlightGeetestLots } = verificationState;

  async function verifyGeetestV4(captchaId, captchaKey, params, requireStatus = false) {
    if (!captchaId || !captchaKey) {
      throw new AppError(503, ERR.GEETEST_NOT_CONFIGURED);
    }
    const lotNumber = typeof params.lot_number === "string" ? params.lot_number.trim() : "";
    const captchaOutput = typeof params.captcha_output === "string" ? params.captcha_output.trim() : "";
    const passToken = typeof params.pass_token === "string" ? params.pass_token.trim() : "";
    const genTime = typeof params.gen_time === "string" ? params.gen_time.trim() : "";
    if (!lotNumber || lotNumber.length > 128 || !captchaOutput || captchaOutput.length > 2048 || !passToken || passToken.length > 512 || !/^\d{10,16}$/.test(genTime)) {
      throw new AppError(403, ERR.CAPTCHA_FAILED);
    }
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1e3);
    if (Math.abs(nowSec - Number(genTime)) > 300) {
      throw new AppError(403, ERR.CAPTCHA_FAILED);
    }
    const prevLotExp = usedGeetestLots.get(lotNumber) || 0;
    if (prevLotExp > nowMs || inFlightGeetestLots.has(lotNumber)) {
      throw new AppError(403, ERR.CAPTCHA_FAILED);
    }
    if (usedGeetestLots.size >= 4096) {
      for (const [k, exp] of usedGeetestLots) {
        if (exp > nowMs) break;
        usedGeetestLots.delete(k);
      }
    }
    if (inFlightGeetestLots.size >= 128 || usedGeetestLots.size + inFlightGeetestLots.size >= 65536) {
      throw new AppError(429, ERR.RATE_LIMITED);
    }
    inFlightGeetestLots.add(lotNumber);
    try {
      const signToken = await hmacSha256RawHex(captchaKey, lotNumber);
      const body = new URLSearchParams({
        lot_number: lotNumber,
        captcha_output: captchaOutput,
        pass_token: passToken,
        gen_time: genTime,
        sign_token: signToken
      });
      let data;
      try {
        const resp = await fetch(`https://gcaptcha4.geetest.com/validate?captcha_id=${encodeURIComponent(captchaId)}`, {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: body.toString(),
          signal: AbortSignal.timeout(8e3)
        });
        data = JSON.parse(await readServiceText(resp));
      } catch {
        throw new AppError(502, ERR.CAPTCHA_UPSTREAM_ERROR);
      }
      if (typeof data !== "object" || data === null || data.result !== "success" ||
          (requireStatus && data.status !== "success")) {
        throw new AppError(403, ERR.CAPTCHA_FAILED);
      }
      usedGeetestLots.delete(lotNumber);
      usedGeetestLots.set(lotNumber, Date.now() + 601000);
    } finally {
      inFlightGeetestLots.delete(lotNumber);
    }
  }

  function isSmtpConfigured(env) {
    return Boolean(
      env?.SMTP_UPSTREAM_ROUTER || env?.SMTP_HOST && String(env.SMTP_HOST).trim() && env?.SMTP_USER && String(env.SMTP_USER).trim() && env?.SMTP_PASS && String(env.SMTP_PASS).trim()
    );
  }

  function toBase64Utf8(str) {
    const bytes = encoder2.encode(str);
    let binary = "";
    const chunkSize = 32768;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function wrapBase64(b64, width = 76) {
    const lines = [];
    for (let i = 0; i < b64.length; i += width) {
      lines.push(b64.slice(i, i + width));
    }
    return lines.join("\r\n");
  }

  function withTimeout(promise, ms) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new AppError(504, ERR.SMTP_TIMEOUT));
      }, ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
  }

  const otpPurposes = new Set(["register", "login_second_factor", "reset", "lock", "unlock", "change_email",
    "set_password", "login_key", "recovery_login", "bind_recovery_email", "remove_recovery_email",
    "release_login", "review_login", "contributor_register", "contributor_reset", "node_create"]);

  function otpPurpose(purpose) {
    const aliases = { reset_password: "reset", lock_account: "lock", unlock_account: "unlock" };
    const key = aliases[purpose] ?? purpose;
    return otpPurposes.has(key) ? key : "register";
  }

  function buildOtpEmailMessage({ appName = "Osmium", purpose, otp, seconds = 600, language }) {
    const locale = matchLanguage(language) ?? "zh-CN";
    const brand = String(appName).trim() || "Osmium";
    const key = otpPurpose(purpose);
    const sensitive = !["register", "bind_recovery_email", "contributor_register"].includes(key);
    const formatUnit = (value, unit) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value);
    const duration = [seconds >= 60 && formatUnit(Math.floor(seconds / 60), "minute"),
      (seconds < 60 || seconds % 60 !== 0) && formatUnit(seconds % 60, "second")]
      .filter(Boolean).join(locale.startsWith("zh-") || locale === "ja-JP" ? "" : " ");
    const description = [t(locale, "codeInstructions")];
    if (key === "lock") description.push(t(locale, "lockCaution"));
    return renderAccountEmail({
      language: locale,
      appName: brand,
      headline: brand + " - " + t(locale, key),
      description: description.join("\n\n"),
      otp,
      reminder: t(locale, "codeExpires", { duration }),
      safety: t(locale, sensitive ? "safety" : "ignore")
    });
  }

  function renderAccountEmail({ language = "zh-CN", appName = "Osmium", headline, description, subject = headline, otp = "",
    reminder, safety, actionUrl, actionLabel, footer }) {
    const logoCid = `logo-${crypto.randomUUID()}@osmium.org.cn`;
    const paragraphs = String(description).split(/\r?\n\s*\r?\n/).filter(Boolean);
    const link = actionUrl && actionLabel ? new URL(actionUrl) : null;
    if (link && (link.protocol !== "https:" || link.username || link.password)) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    const paragraph = text => text
      ? `<p style="margin:0 0 18px;line-height:1.75;">${escapeHtmlAttr(text).replace(/\r?\n/g, "<br>")}</p>`
      : "";
    const body = [headline, ...paragraphs, otp, reminder, safety,
      link && actionLabel + "\n" + link.href, footer].filter(Boolean).join("\n\n");
    const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtmlAttr(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;color:#161616;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff">
<tr><td align="center" style="padding:36px 24px 44px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;text-align:left;">
<tr><td align="left" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Arial,sans-serif;font-size:16px;line-height:1.75;color:#161616;overflow-wrap:anywhere;word-break:break-word;">
<img src="cid:${logoCid}" width="42" height="42" alt="${escapeHtmlAttr(appName)}" style="display:block;width:42px;height:42px;border:0;">
<h1 style="margin:22px 0 32px;font-size:32px;font-weight:500;line-height:1.3;color:#101010;">${escapeHtmlAttr(headline)}</h1>
${paragraphs.map(paragraph).join("")}
${otp ? `<p dir="ltr" style="margin:12px 0 22px;font-size:34px;line-height:1.3;font-weight:700;letter-spacing:1px;font-variant-numeric:tabular-nums;white-space:nowrap;color:#101010;">${escapeHtmlAttr(otp)}</p>` : ""}
${paragraph(reminder)}
${paragraph(safety)}
${link ? `<p style="margin:0 0 20px;"><a href="${escapeHtmlAttr(link.href)}" style="color:#1670b6;text-decoration:underline;">${escapeHtmlAttr(actionLabel)}</a></p>` : ""}
${footer ? `<p style="margin:34px 0 0;color:#686868;font-size:13px;line-height:1.65;">${escapeHtmlAttr(footer)}</p>` : ""}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
    return { subject, body, html, logoCid };
  }

  function verifySmtpConnection(smtpConfig) {
    return sendEmailSmtp(smtpConfig, {}, true);
  }

  async function sendEmailSmtp(smtpConfig, {
    to,
    subject,
    body,
    deliveryId,
    logoCid,
    html = ""
  }, verifyOnly = false) {
    const senderEmail = smtpConfig.from ?? smtpConfig.user;
    if (/[\r\n\0]/.test(smtpConfig.user) || /[\r\n\0<>]/.test(senderEmail) || /[\r\n\0]/.test(smtpConfig.fromName) || /[\r\n\0<>]/.test(to) || /[\r\n\0]/.test(subject)) {
      throw new AppError(400, ERR.INVALID_EMAIL_HEADER);
    }
    const senderDomain = senderEmail.includes("@") ? senderEmail.split("@")[1] : "worker.local";
    const ehloDomain = /^[a-zA-Z0-9.-]+$/.test(senderDomain) ? senderDomain : "worker.local";
    const socket = connect({
      hostname: smtpConfig.host,
      port: smtpConfig.port
    }, {
      secureTransport: smtpConfig.transport === "plain" ? "off" : "on",
      allowHalfOpen: false
    });
    let lineReader = null;
    let writer = null;
    let submitted = false;
    let permanentRejection = false;
    let stage = "connection";
    let replyCode;
    const writeCmd =   __name2((cmd) => writer.write(encoder2.encode(`${cmd}\r
`)), "writeCmd");
    const expectCode =   __name2(async (codes) => {
      const res = await lineReader.readResponse();
      if (!codes.includes(res.code)) {
        permanentRejection = res.code >= 500;
        replyCode = res.code;
        if (permanentRejection && res.code < 600 && ["recipient", "data", "delivery"].includes(stage)) {
          throw new AppError(422, ERR.SMTP_RECIPIENT_REJECTED);
        }
        throw new AppError(502, ERR.SMTP_SEND_FAILED);
      }
      return res;
    }, "expectCode");
    try {
      await withTimeout(socket.opened, 1e4);
      lineReader = new SmtpLineReader(socket.readable);
      writer = socket.writable.getWriter();
      await withTimeout(
        (async () => {
          await expectCode([220]);
          await writeCmd(`EHLO ${ehloDomain}`);
          const ehloRes = await expectCode([250]);
          stage = "authentication";
          const caps = ehloRes.lines.join(" ").toUpperCase();
          const supportsPlain = /\bAUTH\b[^\n]*\bPLAIN\b/.test(caps);
          const supportsLogin = /\bAUTH\b[^\n]*\bLOGIN\b/.test(caps);
          if (supportsPlain || !supportsLogin) {
            await writeCmd(`AUTH PLAIN ${toBase64Utf8(`\0${smtpConfig.user}\0${smtpConfig.pass}`)}`);
            const authRes = await lineReader.readResponse();
            if (authRes.code !== 235) {
              if (supportsLogin) {
                await writeCmd("AUTH LOGIN");
                await expectCode([334]);
                await writeCmd(toBase64Utf8(smtpConfig.user));
                await expectCode([334]);
                await writeCmd(toBase64Utf8(smtpConfig.pass));
                await expectCode([235]);
              } else {
                permanentRejection = authRes.code >= 500;
                replyCode = authRes.code;
                throw new AppError(502, ERR.SMTP_SEND_FAILED);
              }
            }
          } else {
            await writeCmd("AUTH LOGIN");
            await expectCode([334]);
            await writeCmd(toBase64Utf8(smtpConfig.user));
            await expectCode([334]);
            await writeCmd(toBase64Utf8(smtpConfig.pass));
            await expectCode([235]);
          }
          if (verifyOnly) {
            await writeCmd("QUIT");
            return;
          }
          stage = "sender";
          await writeCmd(`MAIL FROM:<${senderEmail}>`);
          await expectCode([250]);
          stage = "recipient";
          await writeCmd(`RCPT TO:<${to}>`);
          await expectCode([250, 251]);
          stage = "data";
          await writeCmd("DATA");
          await expectCode([354]);
          const encodedFrom = `=?UTF-8?B?${toBase64Utf8(smtpConfig.fromName)}?=`;
          const encodedSubj = `=?UTF-8?B?${toBase64Utf8(subject)}?=`;
          const dateHeader = (  new Date()).toUTCString().replace("GMT", "+0000");
          const localId = /^[0-9a-f]{48}$/.test(deliveryId) ? "osmium-d1." + deliveryId : crypto.randomUUID();
          const msgId = `<${localId}@${ehloDomain}>`;
          const bodyB64 = wrapBase64(toBase64Utf8(body));
          const payloadLines = [
            `From: ${encodedFrom} <${senderEmail}>`,
            `To: <${to}>`,
            `Subject: ${encodedSubj}`,
            `Date: ${dateHeader}`,
            `Message-ID: ${msgId}`,
            "MIME-Version: 1.0"
          ];
          if (html) {
            const boundary = `b_${crypto.randomUUID()}`;
            const related = `r_${crypto.randomUUID()}`;
            payloadLines.push(
              `Content-Type: multipart/alternative; boundary="${boundary}"`,
              "",
              `--${boundary}`,
              "Content-Type: text/plain; charset=UTF-8",
              "Content-Transfer-Encoding: base64",
              "",
              bodyB64,
              `--${boundary}`
            );
            if (logoCid) payloadLines.push(
              `Content-Type: multipart/related; type="text/html"; boundary="${related}"`,
              "",
              `--${related}`
            );
            payloadLines.push(
              "Content-Type: text/html; charset=UTF-8",
              "Content-Transfer-Encoding: base64",
              "",
              wrapBase64(toBase64Utf8(html))
            );
            if (logoCid) payloadLines.push(
              `--${related}`,
              'Content-Type: image/png; name="osmium.png"',
              "Content-Transfer-Encoding: base64",
              `Content-ID: <${logoCid}>`,
              'Content-Disposition: inline; filename="osmium.png"',
              "",
              wrapBase64(OSMIUM_LOGO_PNG_B64),
              `--${related}--`
            );
            payloadLines.push(`--${boundary}--`);
          } else {
            payloadLines.push(
              "Content-Type: text/plain; charset=UTF-8",
              "Content-Transfer-Encoding: base64",
              "",
              bodyB64
            );
          }
          payloadLines.push(".");
          const payload = payloadLines.join("\r\n");
          stage = "delivery";
          submitted = true;
          await writeCmd(payload);
          await expectCode([250]);
          await writeCmd("QUIT").catch(() => {
          });
          await lineReader.readResponse().catch(() => {
          });
        })(),
        15e3
      );
    } catch (err) {
      const failure = err instanceof AppError ? err : new AppError(502, ERR.SMTP_SEND_FAILED);
      if (err !== failure) failure.cause = err;
      failure.smtpRetryable = !submitted && !permanentRejection;
      failure.smtpStage = stage;
      failure.smtpCode = replyCode;
      throw failure;
    } finally {
      lineReader?.release();
      try {
        writer?.releaseLock();
      } catch {
      }
      await socket.close().catch(() => {
      });
    }
  }

  var DEFAULT_DAILY_CAPTCHA_STEP = 50_000;

  var LOGIN_KEY_MAX_COUNT = 10;

  const LOGIN_TICKET_TTL_MS = 120000;

  const LOGIN_TICKET_MAX_ACTIVE = 8;
  const LOGIN_TICKET_CAPACITY = 8192;

  var TWO_FA_CAPTCHA_THRESHOLD = 3;

  var TWO_FA_LOGIN_TTL_MS = 5 * 60 * 1e3;

  var TOTP_SETUP_TTL_MS = 10 * 60 * 1e3;

  var LOGIN_KEY_FAIL_CAPTCHA_THRESHOLD = 5;

  var LOGIN_KEY_FAIL_WINDOW_MS = 15 * 60 * 1e3;

  var RECOVERY_EMAIL_CHANGE_COOLDOWN_MS = 24 * 3600 * 1e3;

  var RECOVERY_LOOKUP_TTL_MS = 10 * 60 * 1e3;

  var OTP_RE = /^\d{6}$/;

  function parsePositiveInt(raw, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
    if (raw === void 0 || raw === null || raw === "") return fallback;
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num < min || num > max) return fallback;
    return num;
  }

  function stripTrailingCrLf(val) {
    return typeof val === "string" ? val.replace(/[\r\n]+$/g, "") : "";
  }

  function getConfig(env) {
    const appSecret = stripTrailingCrLf(env.APP_SECRET);
    const geetestId = typeof env.GEETEST_CAPTCHA_ID === "string" ? env.GEETEST_CAPTCHA_ID.trim() : "";
    const geetestKey = typeof env.GEETEST_CAPTCHA_KEY === "string" ? env.GEETEST_CAPTCHA_KEY.trim() : "";
    const smtpHost = typeof env.SMTP_HOST === "string" ? env.SMTP_HOST.trim() : "";
    const smtpUser = typeof env.SMTP_USER === "string" ? env.SMTP_USER.trim() : "";
    const smtpPass = stripTrailingCrLf(env.SMTP_PASS);
    if (appSecret.length < 32) {
      throw new AppError(500, ERR.SERVER_MISCONFIGURED);
    }
    if (!env.DB) {
      throw new AppError(500, ERR.SERVER_MISCONFIGURED);
    }
    return {
      appSecret,
      geetestId,
      geetestKey,
      smtp: {
        host: smtpHost,
        port: parsePositiveInt(env.SMTP_PORT, 465, 1, 65535),
        user: smtpUser,
        pass: smtpPass,
        fromName: typeof env.SMTP_FROM_NAME === "string" && env.SMTP_FROM_NAME.trim() ? env.SMTP_FROM_NAME.trim().slice(0, 64) : "Osmium"
      },
      quotas: {
        d1DailyReadLimit: parsePositiveInt(env.D1_DAILY_READ_LIMIT, 1e12, 100, 1e12),
        d1DailyWriteLimit: parsePositiveInt(env.D1_DAILY_WRITE_LIMIT, 1e12, 10, 1e12),
        userDailyMaxOps: parsePositiveInt(env.USER_DAILY_MAX_OPS, 500, 10, 1e5)
      },
      ttl: {
        stokenMs: parsePositiveInt(env.STOKEN_TTL_SECONDS, 30 * 24 * 3600, 60) * 1e3,
        ltokenMs: parsePositiveInt(env.LTOKEN_TTL_SECONDS, 86400, 60) * 1e3,
        webStokenMs: parsePositiveInt(env.WEB_STOKEN_TTL_SECONDS, 7 * 24 * 3600, 60) * 1e3,
        webLtokenMs: parsePositiveInt(env.WEB_LTOKEN_TTL_SECONDS, 900, 60) * 1e3,
        challengeMs: parsePositiveInt(env.CAPTCHA_CHALLENGE_TTL_SECONDS, 300, 30, 1800) * 1e3,
        otpMs: parsePositiveInt(env.OTP_TTL_SECONDS, 600, 60, 1800) * 1e3,
        otpCooldownMs: parsePositiveInt(env.OTP_SEND_COOLDOWN_SECONDS, 60, 10, 600) * 1e3,
        qrLoginMs: parsePositiveInt(env.QR_LOGIN_TTL_SECONDS, 180, 60, 600) * 1e3,
        qrConfirmDelayMs: parsePositiveInt(env.QR_CONFIRM_DELAY_SECONDS, 3, 2, 15) * 1e3,
        qrRefreshCaptchaWindowMs: parsePositiveInt(env.QR_REFRESH_CAPTCHA_WINDOW_SECONDS, 60, 10, 600) * 1e3,
        qrRefreshCaptchaThreshold: parsePositiveInt(env.QR_REFRESH_CAPTCHA_THRESHOLD, 3, 1, 20),
        oauthLoginMs: parsePositiveInt(env.OAUTH_LOGIN_TTL_SECONDS, 300, 60, 900) * 1e3
      },
      oauth: {
        apple: {
          file: env.APPLE_OAUTH_FILE?.trim() || (env.DOTENV_CONFIG_PATH ? env.DOTENV_CONFIG_PATH + ".apple" : ""),
          values: env.APPLE_PRIVATE_KEY_BASE64 ? {
            APPLE_TEAM_ID: env.APPLE_TEAM_ID,
            APPLE_KEY_ID: env.APPLE_KEY_ID,
            APPLE_BUNDLE_ID: env.APPLE_BUNDLE_ID,
            APPLE_SERVICE_ID: env.APPLE_SERVICE_ID,
            APPLE_WEB_ENABLED: env.APPLE_WEB_ENABLED,
            APPLE_PRIVATE_KEY_BASE64: env.APPLE_PRIVATE_KEY_BASE64
          } : undefined,
          redirectUri: readPublicOrigin(env) + "/api/auth/oauth/apple/callback"
        },
        microsoft: {
          clientId: env.MICROSOFT_CLIENT_ID?.trim(),
          clientSecret: stripTrailingCrLf(env.MICROSOFT_CLIENT_SECRET),
          file: env.MICROSOFT_OAUTH_FILE?.trim() || (env.DOTENV_CONFIG_PATH ? env.DOTENV_CONFIG_PATH + ".microsoft" : ""),
          redirectUri: readPublicOrigin(env) + "/api/auth/oauth/microsoft/callback"
        },
        github: {
          clientId: env.GITHUB_CLIENT_ID?.trim(),
          clientSecret: env.GITHUB_CLIENT_SECRET?.trim(),
          file: env.GITHUB_OAUTH_FILE?.trim() || (env.DOTENV_CONFIG_PATH ? env.DOTENV_CONFIG_PATH + ".github" : ""),
          redirectUri: readPublicOrigin(env) + "/api/auth/oauth/github/callback"
        },
        google: {
          clientId: typeof env.GOOGLE_CLIENT_ID === "string" ? env.GOOGLE_CLIENT_ID.trim() : "",
          clientSecret: stripTrailingCrLf(env.GOOGLE_CLIENT_SECRET),
          redirectUri: typeof env.GOOGLE_REDIRECT_URI === "string" ? env.GOOGLE_REDIRECT_URI.trim() : ""
        },
        qq: {
          appId: typeof env.QQ_APP_ID === "string" ? env.QQ_APP_ID.trim() : "",
          appKey: stripTrailingCrLf(env.QQ_APP_KEY),
          redirectUri: typeof env.QQ_REDIRECT_URI === "string" ? env.QQ_REDIRECT_URI.trim() : ""
        },
        wechat: {
          appId: typeof env.WECHAT_APP_ID === "string" ? env.WECHAT_APP_ID.trim() : "",
          appSecret: stripTrailingCrLf(env.WECHAT_APP_SECRET),
          redirectUri: typeof env.WECHAT_REDIRECT_URI === "string" ? env.WECHAT_REDIRECT_URI.trim() : "",
          mobileAppId: typeof env.WECHAT_MOBILE_APP_ID === "string" ? env.WECHAT_MOBILE_APP_ID.trim() : "",
          mobileAppSecret: stripTrailingCrLf(env.WECHAT_MOBILE_APP_SECRET)
        }
      },
      crypto: {
        pbkdf2Iterations: parsePositiveInt(env.PBKDF2_ITERATIONS, 1e5, 1e3, 1e5)
      }
    };
  }

  function maskIpForDisplay(rawIp) {
    let ip = String(rawIp || "").trim();
    if (!ip || ip === "-" || ip.toLowerCase() === "unknown") return "";
    if (ip.includes("*")) return ip;
    if (ip.startsWith("[") && ip.endsWith("]")) {
      ip = ip.slice(1, -1).trim();
    }
    const zoneIdx = ip.indexOf("%");
    if (zoneIdx > 0) ip = ip.slice(0, zoneIdx);
    if (/^::ffff:/i.test(ip)) {
      ip = ip.slice(7);
    }
    const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
      return `${v4[1]}.${v4[2]}.*.*`;
    }
    if (ip.includes(":")) {
      const parts = ip.split("::");
      let groups;
      if (parts.length === 2) {
        const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
        const right = parts[1] ? parts[1].split(":").filter(Boolean) : [];
        const missing = Math.max(0, 8 - left.length - right.length);
        groups = [...left, ...Array(missing).fill("0"), ...right];
      } else {
        groups = ip.split(":").filter(Boolean);
      }
      if (groups.length >= 2) {
        return `${groups[0]}:${groups[1]}:*:*`;
      }
      if (groups.length === 1) {
        return `${groups[0]}:*:*`;
      }
    }
    if (ip.length <= 3) return "***";
    return `${ip.slice(0, 3)}***`;
  }

  function extractBearerOrHeader(request, headerName) {
    const direct = request.headers.get(headerName)?.trim() || "";
    const auth = request.headers.get("Authorization");
    const bearer = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (direct && bearer && direct !== bearer) throw new AppError(400, ERR.INVALID_INPUT);
    return direct || bearer;
  }

  function requireOptionalDeviceSecret(raw) {
    if (raw === void 0 || raw === null || raw === "") return "";
    if (typeof raw !== "string") {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    const norm = normalizeDeviceSecret(raw);
    if (!norm) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    return norm;
  }

  function assertAllowedKeys(obj, allowedKeys) {
    if (!isPlainObject(obj)) {
      throw new AppError(400, ERR.INVALID_INPUT);
    }
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (FORBIDDEN_KEYS.has(k) || !allowedKeys.has(k)) {
        throw new AppError(400, ERR.INVALID_INPUT);
      }
    }
  }

  function validateAuthBody(body, allowedFields) {
    assertAllowedKeys(body, new Set(allowedFields));
    return body;
  }

  function validateEmail(email) {
    if (typeof email !== "string" || /[\r\n\0]/.test(email)) {
      throw new AppError(400, ERR.INVALID_EMAIL);
    }
    const normalized = email.trim().toLowerCase();
    if (normalized.length < 5 || normalized.length > 254 || !EMAIL_RE.test(normalized)) {
      throw new AppError(400, ERR.INVALID_EMAIL);
    }
    return normalized;
  }

  function validatePassword(password) {
    if (typeof password !== "string" || password.length < 8 || password.length > 128 || /[\0\r\n]/.test(password)) {
      throw new AppError(400, ERR.INVALID_PASSWORD);
    }
    return password;
  }

  function validateRegistration(password, email, username) {
    if (openLayoutModeration().rejectedUsername(username)) throw new AppError(400, ERR.INVALID_USERNAME);
    if (passwordMatchesAccount(password, email, username)) {
      throw new AppError(400, ERR.PASSWORD_MATCHES_ACCOUNT);
    }
  }

  function validateOtpCode(code) {
    if (typeof code !== "string" || !OTP_RE.test(code.trim())) {
      throw new AppError(400, ERR.INVALID_OTP_FORMAT);
    }
    return code.trim();
  }

  function validateOpaqueId(value) {
    if (typeof value !== "string" || !OPAQUE_ID_RE.test(value)) {
      throw new AppError(400, ERR.INVALID_IDENTIFIER);
    }
    return value;
  }

  function resolveRequestTokenScope(request, osVersion = "", platform = "") {
    const scopeHdr = (request?.headers?.get("X-Osmium-Client-Scope") || "").trim().toLowerCase();
    if (scopeHdr === "web" || String(platform || "").trim().toLowerCase() === "web" || isWebOsVersion(osVersion)) {
      return "web";
    }
    return "client";
  }

  function normalizeDeviceSecret(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (trimmed.length < 16 || trimmed.length > 128) return "";
    if (!/^[a-zA-Z0-9_.\-=+/]+$/.test(trimmed)) return "";
    return trimmed;
  }

  function generateCandidateDeviceId() {
    const buf = new Uint32Array(1);
    const limit = 36e8;
    while (true) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) {
        return String(1e8 + buf[0] % 9e8);
      }
    }
  }

  function registrationEnabled(env) {
    return readServicePolicy(env).registration;
  }

  async function provisionAppAccount(env, input) {
    const cfg = getConfig(env);
    const keys = await getKeyRing(cfg.appSecret);
    const email = validateEmail(input.email);
    const password = validatePassword(input.password);
    const username = sanitizeUsername(requireOptionalString(input.username)) || generateDefaultUsername();
    validateRegistration(password, email, username);
    const id = crypto.randomUUID();
    const now = Date.now();
    const emailHmac = await hmacHex(keys.emailHmacKey, email);
    if (await env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?")
      .bind(emailHmac, emailHmac).first()) throw new Error("Email already exists");
    const passwordHash = await hashPassword(password, keys.authPepperKey, cfg.crypto.pbkdf2Iterations);
    const [emailEnc, usernameEnc, passwordEnc] = await Promise.all([
      encryptField(keys.dataAesKey, email, id),
      encryptField(keys.dataAesKey, username, id),
      encryptField(keys.dataAesKey, passwordHash, id)
    ]);
    await env.DB.prepare(`INSERT INTO users
    (id,email_hmac,email_enc,username_enc,password_enc,last_accessed_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).bind(id, emailHmac, emailEnc, usernameEnc, passwordEnc, now, now, now).run();
    indexFeedbackName(id, feedbackName(username));
    return id;
  }

  async function sendCommunityVerification(env, to, code, purpose = "register", receipt, language) {
    const { smtp } = getConfig(env);
    const templates = { register: "contributor_register", password_reset: "contributor_reset", node_create: "node_create" };
    const message = buildOtpEmailMessage({ purpose: templates[purpose], otp: code, language });
    await sendViaConfiguredSmtp(env, smtp, { to, ...message }, receipt);
  }

  function notificationEmail(language, title, description, actionUrl, action, footer) {
    const headline = t(language, title);
    return renderAccountEmail({ language, headline, description, subject: "Osmium - " + headline,
      actionUrl, actionLabel: action && t(language, action), footer: footer && t(language, footer) });
  }

  async function sendCommunityNotice(env, to, language, title, description, action) {
    const { smtp } = getConfig(env);
    const origin = readContributorOrigin(env);
    if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("Invalid contributor portal origin");
    const actionUrl = new URL("/workspace/nodes", origin).href;
    const message = notificationEmail(language, title, description, actionUrl, action, "noticeFooter");
    await sendViaConfiguredSmtp(env, smtp, { to, ...message });
  }

  async function sendCommunityOfflineNotice(env, to, name, offlineSince, language) {
    const locale = matchLanguage(language) ?? "zh-CN";
    const time = new Intl.DateTimeFormat(locale, {
      timeZone: "Asia/Shanghai", dateStyle: "long", timeStyle: "medium"
    }).format(offlineSince);
    await sendCommunityNotice(env, to, locale, "offlineTitle", t(locale, "offlineBody", { name, time }), "myNodes");
  }

  async function sendCommunityUpgradeNotice(env, to, version, language) {
    const locale = matchLanguage(language) ?? "zh-CN";
    await sendCommunityNotice(env, to, locale, "upgradeTitle", t(locale, "upgradeBody", { version }), "portal");
  }

  async function sendReleaseEmail(env, to, { code = "", url = "", receipt, review = false, language }) {
    const { smtp } = getConfig(env);
    const locale = matchLanguage(language) ?? "zh-CN";
    const message = url
      ? notificationEmail(locale, "pendingRelease", t(locale, "reviewChanges"), url, "viewChanges")
      : buildOtpEmailMessage({ purpose: review ? "review_login" : "release_login", otp: code, language: locale });
    await sendViaConfiguredSmtp(env, smtp, { to, ...message }, receipt);
  }

  async function sendLayoutShareEmail(env, uid, encodedAddress) {
    const cfg = getConfig(env);
    const keys = await getKeyRing(cfg.appSecret);
    const to = validateEmail(await decryptField(keys.dataAesKey, encodedAddress, uid));
    const language = env.LANGUAGE_PREFERENCES?.get("account", uid) ?? "zh-CN";
    const message = notificationEmail(language, "layoutTitle", t(language, "layoutBody"));
    await sendViaConfiguredSmtp(env, cfg.smtp, { to, ...message });
  }

  async function sendViaConfiguredSmtp(env, smtp, message, receipt) {
    if (!receipt && env.MAIL_RECEIPTS) {
      const keys = await getKeyRing(getConfig(env).appSecret);
      receipt = env.MAIL_RECEIPTS.issue(600, false, await hmacHex(keys.emailHmacKey, validateEmail(message.to)));
    }
    if (receipt) message.deliveryId = receipt.id;
    try {
      if (!env.SMTP_UPSTREAM_ROUTER) return await sendEmailSmtp(smtp, message);
      if (!await env.SMTP_UPSTREAM_ROUTER(smtp.fromName, message, sendEmailSmtp)) {
        const failure = new AppError(503, ERR.SMTP_SEND_FAILED);
        failure.smtpRetryable = true;
        throw failure;
      }
    } catch (error) {
      if (receipt) env.MAIL_RECEIPTS.finish(receipt.id, error.code === ERR.SMTP_RECIPIENT_REJECTED ? "rejected" : "closed");
      throw error;
    }
  }

  const feedbackTickets = new Map();
  const feedbackNonces = new Map();
  const feedbackMail = new Map();
  const feedbackPreviews = new Map();
  const contributorCache = { ids: new Set(), refreshAt: 0, validUntil: 0, pending: null };
  const directory = { secret: secureRandom(32), byName: new Map(), byId: new Map(), after: 0, loading: null };
  const feedbackUid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const feedbackImages = new Map();
  const feedbackReads = new Map();
  let feedbackImageBytes = 0, feedbackReviewer = 0, reviewingFeedback = false;
  const feedbackOrigin = "https://feedback.osmium.org.cn";
  const feedbackPlatforms = new Set(["windows", "macos", "linux", "android", "ios", "harmony", "web"]);
  const metricLimits = [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1000, 60000, 1000, 1000000, 1, 1, 1, 1, 1, 1, 1];

  function feedbackSettings(env) {
    if (!env.DOTENV_CONFIG_PATH) return null;
    try {
      const settings = JSON.parse(readFileSync(env.DOTENV_CONFIG_PATH + ".feedback", "utf8"));
      if (/^[0-9a-f]{64}$/.test(settings.secret)) return settings;
    } catch {}
    return null;
  }

  function pruneFeedback(map, now) {
    for (const [key, item] of map) {
      if (item.expires > now) break;
      map.delete(key);
    }
  }

  function jpegBytes(value) {
    if (typeof value !== "string" || value.length > 6_666_668) return null;
    const bytes = Buffer.from(value, "base64");
    if (bytes.length < 16 || bytes.length >= 5_000_000 || bytes.toString("base64") !== value ||
        bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
    return bytes;
  }

  async function reviewFeedbackImage(env, image) {
    const paths = (env.OSMIUM_IMAGE_REVIEW_SOCKETS || "/run/osmium-review-1/review.sock,/run/osmium-review-2/review.sock")
      .split(",").map(value => value.trim()).filter(Boolean);
    if (!paths.length || !env.IMAGE_REVIEWS || reviewingFeedback) throw new Error("Image review busy");
    reviewingFeedback = true;
    const prefix = "data:image/jpeg;base64,";
    try {
      return await new Promise((resolve, reject) => {
        const socket = createConnection({ path: paths[feedbackReviewer++ % paths.length] });
        const timer = setTimeout(fail, 125000);
        let pending = "", checked = false, allowed = false;
        function finish(value) {
          clearTimeout(timer);
          socket.destroy();
          resolve(value);
        }
        function fail() {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error("Feedback review unavailable"));
        }
        socket.once("error", fail);
        socket.once("close", fail);
        socket.once("connect", () => socket.write(JSON.stringify({ kind: "feedback", image: prefix + image }) + "\n"));
        socket.setEncoding("utf8");
        socket.on("data", chunk => {
          pending += chunk;
          if (pending.length > 6_668_000) return fail();
          if (!chunk.includes("\n")) return;
          try {
            const result = JSON.parse(pending);
            pending = "";
            if (!checked && result.stage === "text" && typeof result.text === "string" && result.text.length <= 4096) {
              const policy = openLayoutModeration();
              checked = true;
              allowed = !policy.rejectedText(result.text) && policy.maskFeedbackText(result.text) === result.text;
              socket.write(JSON.stringify({ allow: allowed }) + "\n");
            } else if (result.outcome === "rejected" && ["format", "exposure", "text", "guard"].includes(result.stage)) {
              finish(null);
            } else if (checked && allowed && result.stage === "guard" && result.outcome === "approved" &&
                typeof result.image === "string" && result.image.startsWith(prefix)) {
              const bytes = jpegBytes(result.image.slice(prefix.length));
              if (!bytes) return fail();
              finish(bytes);
            } else fail();
          } catch { fail(); }
        });
      });
    } finally {
      reviewingFeedback = false;
    }
  }

  function forgetFeedbackImage(id) {
    const image = feedbackImages.get(id);
    if (image) feedbackImageBytes -= image.bytes.length;
    feedbackImages.delete(id);
  }

  async function readFeedbackImage(pool, key, id, aad) {
    const cached = feedbackImages.get(id);
    if (cached?.expires > Date.now()) return cached.bytes;
    if (feedbackReads.has(id)) return feedbackReads.get(id);
    if (feedbackReads.size >= 6) throw new Error("Image reads busy");
    const pending = (async () => {
      const { blob } = await pool.call("feedback-read", { id }, 18000);
      if (typeof blob !== "string" || blob.length > 6_666_704) throw new Error("Invalid image response");
      const packed = Buffer.from(blob, "base64");
      if (packed.length < 44 || packed.length >= 5_000_028) throw new Error("Invalid image size");
      const bytes = Buffer.from(await crypto.subtle.decrypt({
        name: "AES-GCM", iv: packed.subarray(0, 12), additionalData: aad
      }, key, packed.subarray(12)));
      if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw new Error("Invalid image");
      forgetFeedbackImage(id);
      while (feedbackImages.size >= 128 || feedbackImageBytes + bytes.length > 24 * 1024 * 1024) {
        forgetFeedbackImage(feedbackImages.keys().next().value);
      }
      feedbackImages.set(id, { bytes, expires: Date.now() + 60000 });
      feedbackImageBytes += bytes.length;
      return bytes;
    })();
    feedbackReads.set(id, pending);
    try { return await pending; } finally { feedbackReads.delete(id); }
  }

  async function feedbackImage(env, keys, data) {
    const { id, action } = data;
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) return errJson(400, ERR.INVALID_INPUT);
    const pool = env.ACCOUNT_STORAGE?.pool;
    if (!pool?.call) return okJson(ERR.OK, { state: "unavailable" });
    const aad = encoder.encode("osmium:feedback-image:v1:" + id);
    try {
      if (action === "image-remove") {
        forgetFeedbackImage(id);
        const result = await pool.call("feedback-remove", { id }, 10000);
        return okJson(ERR.OK, { deleted: result.deleted === true });
      }
      if (action === "image-read") {
        const bytes = await readFeedbackImage(pool, keys.dataAesKey, id, aad);
        return okJson(ERR.OK, { image: bytes.toString("base64") }, 200, { "Cache-Control": "private, no-store" });
      }
      if (action !== "image-review" || !jpegBytes(data.image) || typeof data.owner !== "string" ||
          !await env.DB.prepare("SELECT 1 FROM users WHERE id=? AND locked=0").bind(data.owner).first()) {
        return okJson(ERR.OK, { state: "rejected" });
      }
      const image = await reviewFeedbackImage(env, data.image);
      if (!image) return okJson(ERR.OK, { state: "rejected" });
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, keys.dataAesKey, image);
      const packed = Buffer.concat([iv, Buffer.from(encrypted)]);
      const result = await pool.call("feedback-put", { id, blob: packed.toString("base64") }, 25000);
      if (result.digest !== createHash("sha256").update(packed).digest("hex")) throw new Error("Invalid image acknowledgement");
      return okJson(ERR.OK, { state: "approved" });
    } catch {
      return okJson(ERR.OK, { state: "unavailable" });
    }
  }

  async function feedbackStoragePart(env, settings, data) {
    const { id, part, action } = data;
    const file = action.startsWith("file-");
    const crash = action.startsWith("crash-");
    const operation = action.split("-")[1];
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id) ||
        !Number.isSafeInteger(part) || part < 0 || part >= (crash ? 1 : file ? 10 : 4)) return errJson(400, ERR.INVALID_INPUT);
    const pool = env.ACCOUNT_STORAGE?.pool;
    if (!pool?.call) return errJson(503, ERR.INTERNAL_ERROR);
    const scope = crash ? "feedback-crash:v1:" : file ? "feedback-file:v1:" : "feedback-log:v1:";
    const limit = crash ? 65536 : 3_000_040;
    const encodedLimit = Math.ceil(limit / 3) * 4;
    const objectId = createHmac("sha256", settings.secret).update(scope + id + ":" + part).digest("hex").slice(0, 32);
    try {
      if (operation === "remove") {
        const result = await pool.call("feedback-remove", { id: objectId }, 10000);
        return okJson(ERR.OK, { deleted: result.deleted === true });
      }
      if (operation === "read") {
        const { blob } = await pool.call("feedback-read", { id: objectId }, 18000);
        if (typeof blob !== "string" || blob.length > encodedLimit) return errJson(503, ERR.INTERNAL_ERROR);
        return okJson(ERR.OK, { blob }, 200, { "Cache-Control": "private, no-store" });
      }
      if (operation !== "put" || typeof data.blob !== "string" || data.blob.length > encodedLimit) {
        return errJson(400, ERR.INVALID_INPUT);
      }
      const bytes = Buffer.from(data.blob, "base64");
      if (bytes.length <= 40 || bytes.length > limit || bytes.toString("base64") !== data.blob) {
        return errJson(400, ERR.INVALID_INPUT);
      }
      const result = await pool.call("feedback-put", { id: objectId, blob: data.blob }, 24000);
      if (result.digest !== createHash("sha256").update(bytes).digest("hex")) return errJson(503, ERR.INTERNAL_ERROR);
      return okJson(ERR.OK, { digest: result.digest });
    } catch {
      return errJson(503, ERR.INTERNAL_ERROR);
    }
  }

  function feedbackTransfer(value, count) {
    if (value === undefined) return null;
    if (!isPlainObject(value)) throw new AppError(400, ERR.INVALID_INPUT);
    validateAuthBody(value, ["lengths", "sha256", "gzip"]);
    const { lengths, sha256, gzip } = value;
    if (!Array.isArray(lengths) || lengths.length !== count ||
        lengths.some(length => !Number.isSafeInteger(length) || length <= 0) ||
        lengths.reduce((total, length) => total + length, 0) > 10_000_000 ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) || typeof gzip !== "boolean" ||
        (!count && gzip)) throw new AppError(400, ERR.INVALID_INPUT);
    return { lengths, sha256, gzip, key: secureRandom(32).toString("base64url") };
  }

  function feedbackDiagnostics(logs, now) {
    const invalid = () => { throw new AppError(400, ERR.INVALID_INPUT); };
    if (!Array.isArray(logs) || logs.length > 6) invalid();
    return logs.map(log => {
      if (!isPlainObject(log)) invalid();
      validateAuthBody(log, ["at", "role", "duration", "events"]);
      const { at, role, duration, events } = log;
      if (!Number.isSafeInteger(at) || at < 1577836800 || at > now / 1000 + 86400 ||
          !["host", "controller", "unknown"].includes(role) ||
          !Number.isSafeInteger(duration) || duration < 0 || duration > 604800 ||
          !Array.isArray(events) || events.length < 1 || events.length > 48) invalid();
      return { at: Math.floor(at / 60) * 60, role, duration, events: events.map(event => {
        if (!Array.isArray(event) || event.length !== 3 || !event.every(Number.isSafeInteger)) invalid();
        const [offset, code, value] = event;
        if (offset < 0 || offset > 604800 || code < 1 || code >= metricLimits.length ||
            value < 0 || value > metricLimits[code]) invalid();
        return [offset, code, value];
      }) };
    });
  }

  async function feedbackAccount(env, uid, device, now, includeAvatar = false) {
    return env.DB.prepare(`SELECT u.id,u.username_enc,u.token_version,u.has_email,u.email_hmac,d.stoken_hmac,d.token_scope,
      CASE WHEN ? THEN u.avatar_enc END AS avatar_enc
      FROM users u JOIN user_devices d ON d.user_id=u.id WHERE u.id=? AND d.device_id=?
      AND d.stoken_expires_at>? AND u.locked=0`).bind(includeAvatar ? 1 : 0, uid, device, Math.floor(now / 1000)).first();
  }

  async function publishedAvatar(row, keys) {
    if (!row?.avatar_enc) return null;
    const avatar = await decryptField(keys.dataAesKey, row.avatar_enc, row.id).catch(() => null);
    return validateAndCheckAvatarDataUri(avatar).value ?? null;
  }

  function feedbackAdmin(row, settings) {
    return Boolean(row && row.id === settings.admin && !row.locked && row.has_email &&
      timingSafeEqualStr(settings.adminEmail, row.email_hmac));
  }

  function feedbackName(raw) {
    if (typeof raw !== "string" || /[@\p{Cc}\p{Bidi_Control}]|(?:\d{1,3}\.){3}\d{1,3}/u.test(raw)) return "";
    return raw.trim().slice(0, 60).toWellFormed();
  }

  function directoryKey(name) {
    return createHmac("sha256", directory.secret).update(name.normalize("NFC")).digest("hex");
  }

  function indexFeedbackName(uid, name) {
    const old = directory.byId.get(uid);
    const key = name ? directoryKey(name) : null;
    if (key === old) return;
    if (old) {
      const names = directory.byName.get(old);
      names.delete(uid);
      if (!names.size) directory.byName.delete(old);
      directory.byId.delete(uid);
    }
    if (!key) return;
    const users = directory.byName.get(key) ?? new Set();
    users.add(uid);
    directory.byName.set(key, users);
    directory.byId.set(uid, key);
  }

  async function loadFeedbackNames(env, keys) {
    for (;;) {
      const { results } = await env.DB.prepare("SELECT rowid AS n,id,username_enc FROM users WHERE rowid>? ORDER BY rowid LIMIT 100")
        .bind(directory.after).all();
      await Promise.all(results.map(async row => {
        if (directory.byId.has(row.id)) return;
        const name = await decryptField(keys.dataAesKey, row.username_enc, row.id).catch(() => "");
        if (!directory.byId.has(row.id)) indexFeedbackName(row.id, feedbackName(name));
      }));
      if (results.length) directory.after = results.at(-1).n;
      if (results.length < 100) break;
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  async function feedbackPeople(env, keys, settings, actor, ids, query = "") {
    if (typeof query !== "string" || query.length > 60 || !Array.isArray(ids) || ids.length > 40 ||
        ids.some(id => typeof id !== "string" || !feedbackUid.test(id))) return null;
    const name = feedbackName(query);
    const candidates = new Set(ids);
    if (name) {
      directory.loading ??= loadFeedbackNames(env, keys).finally(() => { directory.loading = null; });
      await directory.loading;
      for (const uid of directory.byName.get(directoryKey(name)) ?? []) {
        if (candidates.size >= 80) break;
        candidates.add(uid);
      }
    }
    candidates.delete(actor);
    if (!candidates.size) return [];
    const slots = [...candidates].map(() => "?").join(",");
    const { results } = await env.DB.prepare(`SELECT u.id,u.username_enc,u.email_hmac,u.has_email FROM users u
      WHERE u.locked=0 AND u.id IN (${slots}) AND NOT EXISTS (
        SELECT 1 FROM user_blacklist b WHERE (b.user_id=? AND b.blocked_user_id=u.id)
          OR (b.user_id=u.id AND b.blocked_user_id=?))`).bind(...candidates, actor, actor).all();
    const found = new Map(results.map(row => [row.id, row]));
    const people = [];
    for (const uid of candidates) {
      const user = found.get(uid);
      if (!user) continue;
      const display = feedbackName(await decryptField(keys.dataAesKey, user.username_enc, uid).catch(() => ""));
      if (!ids.includes(uid) && (!display || display.normalize("NFC") !== name.normalize("NFC"))) continue;
      people.push({ uid, name: display, admin: feedbackAdmin(user, settings) });
    }
    return people;
  }

  async function blockFeedbackUser(env, keys, settings, actor, target, now) {
    if (typeof target !== "string" || !feedbackUid.test(target) || target === actor || target === settings.admin) {
      return okJson(ERR.OK, { blocked: false });
    }
    const user = await env.DB.prepare("SELECT username_enc FROM users WHERE id=?").bind(target).first();
    if (!user) return okJson(ERR.OK, { blocked: false });
    const name = feedbackName(await decryptField(keys.dataAesKey, user.username_enc, target)) || "Osmium User";
    const encrypted = await encryptField(keys.dataAesKey, name, actor);
    await env.DB.prepare(`INSERT INTO user_blacklist(user_id,blocked_user_id,blocked_username_enc,created_at)
      VALUES(?,?,?,?) ON CONFLICT(user_id,blocked_user_id) DO NOTHING`).bind(actor, target, encrypted, now).run();
    return okJson(ERR.OK, { blocked: true });
  }

  async function repositoryContributors() {
    const ids = new Set();
    const signal = AbortSignal.timeout(8000);
    for (let page = 1; page <= 20; page++) {
      const response = await fetch("https://api.github.com/repos/OsmiumRemote/Osmium/contributors?per_page=100&page=" + page, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "OsmiumFeedback" },
        redirect: "error", signal
      });
      const rows = JSON.parse(await readServiceText(response, 262144));
      if (!Array.isArray(rows) || rows.length > 100) throw new Error("Invalid contributor list");
      for (const user of rows) {
        if (user?.type === "User" && Number.isSafeInteger(user.id) && user.id > 0 &&
            Number.isSafeInteger(user.contributions) && user.contributions > 0) ids.add(String(user.id));
      }
      if (rows.length < 100) return ids;
    }
    throw new Error("Incomplete contributor list");
  }

  function refreshFeedbackContributors() {
    if (contributorCache.pending || contributorCache.refreshAt > Date.now()) return contributorCache.pending;
    contributorCache.pending = repositoryContributors().then(ids => {
      contributorCache.ids = ids;
      contributorCache.refreshAt = Date.now() + 30 * 60_000;
      contributorCache.validUntil = Date.now() + 24 * 3600_000;
    }).catch(() => {
      contributorCache.refreshAt = Date.now() + 5 * 60_000;
      console.warn("[Feedback] GitHub contributor refresh delayed");
    }).finally(() => { contributorCache.pending = null; });
    return contributorCache.pending;
  }

  async function feedbackAvatars(env, keys, ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 26 || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== "string" || !feedbackUid.test(id))) {
      return errJson(400, ERR.INVALID_INPUT);
    }
    const slots = ids.map(() => "?").join(",");
    const rows = await env.DB.prepare("SELECT u.id,u.avatar_enc,g.provider_uid AS github_id FROM users u " +
      "LEFT JOIN user_oauth_identities g ON g.user_id=u.id AND g.provider='github' WHERE u.locked=0 AND u.id IN (" + slots + ")")
      .bind(...ids).all();
    const byId = new Map(rows.results.map(row => [row.id, row]));
    const pending = rows.results.some(row => row.github_id) && refreshFeedbackContributors();
    const avatars = await Promise.all(ids.map(id => publishedAvatar(byId.get(id), keys)));
    if (pending && contributorCache.validUntil <= Date.now()) {
      await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 800))]);
    }
    const active = contributorCache.validUntil > Date.now();
    const contributors = ids.map(id => active && contributorCache.ids.has(String(byId.get(id)?.github_id)));
    return okJson(ERR.OK, { avatars, contributors }, 200, { "Cache-Control": "private, no-store" });
  }

  async function githubThumbnail(id, signal) {
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const response = await fetch("https://avatars.githubusercontent.com/u/" + id + "?s=96", { redirect: "error", signal });
    return readRemoteAvatar(response);
  }

  async function githubPreview({ owner, repo, issue }, now) {
    if (typeof owner !== "string" || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) ||
        typeof repo !== "string" || !/^[a-z0-9_.-]{1,100}$/i.test(repo) || /^\.+$/.test(repo) ||
        !Number.isSafeInteger(issue) || issue < 0 || issue > 9999999999) return errJson(400, ERR.INVALID_INPUT);
    const path = owner + "/" + repo + (issue ? "/issues/" + issue : "");
    const key = path.toLowerCase();
    pruneFeedback(feedbackPreviews, now);
    const cached = feedbackPreviews.get(key);
    if (cached) return okJson(ERR.OK, cached.value);
    const signal = AbortSignal.timeout(2400);
    const response = await fetch("https://api.github.com/repos/" + path, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "OsmiumFeedback" },
      redirect: "error", signal
    });
    const item = JSON.parse(await readServiceText(response, 131072));
    const clean = (text, limit) => typeof text === "string" ?
      openLayoutModeration().maskFeedbackText(Array.from(text.replace(/[\p{C}\s]+/gu, " ").trim()).slice(0, limit).join("")) : "";
    const preview = {
      title: clean(issue ? item.title : item.full_name, 120),
      description: clean(issue ? item.body : item.description, 180),
      thumbnail: await githubThumbnail(issue ? item.user?.id : item.owner?.id, signal).catch(() => null)
    };
    if (feedbackPreviews.size >= 96) feedbackPreviews.delete(feedbackPreviews.keys().next().value);
    feedbackPreviews.set(key, { value: preview, expires: now + 600000 });
    return okJson(ERR.OK, preview);
  }

  async function issueFeedbackTicket(hub, context) {
    const { request, cfg, clientIp, now, keys } = context;
    const auth = hub._authorizeSecurityOp(request, cfg, {
      rateKey: "feedback:" + clientIp, rateMax: 60, rateWindowMs: 60000, requireUnlocked: true, allowWebScope: true
    });
    if (!feedbackSettings(hub.env)) return errJson(503, ERR.INTERNAL_ERROR);
    const web = auth.scope === "web";
    if (web !== (request.headers.get("Origin") === "https://web.osmium.org.cn") ||
        (web && request.headers.get("X-Osmium-Client-Scope") !== "web")) return errJson(403, ERR.FORBIDDEN);
    const { parsed } = await readJsonBody(request, 16384);
    validateAuthBody(parsed, ["platform", "logs", "transfer"]);
    if (!feedbackPlatforms.has(parsed.platform) || web !== (parsed.platform === "web")) return errJson(400, ERR.INVALID_INPUT);
    if (web && parsed.transfer !== undefined) return errJson(403, ERR.FORBIDDEN);
    const logs = feedbackDiagnostics(parsed.logs ?? [], now);
    const transfer = feedbackTransfer(parsed.transfer, logs.length);
    const row = await feedbackAccount(hub.env, auth.userId, auth.deviceId, now);
    if (!row || row.token_scope !== auth.scope) return errJson(403, ERR.FORBIDDEN);
    pruneFeedback(feedbackTickets, now);
    if (feedbackTickets.size >= 1024 || !hub._checkIpRate("feedback-user:" + row.id, 12, 60000, now).ok) {
      return errJson(429, ERR.RATE_LIMITED);
    }
    const version = (request.headers.get("X-Client-Version") || "").match(/^\d{1,4}(?:\.\d{1,5}){1,3}$/)?.[0] || "";
    const ticket = generateToken("fb_", 32);
    const grant = await encryptField(keys.dataAesKey, JSON.stringify({
      uid: row.id, device: auth.deviceId, version: row.token_version, binding: row.stoken_hmac, expires: now + 43200000
    }), "osmium:feedback:v1");
    feedbackTickets.set(createHash("sha256").update(ticket).digest("hex"),
      { grant, logs, transfer, platform: parsed.platform, version, expires: now + 90000 });
    hub.env.LANGUAGE_PREFERENCES?.save("account", row.id, cfg.locale);
    const credential = transfer ? ticket + "." + transfer.key : ticket;
    return okJson(ERR.OK, { ticket: credential, expires_in: 90 }, 200, { "Cache-Control": "private, no-store" });
  }

  async function issueCrashTicket(hub, { request, cfg, clientIp, now }) {
    const auth = hub._authorizeSecurityOp(request, cfg, {
      rateKey: "crash-ip:" + clientIp, rateMax: 90, rateWindowMs: 60000,
      countDailyOp: false, requireUnlocked: true, allowWebScope: true
    });
    const web = auth.scope === "web";
    if (web ? request.headers.get("Origin") !== "https://web.osmium.org.cn" ||
        request.headers.get("X-Osmium-Client-Scope") !== "web" : request.headers.has("Origin"))
      return errJson(403, ERR.FORBIDDEN);
    const { parsed } = await readJsonBody(request, 512);
    validateAuthBody(parsed, ["platform", "digest", "owner"]);
    if (typeof parsed.owner !== "string" || !feedbackUid.test(auth.userId) ||
        parsed.owner !== createHash("sha256").update(auth.userId.toLowerCase()).digest("hex")) return errJson(403, ERR.FORBIDDEN);
    const version = request.headers.get("X-Client-Version") || "";
    if (!feedbackPlatforms.has(parsed.platform) || web !== (parsed.platform === "web") ||
        typeof parsed.digest !== "string" || !/^[a-f0-9]{64}$/.test(parsed.digest) ||
        !/^\d{1,4}(?:\.\d{1,5}){1,3}$/.test(version)) return errJson(400, ERR.INVALID_INPUT);
    limitCredentialAction(hub, "crash-account:" + auth.userId, 12, 60000, now);
    limitCredentialAction(hub, "crash-device:" + auth.deviceId, 5, 60000, now);
    const settings = feedbackSettings(hub.env);
    if (!settings) return errJson(503, ERR.INTERNAL_ERROR);
    const device = await hub.env.DB.prepare(
      "SELECT d.os_version,u.created_at FROM user_devices d JOIN users u ON u.id=d.user_id WHERE d.user_id=? AND d.device_id=? AND d.token_scope=? AND d.stoken_expires_at>? AND u.locked=0"
    ).bind(auth.userId, auth.deviceId, auth.scope, Math.floor(now / 1000)).first();
    if (!device) return errJson(403, ERR.FORBIDDEN);
    const os = String(device.os_version).replace(/^Microsoft /i, "").split(/\s+/, 1)[0].toLowerCase();
    const platform = web ? "web" : ["ohos", "harmonyos"].includes(os) ? "harmony" : os;
    if (platform !== parsed.platform) return errJson(403, ERR.FORBIDDEN);
    const tag = (kind, value) => createHmac("sha256", settings.secret)
      .update("osmium-crash-" + kind + "-v1\n" + value).digest("hex").slice(0, 32);
    const prefix = ["cr1", Math.floor(now / 1000), secureRandom(16).toString("hex"),
      tag("account", auth.userId), tag("device", auth.deviceId), platform, version].join(":");
    const history = hub.env.ACCOUNT_STORAGE;
    let logins = [];
    try {
      const match = row => row.device_id === auth.deviceId;
      logins = history.readCache("login", auth.userId, { limit: 10 }).values.filter(match);
      if (!logins.length) logins = (await history.read("login", auth.userId, { limit: 40 })).values.filter(match);
    } catch {}
    const timeline = logins.filter(row => Number.isSafeInteger(row.created_at) && row.created_at > 0)
      .sort((a, b) => b.created_at - a.created_at).slice(0, 3).map(row => {
        const method = row.login_method || row.event_type || "unknown";
        return [Math.floor(row.created_at / 1000), /^[a-z0-9_]{1,18}$/.test(method) ? method : "unknown",
          row.event_type === "login_2fa" ? 1 : 0];
      });
    const registered = Math.floor(device.created_at / 1000);
    const identity = JSON.stringify([auth.userId, timeline[0]?.[1] ?? "unknown", timeline[0]?.[2] === 1, timeline, registered]);
    const key = createHmac("sha256", settings.secret).update("osmium-crash-identity-v1").digest();
    const iv = secureRandom(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(prefix));
    const claim = prefix + ":" + Buffer.concat([iv, cipher.update(identity), cipher.final(), cipher.getAuthTag()]).toString("base64url");
    const mac = await hmacSha256RawHex(settings.secret, "osmium-crash-v1\n" + claim + "\n" + parsed.digest);
    hub._requireCurrentAuthorization(request, auth);
    return okJson(ERR.OK, { ticket: claim + ":" + mac, expires_in: 75 }, 200, { "Cache-Control": "private, no-store" });
  }

  async function authorizeFeedback(env, keys, grant, now, includeAvatar) {
    if (typeof grant !== "string" || grant.length > 1500) return null;
    let claim;
    try {
      claim = JSON.parse(await decryptField(keys.dataAesKey, grant, "osmium:feedback:v1"));
    } catch { return null; }
    if (!claim || !(claim.expires > now)) return null;
    const row = await feedbackAccount(env, claim.uid, claim.device, now, includeAvatar);
    if (!row || row.token_version !== claim.version || !timingSafeEqualStr(row.stoken_hmac, claim.binding)) return null;
    return row;
  }

  async function feedbackNotification(env, cfg, keys, settings, data, now) {
    if (!settings.admin || data.author !== settings.admin || data.recipient === data.author ||
        !Number.isSafeInteger(data.topic) || data.topic < 1 || !Number.isSafeInteger(data.post) || data.post < 1 ||
        typeof data.text !== "string" || !data.text.trim() || data.text.length > 6000 ||
        typeof data.title !== "string" || data.title.length > 240) return errJson(403, ERR.FORBIDDEN);
    const administrator = await env.DB.prepare("SELECT email_hmac FROM users WHERE id=? AND has_email=1 AND locked=0")
      .bind(settings.admin).first();
    if (!administrator || !timingSafeEqualStr(administrator.email_hmac, settings.adminEmail)) return errJson(403, ERR.FORBIDDEN);
    const owner = await env.DB.prepare("SELECT email_enc FROM users WHERE id=? AND has_email=1 AND locked=0")
      .bind(data.recipient).first();
    if (!owner?.email_enc) return okJson(ERR.OK, { skipped: true });
    const id = data.topic + ":" + data.post;
    pruneFeedback(feedbackMail, now);
    if (feedbackMail.has(id)) return feedbackMail.get(id).sending ? errJson(429, ERR.RATE_LIMITED) : okJson(ERR.OK, {});
    if (feedbackMail.size >= 10000) return errJson(429, ERR.RATE_LIMITED);
    feedbackMail.set(id, { sending: true, expires: now + 86400000 });
    try {
      const to = validateEmail(await decryptField(keys.dataAesKey, owner.email_enc, data.recipient));
      const actionUrl = feedbackOrigin + "/d/" + data.topic + "?post=" + data.post;
      const language = env.LANGUAGE_PREFERENCES?.get("account", data.recipient) ?? "zh-CN";
      const description = t(language, "replyBody", { number: feedbackNumber(data), title: data.title }) + "\n\n" + data.text;
      const message = notificationEmail(language, "replyTitle", description, actionUrl, "progress", "reason");
      await sendViaConfiguredSmtp(env, cfg.smtp, { to, ...message });
      feedbackMail.get(id).sending = false;
      return okJson(ERR.OK, {});
    } catch {
      feedbackMail.delete(id);
      return errJson(503, ERR.SMTP_SEND_FAILED);
    }
  }

  function feedbackIssue({ issueNumber }) {
    return Number.isSafeInteger(issueNumber) && issueNumber > 0 && issueNumber <= 2147483647 ? issueNumber : null;
  }

  function feedbackNumber(data) {
    const number = feedbackIssue(data);
    return number ? "#" + number : "F-" + data.topic;
  }

  async function feedbackMention(hub, cfg, keys, data, now) {
    const { author, recipient, owner, topic, post, channel } = data;
    if (![author, recipient, owner].every(uid => typeof uid === "string" && feedbackUid.test(uid)) ||
        author === recipient || !Number.isSafeInteger(topic) || topic < 1 || !Number.isSafeInteger(post) || post < 1 ||
        !["center", "mail"].includes(channel)) return errJson(400, ERR.INVALID_INPUT);
    const day = Math.floor((now + 28800000) / 86400000);
    if (data.day !== day) return errJson(409, ERR.INVALID_INPUT);
    const { env } = hub;
    const user = await env.DB.prepare(`SELECT u.email_enc,u.has_email FROM users u
      JOIN users a ON a.id=? AND a.locked=0 JOIN users o ON o.id=? AND o.locked=0
      WHERE u.id=? AND u.locked=0 AND NOT EXISTS (SELECT 1 FROM user_blacklist b WHERE
        (b.user_id=u.id AND b.blocked_user_id IN (a.id,o.id)) OR (b.user_id=a.id AND b.blocked_user_id=u.id))`)
      .bind(author, owner, recipient).first();
    if (!user) return okJson(ERR.OK, { skipped: true });
    if (channel === "center") {
      if (!env.LAYOUT_EXCHANGE) return errJson(503, ERR.INTERNAL_ERROR);
      if (env.LAYOUT_EXCHANGE.recordMention(recipient, topic, post, now, feedbackIssue(data))) hub.broadcastMessageCenterChanged(recipient);
      return okJson(ERR.OK, { delivered: true, mail: Boolean(user.has_email && user.email_enc) });
    }
    if (!user.has_email || !user.email_enc) return okJson(ERR.OK, { skipped: true });
    const id = "mention:" + recipient + ":" + day;
    pruneFeedback(feedbackMail, now);
    if (feedbackMail.has(id)) return okJson(ERR.OK, { skipped: true });
    if (feedbackMail.size >= 10000) return errJson(429, ERR.RATE_LIMITED);
    feedbackMail.set(id, { sending: true, expires: now + 86400000 });
    try {
      const to = validateEmail(await decryptField(keys.dataAesKey, user.email_enc, recipient));
      const actionUrl = feedbackOrigin + "/d/" + topic + "?post=" + post;
      const language = env.LANGUAGE_PREFERENCES?.get("account", recipient) ?? "zh-CN";
      const description = t(language, "mentionPreview", { number: feedbackNumber(data) });
      const message = notificationEmail(language, "mentionTitle", description, actionUrl, "viewReply", "mentionFooter");
      await sendViaConfiguredSmtp(env, cfg.smtp, { to, ...message });
      feedbackMail.get(id).sending = false;
      return okJson(ERR.OK, { delivered: true });
    } catch {
      feedbackMail.delete(id);
      return errJson(503, ERR.SMTP_SEND_FAILED);
    }
  }

  async function feedbackBridge(hub, request) {
    const env = hub.env;
    const now = Date.now();
    const denied = () => errJson(403, ERR.FORBIDDEN);
    if (request.method !== "POST" || request.headers.get("CF-Connecting-IP") !== "127.0.0.1") return denied();
    const stamp = request.headers.get("X-Feedback-Time") || "";
    const nonce = request.headers.get("X-Feedback-Nonce") || "";
    const signature = request.headers.get("X-Feedback-Signature") || "";
    if (!/^\d{10}$/.test(stamp) || Math.abs(now - Number(stamp) * 1000) > 30000 ||
        !/^[a-f0-9]{32}$/.test(nonce) || !/^[a-f0-9]{64}$/.test(signature)) return denied();
    const settings = feedbackSettings(env);
    if (!settings) return denied();
    const path = new URL(request.url).pathname;
    const imageUpload = path === "/api/internal/feedback/image";
    const logUpload = path === "/api/internal/feedback/log";
    const { parsed: data, bytes } = await readJsonBody(request, imageUpload ? 6_668_000 : logUpload ? 4_001_024 : 16384);
    if (!isPlainObject(data) || imageUpload !== (data.action === "image-review") ||
        logUpload !== (data.action === "log-put" || data.action === "file-put" || data.action === "crash-put")) return denied();
    const signed = "osmium-feedback-v1\n" + stamp + "\n" + nonce + "\n" + createHash("sha256").update(bytes).digest("hex");
    const mac = await hmacSha256RawHex(settings.secret, signed);
    if (!timingSafeEqualStr(mac, signature)) return denied();
    pruneFeedback(feedbackNonces, now);
    if (feedbackNonces.has(nonce) || feedbackNonces.size > 20000) return denied();
    feedbackNonces.set(nonce, { expires: now + 65000 });
    if (["crash-put", "crash-read", "crash-remove"].includes(data.action)) {
      if (data.part !== 0 || !hub._checkIpRate("feedback-crash:" + data.action, 300, 60000, now).ok)
        return errJson(429, ERR.RATE_LIMITED);
      return feedbackStoragePart(env, settings, data);
    }
    if (["log-put", "log-read", "log-remove", "file-remove"].includes(data.action)) return feedbackStoragePart(env, settings, data);
    if (data.action === "sync") {
      if (!Number.isSafeInteger(data.after) || data.after < 0) return denied();
      refreshFeedbackContributors();
      const result = await env.DB.prepare("SELECT rowid AS n,id,email_hmac,locked,has_email FROM users WHERE rowid>? ORDER BY rowid LIMIT 100")
        .bind(data.after).all();
      return okJson(ERR.OK, { accounts: result.results.map(row => ({
        n: row.n, id: row.id, admin: feedbackAdmin(row, settings)
      })) });
    }
    const cfg = getConfig(env);
    const keys = await getKeyRing(cfg.appSecret);
    if (data.action === "avatars") return feedbackAvatars(env, keys, data.ids);
    if (["image-review", "image-read", "image-remove"].includes(data.action)) return feedbackImage(env, keys, data);
    if (data.action === "notify") return feedbackNotification(env, cfg, keys, settings, data, now);
    if (data.action === "mention") return feedbackMention(hub, cfg, keys, data, now);
    let draft;
    if (data.action === "redeem") {
      if (typeof data.ticket !== "string" || !/^fb_[A-Za-z0-9_-]{43}$/.test(data.ticket)) return denied();
      const digest = createHash("sha256").update(data.ticket).digest("hex");
      draft = feedbackTickets.get(digest);
      feedbackTickets.delete(digest);
      if (!draft || draft.expires <= now || Boolean(draft.transfer) !== (data.native === true)) return denied();
    }
    const includeAvatar = data.action === "account" && data.includeAvatar === true;
    const row = await authorizeFeedback(env, keys, draft?.grant || data.grant, now, includeAvatar);
    if (!row) return denied();
    if (data.action === "file-read" || data.action === "file-put") {
      limitCredentialAction(hub, "feedback-file:" + row.id, 100, 60000, now);
      return feedbackStoragePart(env, settings, data);
    }
    if (data.action === "account" || data.action === "redeem") {
      const name = feedbackName(await decryptField(keys.dataAesKey, row.username_enc, row.id));
      const blocked = await env.DB.prepare("SELECT blocked_user_id AS uid FROM user_blacklist WHERE user_id=? AND blocked_user_id<>? ORDER BY blocked_user_id")
        .bind(row.id, settings.admin || "").all();
      return okJson(ERR.OK, { uid: row.id, name, blocked: blocked.results.map(item => item.uid),
        ...(includeAvatar && { avatar: await publishedAvatar(row, keys) }),
        admin: feedbackAdmin(row, settings),
        captcha: cfg.geetestId, ...(draft && { draft }) });
    }
    if (data.action === "block") {
      if (!hub._checkIpRate("forum-block:" + row.id, 30, 60000, now).ok) return errJson(429, ERR.RATE_LIMITED);
      return blockFeedbackUser(env, keys, settings, row.id, data.target, now);
    }
    if (data.action === "people") {
      if (!hub._checkIpRate("forum-people:" + row.id, 120, 60000, now).ok) return errJson(429, ERR.RATE_LIMITED);
      const people = await feedbackPeople(env, keys, settings, row.id, data.ids, data.name);
      return people ? okJson(ERR.OK, { people }) : errJson(400, ERR.INVALID_INPUT);
    }
    if (data.action === "suspend") {
      return okJson(ERR.OK, { permitted: feedbackAdmin(row, settings) && typeof data.target === "string" &&
        feedbackUid.test(data.target) && data.target !== settings.admin });
    }
    if (data.action === "captcha") {
      if (!hub._checkIpRate("forum-captcha:" + row.id, 30, 60000, now).ok) return errJson(429, ERR.RATE_LIMITED);
      if (!isPlainObject(data.validation)) return denied();
      if (data.comment !== undefined && (typeof data.comment !== "string" || !data.comment.trim() ||
          Array.from(data.comment).length > 2500)) return errJson(400, ERR.INVALID_INPUT);
      await verifyGeetestV4(cfg.geetestId, cfg.geetestKey, data.validation, true);
      return okJson(ERR.OK, { verified: true,
        ...(data.comment !== undefined && { comment: openLayoutModeration().maskFeedbackText(data.comment) }) });
    }
    if (data.action === "github") {
      if (!hub._checkIpRate("forum-github:" + row.id, 20, 60000, now).ok) return errJson(429, ERR.RATE_LIMITED);
      return githubPreview(data, now).catch(() => okJson(ERR.OK, {}));
    }
    return denied();
  }

  const accountPolicy = {
    acct_status: {
      rateMax: 120,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: false,
      countDailyOp: false,
      allowWebScope: true
    },
    acct_profile: {
      rateMax: 30,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true
    },
    acct_devs: {
      rateMax: 120,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: false,
      countDailyOp: false,
      allowWebScope: true
    },
    acct_dev_rm: {
      rateMax: 30,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true
    },
    acct_dev_ren: {
      rateMax: 40,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true
    },
    acct_dev_annotations: {
      rateMax: 40,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true
    },
    acct_dev_pwr: {
      rateMax: 30,
      rateWindowMs: 5 * 6e4,
      requireUnlocked: true,
      countDailyOp: false,
      allowWebScope: true
    },
    acct_dev_update: {
      rateMax: 24,
      rateWindowMs: 60_000,
      requireUnlocked: true,
      countDailyOp: false,
      allowWebScope: true
    },
    acct_hist: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: false,
      countDailyOp: false
    },
    acct_rhist: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: false,
      countDailyOp: false
    },
    acct_web_shortcuts_read: {
      rateMax: 120,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true,
      countDailyOp: false,
      allowWebScope: true
    },
    acct_web_shortcuts_write: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true,
      countDailyOp: false,
      allowWebScope: true
    },
    acct_touch_layouts: {
      rateMax: 120,
      rateWindowMs: 5 * 6e4,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_message_read: {
      rateMax: 120,
      rateWindowMs: 60_000,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_message_delete: {
      rateMax: 60,
      rateWindowMs: 60_000,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_messages: {
      rateMax: 240,
      rateWindowMs: 60_000,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_layout_exchange: {
      rateMax: 120,
      rateWindowMs: 60_000,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_shell_credentials: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_ql_list: {
      rateMax: 120,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: false,
      countDailyOp: false
    },
    acct_ql_add: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_ql_del: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true,
      countDailyOp: false
    },
    acct_bl: {
      rateMax: 60,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: false,
      countDailyOp: false
    },
    acct_bl_rm: {
      rateMax: 30,
      rateWindowMs: 15 * 6e4,
      requireUnlocked: true
    }
  };
  const signalingPolicy = {
    ws_open: ["ws_open", 60, 6e4],
    ws_reg: ["ws_reg", 60, 6e4],
    ws_auth: ["ws_auth", 30, 6e4],
    ws_status: ["ws_status", 60, 6e4],
    ws_conn: ["ws_conn", 25, 6e4],
    ws_conn_ip: ["ws_conn_ip", 40, 6e4],
    ws_conn_user: ["ws_conn_user", 35, 6e4],
    ws_trickle: ["ws_trickle", 200, 6e4],
    ws_relay_fb: ["ws_relay_fb", 30, 6e4],
    ws_relay_status: ["ws_relay_status", 60, 6e4],
    ws_relay_quality: ["ws_relay_quality", 360, 6e4],
    ws_relay_auth: ["ws_relay_auth", 60, 6e4],
    ws_rtc: ["ws_rtc", 180, 6e4],
    ws_rtc_candidates: ["ws_rtc", 300, 6e4],
    ws_acct_op: ["ws_acct_op", 30, 6e4],
    ws_ql: ["ws_ql", 90, 6e4],
    ws_ql_start: ["ws_ql_start", 25, 6e4],
    ws_chat: ["ws_chat", 40, 6e4],
    ws_ext_disp: ["ws_ext_disp", 30, 6e4]
  };

  const methods = {
    _requiresRelayEncryption(message) {
      return Boolean(this.env.COMMUNITY_RELAY && message.webrtc !== true);
    },

    _allowsRelayKey(required, key, requested) {
      return !required || requested !== false && validRelayPublicKey(key);
    },

    _authorizeAccountOperation(request, cfg, operation, ip) {
      const policy = accountPolicy[operation];
      if (!policy) throw new AppError(403, ERR.FORBIDDEN);
      return this._authorizeSecurityOp(request, cfg, { ...policy, rateKey: `${operation}:${ip}` });
    },

    _limitSignaling(operation, identity, now) {
      const [bucket, limit, window] = signalingPolicy[operation];
      return this._checkIpRate(`${bucket}:${identity}`, limit, window, now);
    },

    _signalingAuthCurrent(user, deviceId, token) {
      if (!user?.id) return true;
      if (typeof token !== "string" || !token.trim()) {
        return this._hasActiveLtokenSession(user.id, deviceId, Date.now(), user.tokenScope);
      }
      const current = this._validateLtokenSession(token.trim());
      return current.ok && current.userId === user.id && current.scope === user.tokenScope &&
        (current.deviceId === deviceId || current.deviceId === "000000");
    },

    async _refreshSignalingAuth(ws, msg, deviceId, meta, tracker, now) {
      if (!deviceId) return;
      const rl = this._limitSignaling("ws_auth", deviceId, now);
      if (!rl.ok) {
        this._sendError(ws, ERR.RATE_LIMITED);
        return;
      }
      const entry = this.devices.get(deviceId);
      if (entry?.ws !== ws || ws.closed) return;
      const prevUserId = entry.info.userId;
      const current = () => !ws.closed && this.devices.get(deviceId) === entry && entry.info.userId === prevUserId;
      const authUser = await this._resolveWsAuthenticatedUser(tracker, msg.ltoken, null, deviceId);
      if (!current()) return;
      if (!this._canAdmitOnline(deviceId, authUser?.id)) {
        this._sendError(ws, ERR.RATE_LIMITED);
        ws.close(1008);
        return;
      }
      if ((isWebClientOrigin(meta.wsClientOrigin) || isWebClientOrigin(entry.info.wsClientOrigin) || entry.info.tokenScope === "web") && authUser && authUser.tokenScope !== "web") {
        this._sendError(ws, ERR.FORBIDDEN);
        return;
      }
      if (prevUserId && prevUserId !== authUser?.id) {
        await this._terminateSessionsForUser(prevUserId, { includeHost: false, deviceId, now });
        if (!current()) return;
      }
      if (!this._signalingAuthCurrent(authUser, deviceId, msg.ltoken)) return this._sendError(ws, ERR.FORBIDDEN);
      if (prevUserId && prevUserId !== authUser?.id) this._unindexUserOnlineDevice(prevUserId, deviceId);
      entry.info.userId = authUser?.id || null;
      entry.info.userName = authUser?.username || null;
      entry.info.accountLocked = Boolean(authUser?.locked);
      entry.info.tokenScope = authUser?.tokenScope ||
        (entry.info.tokenScope === "web" || isWebClientOrigin(entry.info.wsClientOrigin) ? "web" : null);
      if (entry.info.tokenScope === "web") {
        entry.info.osVersion = "Web";
        entry.info.allowRemote = false;
        entry.info.hasPowerProfile = false;
        entry.info.allowRemotePower = false;
        entry.info.allowQuickLaunch = false;
        entry.info.wolMacs = [];
        entry.info.wolBroadcasts = [];
        entry.info.wolReady = false;
      }
      try {
        ws.serializeAttachment(entry.info);
      } catch {
      }
      if (entry.info.userId) {
        this._indexUserOnlineDevice(entry.info.userId, deviceId);
        this._upsertSeenUserDevice(entry.info.userId, {
          deviceId,
          rawDeviceName: entry.info.deviceName,
          osVersion: entry.info.osVersion,
          lastIp: entry.info.observedIp,
          rawIp: entry.info.observedIp,
          hasPowerUpdate: Boolean(entry.info.hasPowerProfile),
          allowRemotePower: Boolean(entry.info.allowRemotePower),
          hasQuickLaunchUpdate: typeof entry.info.allowQuickLaunch === "boolean",
          allowQuickLaunch: Boolean(entry.info.allowQuickLaunch),
          wolMacs: Array.isArray(entry.info.wolMacs) ? entry.info.wolMacs : [],
          wolBroadcasts: Array.isArray(entry.info.wolBroadcasts) ? entry.info.wolBroadcasts : [],
          wolReady: Boolean(entry.info.wolReady),
          lastActiveAt: Date.now()
        });
      }
      sendJson(ws, {
        type: "auth_updated",
        accountAuthenticated: Boolean(entry.info.userId),
        userId: entry.info.userId || null,
        userName: entry.info.userName || null
      });
      if (entry.info.userId && prevUserId !== entry.info.userId && !entry.info.accountLocked && entry.info.tokenScope !== "web") {
        sendJson(ws, { type: "message_center_changed", recipient: entry.info.userId });
      }
      if (prevUserId && prevUserId !== entry.info.userId) await this._broadcastAccountDevicesSync(prevUserId);
      if (entry.info.userId) await this._broadcastAccountDevicesSync(entry.info.userId);
    },

    async _handleRelayRouteStatus(msg, deviceId, now) {
      const active = this.activeSessions.get(msg.sessionId);
      const role = active?.clientId === deviceId ? "client" : active?.hostId === deviceId ? "host" : null;
      if (!role || (active[`${role}UserId`] || null) !== (this.devices.get(deviceId)?.info.userId || null) ||
          typeof msg.routeId !== "string" || msg.routeId.length !== 36 || !["video", "audio"].includes(msg.channel) ||
          !["ready", "failed", "prepared", "quality", "diagnosis"].includes(msg.status)) return;
      const quality = msg.status === "quality";
      if (quality && (role !== "client" || msg.channel !== "video" ||
          !Number.isFinite(msg.loss) || msg.loss < 0 || msg.loss > 100)) return;
      if (msg.status === "diagnosis" && !["relay_unreachable", "media_timeout", "transport_closed", "unknown"].includes(msg.reason)) return;
      const rate = this._limitSignaling(quality ? "ws_relay_quality" : "ws_relay_status", deviceId, now);
      if (!rate.ok) return;
      const activated = this.env.COMMUNITY_RELAY?.report(msg.sessionId, msg.channel, msg.routeId, role, msg.status,
        quality ? msg.loss : msg.reason);
      if (activated && msg.channel === "video" && !active.established && active.firstVideoRelayAt == null) {
        active.firstVideoRelayAt = now;
        this._saveActiveSession(active);
      }
    },

    async _handleRelayAuthVerification(ws, msg, deviceId, now) {
      const active = this.activeSessions.get(msg.sessionId);
      const role = active?.clientId === deviceId ? "client" : active?.hostId === deviceId ? "host" : null;
      if (!role || (active[`${role}UserId`] || null) !== (this.devices.get(deviceId)?.info.userId || null) ||
          typeof msg.routeId !== "string" || msg.routeId.length !== 36 ||
          !["video", "audio"].includes(msg.channel)) return;
      const rate = this._limitSignaling("ws_relay_auth", deviceId, now);
      const reply = ok => sendJson(ws, {
        type: "relay_auth_result", sessionId: msg.sessionId, channel: msg.channel, routeId: msg.routeId,
        ok, code: ok ? ERR.OK : ERR.FORBIDDEN
      });
      if (rate.ok && this.env.COMMUNITY_RELAY) {
        this.env.COMMUNITY_RELAY.verifyProof(msg.sessionId, msg.channel, msg.routeId, role, msg.proof, reply);
      } else reply(false);
    },

    _checkD1Quota(today, readLimit, writeLimit) {
      const row = this._ensureTodayD1Row(today);
      return !(row.tripped === 1 || row.reads >= readLimit || row.writes >= writeLimit);
    },

    _checkIpRate(rateKey, maxReq, windowMs, now = Date.now()) {
      if (!rateKey) return {
        ok: true,
        retryAfterSec: 0
      };
      if (this.ipRateMap.size > 1e4) {
        for (const [k, v] of this.ipRateMap) {
          if (v.resetAt <= now) this.ipRateMap.delete(k);
        }
        evictOldestEntries(this.ipRateMap, 1e4);
      }
      let entry = this.ipRateMap.get(rateKey);
      if (!entry || entry.resetAt <= now) {
        entry = {
          count: 1,
          resetAt: now + windowMs
        };
        this.ipRateMap.set(rateKey, entry);
        return {
          ok: true,
          retryAfterSec: 0
        };
      }
      if (entry.count >= maxReq) {
        return {
          ok: false,
          retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1e3))
        };
      }
      entry.count += 1;
      return {
        ok: true,
        retryAfterSec: 0
      };
    },

    _consumeUserDailyOp(today, userId, maxOps) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO user_daily_quotas (utc_date, user_id, ops) VALUES (?, ?, 0)",
        today,
        userId
      );
      const row = this.ctx.storage.sql.exec(
        "SELECT ops FROM user_daily_quotas WHERE utc_date = ? AND user_id = ?",
        today,
        userId
      ).toArray()[0];
      const ops = Number(row?.ops || 0);
      if (ops >= maxOps) {
        return {
          ok: false,
          status: 429,
          code: ERR.USER_DAILY_OPS_EXCEEDED
        };
      }
      this.ctx.storage.sql.exec(
        "UPDATE user_daily_quotas SET ops = ops + 1 WHERE utc_date = ? AND user_id = ?",
        today,
        userId
      );
      return {
        ok: true
      };
    },

    _preFlightCheck(cfg, rateKey, rateMax, rateWindowMs, now = Date.now()) {
      const today = getUtcDateKey(now);
      if (!this._checkD1Quota(today, cfg.quotas.d1DailyReadLimit, cfg.quotas.d1DailyWriteLimit)) {
        throw new AppError(503, ERR.SERVICE_QUOTA_EXCEEDED);
      }
      const rl = this._checkIpRate(rateKey, rateMax, rateWindowMs, now);
      if (!rl.ok) {
        const err = new AppError(429, ERR.RATE_LIMITED);
        err.retryAfterSec = rl.retryAfterSec;
        throw err;
      }
    },

    _requireCurrentAuthorization(request, auth) {
      const current = this._validateLtokenSession(extractBearerOrHeader(request, "X-LToken"));
      if (!current.ok || current.userId !== auth.userId || current.deviceId !== auth.deviceId ||
          current.scope !== auth.scope) throw new AppError(403, ERR.FORBIDDEN);
      if (!auth.lockState.locked && this._getUserLockState(auth.userId).locked) {
        throw new AppError(423, ERR.ACCOUNT_LOCKED);
      }
    },

    _withAuthorizedWrite(request, auth, fn) {
      return this._withUserWriteLock(auth.userId, () => {
        this._requireCurrentAuthorization(request, auth);
        return fn();
      });
    },

    async _withUserWriteLock(userId, fn) {
      for (let i = 0; i < 4; i++) {
        if (!this.userWriteLockMap.has(userId)) {
          this.userWriteLockMap.set(userId, true);
          try {
            return await fn();
          } finally {
            this.userWriteLockMap.delete(userId);
          }
        }
        if (i < 3) await new Promise((r) => setTimeout(r, 120));
      }
      throw new AppError(409, ERR.CONCURRENT_OPERATION);
    },

    _setUserLockState(userId, locked, lockedAt = 0) {
      if (locked) {
        const ts = lockedAt > 0 ? Math.trunc(lockedAt) : Date.now();
        this.ctx.storage.sql.exec(
          "INSERT INTO user_locks (user_id, locked_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET locked_at = excluded.locked_at",
          userId,
          ts
        );
      } else {
        this.ctx.storage.sql.exec("DELETE FROM user_locks WHERE user_id = ?", userId);
      }
    },

    _getUserLockState(userId) {
      const rows = this.ctx.storage.sql.exec("SELECT locked_at FROM user_locks WHERE user_id = ?", userId).toArray();
      if (!rows.length) return {
        locked: false,
        lockedAt: 0
      };
      return {
        locked: true,
        lockedAt: Number(rows[0].locked_at)
      };
    },

    _issueLtokenSession(userId, deviceId, ttlMs, now, lockInfo, tokenScope, binding) {
      if (lockInfo && typeof lockInfo.locked === "boolean") {
        this._setUserLockState(userId, lockInfo.locked, lockInfo.lockedAt || now);
      }
      const normScope = tokenScope === "web" ? "web" : "client";
      const key = `${userId}:${deviceId}`;
      const oldToken = this.userDeviceLtokenMap.get(key);
      if (oldToken) {
        this.ltokenMap.delete(oldToken);
        this.userDeviceLtokenMap.delete(key);
      }
      if (this.ltokenMap.size > 1e4) {
        this.ctx.storage.sql.exec("DELETE FROM ltoken_sessions WHERE expires_at <= ?", now);
        for (const [tok, info] of this.ltokenMap) {
          if (info.expiresAt <= now) {
            this.ltokenMap.delete(tok);
            const k = `${info.userId}:${info.deviceId}`;
            if (this.userDeviceLtokenMap.get(k) === tok) this.userDeviceLtokenMap.delete(k);
          }
        }
        if (this.ltokenMap.size > 1e4) {
          this.ltokenMap.clear();
          this.userDeviceLtokenMap.clear();
        }
      }
      const ltoken = generateToken(normScope === "web" ? "wlt_" : "lt_", 32);
      const expiresAt = now + ttlMs;
      this.ctx.storage.sql.exec(
        `INSERT INTO ltoken_sessions (user_id, device_id, ltoken, expires_at, token_scope, binding) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, device_id) DO UPDATE SET ltoken = excluded.ltoken, expires_at = excluded.expires_at,
               token_scope = excluded.token_scope, binding = excluded.binding`,
        userId,
        deviceId,
        ltoken,
        expiresAt,
        normScope, binding
      );
      this.ltokenMap.set(ltoken, {
        userId,
        deviceId,
        expiresAt,
        scope: normScope
      });
      this.userDeviceLtokenMap.set(key, ltoken);
      return {
        ltoken,
        scope: normScope,
        expiresInSec: Math.floor(ttlMs / 1e3)
      };
    },

    _revokeDeviceLtoken(userId, deviceId) {
      forgetPhone(this, userId, deviceId);
      const key = `${userId}:${deviceId}`;
      const oldToken = this.userDeviceLtokenMap.get(key);
      if (oldToken) {
        this.ltokenMap.delete(oldToken);
        this.userDeviceLtokenMap.delete(key);
      }
      this.ctx.storage.sql.exec("DELETE FROM ltoken_sessions WHERE user_id = ? AND device_id = ?", userId, deviceId);
      this.ctx.storage.sql.exec("DELETE FROM login_tickets WHERE user_id = ? AND source_device_id = ?", userId, deviceId);
      this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE bind_user_id = ? AND device_id = ?", userId, deviceId);
      this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE mobile_user_id = ? AND mobile_device_id = ? AND status NOT IN ('confirmed', 'consumed')", userId, deviceId);
    },

    _revokeAllUserLtokens(userId) {
      forgetPhone(this, userId);
      for (const [tok, info] of this.ltokenMap) {
        if (info.userId === userId) {
          this.ltokenMap.delete(tok);
          this.userDeviceLtokenMap.delete(`${userId}:${info.deviceId}`);
        }
      }
      this.ctx.storage.sql.exec("DELETE FROM ltoken_sessions WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM login_tickets WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE bind_user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE user_id = ?", userId);
    },

    async _getOrLoadDeviceClaim(tracker, deviceId) {
      const normId = normalizeId(deviceId);
      if (!/^\d{6,12}$/.test(normId)) return null;
      const localRows = this.ctx.storage.sql.exec(
        "SELECT device_id, secret_hmac, owner_user_id FROM device_id_claims WHERE device_id = ?",
        normId
      ).toArray();
      if (localRows.length) {
        return {
          deviceId: normId,
          secretHmac: String(localRows[0].secret_hmac || ""),
          ownerUserId: String(localRows[0].owner_user_id || ""),
          legacy: false
        };
      }
      const dbRow = await this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare(
            "SELECT device_id, secret_hmac, owner_user_id FROM device_registry WHERE device_id = ?"
          ).bind(normId).first()
        )
      );
      if (dbRow) {
        const claim = {
          deviceId: normId,
          secretHmac: String(dbRow.secret_hmac || ""),
          ownerUserId: String(dbRow.owner_user_id || ""),
          legacy: false
        };
        this.ctx.storage.sql.exec(
          `INSERT INTO device_id_claims (device_id, secret_hmac, owner_user_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET secret_hmac = excluded.secret_hmac, owner_user_id = excluded.owner_user_id, updated_at = excluded.updated_at`,
          normId,
          claim.secretHmac,
          claim.ownerUserId,
          Date.now()
        );
        return claim;
      }
      const legacyRow = await this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare(
            "SELECT user_id FROM user_devices WHERE device_id = ? AND token_scope != 'web' ORDER BY last_active_at DESC LIMIT 1"
          ).bind(normId).first()
        )
      );
      if (legacyRow && legacyRow.user_id) {
        return {
          deviceId: normId,
          secretHmac: "",
          ownerUserId: String(legacyRow.user_id),
          legacy: true
        };
      }
      return null;
    },

    async _persistDeviceClaim(tracker, deviceId, secretHmac, ownerUserId, now = Date.now()) {
      const normId = normalizeId(deviceId);
      const owner = String(ownerUserId || "");
      await this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare(
            `INSERT INTO device_registry (device_id, secret_hmac, owner_user_id, created_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET
             secret_hmac = excluded.secret_hmac,
             owner_user_id = excluded.owner_user_id,
             last_seen_at = excluded.last_seen_at`
          ).bind(normId, secretHmac, owner, now, now).run()
        )
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO device_id_claims (device_id, secret_hmac, owner_user_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET secret_hmac = excluded.secret_hmac, owner_user_id = excluded.owner_user_id, updated_at = excluded.updated_at`,
        normId,
        secretHmac,
        owner,
        now
      );
    },

    async _clearDeviceClaimOwner(tracker, userId, deviceId = null, now = Date.now()) {
      if (!userId) return;
      if (deviceId) {
        const normId = normalizeId(deviceId);
        await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "UPDATE device_registry SET owner_user_id = '', last_seen_at = ? WHERE device_id = ? AND owner_user_id = ?"
            ).bind(now, normId, userId).run()
          )
        );
        this.ctx.storage.sql.exec(
          "UPDATE device_id_claims SET owner_user_id = '', updated_at = ? WHERE device_id = ? AND owner_user_id = ?",
          now,
          normId,
          userId
        );
      } else {
        await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "UPDATE device_registry SET owner_user_id = '', last_seen_at = ? WHERE owner_user_id = ?"
            ).bind(now, userId).run()
          )
        );
        this.ctx.storage.sql.exec(
          "UPDATE device_id_claims SET owner_user_id = '', updated_at = ? WHERE owner_user_id = ?",
          now,
          userId
        );
      }
    },

    async _allocateUniqueDeviceId(tracker, secretHmac, ownerUserId = "", now = Date.now()) {
      const owner = String(ownerUserId || "");
      for (let attempt = 0; attempt < 24; attempt++) {
        const cand = generateCandidateDeviceId();
        if (this.devices.has(cand) || this.offlineDevices.has(cand)) continue;
        const localCheck = this.ctx.storage.sql.exec(
          "SELECT 1 FROM device_id_claims WHERE device_id = ?",
          cand
        ).toArray();
        if (localCheck.length) continue;
        const legacyBusy = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "SELECT 1 AS hit FROM user_devices WHERE device_id = ? LIMIT 1"
            ).bind(cand).first()
          )
        );
        if (legacyBusy) continue;
        const insRes = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "INSERT OR IGNORE INTO device_registry (device_id, secret_hmac, owner_user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
            ).bind(cand, secretHmac, owner, now, now).run()
          )
        );
        if (Number(insRes?.meta?.changes || 0) > 0) {
          this.ctx.storage.sql.exec(
            `INSERT INTO device_id_claims (device_id, secret_hmac, owner_user_id, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET secret_hmac = excluded.secret_hmac, owner_user_id = excluded.owner_user_id, updated_at = excluded.updated_at`,
            cand,
            secretHmac,
            owner,
            now
          );
          return cand;
        }
      }
      throw new AppError(503, ERR.INTERNAL_ERROR);
    },

    async _resolveDeviceClaimOrReassign(tracker, {
      requestedDeviceId,
      secretHmac = "",
      ownerUserId = "",
      allowReassign = false,
      forceReassign = false,
      rateIp = "",
      now = Date.now()
    }) {
      const normId = normalizeId(requestedDeviceId);
      const owner = String(ownerUserId || "");
      const tryAllocate = async () => {
        if (!allowReassign || !secretHmac) {
          return { ok: false, conflict: true, deviceId: normId, reassigned: false };
        }
        if (rateIp && rateIp !== "unknown") {
          const allocRl = this._checkIpRate(`dev_alloc:${rateIp}`, 12, 15 * 6e4, now);
          if (!allocRl.ok) {
            return { ok: false, rateLimited: true, retryAfterSec: allocRl.retryAfterSec, deviceId: normId, reassigned: false };
          }
        }
        const allocated = await this._allocateUniqueDeviceId(tracker, secretHmac, owner, now);
        return { ok: true, deviceId: allocated, reassigned: true };
      };
      if (!secretHmac) {
        const claim2 = await this._getOrLoadDeviceClaim(tracker, normId);
        if (claim2 && ((claim2.ownerUserId && claim2.ownerUserId !== owner) || (!claim2.legacy && claim2.secretHmac))) {
          return { ok: false, conflict: true, deviceId: normId, reassigned: false };
        }
        return { ok: true, deviceId: normId, reassigned: false };
      }
      if (forceReassign) {
        return await tryAllocate();
      }
      let claim = await this._getOrLoadDeviceClaim(tracker, normId);
      if (!claim) {
        const insRes = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "INSERT OR IGNORE INTO device_registry (device_id, secret_hmac, owner_user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
            ).bind(normId, secretHmac, owner, now, now).run()
          )
        );
        if (Number(insRes?.meta?.changes || 0) > 0) {
          this.ctx.storage.sql.exec(
            `INSERT INTO device_id_claims (device_id, secret_hmac, owner_user_id, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET secret_hmac = excluded.secret_hmac, owner_user_id = excluded.owner_user_id, updated_at = excluded.updated_at`,
            normId,
            secretHmac,
            owner,
            now
          );
          return { ok: true, deviceId: normId, reassigned: false };
        }
        claim = await this._getOrLoadDeviceClaim(tracker, normId);
      }
      if (claim && claim.legacy) {
        if (owner && claim.ownerUserId === owner) {
          await this._persistDeviceClaim(tracker, normId, secretHmac, owner, now);
          return { ok: true, deviceId: normId, reassigned: false };
        }
        return await tryAllocate();
      }
      if (claim && claim.secretHmac && timingSafeEqualStr(claim.secretHmac, secretHmac)) {
        if (owner && claim.ownerUserId !== owner) {
          await this._persistDeviceClaim(tracker, normId, secretHmac, owner, now);
        }
        return { ok: true, deviceId: normId, reassigned: false };
      }
      return await tryAllocate();
    },

    _validateLtokenSession(ltoken, now = Date.now()) {
      if (!ltoken || typeof ltoken !== "string" || ltoken.length > 128) {
        return {
          ok: false,
          status: 403,
          code: ERR.FORBIDDEN
        };
      }
      const expectedScope = ltoken.startsWith("wlt_") ? "web" : ltoken.startsWith("lt_") ? "client" : "";
      if (!expectedScope) {
        return {
          ok: false,
          status: 403,
          code: ERR.FORBIDDEN
        };
      }
      const cached = this.ltokenMap.get(ltoken);
      if (cached) {
        const key2 = `${cached.userId}:${cached.deviceId}`;
        if (cached.expiresAt <= now) {
          this.ltokenMap.delete(ltoken);
          if (this.userDeviceLtokenMap.get(key2) === ltoken) this.userDeviceLtokenMap.delete(key2);
          this.ctx.storage.sql.exec("DELETE FROM ltoken_sessions WHERE ltoken = ?", ltoken);
          return {
            ok: false,
            status: 403,
            code: ERR.FORBIDDEN
          };
        }
        const cachedScope = cached.scope === "web" ? "web" : "client";
        if (cachedScope !== expectedScope) {
          this.ltokenMap.delete(ltoken);
          return {
            ok: false,
            status: 403,
            code: ERR.FORBIDDEN
          };
        }
        if (this.userDeviceLtokenMap.get(key2) === ltoken) {
          return {
            ok: true,
            userId: cached.userId,
            deviceId: cached.deviceId,
            scope: cachedScope
          };
        }
        this.ltokenMap.delete(ltoken);
        return {
          ok: false,
          status: 403,
          code: ERR.FORBIDDEN
        };
      }
      const rows = this.ctx.storage.sql.exec(
        "SELECT user_id, device_id, expires_at, token_scope FROM ltoken_sessions WHERE ltoken = ?",
        ltoken
      ).toArray();
      if (!rows.length) {
        return {
          ok: false,
          status: 403,
          code: ERR.FORBIDDEN
        };
      }
      const userId = String(rows[0].user_id);
      const deviceId = String(rows[0].device_id);
      const expiresAt = Number(rows[0].expires_at);
      const storedScope = String(rows[0].token_scope || "client") === "web" ? "web" : "client";
      if (expiresAt <= now || storedScope !== expectedScope) {
        if (expiresAt <= now) {
          this.ctx.storage.sql.exec("DELETE FROM ltoken_sessions WHERE ltoken = ?", ltoken);
        }
        return {
          ok: false,
          status: 403,
          code: ERR.FORBIDDEN
        };
      }
      const key = `${userId}:${deviceId}`;
      const prevInRam = this.userDeviceLtokenMap.get(key);
      if (prevInRam && prevInRam !== ltoken) this.ltokenMap.delete(prevInRam);
      if (this.ltokenMap.size > 1e4) {
        this.ltokenMap.clear();
        this.userDeviceLtokenMap.clear();
      }
      this.ltokenMap.set(ltoken, {
        userId,
        deviceId,
        expiresAt,
        scope: storedScope
      });
      this.userDeviceLtokenMap.set(key, ltoken);
      return {
        ok: true,
        userId,
        deviceId,
        scope: storedScope
      };
    },

    _hasActiveLtokenSession(userId, deviceId, now = Date.now(), requiredScope = null) {
      if (!userId) return false;
      const normDev = normalizeId(deviceId || "");
      const candidateDevices = normDev && normDev !== "000000" ? [normDev, "000000"] : ["000000"];
      for (const dev of candidateDevices) {
        const key = `${userId}:${dev}`;
        const cachedTok = this.userDeviceLtokenMap.get(key);
        if (cachedTok) {
          const res = this._validateLtokenSession(cachedTok, now);
          if (res.ok && res.userId === userId && (!requiredScope || res.scope === requiredScope)) return true;
        }
      }
      const rows = normDev && normDev !== "000000"
        ? this.ctx.storage.sql.exec(
          "SELECT token_scope FROM ltoken_sessions WHERE user_id = ? AND device_id IN (?, '000000') AND expires_at > ?",
          userId,
          normDev,
          now
        ).toArray()
        : this.ctx.storage.sql.exec(
          "SELECT token_scope FROM ltoken_sessions WHERE user_id = ? AND device_id = '000000' AND expires_at > ?",
          userId,
          now
        ).toArray();
      if (!rows.length) return false;
      if (!requiredScope) return true;
      return rows.some((r) => (String(r.token_scope || "client") === "web" ? "web" : "client") === requiredScope);
    },

    _purgeExpiredDoSessions(now = Date.now()) {
      if (now - Number(this.lastExpiredCleanupAt || 0) < 10 * 60 * 1e3) return;
      this.lastExpiredCleanupAt = now;
      try {
        this.ctx.storage.sql.exec("DELETE FROM ltoken_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM otp_codes WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM challenges WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM challenge_results WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM result_tickets WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE expires_at <= ? OR (status = 'consumed' AND updated_at <= ?)", now, now - 6e4);
        this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec("DELETE FROM login_tickets WHERE expires_at <= ?", now);
      } catch {
      }
      if (this.pendingQuickLaunchReqs && this.pendingQuickLaunchReqs.size > 0) {
        for (const [k, v] of this.pendingQuickLaunchReqs) {
          if (!v || v.expiresAt <= now) this.pendingQuickLaunchReqs.delete(k);
        }
      }
    },

    _authorizeSecurityOp(request, cfg, {
      rateKey,
      rateMax,
      rateWindowMs,
      requireUnlocked = false,
      countDailyOp = true,
      allowWebScope = false
    }) {
      const now = Date.now();
      const today = getUtcDateKey(now);
      if (!this._checkD1Quota(today, cfg.quotas.d1DailyReadLimit, cfg.quotas.d1DailyWriteLimit)) {
        throw new AppError(503, ERR.SERVICE_QUOTA_EXCEEDED);
      }
      const ltoken = extractBearerOrHeader(request, "X-LToken");
      const sess = this._validateLtokenSession(ltoken, now);
      if (!sess.ok) {
        throw new AppError(sess.status, sess.code);
      }
      const reqScopeHdr = (request.headers.get("X-Osmium-Client-Scope") || "").trim().toLowerCase();
      if (sess.scope === "web" && !allowWebScope) {
        throw new AppError(403, ERR.FORBIDDEN);
      }
      if (reqScopeHdr === "web" && sess.scope !== "web") {
        throw new AppError(403, ERR.FORBIDDEN);
      }
      const lockState = this._getUserLockState(sess.userId);
      if (requireUnlocked && lockState.locked) {
        throw new AppError(423, ERR.ACCOUNT_LOCKED);
      }
      if (rateKey) {
        const rl = this._checkIpRate(rateKey, rateMax, rateWindowMs, now);
        if (!rl.ok) {
          const err = new AppError(429, ERR.RATE_LIMITED);
          err.retryAfterSec = rl.retryAfterSec;
          throw err;
        }
      }
      if (countDailyOp) {
        const q = this._consumeUserDailyOp(today, sess.userId, cfg.quotas.userDailyMaxOps);
        if (!q.ok) throw new AppError(q.status, q.code);
      }
      return {
        userId: sess.userId,
        deviceId: sess.deviceId,
        scope: sess.scope,
        lockState,
        now
      };
    },

    _checkOtpCooldown(scopeKey, cooldownMs, now = Date.now()) {
      const rows = this.ctx.storage.sql.exec("SELECT last_sent_at FROM otp_codes WHERE scope_key = ?", scopeKey).toArray();
      if (rows.length) {
        const lastSentAt = Number(rows[0].last_sent_at);
        if (now - lastSentAt < cooldownMs) {
          return {
            ok: false,
            retryAfter: Math.ceil((cooldownMs - (now - lastSentAt)) / 1e3)
          };
        }
      }
      return {
        ok: true,
        retryAfter: 0
      };
    },

    _computeCooldownRemainingSec(lastAt, cooldownMs, now = Date.now()) {
      const ts = Number(lastAt || 0);
      if (!Number.isFinite(ts) || ts <= 0) return 0;
      const elapsed = now - ts;
      if (elapsed >= cooldownMs) return 0;
      return Math.max(1, Math.ceil((cooldownMs - elapsed) / 1e3));
    },

    _getDoActionCooldownAt(scopeKey) {
      if (!scopeKey) return 0;
      const rows = this.ctx.storage.sql.exec(
        "SELECT last_at FROM account_action_cooldowns WHERE scope_key = ?",
        scopeKey
      ).toArray();
      return rows.length ? Number(rows[0].last_at || 0) : 0;
    },

    _setDoActionCooldownAt(scopeKey, ts) {
      if (!scopeKey) return;
      const val = Number(ts || 0);
      if (!Number.isFinite(val) || val <= 0) return;
      this.ctx.storage.sql.exec(
        `INSERT INTO account_action_cooldowns (scope_key, last_at) VALUES (?, ?)
             ON CONFLICT(scope_key) DO UPDATE SET last_at = MAX(account_action_cooldowns.last_at, excluded.last_at)`,
        scopeKey,
        Math.trunc(val)
      );
    },

    _deleteDoActionCooldown(scopeKey) {
      if (!scopeKey) return;
      this.ctx.storage.sql.exec("DELETE FROM account_action_cooldowns WHERE scope_key = ?", scopeKey);
    },

    _cooldownErrorResponse(code, retryAfterSec) {
      const sec = Math.max(1, Math.trunc(retryAfterSec || 1));
      return errJson(429, code, {
        "Retry-After": String(sec)
      }, {
        retry_after: sec
      });
    },

    _checkCooldownAndStoreOtp(scopeKey, codeHash, cooldownMs, expiresAt, now = Date.now()) {
      const cd = this._checkOtpCooldown(scopeKey, cooldownMs, now);
      if (!cd.ok) return cd;
      this.ctx.storage.sql.exec(
        `INSERT INTO otp_codes (scope_key, code_hash, attempts, expires_at, last_sent_at)
             VALUES (?, ?, 0, ?, ?)
             ON CONFLICT(scope_key) DO UPDATE SET
               code_hash = excluded.code_hash,
               attempts = 0,
               expires_at = excluded.expires_at,
               last_sent_at = excluded.last_sent_at`,
        scopeKey,
        codeHash,
        expiresAt,
        now
      );
      return {
        ok: true,
        retryAfter: 0
      };
    },

    _verifyAndConsumeOtp(scopeKey, codeHash, now = Date.now()) {
      const rows = this.ctx.storage.sql.exec(
        "SELECT code_hash, attempts, expires_at FROM otp_codes WHERE scope_key = ?",
        scopeKey
      ).toArray();
      if (!rows.length || Number(rows[0].expires_at) <= now) {
        if (rows.length) this.ctx.storage.sql.exec("DELETE FROM otp_codes WHERE scope_key = ?", scopeKey);
        return {
          ok: false,
          status: 400,
          code: ERR.OTP_EXPIRED
        };
      }
      const row = rows[0];
      if (!timingSafeEqualStr(String(row.code_hash), codeHash)) {
        const nextAttempts = Number(row.attempts) + 1;
        if (nextAttempts >= 5) {
          this.ctx.storage.sql.exec("DELETE FROM otp_codes WHERE scope_key = ?", scopeKey);
          return {
            ok: false,
            status: 429,
            code: ERR.OTP_TOO_MANY_ATTEMPTS
          };
        }
        this.ctx.storage.sql.exec("UPDATE otp_codes SET attempts = ? WHERE scope_key = ?", nextAttempts, scopeKey);
        return {
          ok: false,
          status: 400,
          code: ERR.OTP_INVALID
        };
      }
      this.ctx.storage.sql.exec("DELETE FROM otp_codes WHERE scope_key = ?", scopeKey);
      return {
        ok: true
      };
    },

    async _createEncryptedChallenge(origin, cfg, keys, action, plainPayload, rateIp, now = Date.now()) {
      const today = getUtcDateKey(now);
      if (!this._checkD1Quota(today, cfg.quotas.d1DailyReadLimit, cfg.quotas.d1DailyWriteLimit)) {
        throw new AppError(503, ERR.SERVICE_QUOTA_EXCEEDED);
      }
      if (rateIp) {
        const rl = this._checkIpRate(`captcha_create:${rateIp}`, 30, 15 * 6e4, now);
        if (!rl.ok) {
          const err = new AppError(429, ERR.RATE_LIMITED);
          err.retryAfterSec = rl.retryAfterSec;
          throw err;
        }
      }
      const challengeId = toBase64Url(randomBytes(24));
      const csrfToken = toBase64Url(randomBytes(24));
      const { secret: challengeSecret, hash: secretHash } = await createPollCredential(
        keys.authPepperKey, action === "qr_create" ? plainPayload.webQrChallenge : null);
      const payload = cfg.locale ? { ...plainPayload, requestLocale: cfg.locale } : plainPayload;
      const payloadEnc = await encryptField(keys.dataAesKey, JSON.stringify(payload), challengeId);
      const expiresAt = now + cfg.ttl.challengeMs;
      this.ctx.storage.sql.exec("DELETE FROM challenges WHERE expires_at <= ?", now);
      this.ctx.storage.sql.exec("DELETE FROM challenge_results WHERE expires_at <= ?", now);
      this.ctx.storage.sql.exec("DELETE FROM result_tickets WHERE expires_at <= ?", now);
      this.ctx.storage.sql.exec(
        `INSERT INTO challenges (id, action, payload_enc, csrf_token, secret_hash, status, expires_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        challengeId,
        action,
        payloadEnc,
        csrfToken,
        secretHash,
        expiresAt
      );
      const base = origin || "";
      return {
        challenge_id: challengeId,
        challenge_secret: challengeSecret,
        captcha_url: base + "/captcha/" + challengeId + (cfg.locale ? "?locale=" + cfg.locale : ""),
        poll_url: `${base}/api/auth/challenge/status?challenge_id=${challengeId}`,
        expires_in: Math.floor(cfg.ttl.challengeMs / 1e3)
      };
    },

    _getPendingChallenge(id, now = Date.now()) {
      const rows = this.ctx.storage.sql.exec(
        "SELECT id, action, csrf_token, expires_at FROM challenges WHERE id = ? AND status = 'pending' AND expires_at > ?",
        id,
        now
      ).toArray();
      if (!rows.length) return null;
      return {
        id: String(rows[0].id),
        action: String(rows[0].action),
        csrf_token: String(rows[0].csrf_token),
        expires_at: Number(rows[0].expires_at)
      };
    },

    _consumePendingChallenge(id, csrfToken, now = Date.now()) {
      const rows = this.ctx.storage.sql.exec(
        "SELECT * FROM challenges WHERE id = ? AND status = 'pending' AND expires_at > ?",
        id,
        now
      ).toArray();
      if (!rows.length) {
        return {
          ok: false,
          status: 410,
          code: ERR.CHALLENGE_EXPIRED
        };
      }
      const row = rows[0];
      if (!timingSafeEqualStr(String(row.csrf_token), csrfToken)) {
        return {
          ok: false,
          status: 403,
          code: ERR.CSRF_INVALID
        };
      }
      const upd = this.ctx.storage.sql.exec("UPDATE challenges SET status = 'consumed' WHERE id = ? AND status = 'pending'", id);
      if (Number(upd.rowsWritten || 0) === 0) {
        return {
          ok: false,
          status: 410,
          code: ERR.CHALLENGE_EXPIRED
        };
      }
      return {
        ok: true,
        action: String(row.action),
        payloadEnc: String(row.payload_enc),
        expiresAt: Number(row.expires_at),
        secretHash: String(row.secret_hash)
      };
    },

    _storeChallengeOutcome(challengeId, secretHash, statusCode, body, ticket, now = Date.now()) {
      const ticketExpires = now + 12e4;
      if (ticket) {
        this.ctx.storage.sql.exec(
          "INSERT INTO result_tickets (ticket, status_code, body_json, expires_at, challenge_id) VALUES (?, ?, ?, ?, ?)",
          ticket,
          statusCode,
          JSON.stringify({ ok: body.ok, code: body.code }),
          ticketExpires,
          ""
        );
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO challenge_results (challenge_id, secret_hash, status_code, body_json, expires_at, ticket)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(challenge_id) DO UPDATE SET
               status_code = excluded.status_code,
               body_json = excluded.body_json,
               expires_at = excluded.expires_at,
               ticket = excluded.ticket`,
        challengeId,
        secretHash,
        statusCode,
        JSON.stringify(body),
        ticketExpires,
        ""
      );
      this.challengeOutcomeWaiters?.get(challengeId)?.();
    },

    async _waitForChallengeOutcome(challengeId, signal) {
      const waiters = this.challengeOutcomeWaiters ??= new Map();
      if (waiters.size >= 512 || waiters.has(challengeId) || signal.aborted) return false;
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          waiters.delete(challengeId);
          resolve();
        };
        const timer = setTimeout(done, 12_000);
        waiters.set(challengeId, done);
        signal.addEventListener("abort", done, { once: true });
      });
      return !signal.aborted;
    },

    _consumeResultTicket(ticket, now = Date.now()) {
      const rows = this.ctx.storage.sql.exec(
        "SELECT status_code, body_json FROM result_tickets WHERE ticket = ? AND expires_at > ?",
        ticket,
        now
      ).toArray();
      if (!rows.length) return null;
      const del = this.ctx.storage.sql.exec("DELETE FROM result_tickets WHERE ticket = ?", ticket);
      if (Number(del.rowsWritten || 0) === 0) return null;
      const { ok, code } = JSON.parse(rows[0].body_json);
      return {
        status_code: Number(rows[0].status_code),
        body_json: JSON.stringify({ ok, code })
      };
    },

    _pollChallengeStatus(challengeId, secretHash, now = Date.now()) {
      const resRows = this.ctx.storage.sql.exec(
        "SELECT secret_hash, status_code, body_json FROM challenge_results WHERE challenge_id = ? AND expires_at > ?",
        challengeId,
        now
      ).toArray();
      if (resRows.length) {
        const r = resRows[0];
        if (!timingSafeEqualStr(String(r.secret_hash), secretHash)) {
          return {
            ok: false,
            status: 403,
            code: ERR.FORBIDDEN
          };
        }
        const del = this.ctx.storage.sql.exec("DELETE FROM challenge_results WHERE challenge_id = ?", challengeId);
        if (Number(del.rowsWritten || 0) === 0) {
          return {
            ok: false,
            status: 404,
            code: ERR.CHALLENGE_NOT_FOUND
          };
        }
        this.ctx.storage.sql.exec("DELETE FROM challenges WHERE id = ?", challengeId);
        return {
          ok: true,
          state: "completed",
          statusCode: Number(r.status_code),
          bodyJson: String(r.body_json)
        };
      }
      const chRows = this.ctx.storage.sql.exec(
        "SELECT secret_hash, status, expires_at FROM challenges WHERE id = ?",
        challengeId
      ).toArray();
      if (!chRows.length || Number(chRows[0].expires_at) <= now) {
        return {
          ok: false,
          status: 404,
          code: ERR.CHALLENGE_NOT_FOUND
        };
      }
      if (!timingSafeEqualStr(String(chRows[0].secret_hash), secretHash)) {
        return {
          ok: false,
          status: 403,
          code: ERR.FORBIDDEN
        };
      }
      return {
        ok: true,
        state: String(chRows[0].status)
      };
    },

    async _issueSessionForDevice(tracker, cfg, keys, userRow, {
      deviceId,
      deviceName,
      osVersion,
      ip,
      eventType,
      loginMethod = eventType,
      agreementsAccepted,
      registration = eventType === "register",
      tokenScope = "client",
      deviceSecretHmac = "",
      allowDeviceReassign = true,
      authorize
    }) {
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1e3);
      let normDevId = /^\d{6,12}$/.test(normalizeId(deviceId)) ? normalizeId(deviceId) : "000000";
      const effectiveScope = tokenScope === "web" || isWebOsVersion(osVersion) ? "web" : "client";
      const effectiveOsVersion = effectiveScope === "web" ? "Web" : sanitizeDeviceText(osVersion, "Windows", 64);
      const effectiveDeviceName = effectiveScope === "web" ? sanitizeDeviceText(deviceName, "Osmium Web", 64) : sanitizeDeviceText(deviceName, "Osmium PC", 64);
      let deviceIdReassigned = false;
      if (effectiveScope !== "web" && normDevId !== "000000") {
        const claimRes = await this._resolveDeviceClaimOrReassign(tracker, {
          requestedDeviceId: normDevId,
          secretHmac: String(deviceSecretHmac || ""),
          ownerUserId: String(userRow.id),
          allowReassign: allowDeviceReassign && Boolean(deviceSecretHmac),
          rateIp: String(ip || ""),
          now: nowMs
        });
        if (!claimRes.ok) {
          if (claimRes.rateLimited) {
            return { ok: false, status: 429, code: ERR.RATE_LIMITED };
          }
          return { ok: false, status: 409, code: ERR.DEVICE_ID_CONFLICT };
        }
        normDevId = claimRes.deviceId;
        deviceIdReassigned = Boolean(claimRes.reassigned);
      }
      await this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare(
            "DELETE FROM user_devices WHERE user_id = ? AND stoken_expires_at <= ?"
          ).bind(userRow.id, nowSec).run()
        )
      );
      const stokenTtlMs = effectiveScope === "web" ? cfg.ttl.webStokenMs : cfg.ttl.stokenMs;
      const ltokenTtlMs = effectiveScope === "web" ? cfg.ttl.webLtokenMs : cfg.ttl.ltokenMs;
      const stokenPrefix = effectiveScope === "web" ? "wst_" : "st_";
      const rawStoken = generateToken(`${stokenPrefix}${userRow.id.replace(/-/g, "")}.`, 32);
      const stokenHmac = await hmacHex(keys.authPepperKey, rawStoken);
      const stokenExpiresAt = nowSec + Math.floor(stokenTtlMs / 1e3);
      const devNameEnc = await encryptField(keys.dataAesKey, effectiveDeviceName, userRow.id);
      const ipEnc = await encryptField(keys.dataAesKey, String(ip || "unknown").slice(0, 64), userRow.id);
      const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? Boolean(userRow.email_enc) : Boolean(userRow.has_email);
      const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? true : Boolean(userRow.has_password);
      const hasRecoveryEmail = Boolean(userRow.has_recovery_email && userRow.recovery_email_enc && userRow.recovery_email_hmac);
      const email = hasEmail && userRow.email_enc ? await decryptField(keys.dataAesKey, userRow.email_enc, userRow.id) : "";
      const recoveryEmail = hasRecoveryEmail ? await decryptField(keys.dataAesKey, userRow.recovery_email_enc, userRow.id) : "";
      const maskedEmail = hasEmail && email ? maskEmailForDisplay(email) : "";
      const maskedRecoveryEmail = hasRecoveryEmail && recoveryEmail ? maskEmailForDisplay(recoveryEmail) : "";
      const username = await decryptField(keys.dataAesKey, userRow.username_enc, userRow.id);
      const avatar = userRow.avatar_enc ? await decryptField(keys.dataAesKey, userRow.avatar_enc, userRow.id) : null;
      const bound = await this._execD1(
        tracker,
        async () => {
          authorize?.();
          return tracker.recordBatch(await this.env.DB.batch([
            this.env.DB.prepare(
              `INSERT INTO user_devices (user_id, device_id, device_name_enc, os_version, last_ip_enc, stoken_hmac, stoken_expires_at, token_scope, created_at, last_active_at)
                         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                         WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND token_version=? AND locked=? AND totp_enabled=?
                           AND (? IS NULL OR password_enc=?))
                           AND (EXISTS(SELECT 1 FROM user_devices WHERE user_id=? AND device_id=?)
                             OR (SELECT count(*) FROM user_devices WHERE user_id=?) < ?)
                         ON CONFLICT(user_id, device_id) DO UPDATE SET
                           device_name_enc = excluded.device_name_enc,
                           os_version = excluded.os_version,
                           last_ip_enc = excluded.last_ip_enc,
                           stoken_hmac = excluded.stoken_hmac,
                           stoken_expires_at = excluded.stoken_expires_at,
                           token_scope = excluded.token_scope,
                           last_active_at = excluded.last_active_at`
            ).bind(userRow.id, normDevId, devNameEnc, effectiveOsVersion, ipEnc, stokenHmac, stokenExpiresAt,
              effectiveScope, nowMs, nowMs, userRow.id, userRow.token_version, Number(userRow.locked || 0),
              Number(userRow.totp_enabled || 0), userRow.password_enc ?? null, userRow.password_enc ?? null,
              userRow.id, normDevId, userRow.id, MAX_USER_DEVICES),
            this.env.DB.prepare("UPDATE users SET last_accessed_at = ? WHERE id = ? AND changes() > 0").bind(nowMs, userRow.id),
            ...(agreementsAccepted ? [this.env.DB.prepare(
              `INSERT INTO agreement_acceptances (user_id, terms_hash, privacy_hash, first_accepted_at, last_accepted_at)
               SELECT ?, ?, ?, ?, ? WHERE EXISTS (
                 SELECT 1 FROM user_devices WHERE user_id = ? AND device_id = ? AND stoken_hmac = ?
               )
               ON CONFLICT (user_id, terms_hash, privacy_hash) DO UPDATE SET
                 last_accepted_at = MAX(last_accepted_at, excluded.last_accepted_at)`
            ).bind(userRow.id, legalManifest.terms, legalManifest.privacy, nowMs, nowMs, userRow.id, normDevId, stokenHmac)] : [])
          ]));
        }
      );
      if (!bound[0]?.meta?.changes) {
        const current = await this.env.DB.prepare(
          "SELECT token_version, locked, totp_enabled, password_enc FROM users WHERE id=?"
        ).bind(userRow.id).first();
        if (!current || current.token_version !== userRow.token_version ||
            Boolean(current.locked) !== Boolean(userRow.locked) || Boolean(current.totp_enabled) !== Boolean(userRow.totp_enabled) ||
            (userRow.password_enc && userRow.password_enc !== current.password_enc)) {
          return { ok: false, status: 403, code: ERR.FORBIDDEN };
        }
        return { ok: false, status: 403, code: ERR.DEVICE_LIMIT_EXCEEDED };
      }
      const isLocked = Boolean(userRow.locked);
      const lockedAt = isLocked ? Number(userRow.locked_at || nowMs) : null;
      const ltokenInfo = this._issueLtokenSession(userRow.id, normDevId, ltokenTtlMs, nowMs, {
        locked: isLocked,
        lockedAt: lockedAt || 0
      }, effectiveScope, stokenHmac);
      this._upsertSeenUserDevice(userRow.id, {
        deviceId: normDevId,
        rawDeviceName: effectiveDeviceName,
        osVersion: effectiveOsVersion,
        lastIp: ip,
        lastActiveAt: nowMs
      });
      this._invalidateUserDevicesCache(userRow.id);
      this.userProfileCache.set(userRow.id, {
        profile: {
          id: userRow.id,
          emailHmac: String(userRow.email_hmac || ""),
          email,
          maskedEmail,
          recoveryEmailHmac: hasRecoveryEmail ? String(userRow.recovery_email_hmac) : "",
          recoveryEmail,
          maskedRecoveryEmail,
          hasRecoveryEmail,
          recoveryEmailChangedAt: Number(userRow.recovery_email_changed_at || 0),
          username: username || "Osmium User",
          avatar,
          tokenVersion: Number(userRow.token_version),
          locked: isLocked,
          lockedAt,
          hasEmail,
          hasPassword,
          twoFaEnabled: Boolean(userRow.totp_enabled),
          profileComplete: hasEmail && hasPassword,
          usernameChangedAt: Number(userRow.username_changed_at || 0),
          avatarChangedAt: Number(userRow.avatar_changed_at || 0),
          emailChangedAt: Number(userRow.email_changed_at || 0),
          passwordResetAt: Number(userRow.password_reset_at || 0)
        },
        expiresAt: nowMs + DO_CACHE_TTL_MS
      });
      try {
        const notify = await this.env.LAYOUT_EXCHANGE?.loginAlerts.record(userRow.id, {
          ip, at: nowMs, method: loginMethod, registration,
          secondFactor: eventType === "login_2fa" && loginMethod !== "login_2fa",
          deviceId: normDevId, deviceName: effectiveDeviceName, osVersion: effectiveOsVersion
        }, {
          storage: this.env.ACCOUNT_STORAGE, relay: this.env.COMMUNITY_RELAY,
          decrypt: value => decryptField(keys.dataAesKey, value, userRow.id), mask: maskIpForDisplay
        });
        if (notify) this.broadcastMessageCenterChanged(userRow.id);
      } catch (error) {
        console.warn("[LoginAlert] Notification failed", diagnosticLabel(error));
      }
      await this._recordLoginHistory(keys, userRow.id, normDevId, effectiveDeviceName, effectiveOsVersion, ip, eventType, loginMethod);
      if (!this._validateLtokenSession(ltokenInfo.ltoken).ok) {
        return { ok: false, status: 403, code: ERR.FORBIDDEN };
      }
      this.env.LANGUAGE_PREFERENCES?.save("account", userRow.id, cfg.locale);
      this.ctx.waitUntil(this._broadcastAccountDevicesSync(userRow.id));
      return {
        ok: true,
        data: {
          user_id: userRow.id,
          email: maskedEmail,
          recovery_email: maskedRecoveryEmail,
          has_recovery_email: hasRecoveryEmail,
          username: username || "Osmium User",
          avatar_data: avatar,
          avatar_review: this.env.IMAGE_REVIEWS?.status(userRow.id) ?? null,
          token_scope: effectiveScope,
          stoken: rawStoken,
          stoken_expires_in: Math.floor(stokenTtlMs / 1e3),
          ltoken: ltokenInfo.ltoken,
          ltoken_expires_in: ltokenInfo.expiresInSec,
          expires_in: ltokenInfo.expiresInSec,
          account_status: isLocked ? "locked" : "active",
          locked: isLocked,
          locked_at: lockedAt,
          has_email: hasEmail,
          has_password: hasPassword,
          two_fa_enabled: Boolean(userRow.totp_enabled),
          profile_complete: hasEmail && hasPassword,
          device_id: normDevId,
          device_id_reassigned: deviceIdReassigned
        }
      };
    },

    async _sendOtpEmailAfterCaptcha(cfg, keys, {
      purpose,
      scopeKey,
      toEmail,
      now = Date.now()
    }) {
      if (!this.policy.sendEmailCodes) throw new AppError(403, ERR.FORBIDDEN);
      if (cfg.incoming && this.env.INBOUND_MAIL) {
        const email = validateEmail(toEmail);
        const marker = secureRandom(32).toString("hex");
        const expires = now + cfg.ttl.otpMs;
        const until = Math.min(expires, cfg.incoming.expiresAt, now + 300000);
        if (until <= now) throw new AppError(410, ERR.CHALLENGE_EXPIRED);
        const stored = this._checkCooldownAndStoreOtp(scopeKey, marker, cfg.ttl.otpCooldownMs, expires, now);
        if (!stored.ok) return { status: 429, body: { ok: false, code: ERR.OTP_COOLDOWN } };
        const data = { purpose, expires_in: Math.floor(cfg.ttl.otpMs / 1000) };
        return { status: 200, body: { ok: true, code: ERR.OK, data },
          incoming: { scopeKey, marker, email, until, data, web: cfg.incoming.web, language: cfg.locale ?? "zh-CN" } };
      }
      if (!isSmtpConfigured(this.env)) {
        throw new AppError(503, ERR.SMTP_NOT_CONFIGURED);
      }
      const otp = generateNumericOtp6();
      const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${otp}`);
      const otpRes = this._checkCooldownAndStoreOtp(
        scopeKey,
        codeHash,
        cfg.ttl.otpCooldownMs,
        now + cfg.ttl.otpMs,
        now
      );
      if (!otpRes.ok) {
        return {
          status: 429,
          body: {
            ok: false,
            code: ERR.OTP_COOLDOWN
          }
        };
      }
      const seconds = Math.floor(cfg.ttl.otpMs / 1000);
      const mail = buildOtpEmailMessage({
        appName: cfg.smtp.fromName,
        language: cfg.locale,
        purpose,
        otp,
        seconds
      });
      const receipt = this.env.MAIL_RECEIPTS?.issue(seconds, purpose === "reset" || purpose === "recovery_login");
      await sendViaConfiguredSmtp(this.env, cfg.smtp, {
        to: toEmail,
        ...mail
      }, receipt);
      return {
        status: 200,
        body: {
          ok: true,
          code: ERR.OK,
          data: {
            purpose,
            expires_in: seconds,
            delivery: receipt?.client
          }
        }
      };
    },

    async _completeRegistration(cfg, keys, { email, password, username, regDeviceId, rawRegDevName, rawRegOsVer,
      regScope, regRawDevSecret, clientIp, agreementsAccepted }) {
        validateRegistration(password, email, username);
        const now = Date.now();
        const emailHmac = await hmacHex(keys.emailHmacKey, email);
        const userId = crypto.randomUUID();
        const pwHash = await hashPassword(password, keys.authPepperKey, cfg.crypto.pbkdf2Iterations);
        const emailEnc = await encryptField(keys.dataAesKey, email, userId);
        const usernameEnc = await encryptField(keys.dataAesKey, username, userId);
        const passwordEnc = await encryptField(keys.dataAesKey, pwHash, userId);
        const tracker = new D1UsageTracker();
        let sessRes;
        try {
          await this._execD1(tracker, async () => {
            const exists = tracker.recordResult(
              await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(emailHmac, emailHmac).first()
            );
            if (exists) throw new AppError(409, ERR.EMAIL_ALREADY_REGISTERED);
            try {
              tracker.recordResult(
                await this.env.DB.prepare(
                  `INSERT INTO users (id, email_hmac, email_enc, username_enc, avatar_enc, password_enc, token_version, locked, locked_at, last_accessed_at, created_at, updated_at)
                               VALUES (?, ?, ?, ?, NULL, ?, 1, 0, 0, ?, ?, ?)`
                ).bind(userId, emailHmac, emailEnc, usernameEnc, passwordEnc, now, now, now).run()
              );
            } catch (e) {
              if (String(e?.message || e).toLowerCase().includes("unique")) {
                throw new AppError(409, ERR.EMAIL_ALREADY_REGISTERED);
              }
              throw e;
            }
          });
          indexFeedbackName(userId, feedbackName(username));
          const userRow = {
            id: userId,
            email_hmac: emailHmac,
            email_enc: emailEnc,
            username_enc: usernameEnc,
            avatar_enc: null,
            token_version: 1,
            locked: 0,
            locked_at: 0,
            has_email: 1,
            has_password: 1,
            username_changed_at: 0,
            avatar_changed_at: 0,
            email_changed_at: 0,
            password_reset_at: 0
          };
          const regDevSecretHmac = regRawDevSecret ? await hmacHex(keys.authPepperKey, regRawDevSecret) : "";
          sessRes = await this._issueSessionForDevice(tracker, cfg, keys, userRow, {
            deviceId: regDeviceId,
            deviceName: sanitizeDeviceText(rawRegDevName, "Osmium PC", 64),
            osVersion: sanitizeDeviceText(rawRegOsVer, "Windows", 64),
            ip: clientIp,
            eventType: "register",
            agreementsAccepted,
            tokenScope: regScope,
            deviceSecretHmac: regDevSecretHmac
          });
        } finally {
          this._recordTracker(tracker, false);
        }
        if (!sessRes.ok) return errJson(sessRes.status, sessRes.code);
        return okJson(ERR.OK, sessRes.data, 201);
    },

    async _challengeOrExecute(origin, cfg, keys, action, payload, ip, now) {
      if (consentActions.has(action)) payload = { ...payload, legalRevision };
      if (action.endsWith("_send_code") && !this.policy.sendEmailCodes) return errJson(403, ERR.FORBIDDEN);
      if (this.policy.captcha || action === "login_2fa_send_code") {
        const challenge = await this._createEncryptedChallenge(origin, cfg, keys, action, payload, ip, now);
        return okJson(ERR.CAPTCHA_REQUIRED, challenge, 202);
      }
      const tracker = new D1UsageTracker();
      try {
        const outcome = await this._executePostCaptchaAction(tracker, cfg, keys, action, payload);
        return jsonResponse(outcome.status, outcome.body);
      } finally {
        this._recordTracker(tracker, false);
      }
    },

    async _executePostCaptchaAction(tracker, cfg, keys, action, payload) {
      if (consentActions.has(action) && payload.legalRevision !== legalRevision)
        throw new AppError(428, ERR.AGREEMENTS_REQUIRED);
      if (action === "layout_exchange_submit") {
        const now = Date.now();
        if (!this.env.LAYOUT_EXCHANGE || !this._hasActiveLtokenSession(payload.userId, payload.deviceId, now, payload.scope)) {
          throw new AppError(401, ERR.ACCOUNT_AUTH_REQUIRED);
        }
        if (this._getUserLockState(payload.userId).locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
        this.env.LAYOUT_EXCHANGE.allowSubmission(payload, now);
        return { status: 200, body: { ok: true, code: ERR.OK }, storeTicket: false };
      }
      if (action === "account_storage_read") {
        const now = Date.now();
        if (!this._hasActiveLtokenSession(payload.userId, payload.deviceId, now, payload.scope)) {
          throw new AppError(401, ERR.ACCOUNT_AUTH_REQUIRED);
        }
        this.env.ACCOUNT_STORAGE.allowReads(payload.userId, payload.deviceId, now);
        return { status: 200, body: { ok: true, code: ERR.OK }, storeTicket: false };
      }
      if (action === "register_confirm") {
        if (!this.policy.registration || this.policy.verifyEmail) throw new AppError(403, ERR.FORBIDDEN);
        if (this.env.REGISTRATION_QUOTA?.exhausted) throw new AppError(429, ERR.REGISTRATION_DAILY_LIMIT);
        const response = await this._completeRegistration(cfg, keys, payload);
        return { status: response.status, body: await response.json(), storeTicket: true };
      }
      const now = Date.now();
      if (action === "register_send_code") {
        if (!registrationEnabled(this.env)) throw new AppError(403, ERR.FORBIDDEN);
        if (this.env.REGISTRATION_QUOTA?.exhausted) throw new AppError(429, ERR.REGISTRATION_DAILY_LIMIT);
        const emailHmac = await hmacHex(keys.emailHmacKey, payload.email);
        const existing = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(emailHmac, emailHmac).first()
          )
        );
        if (existing) {
          return {
            status: 409,
            body: {
              ok: false,
              code: ERR.EMAIL_ALREADY_REGISTERED
            }
          };
        }
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "register",
          scopeKey: `register:${emailHmac}`,
          toEmail: payload.email,
          now
        });
      }
      if (action === "reset_send_code") {
        if (payload.syntheticNotFound) {
          if (cfg.incoming && payload.confirmEmail) {
            const hash = await hmacHex(keys.emailHmacKey, payload.confirmEmail);
            return this._sendOtpEmailAfterCaptcha(cfg, keys, {
              purpose: action === "reset_send_code" ? "reset" : "recovery_login",
              scopeKey: "incoming-decoy:" + hash, toEmail: payload.confirmEmail, now
            });
          }
          const receipt = this.env.MAIL_RECEIPTS?.issue(Math.floor(cfg.ttl.otpMs / 1000), true);
          if (receipt) this.env.MAIL_RECEIPTS.finish(receipt.id, "closed");
          return {
            status: 200,
            body: {
              ok: true,
              code: ERR.OK,
              data: {
                purpose: "reset",
                delivery: receipt?.client,
                expires_in: Math.floor(cfg.ttl.otpMs / 1e3)
              }
            }
          };
        }
        const existing = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, password_reset_at, has_email, has_password FROM users WHERE id = ?"
            ).bind(String(payload.userId || "")).first()
          )
        );
        if (!existing) {
          return {
            status: 404,
            body: {
              ok: false,
              code: ERR.ACCOUNT_NOT_FOUND
            }
          };
        }
        const hasEmail = existing.has_email === void 0 || existing.has_email === null ? Boolean(existing.email_enc) : Boolean(existing.has_email);
        const hasPassword = existing.has_password === void 0 || existing.has_password === null ? true : Boolean(existing.has_password);
        if (!hasEmail || !hasPassword) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.ACCOUNT_PROFILE_INCOMPLETE
            }
          };
        }
        const channel = payload.channel === "recovery" ? "recovery" : "primary";
        const hasRecoveryEmail = Boolean(existing.has_recovery_email && existing.recovery_email_hmac && existing.recovery_email_enc);
        if (channel === "recovery" && !hasRecoveryEmail) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.RECOVERY_EMAIL_NOT_SET
            }
          };
        }
        const expectedHmac = channel === "recovery" ? String(existing.recovery_email_hmac) : String(existing.email_hmac);
        if (!timingSafeEqualStr(expectedHmac, String(payload.confirmEmailHmac || ""))) {
          return {
            status: 400,
            body: {
              ok: false,
              code: ERR.EMAIL_MISMATCH
            }
          };
        }
        const primaryHmac = String(existing.email_hmac || "");
        const lastResetAt = Math.max(
          Number(existing.password_reset_at || 0),
          this._getDoActionCooldownAt(`reset_user:${existing.id}`),
          primaryHmac ? this._getDoActionCooldownAt(`reset_email:${primaryHmac}`) : 0
        );
        const resetWaitSec = this._computeCooldownRemainingSec(lastResetAt, PASSWORD_RESET_COOLDOWN_MS, now);
        if (resetWaitSec > 0) {
          this._setDoActionCooldownAt(`reset_user:${existing.id}`, lastResetAt);
          if (primaryHmac) this._setDoActionCooldownAt(`reset_email:${primaryHmac}`, lastResetAt);
          return {
            status: 429,
            body: {
              ok: false,
              code: ERR.PASSWORD_RESET_COOLDOWN,
              data: {
                retry_after: resetWaitSec
              }
            }
          };
        }
        const targetEmail = await decryptField(
          keys.dataAesKey,
          channel === "recovery" ? existing.recovery_email_enc : existing.email_enc,
          existing.id
        );
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "reset",
          scopeKey: `reset_pwd:${existing.id}:${channel}:${expectedHmac}`,
          toEmail: targetEmail,
          now
        });
      }
      if (action === "recovery_login_send_code") {
        if (payload.syntheticNotFound) {
          if (cfg.incoming && payload.confirmEmail) {
            const hash = await hmacHex(keys.emailHmacKey, payload.confirmEmail);
            return this._sendOtpEmailAfterCaptcha(cfg, keys, {
              purpose: action === "reset_send_code" ? "reset" : "recovery_login",
              scopeKey: "incoming-decoy:" + hash, toEmail: payload.confirmEmail, now
            });
          }
          const receipt = this.env.MAIL_RECEIPTS?.issue(Math.floor(cfg.ttl.otpMs / 1000), true);
          if (receipt) this.env.MAIL_RECEIPTS.finish(receipt.id, "closed");
          return {
            status: 200,
            body: {
              ok: true,
              code: ERR.OK,
              data: {
                purpose: "recovery_login",
                delivery: receipt?.client,
                expires_in: Math.floor(cfg.ttl.otpMs / 1e3)
              }
            }
          };
        }
        const user = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "SELECT id, recovery_email_hmac, recovery_email_enc, has_recovery_email FROM users WHERE id = ?"
            ).bind(String(payload.userId || "")).first()
          )
        );
        if (!user) {
          return {
            status: 404,
            body: {
              ok: false,
              code: ERR.ACCOUNT_NOT_FOUND
            }
          };
        }
        const hasRecoveryEmail = Boolean(user.has_recovery_email && user.recovery_email_hmac && user.recovery_email_enc);
        if (!hasRecoveryEmail) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.RECOVERY_EMAIL_NOT_SET
            }
          };
        }
        if (!timingSafeEqualStr(String(user.recovery_email_hmac), String(payload.confirmEmailHmac || ""))) {
          return {
            status: 400,
            body: {
              ok: false,
              code: ERR.EMAIL_MISMATCH
            }
          };
        }
        const targetEmail = await decryptField(keys.dataAesKey, user.recovery_email_enc, user.id);
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "recovery_login",
          scopeKey: `recovery_login:${user.id}:${user.recovery_email_hmac}`,
          toEmail: targetEmail,
          now
        });
      }
      if (action === "login") {
        const emailHmac = await hmacHex(keys.emailHmacKey, payload.email);
        const user = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, password_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, totp_last_step, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE email_hmac = ?"
            ).bind(emailHmac).first()
          )
        );
        if (!user) {
          await verifyPassword(payload.password, DUMMY_PASSWORD_HASH, keys.authPepperKey);
          return {
            status: 401,
            body: {
              ok: false,
              code: ERR.INVALID_CREDENTIALS
            }
          };
        }
        const userHasPassword = user.has_password === void 0 || user.has_password === null ? Boolean(user.password_enc) : Boolean(user.has_password);
        if (!userHasPassword || !user.password_enc) {
          await verifyPassword(payload.password, DUMMY_PASSWORD_HASH, keys.authPepperKey);
          return {
            status: 401,
            body: {
              ok: false,
              code: ERR.INVALID_CREDENTIALS
            }
          };
        }
        let storedPasswordHash;
        try {
          storedPasswordHash = await decryptField(keys.dataAesKey, user.password_enc, user.id);
        } catch {
          return {
            status: 500,
            body: {
              ok: false,
              code: ERR.INTERNAL_ERROR
            }
          };
        }
        const valid = await verifyPassword(payload.password, storedPasswordHash, keys.authPepperKey);
        if (!valid) {
          return {
            status: 401,
            body: {
              ok: false,
              code: ERR.INVALID_CREDENTIALS
            }
          };
        }
        const loginTokenScope = payload.tokenScope === "web" || isWebOsVersion(payload.osVersion) ? "web" : "client";
        const loginDevSecretHmac = String(payload.deviceSecretHmac || "");
        if (Boolean(user.totp_enabled) && !user.totp_secret_enc) {
          return { status: 409, body: { ok: false, code: ERR.TWO_FA_NOT_ENABLED } };
        }
        if (Boolean(user.totp_enabled) && user.totp_secret_enc) {
          const twoFaToken = toBase64Url(randomBytes(24));
          const expiresAt = now + TWO_FA_LOGIN_TTL_MS;
          this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?", now);
          this.ctx.storage.sql.exec(
            `INSERT INTO two_fa_login_sessions (login_method, token, user_id, device_id, device_name, os_version, ip, failed_attempts, captcha_required, token_scope, device_secret_hmac, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
            "login",
            twoFaToken,
            String(user.id),
            String(payload.deviceId || "000000"),
            String(payload.deviceName || "Osmium PC").slice(0, 64),
            String(payload.osVersion || "Windows").slice(0, 64),
            String(payload.ip || "unknown").slice(0, 64),
            loginTokenScope,
            loginDevSecretHmac,
            now,
            expiresAt
          );
          return {
            status: 202,
            body: {
              ok: true,
              code: ERR.TWO_FA_REQUIRED,
              data: {
                two_fa_token: twoFaToken,
                expires_in: Math.floor(TWO_FA_LOGIN_TTL_MS / 1e3)
              }
            }
          };
        }
        const sessRes = await this._issueSessionForDevice(tracker, cfg, keys, user, {
          agreementsAccepted: !payload.legacyClient,
          deviceId: payload.deviceId,
          deviceName: payload.deviceName,
          osVersion: payload.osVersion,
          ip: payload.ip,
          eventType: "login",
          tokenScope: loginTokenScope,
          deviceSecretHmac: loginDevSecretHmac
        });
        if (!sessRes.ok) {
          return {
            status: sessRes.status,
            body: {
              ok: false,
              code: sessRes.code
            }
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            code: ERR.OK,
            data: sessRes.data
          }
        };
      }
      if (action === "account_lock_send_code" || action === "account_unlock_send_code") {
        const mode = action === "account_lock_send_code" ? "lock" : "unlock";
        const isLock = mode === "lock";
        const channel = !isLock && payload.channel === "recovery" ? "recovery" : "primary";
        const user = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, locked, locked_at, has_email FROM users WHERE id = ?"
            ).bind(payload.userId).first()
          )
        );
        if (!user) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.FORBIDDEN
            }
          };
        }
        const currentlyLocked = Boolean(user.locked);
        if (isLock && currentlyLocked) {
          this._setUserLockState(user.id, true, Number(user.locked_at || now));
          return {
            status: 409,
            body: {
              ok: false,
              code: ERR.ACCOUNT_ALREADY_LOCKED
            }
          };
        }
        if (!isLock && !currentlyLocked) {
          this._setUserLockState(user.id, false, 0);
          return {
            status: 409,
            body: {
              ok: false,
              code: ERR.ACCOUNT_NOT_LOCKED
            }
          };
        }
        if (channel === "recovery") {
          const hasRec = Boolean(user.has_recovery_email && user.recovery_email_hmac && user.recovery_email_enc);
          if (!hasRec) {
            return {
              status: 403,
              body: {
                ok: false,
                code: ERR.RECOVERY_EMAIL_NOT_SET
              }
            };
          }
          if (!timingSafeEqualStr(String(user.recovery_email_hmac), String(payload.expectedEmailHmac || ""))) {
            return {
              status: 400,
              body: {
                ok: false,
                code: ERR.EMAIL_MISMATCH
              }
            };
          }
          const recEmail = await decryptField(keys.dataAesKey, user.recovery_email_enc, user.id);
          return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
            purpose: mode,
            scopeKey: `unlock_recovery:${user.id}:${user.recovery_email_hmac}`,
            toEmail: recEmail,
            now
          });
        }
        const userHasEmail = user.has_email === void 0 || user.has_email === null ? Boolean(user.email_enc) : Boolean(user.has_email);
        if (!userHasEmail || !user.email_enc) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.ACCOUNT_EMAIL_REQUIRED
            }
          };
        }
        if (!timingSafeEqualStr(String(user.email_hmac), String(payload.expectedEmailHmac || ""))) {
          return {
            status: 400,
            body: {
              ok: false,
              code: ERR.EMAIL_MISMATCH
            }
          };
        }
        const email = await decryptField(keys.dataAesKey, user.email_enc, user.id);
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: mode,
          scopeKey: `${mode}:${user.email_hmac}`,
          toEmail: email,
          now
        });
      }
      if (action === "change_email_send_code") {
        const currentProfile = await this._getCachedUserProfile(tracker, keys, payload.userId, true);
        if (!currentProfile) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.FORBIDDEN
            }
          };
        }
        if (currentProfile.locked) {
          return {
            status: 423,
            body: {
              ok: false,
              code: ERR.ACCOUNT_LOCKED
            }
          };
        }
        if (currentProfile.hasEmail && !currentProfile.hasPassword) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.ACCOUNT_PROFILE_INCOMPLETE
            }
          };
        }
        if (currentProfile.hasEmail) {
          if (!timingSafeEqualStr(currentProfile.emailHmac, String(payload.expectedPrimaryHmac || ""))) {
            return {
              status: 400,
              body: {
                ok: false,
                code: ERR.EMAIL_MISMATCH
              }
            };
          }
          const lastEmailAt = Math.max(
            Number(currentProfile.emailChangedAt || 0),
            this._getDoActionCooldownAt(`email:${payload.userId}`)
          );
          const emailWaitSec = this._computeCooldownRemainingSec(lastEmailAt, EMAIL_CHANGE_COOLDOWN_MS, now);
          if (emailWaitSec > 0) {
            this._setDoActionCooldownAt(`email:${payload.userId}`, lastEmailAt);
            return {
              status: 429,
              body: {
                ok: false,
                code: ERR.EMAIL_CHANGE_COOLDOWN,
                data: {
                  retry_after: emailWaitSec
                }
              }
            };
          }
        }
        const newEmailHmac = await hmacHex(keys.emailHmacKey, payload.newEmail);
        if (currentProfile.hasRecoveryEmail && timingSafeEqualStr(currentProfile.recoveryEmailHmac, newEmailHmac)) {
          return {
            status: 400,
            body: {
              ok: false,
              code: ERR.RECOVERY_EMAIL_SAME_AS_PRIMARY
            }
          };
        }
        const exists = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(newEmailHmac, newEmailHmac).first()
          )
        );
        if (exists) {
          return {
            status: 409,
            body: {
              ok: false,
              code: ERR.EMAIL_ALREADY_REGISTERED
            }
          };
        }
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "change_email",
          scopeKey: `change_email:${payload.userId}:${newEmailHmac}`,
          toEmail: payload.newEmail,
          now
        });
      }
      if (action === "set_password_send_code") {
        const currentProfile = await this._getCachedUserProfile(tracker, keys, payload.userId, true);
        if (!currentProfile) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.FORBIDDEN
            }
          };
        }
        if (currentProfile.locked) {
          return {
            status: 423,
            body: {
              ok: false,
              code: ERR.ACCOUNT_LOCKED
            }
          };
        }
        if (!currentProfile.hasEmail || !currentProfile.email) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.ACCOUNT_EMAIL_REQUIRED
            }
          };
        }
        if (currentProfile.hasPassword) {
          return {
            status: 409,
            body: {
              ok: false,
              code: ERR.PASSWORD_ALREADY_SET
            }
          };
        }
        if (!timingSafeEqualStr(currentProfile.emailHmac, String(payload.expectedEmailHmac || ""))) {
          return {
            status: 400,
            body: {
              ok: false,
              code: ERR.EMAIL_MISMATCH
            }
          };
        }
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "set_password",
          scopeKey: `set_password:${currentProfile.id}:${currentProfile.emailHmac}`,
          toEmail: currentProfile.email,
          now
        });
      }
      if (action === "remote_connect") {
        await this._incrementDailyVerifiedBatch(tracker, payload.userId);
        return {
          status: 200,
          body: {
            ok: true,
            code: ERR.OK
          }
        };
      }
      if (action === "qr_create") {
        const origin = typeof payload.origin === "string" && payload.origin ? payload.origin : readPublicOrigin(this.env);
        const qrData = await this._createQrLoginSessionData(origin, cfg, keys, {
          legacyClient: payload.legacyClient,
          deviceId: String(payload.deviceId || "000000"),
          deviceName: String(payload.deviceName || "Osmium PC"),
          osVersion: String(payload.osVersion || "Windows"),
          clientIp: String(payload.clientIp || "unknown"),
          pcGeo: String(payload.pcGeo || ""),
          webQrChallenge: payload.webQrChallenge,
          deviceSecretHmac: String(payload.deviceSecretHmac || "")
        }, now);
        this._resetQrRefreshBurst(String(payload.clientIp || ""), String(payload.deviceId || ""), now);
        return {
          status: 200,
          body: {
            ok: true,
            code: ERR.OK,
            data: qrData
          }
        };
      }
      if (action === "qr_login_verify") {
        const qrId = String(payload.qrId || "");
        const qrRows = this.ctx.storage.sql.exec("SELECT * FROM qr_login_sessions WHERE qr_id = ?", qrId).toArray();
        if (!qrRows.length) {
          return {
            status: 404,
            body: {
              ok: false,
              code: ERR.QR_NOT_FOUND
            }
          };
        }
        const qr = qrRows[0];
        if (Number(qr.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE qr_id = ?", qrId);
          return {
            status: 410,
            body: {
              ok: false,
              code: ERR.QR_EXPIRED
            }
          };
        }
        if (String(qr.status) === "cancelled") {
          return {
            status: 410,
            body: {
              ok: false,
              code: ERR.QR_CANCELLED
            }
          };
        }
        if (String(qr.status) !== "captcha_pending" || String(qr.mobile_user_id || "") !== String(payload.userId) || String(qr.mobile_device_id || "") !== String(payload.mobileDeviceId)) {
          return {
            status: 409,
            body: {
              ok: false,
              code: ERR.QR_STATE_INVALID
            }
          };
        }
        const lockState = this._getUserLockState(payload.userId);
        if (lockState.locked) {
          return {
            status: 423,
            body: {
              ok: false,
              code: ERR.ACCOUNT_LOCKED
            }
          };
        }
        const profile = await this._getCachedUserProfile(tracker, keys, payload.userId, false);
        if (!profile) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.FORBIDDEN
            }
          };
        }
        if (profile.locked) {
          this._setUserLockState(profile.id, true, profile.lockedAt || now);
          return {
            status: 423,
            body: {
              ok: false,
              code: ERR.ACCOUNT_LOCKED
            }
          };
        }
        const confirmToken = toBase64Url(randomBytes(24));
        const confirmTokenHash = await hmacHex(keys.authPepperKey, confirmToken);
        const confirmDelayMs = cfg.ttl.qrConfirmDelayMs;
        const confirmUnlockAt = now + confirmDelayMs;
        const avatarEnc = profile.avatar ? await encryptField(keys.dataAesKey, profile.avatar, qrId) : null;
        const confirmed = this.ctx.storage.sql.exec(
          `UPDATE qr_login_sessions
                 SET status = 'awaiting_confirm',
                     scan_nonce = NULL,
                     mobile_username = ?,
                     mobile_avatar_enc = ?,
                     confirm_token_hash = ?,
                     confirm_unlock_at = ?,
                     updated_at = ?
                 WHERE qr_id = ? AND status = 'captcha_pending' AND scan_nonce = ?
                   AND mobile_user_id = ? AND mobile_device_id = ? AND expires_at > ?`,
          String(profile.username || "Osmium User").slice(0, 32),
          avatarEnc,
          confirmTokenHash,
          confirmUnlockAt,
          now,
          qrId, payload.scanNonce, payload.userId, payload.mobileDeviceId, Date.now()
        );
        if (!confirmed.rowsWritten) return { status: 409, body: { ok: false, code: ERR.QR_STATE_INVALID } };
        const createdAtMs = Number(qr.created_at);
        return {
          status: 200,
          body: {
            ok: true,
            code: ERR.OK,
            data: {
              qr_id: qrId,
              confirm_token: confirmToken,
              channel: String(qr.channel || payload.channel || "in_app"),
              confirm_delay_sec: Math.max(1, Math.ceil(confirmDelayMs / 1e3)),
              confirm_unlock_at: confirmUnlockAt,
              expires_in: Math.max(1, Math.floor((Number(qr.expires_at) - now) / 1e3)),
              pc_info: {
                device_id: String(qr.pc_device_id || ""),
                device_name: String(qr.pc_device_name || "Osmium PC"),
                os_version: String(qr.pc_os_version || "Windows"),
                ip_masked: maskIpForDisplay(String(qr.pc_ip || "")),
                ip_location: qrLoginLocation(this.env.COMMUNITY_RELAY, qr.pc_ip, qr.pc_geo, cfg.locale),
                login_time: createdAtMs,
                login_time_iso: new Date(createdAtMs).toISOString()
              }
            }
          }
        };
      }
      if (action === "login_2fa_send_code") return sendSecondFactorEmail(this, tracker, cfg, keys, payload);
      if (action === "login_2fa_verify") {
        return this._verifyTwoFaLoginCode(tracker, cfg, keys, String(payload.twoFaToken || ""),
          String(payload.code || ""), payload.legacyClient, now, payload.factor);
      }
      if (action === "login_key") {
        return await this._verifyLoginKeyAndIssueSession(tracker, cfg, keys, {
          legacyClient: payload.legacyClient,
          deviceId: String(payload.deviceId || "000000"),
          deviceName: String(payload.deviceName || "Osmium PC"),
          osVersion: String(payload.osVersion || "Windows"),
          clientIp: String(payload.ip || "unknown"),
          tokenScope: payload.tokenScope === "web" ? "web" : "client",
          deviceSecretHmac: String(payload.deviceSecretHmac || ""),
          code: payload.code,
          loginKeyHmac: String(payload.loginKeyHmac || "")
        }, now);
      }
      if (action === "login_key_send_code") {
        const currentProfile = await this._getCachedUserProfile(tracker, keys, payload.userId, true);
        if (!currentProfile) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.FORBIDDEN
            }
          };
        }
        if (currentProfile.locked) {
          return {
            status: 423,
            body: {
              ok: false,
              code: ERR.ACCOUNT_LOCKED
            }
          };
        }
        if (!currentProfile.hasEmail || !currentProfile.email) {
          return {
            status: 403,
            body: {
              ok: false,
              code: ERR.ACCOUNT_EMAIL_REQUIRED
            }
          };
        }
        if (!timingSafeEqualStr(currentProfile.emailHmac, String(payload.expectedEmailHmac || ""))) {
          return {
            status: 400,
            body: {
              ok: false,
              code: ERR.EMAIL_MISMATCH
            }
          };
        }
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "login_key",
          scopeKey: `login_key:${currentProfile.id}:${currentProfile.emailHmac}`,
          toEmail: currentProfile.email,
          now
        });
      }
      if (action === "bind_recovery_email_send_code") {
        const currentProfile = await this._getCachedUserProfile(tracker, keys, payload.userId, true);
        if (!currentProfile) {
          return { status: 403, body: { ok: false, code: ERR.FORBIDDEN } };
        }
        if (currentProfile.locked) {
          return { status: 423, body: { ok: false, code: ERR.ACCOUNT_LOCKED } };
        }
        if (!currentProfile.profileComplete || !currentProfile.hasEmail) {
          return { status: 403, body: { ok: false, code: ERR.ACCOUNT_PROFILE_INCOMPLETE } };
        }
        if (!timingSafeEqualStr(currentProfile.emailHmac, String(payload.expectedPrimaryHmac || ""))) {
          return { status: 400, body: { ok: false, code: ERR.EMAIL_MISMATCH } };
        }
        const lastRecAt = Math.max(
          Number(currentProfile.recoveryEmailChangedAt || 0),
          this._getDoActionCooldownAt(`recovery_email:${payload.userId}`)
        );
        if (lastRecAt > 0) {
          const recWaitSec = this._computeCooldownRemainingSec(lastRecAt, RECOVERY_EMAIL_CHANGE_COOLDOWN_MS, now);
          if (recWaitSec > 0) {
            this._setDoActionCooldownAt(`recovery_email:${payload.userId}`, lastRecAt);
            return {
              status: 429,
              body: {
                ok: false,
                code: ERR.RECOVERY_EMAIL_CHANGE_COOLDOWN,
                data: { retry_after: recWaitSec }
              }
            };
          }
        }
        const recEmailHmac = await hmacHex(keys.emailHmacKey, payload.recoveryEmail);
        if (timingSafeEqualStr(recEmailHmac, currentProfile.emailHmac)) {
          return { status: 400, body: { ok: false, code: ERR.RECOVERY_EMAIL_SAME_AS_PRIMARY } };
        }
        const used = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(recEmailHmac, recEmailHmac).first()
          )
        );
        if (used) {
          return { status: 409, body: { ok: false, code: ERR.RECOVERY_EMAIL_ALREADY_USED } };
        }
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "bind_recovery_email",
          scopeKey: `bind_recovery:${currentProfile.id}:${recEmailHmac}`,
          toEmail: payload.recoveryEmail,
          now
        });
      }
      if (action === "remove_recovery_email_send_code") {
        const currentProfile = await this._getCachedUserProfile(tracker, keys, payload.userId, true);
        if (!currentProfile) {
          return { status: 403, body: { ok: false, code: ERR.FORBIDDEN } };
        }
        if (currentProfile.locked) {
          return { status: 423, body: { ok: false, code: ERR.ACCOUNT_LOCKED } };
        }
        if (!currentProfile.profileComplete || !currentProfile.hasEmail || !currentProfile.email) {
          return { status: 403, body: { ok: false, code: ERR.ACCOUNT_PROFILE_INCOMPLETE } };
        }
        if (!currentProfile.hasRecoveryEmail) {
          return { status: 409, body: { ok: false, code: ERR.RECOVERY_EMAIL_NOT_SET } };
        }
        if (!timingSafeEqualStr(currentProfile.emailHmac, String(payload.expectedPrimaryHmac || ""))) {
          return { status: 400, body: { ok: false, code: ERR.EMAIL_MISMATCH } };
        }
        return await this._sendOtpEmailAfterCaptcha(cfg, keys, {
          purpose: "remove_recovery_email",
          scopeKey: `remove_recovery:${currentProfile.id}:${currentProfile.emailHmac}`,
          toEmail: currentProfile.email,
          now
        });
      }
      throw new AppError(400, ERR.INVALID_INPUT);
    },

    async _verifyTwoFaLoginCode(tracker, cfg, keys, twoFaToken, rawCode, legacyClient, now = Date.now(), factor = "totp") {
      if (!this.inFlightTwoFaTokens) this.inFlightTwoFaTokens =   new Set();
      if (this.inFlightTwoFaTokens.has(twoFaToken)) {
        return { status: 409, body: { ok: false, code: ERR.CONCURRENT_OPERATION } };
      }
      this.inFlightTwoFaTokens.add(twoFaToken);
      try {
        const rows = this.ctx.storage.sql.exec("SELECT * FROM two_fa_login_sessions WHERE token = ?", twoFaToken).toArray();
        if (!rows.length) {
          return { status: 410, body: { ok: false, code: ERR.TWO_FA_EXPIRED } };
        }
        const sess = rows[0];
        if (Number(sess.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE token = ?", twoFaToken);
          return { status: 410, body: { ok: false, code: ERR.TWO_FA_EXPIRED } };
        }
        const user = await this._execD1(
          tracker,
          async () => tracker.recordResult(
            await this.env.DB.prepare(
              "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, totp_last_step, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE id = ?"
            ).bind(String(sess.user_id)).first()
          )
        );
        if (!user || !user.totp_enabled || !user.totp_secret_enc) {
          this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE token = ?", twoFaToken);
          return { status: 410, body: { ok: false, code: ERR.TWO_FA_EXPIRED } };
        }
        if (sess.login_method === "login_key") {
          if (user.locked || this._getUserLockState(user.id).locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
          limitCredentialAction(this, "login-key-factor:" + user.id, 12, TWO_FA_LOGIN_TTL_MS, Date.now());
        }
        let verifyRes;
        if (factor === "email") {
          const scopeKey = await secondFactorEmailScope(keys, user, sess, twoFaToken);
          const codeHash = await hmacHex(keys.authPepperKey, scopeKey + ":" + rawCode);
          verifyRes = this._verifyAndConsumeOtp(scopeKey, codeHash, Date.now());
        } else {
          const secret = await decryptField(keys.dataAesKey, user.totp_secret_enc, user.id);
          verifyRes = await verifyTotpCode(secret, rawCode, now, Number(user.totp_last_step || 0));
        }
        if (!verifyRes.ok) {
          const curRows = this.ctx.storage.sql.exec("SELECT failed_attempts FROM two_fa_login_sessions WHERE token = ?", twoFaToken).toArray();
          if (!curRows.length) {
            return { status: 410, body: { ok: false, code: ERR.TWO_FA_EXPIRED } };
          }
          const nextAttempts = Number(curRows[0].failed_attempts || 0) + 1;
          if (nextAttempts >= 12) {
            this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE token = ?", twoFaToken);
            return { status: 410, body: { ok: false, code: ERR.TWO_FA_EXPIRED } };
          }
          const needCaptchaNext = nextAttempts >= TWO_FA_CAPTCHA_THRESHOLD ? 1 : 0;
          this.ctx.storage.sql.exec(
            "UPDATE two_fa_login_sessions SET failed_attempts = failed_attempts + 1, captcha_required = CASE WHEN failed_attempts + 1 >= ? THEN 1 ELSE captcha_required END WHERE token = ?",
            TWO_FA_CAPTCHA_THRESHOLD,
            twoFaToken
          );
          return {
            status: 401,
            body: {
              ok: false,
              code: ERR.TWO_FA_INVALID,
              data: {
                captcha_next: needCaptchaNext === 1
              }
            }
          };
        }
        return await this._withUserWriteLock(user.id, async () => {
          if (factor === "email") {
            const current = await securityUser(this, tracker, user.id);
            const fresh = loginChallenge(this, twoFaToken, Date.now());
            const expected = await secondFactorEmailScope(keys, user, sess, twoFaToken);
            if (!timingSafeEqualStr(expected, await secondFactorEmailScope(keys, current, fresh, twoFaToken))) {
              throw new AppError(410, ERR.TWO_FA_EXPIRED);
            }
            await requirePasskeySession(this, tracker, fresh, twoFaToken, current);
            consumeLogin(this, twoFaToken, fresh);
            return completeTwoFa(this, tracker, cfg, keys, fresh, current, legacyClient);
          }
          await requirePasskeySession(this, tracker, sess, twoFaToken, user);
          consumeLogin(this, twoFaToken, sess);
          const stepUpd = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                `UPDATE users SET totp_last_step = ?, updated_at = ? WHERE id = ? AND totp_last_step < ?
                 AND totp_enabled = 1 AND totp_secret_enc = ? AND token_version = ?`
              ).bind(verifyRes.matchedStep, now, user.id, verifyRes.matchedStep, user.totp_secret_enc, user.token_version).run()
            )
          );
          if (!stepUpd?.meta?.changes) {
            return { status: 401, body: { ok: false, code: ERR.TWO_FA_INVALID } };
          }
          return completeTwoFa(this, tracker, cfg, keys, sess, user, legacyClient);
        });
      } finally {
        this.inFlightTwoFaTokens.delete(twoFaToken);
      }
    },

    _checkLoginKeyNeedsCaptcha(clientIp, now = Date.now()) {
      if (!this.loginKeyFailMap) this.loginKeyFailMap =   new Map();
      const bucket = clientIp && clientIp !== "unknown" ? clientIp : "unknown";
      const cutoff = now - LOGIN_KEY_FAIL_WINDOW_MS;
      if (this.loginKeyFailMap.size > 4096) {
        for (const [k, arr] of this.loginKeyFailMap) {
          const kept = arr.filter((ts) => ts > cutoff);
          if (kept.length === 0) this.loginKeyFailMap.delete(k);
          else this.loginKeyFailMap.set(k, kept);
        }
        evictOldestEntries(this.loginKeyFailMap, 4096);
      }
      const prev = (this.loginKeyFailMap.get(bucket) || []).filter((ts) => ts > cutoff);
      if (prev.length === 0) this.loginKeyFailMap.delete(bucket);
      else this.loginKeyFailMap.set(bucket, prev);
      return prev.length >= LOGIN_KEY_FAIL_CAPTCHA_THRESHOLD;
    },

    _getInlineTotpFailure(keyHmac) {
      if (!keyHmac || !this.inlineTotpFailMap) return { failures: 0, expires: 0, pending: false };
      const now = Date.now();
      const bucket = keyHmac;
      const entry = this.inlineTotpFailMap.get(bucket);
      if (!entry || Number(entry.expires || 0) <= now) {
        this.inlineTotpFailMap.delete(bucket);
        return { failures: 0, expires: 0, pending: false };
      }
      return entry;
    },

    _beginInlineTotpFailure(keyHmac) {
      if (!keyHmac) return { ok: false, failures: 0, previousFailures: 0, expires: 0 };
      if (!this.inlineTotpFailMap) this.inlineTotpFailMap = new Map();
      const now = Date.now();
      if (this.inlineTotpFailMap.size >= 4096) {
        for (const [bucket, entry] of this.inlineTotpFailMap) {
          if (Number(entry.expires || 0) <= now) this.inlineTotpFailMap.delete(bucket);
        }
        if (this.inlineTotpFailMap.size >= 4096 && !this.inlineTotpFailMap.has(keyHmac))
          throw new AppError(429, ERR.RATE_LIMITED);
      }
      const bucket = keyHmac;
      const current = this._getInlineTotpFailure(keyHmac);
      if (current.pending) {
        return { ok: false, concurrent: true, bucket, failures: current.failures, previousFailures: current.failures, expires: current.expires };
      }
      const previousFailures = Math.min(12, Number(current.failures || 0));
      if (previousFailures >= 12) {
        return { ok: false, terminal: true, bucket, failures: previousFailures, previousFailures, expires: current.expires };
      }
      const entry = {
        failures: Math.min(12, previousFailures + 1),
        previousFailures,
        pending: true,
        expires: now + TWO_FA_LOGIN_TTL_MS
      };
      this.inlineTotpFailMap.set(bucket, entry);
      return { ok: true, bucket, entry, failures: entry.failures, previousFailures };
    },

    _finalizeInlineTotpFailure(attempt, outcome, token = "") {
      if (!attempt?.ok || !this.inlineTotpFailMap) return;
      const entry = this.inlineTotpFailMap.get(attempt.bucket);
      if (!entry || entry !== attempt.entry) return;
      const bodyCode = outcome?.body?.code;
      if (outcome?.status === 200 && bodyCode === ERR.OK) {
        this.inlineTotpFailMap.delete(attempt.bucket);
        return;
      }
      if (bodyCode === ERR.TWO_FA_INVALID && token) {
        const rows = this.ctx.storage.sql.exec(
          "SELECT failed_attempts FROM two_fa_login_sessions WHERE token = ?", token
        ).toArray();
        if (rows.length) {
          entry.pending = false;
          entry.expires = Math.max(Number(entry.expires || 0), Date.now() + TWO_FA_LOGIN_TTL_MS);
          this.inlineTotpFailMap.set(attempt.bucket, entry);
          return;
        }
      }
      if (bodyCode === ERR.TWO_FA_EXPIRED && Number(attempt.failures || 0) >= 12) {
        entry.pending = false;
        this.inlineTotpFailMap.set(attempt.bucket, entry);
        return;
      }
      if (Number(attempt.previousFailures || 0) > 0) {
        entry.failures = Number(attempt.previousFailures);
        entry.pending = false;
        this.inlineTotpFailMap.set(attempt.bucket, entry);
      } else {
        this.inlineTotpFailMap.delete(attempt.bucket);
      }
    },

    _clearInlineTotpFailure(keyHmac) {
      this.inlineTotpFailMap?.delete(keyHmac);
    },

    _recordLoginKeyFailure(clientIp, now = Date.now()) {
      if (!this.loginKeyFailMap) this.loginKeyFailMap = new Map();
      const bucket = clientIp && clientIp !== "unknown" ? clientIp : "unknown";
      if (this.loginKeyFailMap.size >= 4096 && !this.loginKeyFailMap.has(bucket))
        evictOldestEntries(this.loginKeyFailMap, 4095);
      const cutoff = now - LOGIN_KEY_FAIL_WINDOW_MS;
      const prev = (this.loginKeyFailMap.get(bucket) || []).filter((ts) => ts > cutoff);
      prev.push(now);
      this.loginKeyFailMap.set(bucket, prev.slice(-16));
    },

    async _verifyAccountPasswordWithLimit(userId, password, storedHash, pepperKey, now = Date.now()) {
      const rateKey = `acct_pwd_fail:${userId}`;
      const existing = this.ipRateMap.get(rateKey);
      if (existing && existing.resetAt > now && existing.count >= 10) {
        return {
          ok: false,
          status: 429,
          code: ERR.RATE_LIMITED,
          retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1e3))
        };
      }
      const valid = await verifyPassword(password, storedHash, pepperKey);
      if (valid) {
        this.ipRateMap.delete(rateKey);
        return { ok: true };
      }
      const rl = this._checkIpRate(rateKey, 10, 15 * 6e4, now);
      if (!rl.ok) {
        return { ok: false, status: 429, code: ERR.RATE_LIMITED, retryAfterSec: rl.retryAfterSec };
      }
      return { ok: false, status: 401, code: ERR.INVALID_CREDENTIALS, retryAfterSec: 0 };
    },

    _verifyConfirmEmailWithLimit(bucketKey, candidateHmac, expectedHmac, now = Date.now()) {
      if (!this.confirmEmailFailMap) this.confirmEmailFailMap = new Map();
      const cutoff = now - EMAIL_CONFIRM_FAIL_WINDOW_MS;
      if (this.confirmEmailFailMap.size > 4096) {
        for (const [k, arr] of this.confirmEmailFailMap) {
          const kept = arr.filter((ts) => ts > cutoff);
          if (kept.length === 0) this.confirmEmailFailMap.delete(k);
          else this.confirmEmailFailMap.set(k, kept);
        }
        evictOldestEntries(this.confirmEmailFailMap, 4096);
      }
      const prev = (this.confirmEmailFailMap.get(bucketKey) || []).filter((ts) => ts > cutoff);
      if (prev.length >= EMAIL_CONFIRM_MAX_ATTEMPTS) {
        this.confirmEmailFailMap.set(bucketKey, prev);
        return { ok: false, status: 429, code: ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS };
      }
      if (timingSafeEqualStr(String(candidateHmac || ""), String(expectedHmac || ""))) {
        this.confirmEmailFailMap.delete(bucketKey);
        return { ok: true };
      }
      prev.push(now);
      this.confirmEmailFailMap.set(bucketKey, prev.slice(-16));
      if (prev.length >= EMAIL_CONFIRM_MAX_ATTEMPTS) {
        return { ok: false, status: 429, code: ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS };
      }
      return { ok: false, status: 400, code: ERR.EMAIL_MISMATCH };
    },

    _loginTicketSource(userId, deviceId, scope) {
      const source = this.ctx.storage.sql.exec(
        "SELECT token_scope, binding, expires_at FROM ltoken_sessions WHERE user_id = ? AND device_id = ?",
        userId, deviceId
      ).toArray()[0];
      if (!source || source.token_scope !== scope || !(source.expires_at > Date.now()) ||
          typeof source.binding !== "string" || !source.binding) return "";
      return source.binding;
    },

    async _createLoginTicket(tracker, keys, auth, parsed, clientIp) {
      const scope = parsed.token_scope;
      if (scope !== "client" && scope !== "web") return errJson(400, ERR.INVALID_INPUT);
      const web = scope === "web";
      const deviceId = web ? "000000" : requireValidDeviceId(parsed.device_id);
      if (web && parsed.device_id !== undefined && parsed.device_id !== deviceId ||
          !web && /^0+$/.test(deviceId)) return errJson(400, ERR.INVALID_INPUT);
      const os = sanitizeDeviceText(requireOptionalString(parsed.os_version), web ? "Web" : "", 64);
      const platform = ticketPlatform(os);
      if (!platform || web !== (platform === "web") ||
          parsed.platform !== undefined && parsed.platform !== platform && parsed.platform !== scope)
        return errJson(400, ERR.INVALID_INPUT);
      const name = sanitizeDeviceText(requireOptionalString(parsed.device_name), web ? "Osmium Web" : "Osmium PC", 64);
      const secret = requireOptionalDeviceSecret(parsed.device_secret);
      if (web === Boolean(secret)) return errJson(400, ERR.INVALID_INPUT);
      const state = parsed.state === undefined ? toBase64Url(randomBytes(32)) : parsed.state;
      if (!validTicketState(state)) return errJson(400, ERR.INVALID_INPUT);
      if (auth.scope !== "client" && !(auth.scope === "web" && web)) return errJson(403, ERR.FORBIDDEN);
      const binding = this._loginTicketSource(auth.userId, auth.deviceId, auth.scope);
      if (!binding) return errJson(403, ERR.FORBIDDEN);
      const user = await securityUser(this, tracker, auth.userId);
      const secretHmac = secret ? await hmacHex(keys.authPepperKey, secret) : "";
      const sql = this.ctx.storage.sql;
      const now = Date.now();
      sql.exec("DELETE FROM login_tickets WHERE expires_at <= ?", now);
      const active = sql.exec(
        "SELECT ticket_hash FROM login_tickets WHERE user_id = ? AND expires_at > ? AND used_at = 0",
        auth.userId, now
      ).toArray();
      if (active.length >= LOGIN_TICKET_MAX_ACTIVE || sql.sizeOf("login_tickets") >= LOGIN_TICKET_CAPACITY)
        return errJson(429, ERR.RATE_LIMITED);
      if (user.totp_enabled) await verifySetupFactor(this, tracker, keys, user, parsed.code, now);
      else if (parsed.code !== undefined) return errJson(409, ERR.TWO_FA_NOT_ENABLED);
      if (!timingSafeEqualStr(binding, this._loginTicketSource(auth.userId, auth.deviceId, auth.scope)))
        return errJson(403, ERR.FORBIDDEN);
      if (sql.sizeOf("login_tickets") >= LOGIN_TICKET_CAPACITY) return errJson(429, ERR.RATE_LIMITED);
      const ticket = "lticket_" + toBase64Url(randomBytes(32));
      const issuedAt = Date.now();
      const saved = sql.exec(
        "INSERT OR IGNORE INTO login_tickets (ticket_hash, user_id, token_version, device_id, device_name, os_version, device_secret_hmac, token_scope, platform, state_hash, source_device_id, source_scope, source_binding, totp_enabled, created_at, expires_at, used_at, consuming_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)",
        ticketDigest(ticket), user.id, user.token_version, deviceId, name, os, secretHmac, scope, platform,
        ticketDigest(state), auth.deviceId, auth.scope, binding, Number(Boolean(user.totp_enabled)),
        issuedAt, issuedAt + LOGIN_TICKET_TTL_MS
      );
      if (Number(saved.rowsWritten) !== 1) return errJson(409, ERR.CONCURRENT_OPERATION);
      return okJson(ERR.OK, { ticket, state, expires_in: LOGIN_TICKET_TTL_MS / 1000 }, 201);
    },

    async _redeemLoginTicket(tracker, cfg, keys, parsed, clientIp, agreementsAccepted = false, legacyClient = false) {
      if (legacyClient || !agreementsAccepted) return errJson(428, ERR.AGREEMENTS_REQUIRED);
      if (typeof parsed.ticket !== "string" || !/^lticket_[A-Za-z0-9_-]{43}$/.test(parsed.ticket) ||
          !validTicketState(parsed.state)) return errJson(400, ERR.INVALID_INPUT);
      const hash = ticketDigest(parsed.ticket);
      const sql = this.ctx.storage.sql;
      const row = sql.exec("SELECT * FROM login_tickets WHERE ticket_hash = ?", hash).toArray()[0];
      const now = Date.now();
      if (!row || row.used_at !== 0 || !(row.expires_at > now) || row.created_at > now ||
          row.expires_at - row.created_at !== LOGIN_TICKET_TTL_MS || !row.source_binding ||
          !timingSafeEqualStr(row.state_hash, ticketDigest(parsed.state))) return errJson(410, ERR.TICKET_EXPIRED);
      if (row.consuming_at !== 0) return errJson(409, ERR.CONCURRENT_OPERATION);
      const scope = row.token_scope;
      const web = scope === "web";
      const platform = ticketPlatform(row.os_version);
      const target = web ? "web" : phoneOs.test(row.os_version) ? "mobile" : "desktop";
      if (!platform || !web && scope !== "client" || web !== (platform === "web") || row.platform !== platform ||
          (!web && row.source_scope !== "client") ||
          parsed.platform !== platform || parsed.target !== target ||
          [parsed.token_scope, parsed.target_scope, parsed.scope].some(s => s !== undefined && s !== scope))
        return errJson(403, ERR.FORBIDDEN);
      if (web ? row.device_id !== "000000" || parsed.device_id !== undefined && parsed.device_id !== "000000"
              : !/^\d{6,12}$/.test(row.device_id) || /^0+$/.test(row.device_id) || parsed.device_id !== row.device_id)
        return errJson(403, ERR.FORBIDDEN);
      if (!web && ticketPlatform(parsed.os_version) !== platform ||
          web && parsed.os_version !== undefined && parsed.os_version !== "Web")
        return errJson(403, ERR.FORBIDDEN);
      const rawSecret = requireOptionalDeviceSecret(parsed.device_secret);
      if (web === Boolean(rawSecret) ||
          !timingSafeEqualStr(row.device_secret_hmac, rawSecret ? await hmacHex(keys.authPepperKey, rawSecret) : ""))
        return errJson(403, ERR.FORBIDDEN);
      const claimedAt = Date.now();
      if (claimedAt >= row.expires_at) return errJson(410, ERR.TICKET_EXPIRED);
      const claimed = sql.exec(
        "UPDATE login_tickets SET consuming_at = ? WHERE ticket_hash = ? AND used_at = 0 AND consuming_at = 0 AND expires_at > ?",
        claimedAt, hash, claimedAt
      );
      if (Number(claimed.rowsWritten) !== 1) return errJson(409, ERR.CONCURRENT_OPERATION);
      let committed = false;
      const retire = () => {
        const changed = sql.exec(
          "UPDATE login_tickets SET used_at = ?, consuming_at = 0 WHERE ticket_hash = ? AND used_at = 0 AND consuming_at = ?",
          Date.now(), hash, claimedAt
        );
        committed = Number(changed.rowsWritten) === 1;
        return committed;
      };
      const authorize = () => {
        if (Date.now() >= row.expires_at || !timingSafeEqualStr(row.source_binding,
            this._loginTicketSource(row.user_id, row.source_device_id, row.source_scope)))
          throw new AppError(410, ERR.TICKET_EXPIRED);
      };
      try {
        return await this._withUserWriteLock(row.user_id, async () => {
          authorize();
          const user = await securityUser(this, tracker, row.user_id);
          if (row.token_version !== user.token_version || row.totp_enabled !== Number(Boolean(user.totp_enabled)) ||
              user.totp_enabled && !user.totp_secret_enc) throw new AppError(410, ERR.TICKET_EXPIRED);
          authorize();
          const result = await this._issueSessionForDevice(tracker, cfg, keys, user, {
            agreementsAccepted: true, deviceId: row.device_id, deviceName: row.device_name,
            osVersion: row.os_version, ip: clientIp, eventType: "login_ticket",
            tokenScope: scope, deviceSecretHmac: row.device_secret_hmac, allowDeviceReassign: false,
            authorize: () => {
              authorize();
              if (!retire()) throw new AppError(409, ERR.CONCURRENT_OPERATION);
            }
          });
          if (!result.ok) throw new AppError(result.status, result.code);
          if (!committed) throw new AppError(409, ERR.CONCURRENT_OPERATION);
          return okJson(ERR.OK, result.data, 200);
        });
      } catch (error) {
        if (!committed) {
          if (error instanceof AppError && error.status < 500 && error.status !== 429 && error.code !== ERR.CONCURRENT_OPERATION)
            retire();
          else sql.exec("UPDATE login_tickets SET consuming_at = 0 WHERE ticket_hash = ? AND used_at = 0 AND consuming_at = ?", hash, claimedAt);
        }
        if (error instanceof AppError) return errJson(error.status, error.code);
        throw error;
      }
    },

    async _verifyLoginKeyAndIssueSession(tracker, cfg, keys, {
      legacyClient, loginKey, deviceId, deviceName, osVersion, clientIp,
      tokenScope = "client", deviceSecretHmac = "", code, loginKeyHmac = ""
    }, now = Date.now()) {
      const trimmed = String(loginKey || "").trim();
      if (loginKeyHmac ? !/^[0-9a-f]{64}$/.test(loginKeyHmac) : !/^osmk_[A-Za-z0-9_-]{19,123}$/.test(trimmed)) {
        this._recordLoginKeyFailure(clientIp, now);
        return { status: 401, body: { ok: false, code: ERR.LOGIN_KEY_INVALID } };
      }
      const hasCode = code !== void 0;
      const keyHmac = String(loginKeyHmac || "") || await hmacHex(keys.authPepperKey, trimmed);
      let attempt;
      let outcome = null;
      let attemptToken = "";
      const finish = result => {
        outcome = result;
        return result;
      };
      try {
      const keyRow = await this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare("SELECT id, user_id, key_prefix FROM user_login_keys WHERE key_hmac = ?").bind(keyHmac).first()
        )
      );
      if (!keyRow || !keyRow.user_id || keyRow.key_prefix === passkeyPrefix) {
        this._recordLoginKeyFailure(clientIp, now);
        return finish({ status: 401, body: { ok: false, code: ERR.LOGIN_KEY_INVALID } });
      }
      if (hasCode) {
        attempt = this._beginInlineTotpFailure(keyHmac);
        if (!attempt.ok) {
          return finish(attempt.terminal
            ? { status: 410, body: { ok: false, code: ERR.TWO_FA_EXPIRED } }
            : { status: 409, body: { ok: false, code: ERR.CONCURRENT_OPERATION } });
        }
      }
      const user = await this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare(
            "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE id = ?"
          ).bind(String(keyRow.user_id)).first()
        )
      );
      if (!user) {
        this._recordLoginKeyFailure(clientIp, now);
        return finish({ status: 401, body: { ok: false, code: ERR.LOGIN_KEY_INVALID } });
      }
      if (user.locked || this._getUserLockState(user.id).locked)
        return finish({ status: 423, body: { ok: false, code: ERR.ACCOUNT_LOCKED } });
      if (user.totp_enabled && !user.totp_secret_enc) {
        return finish({ status: 409, body: { ok: false, code: ERR.TWO_FA_NOT_ENABLED } });
      }
      if (!user.totp_enabled && hasCode)
        return finish({ status: 409, body: { ok: false, code: ERR.TWO_FA_NOT_ENABLED } });
      const markKeyUsed = () => this._execD1(
        tracker,
        async () => tracker.recordResult(
          await this.env.DB.prepare("UPDATE user_login_keys SET last_used_at = ? WHERE id = ?")
            .bind(Date.now(), String(keyRow.id)).run()
        )
      );
      if (user.totp_enabled) {
        const grants = boundedChallenges(this, "passkeySessions", Date.now());
        if (grants.size >= 4096) throw new AppError(429, ERR.RATE_LIMITED);
        const sessionNow = Date.now();
        const token = toBase64Url(randomBytes(24));
        const expires = sessionNow + TWO_FA_LOGIN_TTL_MS;
        const scope = tokenScope === "web" || isWebOsVersion(osVersion) ? "web" : "client";
        const priorFailures = hasCode
          ? Number(attempt?.previousFailures || 0)
          : Number(this._getInlineTotpFailure(keyHmac).failures || 0);
        this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?", sessionNow);
        this.ctx.storage.sql.exec(
          "INSERT INTO two_fa_login_sessions (login_method, token, user_id, device_id, device_name, os_version, ip, failed_attempts, captcha_required, token_scope, device_secret_hmac, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          "login_key", token, user.id, deviceId, deviceName, osVersion, clientIp, priorFailures,
          priorFailures >= TWO_FA_CAPTCHA_THRESHOLD ? 1 : 0, scope, deviceSecretHmac, sessionNow, expires
        );
        grants.set(token, { owner: user.id, id: keyRow.id, prefix: keyRow.key_prefix, version: user.token_version, keyHmac, expires });
        attemptToken = token;
        if (hasCode) {
          const verified = await this._verifyTwoFaLoginCode(tracker, cfg, keys, token, code, legacyClient, sessionNow);
          return finish(verified);
        }
        return finish({ status: 202, body: { ok: true, code: ERR.TWO_FA_REQUIRED,
          data: { two_fa_token: token, expires_in: TWO_FA_LOGIN_TTL_MS / 1000 } } });
      }
      const sessRes = await this._withUserWriteLock(user.id, async () => {
        const active = await this._execD1(tracker, async () => tracker.recordResult(
          await this.env.DB.prepare("SELECT id FROM user_login_keys WHERE id=? AND user_id=? AND key_prefix=?")
            .bind(keyRow.id, user.id, keyRow.key_prefix).first()
        ));
        if (!active) return { ok: false, status: 401, code: ERR.LOGIN_KEY_INVALID };
        return this._issueSessionForDevice(tracker, cfg, keys, user, {
          agreementsAccepted: !legacyClient, deviceId, deviceName, osVersion, ip: clientIp,
          eventType: "login_key", tokenScope: tokenScope === "web" || isWebOsVersion(osVersion) ? "web" : "client",
          deviceSecretHmac
        });
      });
      if (!sessRes.ok) {
        return finish({ status: sessRes.status, body: { ok: false, code: sessRes.code } });
      }
      this.loginKeyFailMap?.delete(clientIp);
      try {
        await markKeyUsed();
      } catch (error) {
        console.warn("[LoginTicket] login key usage update failed after issued session", diagnosticLabel(error));
      }
      return finish({
        status: 200,
        body: {
          ok: true,
          code: ERR.OK,
          data: sessRes.data
        }
      });
      } finally {
        if (attempt) {
          try {
            this._finalizeInlineTotpFailure(attempt, outcome || { status: 500, body: {} }, attemptToken);
          } finally {
            if (attemptToken) {
              this.passkeySessions?.delete(attemptToken);
              this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE token = ?", attemptToken);
            }
          }
        }
      }
    },

    _checkQrRefreshNeedsCaptcha(clientIp, deviceId, cfg, now = Date.now()) {
      if (!this.qrRefreshHistory) this.qrRefreshHistory =   new Map();
      const windowMs = Number(cfg.ttl.qrRefreshCaptchaWindowMs || 6e4);
      const threshold = Number(cfg.ttl.qrRefreshCaptchaThreshold || 3);
      const cutoff = now - windowMs;
      if (this.qrRefreshHistory.size > 8192) {
        for (const [k, arr] of this.qrRefreshHistory) {
          const kept = arr.filter((ts) => ts > cutoff);
          if (kept.length === 0) this.qrRefreshHistory.delete(k);
          else this.qrRefreshHistory.set(k, kept);
        }
        evictOldestEntries(this.qrRefreshHistory, 8192);
      }
      const scopeKeys = [];
      if (clientIp && clientIp !== "unknown") scopeKeys.push(`ip:${clientIp}`);
      if (deviceId && /^\d{6,12}$/.test(deviceId)) scopeKeys.push(`dev:${deviceId}`);
      let exceeded = false;
      for (const k of scopeKeys) {
        const prev = this.qrRefreshHistory.get(k) || [];
        const recent = prev.filter((ts) => ts > cutoff);
        if (recent.length >= threshold) {
          exceeded = true;
        }
        recent.push(now);
        this.qrRefreshHistory.set(k, recent.slice(-Math.max(threshold + 2, 16)));
      }
      return exceeded;
    },

    _resetQrRefreshBurst(clientIp, deviceId, now = Date.now()) {
      if (!this.qrRefreshHistory) return;
      if (clientIp && clientIp !== "unknown") this.qrRefreshHistory.set(`ip:${clientIp}`, [now]);
      if (deviceId && /^\d{6,12}$/.test(deviceId)) this.qrRefreshHistory.set(`dev:${deviceId}`, [now]);
    },

    async _createQrLoginSessionData(origin, cfg, keys, {
      legacyClient,
      deviceId,
      deviceName,
      osVersion,
      clientIp,
      pcGeo,
      webQrChallenge,
      deviceSecretHmac = ""
    }, now = Date.now()) {
      this.env.COMMUNITY_RELAY?.geoIndex?.warm(clientIp);
      const qrId = (legacyClient ? legacyFlowPrefix : currentFlowPrefix) + toBase64Url(randomBytes(24));
      const { secret: pollSecret, hash: pcSecretHash } = await createPollCredential(keys.authPepperKey, webQrChallenge);
      const nonce = toBase64Url(randomBytes(12));
      const tsSec = Math.floor(now / 1e3);
      const ttlMs = cfg.ttl.qrLoginMs;
      const expiresAt = now + ttlMs;
      const expSec = Math.floor(expiresAt / 1e3);
      const sig = await buildQrUrlSignature(keys.qrSignKey, {
        qrId,
        tsSec,
        expSec,
        nonce
      });
      this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE expires_at <= ? OR (status = 'consumed' AND updated_at <= ?)", now, now - 6e4);
      this.ctx.storage.sql.exec(
        `INSERT INTO qr_login_sessions (
                qr_id, pc_secret_hash, nonce, ts_sec, exp_sec,
                pc_device_id, pc_device_name, pc_os_version, pc_ip, pc_geo, pc_device_secret_hmac,
                status, channel, confirm_unlock_at, created_at, expires_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', 0, ?, ?, ?)`,
        qrId,
        pcSecretHash,
        nonce,
        tsSec,
        expSec,
        deviceId,
        deviceName,
        osVersion,
        clientIp,
        qrLoginLocation(this.env.COMMUNITY_RELAY, clientIp, pcGeo),
        String(deviceSecretHmac || ""),
        now,
        expiresAt,
        now
      );
      const qrUrl = `${origin}/qr/login?v=1&qid=${encodeURIComponent(qrId)}&ts=${tsSec}&exp=${expSec}&nonce=${encodeURIComponent(nonce)}&sig=${encodeURIComponent(sig)}`;
      const pollUrl = `${origin}/api/auth/qr/status?qid=${encodeURIComponent(qrId)}`;
      return {
        qr_id: qrId,
        poll_secret: pollSecret,
        qr_url: qrUrl,
        poll_url: pollUrl,
        expires_in: Math.floor(ttlMs / 1e3),
        expires_at: expiresAt,
        poll_interval_ms: 1800
      };
    },

    async _handleFeedbackBridge(request) {
      return feedbackBridge(this, request);
    },

    _indexFeedbackName(uid, name) {
      indexFeedbackName(uid, feedbackName(name));
    },

    async _prepareHttpApi(request, url) {
      const pathname = url.pathname;
      const method = request.method.toUpperCase();
      const clientIp = getClientIp(request);
      const cfg = getConfig(this.env);
      cfg.locale = preferredLanguage(request, null);
      const keys = await getKeyRing(cfg.appSecret);
      const now = Date.now();
      const isPublicBrowserRoute =
        pathname.startsWith("/captcha/") ||
        pathname === "/api/update" ||
        pathname === "/api/auth/result" ||
        (pathname === "/qr/login" && (request.headers.get("X-Osmium-QR-Mode") || "").trim().toLowerCase() !== "app-verify") ||
        pathname === "/api/auth/oauth/launch" ||
        oauthCallbacks.has(pathname);
      const version = (request.headers.get("X-Client-Version") || "").trim();
      const compatible = supportsLegacyApi(this.env, url.origin);
      if (!isPublicBrowserRoute && !isSupportedClientVersion(version, this.env.RELEASE_UPDATES?.limits, compatible))
        return errJson(426, ERR.VERSION_UNSUPPORTED);
      const legacyClient = compatible && pathname.startsWith("/api/auth/") && !isPublicBrowserRoute && isLegacyClientVersion(version);
      if (method === "POST" && consentPaths.has(pathname) && !legacyClient && !acceptedAgreements(request.headers))
        return errJson(428, ERR.AGREEMENTS_REQUIRED);
      return { request, url, pathname, method, clientIp, cfg, keys, now, legacyClient };
    },

    async _handleRestrictedHttpApi(context) {
      const { request, url, pathname, method, clientIp, cfg, keys, now, legacyClient } = context;
      const language = cfg.locale ?? "zh-CN";
      if (pathname === "/api/auth/email/delivery") {
        if (method !== "POST") return errJson(405, ERR.INVALID_INPUT);
        this._preFlightCheck(cfg, `mail_receipt:${clientIp}`, 120, 60000, now);
        const { parsed } = await readJsonBody(request, 256);
        validateAuthBody(parsed, ["token"]);
        const state = this.env.MAIL_RECEIPTS?.status(parsed.token) ?? "expired";
        return okJson(ERR.OK, { state }, 200, { "Cache-Control": "private, no-store" });
      }
      if (pathname.includes("/2fa/phone/") || pathname.includes("/passkey")) {
        const factor = await handleFactorRoute(this, context);
        if (factor) return factor;
      }
      if (pathname === "/api/account/feedback-ticket" && method === "POST") {
        return issueFeedbackTicket(this, context);
      }
      if (pathname === "/api/account/crash-ticket" && method === "POST") {
        return issueCrashTicket(this, context);
      }
      if (pathname.startsWith("/captcha/")) {
        const rest = pathname.slice("/captcha/".length);
        const captchaLocale = matchLanguage(url.searchParams.get("locale")) ?? language;
        const mailbox = /^([^/]+)\/(mail|mail-retry)$/.exec(rest);
        if (mailbox && method === "POST") {
          return incomingRequest(this, context, validateOpaqueId(mailbox[1]), mailbox[2] === "mail-retry");
        }
        if (rest.endsWith("/submit") && method === "POST") {
          const challengeId = validateOpaqueId(rest.slice(0, -"/submit".length));
          this._preFlightCheck(cfg, `captcha_submit:${clientIp}`, 60, 15 * 6e4, now);
          const form = await readFormUrlEncodedBody(request, 16384);
          const csrfToken = form.get("csrf_token") || "";
          if (!csrfToken) throw new AppError(403, ERR.CSRF_INVALID);
          const consumed = this._consumePendingChallenge(challengeId, csrfToken, now);
          if (!consumed.ok) return errJson(consumed.status, consumed.code);
          let outcome;
          const tracker = new D1UsageTracker();
          try {
            await verifyGeetestV4(cfg.geetestId, cfg.geetestKey, {
              lot_number: form.get("lot_number") || "",
              captcha_output: form.get("captcha_output") || "",
              pass_token: form.get("pass_token") || "",
              gen_time: form.get("gen_time") || ""
            });
            const plainJson = await decryptField(keys.dataAesKey, consumed.payloadEnc, challengeId);
            const payload = JSON.parse(plainJson);
            const sending = form.get("mail_mode") === "send";
            if (sending && (!this.env.INBOUND_MAIL || !incomingActions.has(consumed.action))) {
              throw new AppError(403, ERR.FORBIDDEN);
            }
            const incoming = sending ? { expiresAt: consumed.expiresAt, web: form.get("mode") === "web" } : null;
            const locale = matchLanguage(payload.requestLocale) ?? cfg.locale;
            outcome = await this._executePostCaptchaAction(tracker, { ...cfg, locale, incoming }, keys, consumed.action, payload);
          } catch (err) {
            if (err instanceof AppError) {
              const body = {
                ok: false,
                code: err.code
              };
              if (err.code === ERR.REGISTRATION_DAILY_LIMIT) body.message = t(captchaLocale, "regLimit");
              if (err.retryAfterSec > 0) {
                body.data = {
                  retry_after: Math.max(1, Math.trunc(err.retryAfterSec))
                };
              }
              outcome = {
                status: err.status,
                body
              };
            } else {
              outcome = {
                status: 500,
                body: {
                  ok: false,
                  code: ERR.INTERNAL_ERROR
                }
              };
            }
            outcome.body.requestId = requestFailure("auth", consumed.action, outcome.status, outcome.body.code, err);
          } finally {
            this._recordTracker(tracker, false);
          }
          if (outcome.status >= 400 && !outcome.body.requestId) {
            outcome.body.requestId = requestFailure("auth", consumed.action, outcome.status, outcome.body.code);
          }
          if (outcome.incoming) {
            return issueIncoming(this, keys, challengeId, outcome.incoming);
          }
          const web = String(form.get("mode") || "").trim().toLowerCase() === "web";
          return finishCaptcha(this, challengeId, consumed.secretHash, outcome, web, captchaLocale);
        }
        if (!rest.includes("/") && method === "GET") {
          const challengeId = validateOpaqueId(rest);
          this._preFlightCheck(cfg, `captcha_page:${clientIp}`, 60, 15 * 6e4, now);
          if (!cfg.geetestId || !cfg.geetestKey) {
            return errJson(503, ERR.GEETEST_NOT_CONFIGURED);
          }
          const pending = this._getPendingChallenge(challengeId, now);
          if (!pending) return errJson(410, ERR.CHALLENGE_EXPIRED);
          return renderMinimalGeetestPage({
            language: captchaLocale,
            challengeId: pending.id,
            csrfToken: pending.csrf_token,
            incoming: Boolean(this.env.INBOUND_MAIL && this.policy.sendEmailCodes && incomingActions.has(pending.action)),
            captchaId: cfg.geetestId,
            mode: (url.searchParams.get("mode") || "").trim().toLowerCase()
          });
        }
      }
      if (pathname === "/api/auth/result" && method === "GET") {
        this._preFlightCheck(cfg, `auth_result:${clientIp}`, 60, 15 * 6e4, now);
        const ticket = validateOpaqueId(url.searchParams.get("ticket") || "");
        const outcome = this._consumeResultTicket(ticket, now);
        if (!outcome) return errJson(410, ERR.TICKET_EXPIRED);
        return new Response(outcome.body_json, {
          status: outcome.status_code,
          headers: API_SECURITY_HEADERS
        });
      }
      if (pathname === "/api/auth/challenge/status" && method === "GET") {
        this._preFlightCheck(cfg, `poll:${clientIp}`, 120, 15 * 6e4, now);
        const challengeId = validateOpaqueId(url.searchParams.get("challenge_id") || "");
        const secret = request.headers.get("X-Challenge-Secret") || "";
        if (!secret) return errJson(403, ERR.FORBIDDEN);
        const secretHash = await pollCredentialHash(keys.authPepperKey, secret);
        let pollRes = this._pollChallengeStatus(challengeId, secretHash, now);
        if (pollRes.ok && pollRes.state !== "completed" && url.searchParams.get("wait") === "1") {
          if (await this._waitForChallengeOutcome(challengeId, request.signal)) {
            pollRes = this._pollChallengeStatus(challengeId, secretHash, Date.now());
          }
        }
        if (!pollRes.ok) return errJson(pollRes.status, pollRes.code);
        if (pollRes.state === "completed") {
          return new Response(pollRes.bodyJson, {
            status: pollRes.statusCode,
            headers: API_SECURITY_HEADERS
          });
        }
        return okJson(ERR.CHALLENGE_PENDING, {
          state: pollRes.state
        });
      }
      if (pathname === "/qr/login" && method === "GET") {
        const qrMode = (request.headers.get("X-Osmium-QR-Mode") || "").trim().toLowerCase();
        if (qrMode === "app-verify") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `qr_verify:${clientIp}`,
            rateMax: 60,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true,
            countDailyOp: true
          });
          const verified2 = await parseAndVerifyQrParams(keys.qrSignKey, url.searchParams, now);
          if (!verified2.ok) return errJson(verified2.status, verified2.code);
          const scanToken = (request.headers.get("X-QR-Scan-Token") || "").trim();
          const scanNonce = (request.headers.get("X-QR-Scan-Nonce") || "").trim();
          const reqChannel = (request.headers.get("X-QR-Channel") || "in_app").trim().toLowerCase();
          if (!scanToken || !scanNonce || reqChannel !== "in_app" && reqChannel !== "external") {
            return errJson(403, ERR.FORBIDDEN);
          }
          const rows2 = this.ctx.storage.sql.exec("SELECT * FROM qr_login_sessions WHERE qr_id = ?", verified2.qrId).toArray();
          if (!rows2.length) return errJson(404, ERR.QR_NOT_FOUND);
          const qr2 = rows2[0];
          if (Number(qr2.expires_at) <= now) {
            this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE qr_id = ?", verified2.qrId);
            return errJson(410, ERR.QR_EXPIRED);
          }
          if (String(qr2.status) === "cancelled") return errJson(410, ERR.QR_CANCELLED);
          if (String(qr2.status) !== "registered") return errJson(409, ERR.QR_STATE_INVALID);
          if (!timingSafeEqualStr(String(qr2.nonce), verified2.nonce) || Number(qr2.ts_sec) !== verified2.tsSec || Number(qr2.exp_sec) !== verified2.expSec) {
            return errJson(403, ERR.QR_INVALID_SIGNATURE);
          }
          if (String(qr2.mobile_user_id || "") !== auth.userId || String(qr2.mobile_device_id || "") !== auth.deviceId || String(qr2.channel || "") !== reqChannel) {
            return errJson(403, ERR.FORBIDDEN);
          }
          const actualScanHash = await hmacHex(keys.authPepperKey, scanToken);
          if (!qr2.scan_token_hash || !timingSafeEqualStr(String(qr2.scan_token_hash), actualScanHash) || !timingSafeEqualStr(String(qr2.scan_nonce || ""), scanNonce)) {
            return errJson(403, ERR.FORBIDDEN);
          }
          this._requireCurrentAuthorization(request, auth);
          const updAppVerify = this.ctx.storage.sql.exec(
            "UPDATE qr_login_sessions SET status = 'captcha_pending', scan_token_hash = NULL, updated_at = ? WHERE qr_id = ? AND status = 'registered' AND scan_token_hash = ? AND expires_at > ?",
            now,
            verified2.qrId,
            actualScanHash, Date.now()
          );
          if (Number(updAppVerify.rowsWritten || 0) === 0) {
            return errJson(409, ERR.QR_STATE_INVALID);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "qr_login_verify",
            {
              qrId: verified2.qrId,
              scanNonce,
              userId: auth.userId,
              mobileDeviceId: auth.deviceId,
              channel: reqChannel,
              mobileIp: clientIp
            },
            clientIp,
            now
          );
        }
        this._preFlightCheck(cfg, `qr_landing:${clientIp}`, 60, 15 * 6e4, now);
        const verified = await parseAndVerifyQrParams(keys.qrSignKey, url.searchParams, now);
        if (!verified.ok) {
          return renderQrExternalLandingPage({
            language,
            valid: false,
            statusCode: verified.status === 410 ? 410 : 400,
            reason: verified.code === ERR.QR_EXPIRED ? "qrRefresh" : "qrInvalid"
          });
        }
        const rows = this.ctx.storage.sql.exec("SELECT * FROM qr_login_sessions WHERE qr_id = ?", verified.qrId).toArray();
        if (!rows.length) {
          return renderQrExternalLandingPage({
            language,
            valid: false,
            statusCode: 410,
            reason: "qrRefresh"
          });
        }
        const qr = rows[0];
        if (Number(qr.expires_at) <= now || String(qr.status) === "consumed" || String(qr.status) === "confirmed" || String(qr.status) === "cancelled") {
          return renderQrExternalLandingPage({
            language,
            valid: false,
            statusCode: 410,
            reason: "qrUsed"
          });
        }
        if (!timingSafeEqualStr(String(qr.nonce), verified.nonce) || Number(qr.ts_sec) !== verified.tsSec || Number(qr.exp_sec) !== verified.expSec) {
          return renderQrExternalLandingPage({
            language,
            valid: false,
            statusCode: 403,
            reason: "qrRefresh"
          });
        }
        const extTsSec = Math.floor(now / 1e3);
        const extNonce = toBase64Url(randomBytes(16));
        const extSig = await buildQrExternalSignature(keys.qrSignKey, {
          qrId: verified.qrId,
          extTsSec,
          expSec: verified.expSec,
          extNonce
        });
        const extNonceHash = await hmacHex(keys.authPepperKey, extNonce);
        this.ctx.storage.sql.exec(
          "UPDATE qr_login_sessions SET ext_nonce_hash = ?, updated_at = ? WHERE qr_id = ? AND status IN ('pending', 'registered', 'captcha_pending')",
          extNonceHash,
          now,
          verified.qrId
        );
        const qs = [
          "v=1",
          `qid=${encodeURIComponent(verified.qrId)}`,
          `ts=${verified.tsSec}`,
          `exp=${verified.expSec}`,
          `nonce=${encodeURIComponent(verified.nonce)}`,
          `sig=${encodeURIComponent(verified.sig)}`,
          "channel=external",
          `ext_ts=${extTsSec}`,
          `ext_nonce=${encodeURIComponent(extNonce)}`,
          `ext_sig=${encodeURIComponent(extSig)}`
        ].join("&");
        const appSchemeUrl = `${QR_APP_SCHEME}://qr-login?${qs}`;
        const androidIntentUrl = `intent://qr-login?${qs}#Intent;scheme=${QR_APP_SCHEME};package=${QR_ANDROID_PACKAGE};end`;
        return renderQrExternalLandingPage({
          language,
          valid: true,
          statusCode: 200,
          appSchemeUrl,
          androidIntentUrl,
          pcDeviceName: String(qr.pc_device_name || "Osmium PC"),
          pcLocation: qrLoginLocation(this.env.COMMUNITY_RELAY, qr.pc_ip, qr.pc_geo, cfg.locale),
          expiresInSec: Math.max(1, Math.floor((Number(qr.expires_at) - now) / 1e3))
        });
      }
      if (pathname === "/api/auth/qr/create" && method === "POST") {
        this._preFlightCheck(cfg, `qr_create:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["device_id", "device_name", "os_version", "device_secret"]);
        const deviceId = requireValidDeviceId(parsed.device_id);
        const rawQrDevName = requireOptionalString(parsed.device_name);
        const rawQrOsVer = requireOptionalString(parsed.os_version);
        const qrCreateScope = resolveRequestTokenScope(request, rawQrOsVer);
        const webQrChallenge = request.headers.get("X-Osmium-QR-Challenge");
        if (webQrChallenge !== null && (qrCreateScope !== "web" || !/^[A-Za-z0-9_-]{43}$/.test(webQrChallenge))) {
          return errJson(400, ERR.INVALID_INPUT);
        }
        const defaultQrDevName = qrCreateScope === "web" ? "Osmium Web" : "Osmium PC";
        const deviceName = rawQrDevName.trim().replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 64) || defaultQrDevName;
        const osVersion = qrCreateScope === "web" ? "Web" : rawQrOsVer.trim().replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 64) || "Windows";
        const qrRawDevSecret = qrCreateScope === "web" ? "" : requireOptionalDeviceSecret(parsed.device_secret);
        const qrDevSecretHmac = qrRawDevSecret ? await hmacHex(keys.authPepperKey, qrRawDevSecret) : "";
        const login = { legacyClient, deviceId, deviceName, osVersion, clientIp, pcGeo: extractClientGeo(request),
          webQrChallenge, deviceSecretHmac: qrDevSecretHmac };
        if (this._checkQrRefreshNeedsCaptcha(clientIp, deviceId, cfg, now)) {
          return await this._challengeOrExecute(url.origin, cfg, keys, "qr_create", { origin: url.origin, ...login }, clientIp, now);
        }
        const qrData = await this._createQrLoginSessionData(url.origin, cfg, keys, login, now);
        return okJson(ERR.OK, qrData);
      }
      if (pathname === "/api/auth/qr/status" && method === "GET") {
        this._preFlightCheck(cfg, `qr_poll:${clientIp}`, 240, 15 * 6e4, now);
        const qrId = validateOpaqueId(url.searchParams.get("qid") || "");
        const secret = (request.headers.get("X-QR-Poll-Secret") || "").trim();
        if (!secret) return errJson(403, ERR.FORBIDDEN);
        const rows = this.ctx.storage.sql.exec("SELECT * FROM qr_login_sessions WHERE qr_id = ?", qrId).toArray();
        if (!rows.length) return errJson(404, ERR.QR_NOT_FOUND);
        const qr = rows[0];
        const secretHash = await pollCredentialHash(keys.authPepperKey, secret);
        if (!timingSafeEqualStr(String(qr.pc_secret_hash), secretHash)) {
          return errJson(403, ERR.FORBIDDEN);
        }
        const status = String(qr.status);
        if (status === "consumed") {
          return errJson(410, ERR.QR_EXPIRED);
        }
        if (Number(qr.expires_at) <= now && status !== "confirmed") {
          this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE qr_id = ?", qrId);
          return okJson(ERR.OK, {
            state: "expired",
            expires_in: 0
          });
        }
        if (status === "cancelled") {
          this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE qr_id = ?", qrId);
          return okJson(ERR.OK, {
            state: "cancelled",
            expires_in: 0
          });
        }
        if (status === "confirmed") {
          const freshRows = this.ctx.storage.sql.exec(
            "SELECT pc_token_payload_enc FROM qr_login_sessions WHERE qr_id = ? AND status = 'confirmed'",
            qrId
          ).toArray();
          const payloadEnc = freshRows.length ? freshRows[0].pc_token_payload_enc : null;
          const consumeCur = this.ctx.storage.sql.exec(
            "UPDATE qr_login_sessions SET status = 'consumed', pc_token_payload_enc = NULL, mobile_avatar_enc = NULL, updated_at = ? WHERE qr_id = ? AND status = 'confirmed'",
            now,
            qrId
          );
          if (Number(consumeCur.rowsWritten || 0) === 0 || !payloadEnc) return errJson(410, ERR.QR_EXPIRED);
          const plain = await decryptField(keys.dataAesKey, String(payloadEnc), qrId);
          const sessionData = JSON.parse(plain);
          return okJson(ERR.OK, {
            state: "confirmed",
            channel: String(qr.channel || "in_app"),
            session: sessionData
          });
        }
        const remSec = Math.max(0, Math.floor((Number(qr.expires_at) - now) / 1e3));
        if (status === "awaiting_confirm") {
          let avatarData = null;
          if (qr.mobile_avatar_enc) {
            try {
              avatarData = await decryptField(keys.dataAesKey, String(qr.mobile_avatar_enc), qrId);
            } catch {
            }
          }
          return okJson(ERR.OK, {
            state: "awaiting_confirm",
            channel: String(qr.channel || "in_app"),
            username: String(qr.mobile_username || ""),
            avatar_data: avatarData,
            expires_in: remSec
          });
        }
        if (status === "registered" || status === "captcha_pending") {
          return okJson(ERR.OK, {
            state: "scanned",
            channel: String(qr.channel || "in_app"),
            expires_in: remSec
          });
        }
        return okJson(ERR.OK, {
          state: "pending",
          expires_in: remSec
        });
      }
      if (pathname === "/api/auth/qr/cancel" && method === "POST") {
        this._preFlightCheck(cfg, `qr_cancel:${clientIp}`, 60, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 4096);
        validateAuthBody(parsed, ["qid"]);
        const qrId = validateOpaqueId(parsed.qid || "");
        const secret = (request.headers.get("X-QR-Poll-Secret") || "").trim();
        if (!secret) return errJson(403, ERR.FORBIDDEN);
        const rows = this.ctx.storage.sql.exec("SELECT pc_secret_hash, status FROM qr_login_sessions WHERE qr_id = ?", qrId).toArray();
        if (!rows.length) {
          return okJson(ERR.OK, {
            state: "cancelled"
          });
        }
        const secretHash = await pollCredentialHash(keys.authPepperKey, secret);
        if (!timingSafeEqualStr(String(rows[0].pc_secret_hash), secretHash)) {
          return errJson(403, ERR.FORBIDDEN);
        }
        this.ctx.storage.sql.exec(
          "UPDATE qr_login_sessions SET status = 'cancelled', scan_token_hash = NULL, confirm_token_hash = NULL, pc_token_payload_enc = NULL, updated_at = ? WHERE qr_id = ? AND status NOT IN ('confirmed', 'consumed')",
          now,
          qrId
        );
        return okJson(ERR.OK, {
          state: "cancelled"
        });
      }
      if (pathname === "/api/auth/qr/mobile/register" && method === "POST") {
        const auth = this._authorizeSecurityOp(request, cfg, {
          rateKey: `qr_m_reg:${clientIp}`,
          rateMax: 60,
          rateWindowMs: 15 * 6e4,
          requireUnlocked: true,
          countDailyOp: true
        });
        const qrAction = (request.headers.get("X-QR-Action") || "").trim().toLowerCase();
        if (qrAction !== "register") {
          return errJson(400, ERR.INVALID_INPUT);
        }
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["qr_url", "channel", "ext_ts", "ext_nonce", "ext_sig"]);
        const verified = await parseAndVerifyQrUrl(keys.qrSignKey, parsed.qr_url, url.origin, this.env, now);
        if (!verified.ok) return errJson(verified.status, verified.code);
        const rawChannelStr = requireOptionalString(parsed.channel);
        const rawChannel = rawChannelStr.trim() ? rawChannelStr.trim().toLowerCase() : "in_app";
        if (rawChannel !== "in_app" && rawChannel !== "external") {
          return errJson(400, ERR.INVALID_INPUT);
        }
        const rows = this.ctx.storage.sql.exec("SELECT * FROM qr_login_sessions WHERE qr_id = ?", verified.qrId).toArray();
        if (!rows.length) return errJson(404, ERR.QR_NOT_FOUND);
        const qr = rows[0];
        if (Number(qr.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE qr_id = ?", verified.qrId);
          return errJson(410, ERR.QR_EXPIRED);
        }
        if (!timingSafeEqualStr(String(qr.nonce), verified.nonce) || Number(qr.ts_sec) !== verified.tsSec || Number(qr.exp_sec) !== verified.expSec) {
          return errJson(403, ERR.QR_INVALID_SIGNATURE);
        }
        const curStatus = String(qr.status);
        if (curStatus === "cancelled") return errJson(410, ERR.QR_CANCELLED);
        const sameMobileOwner = String(qr.mobile_user_id || "") === auth.userId && String(qr.mobile_device_id || "") === auth.deviceId;
        if (curStatus !== "pending" && !(sameMobileOwner && (curStatus === "registered" || curStatus === "captcha_pending"))) {
          return errJson(409, ERR.QR_STATE_INVALID);
        }
        if (rawChannel === "external") {
          const extTsRaw = typeof parsed.ext_ts === "string" ? parsed.ext_ts.trim() : (typeof parsed.ext_ts === "number" && Number.isInteger(parsed.ext_ts) ? String(parsed.ext_ts) : "");
          const extNonce = typeof parsed.ext_nonce === "string" ? parsed.ext_nonce.trim() : "";
          const extSig = typeof parsed.ext_sig === "string" ? parsed.ext_sig.trim() : "";
          if (!/^\d{10,13}$/.test(extTsRaw) || !OPAQUE_ID_RE.test(extNonce) || !extSig || extSig.length > 128) {
            return errJson(403, ERR.QR_INVALID_SIGNATURE);
          }
          const extTsSec = Number.parseInt(extTsRaw, 10);
          const expectedExtSig = await buildQrExternalSignature(keys.qrSignKey, {
            qrId: verified.qrId,
            extTsSec,
            expSec: verified.expSec,
            extNonce
          });
          const extNonceHash = await hmacHex(keys.authPepperKey, extNonce);
          if (!timingSafeEqualStr(extSig, expectedExtSig) || !qr.ext_nonce_hash || !timingSafeEqualStr(String(qr.ext_nonce_hash), extNonceHash)) {
            return errJson(403, ERR.QR_INVALID_SIGNATURE);
          }
        }
        const scanToken = toBase64Url(randomBytes(24));
        const scanNonce = toBase64Url(randomBytes(12));
        const scanTokenHash = await hmacHex(keys.authPepperKey, scanToken);
        this._requireCurrentAuthorization(request, auth);
        const registered = this.ctx.storage.sql.exec(
          `UPDATE qr_login_sessions
                 SET status = 'registered',
                     channel = ?,
                     mobile_user_id = ?,
                     mobile_device_id = ?,
                     scan_token_hash = ?,
                     scan_nonce = ?,
                     confirm_token_hash = NULL,
                     confirm_unlock_at = 0,
                     updated_at = ?
                 WHERE qr_id = ? AND status = ? AND updated_at = ? AND expires_at > ?`,
          rawChannel,
          auth.userId,
          auth.deviceId,
          scanTokenHash,
          scanNonce,
          now,
          verified.qrId, curStatus, qr.updated_at, Date.now()
        );
        if (!registered.rowsWritten) return errJson(409, ERR.QR_STATE_INVALID);
        return okJson(ERR.OK, {
          qr_id: verified.qrId,
          channel: rawChannel,
          scan_token: scanToken,
          scan_nonce: scanNonce,
          verify_url: verified.canonicalUrl,
          required_headers: {
            "X-Osmium-QR-Mode": "app-verify",
            "X-QR-Scan-Token": scanToken,
            "X-QR-Scan-Nonce": scanNonce,
            "X-QR-Channel": rawChannel
          },
          expires_in: Math.max(1, Math.floor((Number(qr.expires_at) - now) / 1e3))
        });
      }
      if (pathname === "/api/auth/qr/mobile/confirm" && method === "POST") {
        const auth = this._authorizeSecurityOp(request, cfg, {
          rateKey: `qr_m_confirm:${clientIp}`,
          rateMax: 60,
          rateWindowMs: 15 * 6e4,
          requireUnlocked: true,
          countDailyOp: true
        });
        const {
          parsed
        } = await readJsonBody(request, 4096);
        validateAuthBody(parsed, ["qid", "action"]);
        const qrId = validateOpaqueId(parsed.qid || "");
        const rawConfirmAction = requireOptionalString(parsed.action);
        const action = rawConfirmAction.trim() ? rawConfirmAction.trim().toLowerCase() : "confirm";
        if (action === "confirm" && !validLoginFlow(qrId))
          return errJson(428, ERR.AGREEMENTS_REQUIRED);
        if (action !== "confirm" && action !== "cancel") {
          return errJson(400, ERR.INVALID_INPUT);
        }
        const confirmToken = (request.headers.get("X-QR-Confirm-Token") || "").trim();
        if (!confirmToken) return errJson(403, ERR.FORBIDDEN);
        const rows = this.ctx.storage.sql.exec("SELECT * FROM qr_login_sessions WHERE qr_id = ?", qrId).toArray();
        if (!rows.length) return errJson(404, ERR.QR_NOT_FOUND);
        const qr = rows[0];
        if (Number(qr.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE qr_id = ?", qrId);
          return errJson(410, ERR.QR_EXPIRED);
        }
        if (String(qr.status) === "cancelled") return errJson(410, ERR.QR_CANCELLED);
        if (String(qr.status) !== "awaiting_confirm") return errJson(409, ERR.QR_STATE_INVALID);
        if (String(qr.mobile_user_id || "") !== auth.userId || String(qr.mobile_device_id || "") !== auth.deviceId) {
          return errJson(403, ERR.FORBIDDEN);
        }
        const actualConfirmHash = await hmacHex(keys.authPepperKey, confirmToken);
        if (!qr.confirm_token_hash || !timingSafeEqualStr(String(qr.confirm_token_hash), actualConfirmHash)) {
          return errJson(403, ERR.FORBIDDEN);
        }
        this._requireCurrentAuthorization(request, auth);
        if (action === "cancel") {
          const cancelled = this.ctx.storage.sql.exec(
            "UPDATE qr_login_sessions SET status = 'cancelled', confirm_token_hash = NULL, updated_at = ? WHERE qr_id = ? AND status = 'awaiting_confirm' AND confirm_token_hash = ?",
            now, qrId, actualConfirmHash
          );
          if (!cancelled.rowsWritten) return errJson(409, ERR.QR_STATE_INVALID);
          return okJson(ERR.OK, {
            state: "cancelled"
          });
        }
        const unlockAt = Number(qr.confirm_unlock_at || 0);
        if (unlockAt > 0 && now + 200 < unlockAt) {
          const retryAfter = Math.max(1, Math.ceil((unlockAt - now) / 1e3));
          return errJson(425, ERR.QR_CONFIRM_COOLDOWN, {
            "Retry-After": String(retryAfter)
          });
        }
        const claimCur = this.ctx.storage.sql.exec(
          "UPDATE qr_login_sessions SET status = 'confirming', confirm_token_hash = NULL, updated_at = ? WHERE qr_id = ? AND status = 'awaiting_confirm' AND confirm_token_hash = ?",
          now,
          qrId,
          actualConfirmHash
        );
        if (Number(claimCur.rowsWritten || 0) === 0) {
          return errJson(409, ERR.QR_STATE_INVALID);
        }
        const tracker = new D1UsageTracker();
        try {
          const userRow = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE id = ?"
              ).bind(auth.userId).first()
            )
          );
          if (!userRow) {
            this.ctx.storage.sql.exec("UPDATE qr_login_sessions SET status = 'cancelled', updated_at = ? WHERE qr_id = ?", now, qrId);
            return errJson(403, ERR.FORBIDDEN);
          }
          if (userRow.locked) {
            this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
            this.ctx.storage.sql.exec("UPDATE qr_login_sessions SET status = 'cancelled', updated_at = ? WHERE qr_id = ?", now, qrId);
            return errJson(423, ERR.ACCOUNT_LOCKED);
          }
          const channel = String(qr.channel || "in_app");
          const qrTokenScope = isWebOsVersion(qr.pc_os_version) ? "web" : "client";
          const sessRes = await this._issueSessionForDevice(tracker, cfg, keys, userRow, {
            agreementsAccepted: qrId.startsWith(currentFlowPrefix),
            deviceId: String(qr.pc_device_id || ""),
            deviceName: String(qr.pc_device_name || "Osmium PC"),
            osVersion: String(qr.pc_os_version || "Windows"),
            ip: String(qr.pc_ip || "unknown"),
            eventType: channel === "external" ? "qr_login_external" : "qr_login",
            tokenScope: qrTokenScope,
            deviceSecretHmac: String(qr.pc_device_secret_hmac || ""),
            authorize: () => {
              this._requireCurrentAuthorization(request, auth);
              const current = this.ctx.storage.sql.exec(
                "SELECT qr_id FROM qr_login_sessions WHERE qr_id = ? AND status = 'confirming' AND expires_at > ?",
                qrId, Date.now()
              ).toArray();
              if (!current.length) throw new AppError(410, ERR.QR_EXPIRED);
            }
          });
          if (!sessRes.ok) {
            this.ctx.storage.sql.exec("UPDATE qr_login_sessions SET status = 'cancelled', updated_at = ? WHERE qr_id = ?", now, qrId);
            return errJson(sessRes.status, sessRes.code);
          }
          const payloadEnc = await encryptField(keys.dataAesKey, JSON.stringify(sessRes.data), qrId);
          const doneCur = this.ctx.storage.sql.exec(
            `UPDATE qr_login_sessions
                     SET status = 'confirmed',
                         confirm_token_hash = NULL,
                         pc_token_payload_enc = ?,
                         updated_at = ?
                     WHERE qr_id = ? AND status = 'confirming'`,
            payloadEnc,
            now,
            qrId
          );
          if (Number(doneCur.rowsWritten || 0) === 0) {
            return errJson(409, ERR.QR_STATE_INVALID);
          }
          return okJson(ERR.OK, {
            state: "confirmed",
            channel
          });
        } catch (err) {
          this.ctx.storage.sql.exec("UPDATE qr_login_sessions SET status = 'cancelled', updated_at = ? WHERE qr_id = ? AND status = 'confirming'", now, qrId);
          throw err;
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/oauth/providers" && method === "GET") {
        this._preFlightCheck(cfg, `oauth_prov:${clientIp}`, 120, 15 * 6e4, now);
        const platform = resolveOAuthPlatform(url.searchParams.get("platform"), "login");
        const available = configuredOAuthProviders(cfg, loginOrigin(this.env, url.origin), platform, url.searchParams.get("apple_native") === "1");
        return okJson(ERR.OK, {
          ...available,
          providers: Object.keys(available).filter(provider => available[provider])
        });
      }
      if (pathname === "/api/auth/oauth/start" && method === "POST") {
        this._preFlightCheck(cfg, `oauth_start:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["provider", "platform", "apple_native", "device_id", "device_name", "os_version", "device_secret"]);
        const provider = typeof parsed.provider === "string" ? parsed.provider.trim().toLowerCase() : "";
        if (!oauthLabels.has(provider)) {
          return errJson(400, ERR.OAUTH_PROVIDER_INVALID);
        }
        const rawPlatform = resolveOAuthPlatform(parsed.platform, "login");
        const rawOAuthDevName = requireOptionalString(parsed.device_name);
        const rawOAuthOsVer = requireOptionalString(parsed.os_version);
        const reqOAuthScope = resolveRequestTokenScope(request, rawOAuthOsVer, rawPlatform);
        const platform = reqOAuthScope === "web" ? "web" : rawPlatform;
        const nativeApple = appleNativeSession(provider, platform, parsed.apple_native);
        const provCfg = getOAuthProviderRuntimeConfig(cfg, provider, loginOrigin(this.env, url.origin), platform, nativeApple);
        if (!provCfg.configured) {
          return errJson(503, ERR.OAUTH_NOT_CONFIGURED);
        }
        const deviceId = requireValidDeviceId(parsed.device_id);
        const defaultDevName = platform === "web" ? "Osmium Web" : "Osmium PC";
        const defaultOsVer = oauthOsNames[platform];
        const deviceName = rawOAuthDevName.trim().replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 64) || defaultDevName;
        const osVersion = platform === "web" ? "Web" : rawOAuthOsVer.trim().replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 64) || defaultOsVer;
        const oauthRawDevSecret = platform === "web" ? "" : requireOptionalDeviceSecret(parsed.device_secret);
        const oauthDevSecretHmac = oauthRawDevSecret ? await hmacHex(keys.authPepperKey, oauthRawDevSecret) : "";
        const state = (legacyClient ? legacyFlowPrefix : currentFlowPrefix) + toBase64Url(randomBytes(24));
        const pollSecret = toBase64Url(randomBytes(24));
        const pollSecretHash = await hmacHex(keys.authPepperKey, pollSecret);
        const launchToken = toBase64Url(randomBytes(24));
        const launchTokenHash = nativeApple ? "apple-native" : await hmacHex(keys.authPepperKey, launchToken);
        const browserNonce = toBase64Url(randomBytes(24));
        const browserNonceHash = nativeApple ? "" : await hmacHex(keys.authPepperKey, browserNonce);
        const pkceVerifier = toBase64Url(randomBytes(32));
        const ttlMs = cfg.ttl.oauthLoginMs;
        const expiresAt = now + ttlMs;
        this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec(
          `INSERT INTO oauth_login_sessions (
                    state, provider, platform, intent, bind_user_id, poll_secret_hash,
                    device_id, device_name, os_version, ip, device_secret_hmac,
                    launch_token_hash, browser_nonce_hash, pkce_verifier, web_finish_code_hash, launched,
                    status, result_enc, error_code, created_at, expires_at
                 ) VALUES (?, ?, ?, 'login', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 'pending', NULL, 0, ?, ?)`,
          state,
          provider,
          platform,
          pollSecretHash,
          deviceId,
          deviceName,
          osVersion,
          clientIp,
          oauthDevSecretHmac,
          launchTokenHash,
          browserNonceHash,
          pkceVerifier,
          now,
          expiresAt
        );
        const authorizeUrl = `${url.origin}/api/auth/oauth/launch?state=${encodeURIComponent(state)}&lt=${encodeURIComponent(launchToken)}`;
        return new Response(JSON.stringify({
          ok: true,
          code: ERR.OK,
          data: {
            provider,
            state,
            poll_secret: pollSecret,
            authorize_url: nativeApple ? "" : authorizeUrl,
            ...(nativeApple && { apple_nonce: await computePkceChallenge("apple:" + pkceVerifier) }),
            ...await googleGrant(provider, platform, provCfg, pkceVerifier),
            poll_url: `${url.origin}/api/auth/oauth/status?state=${encodeURIComponent(state)}`,
            expires_in: Math.floor(ttlMs / 1e3),
            poll_interval_ms: 1200
          }
        }), {
          status: 200,
          headers: {
            ...API_SECURITY_HEADERS,
            "Set-Cookie": formatOAuthBindCookie(state, browserNonce, Math.floor(ttlMs / 1e3))
          }
        });
      }
      if (pathname === "/api/auth/oauth/launch" && method === "GET") {
        this._preFlightCheck(cfg, `oauth_launch:${clientIp}`, 60, 15 * 6e4, now);
        const state = (url.searchParams.get("state") || "").trim();
        const lt = (url.searchParams.get("lt") || "").trim();
        if (!OPAQUE_ID_RE.test(state) || !OPAQUE_ID_RE.test(lt)) {
          return renderOAuthResultPage({
            language,
            ok: false,
            message: t(language, "linkExpired"),
            clearBindCookie: true
          });
        }
        const rows = this.ctx.storage.sql.exec("SELECT * FROM oauth_login_sessions WHERE state = ?", state).toArray();
        if (!rows.length) {
          return renderOAuthResultPage({
            language,
            ok: false,
            message: t(language, "linkTimeout"),
            clearBindCookie: true
          });
        }
        const sessRow = rows[0];
        const provider = String(sessRow.provider || "");
        const intent = String(sessRow.intent || "login");
        const platform = resolveOAuthPlatform(sessRow.platform, intent);
        if (Number(sessRow.expires_at) <= now || String(sessRow.status) !== "pending" || Number(sessRow.launched || 0) !== 0) {
          return renderOAuthResultPage({
            language,
            ok: false,
            provider,
            platform,
            state,
            intent,
            message: t(language, "linkExpired"),
            clearBindCookie: true
          });
        }
        const actualLtHash = await hmacHex(keys.authPepperKey, lt);
        if (!sessRow.launch_token_hash || !timingSafeEqualStr(String(sessRow.launch_token_hash), actualLtHash)) {
          return renderOAuthResultPage({
            language,
            ok: false,
            provider,
            platform,
            state,
            intent,
            message: t(language, "linkInvalid"),
            clearBindCookie: true
          });
        }
        const callbackOrigin = loginOrigin(this.env, url.origin);
        if (callbackOrigin !== url.origin) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${callbackOrigin}/api/auth/oauth/launch?state=${encodeURIComponent(state)}&lt=${encodeURIComponent(lt)}`,
              "Cache-Control": "private, no-store",
              "Referrer-Policy": "no-referrer"
            }
          });
        }
        const provCfg = getOAuthProviderRuntimeConfig(cfg, provider, callbackOrigin, platform);
        if (!provCfg.configured) {
          return renderOAuthResultPage({
            language,
            ok: false,
            provider,
            platform,
            state,
            intent,
            message: t(language, "linkUnsupported"),
            clearBindCookie: true
          });
        }
        const freshBrowserNonce = toBase64Url(randomBytes(24));
        const freshBrowserNonceHash = await hmacHex(keys.authPepperKey, freshBrowserNonce);
        const updLaunch = this.ctx.storage.sql.exec(
          "UPDATE oauth_login_sessions SET launched = 1, launch_token_hash = '', browser_nonce_hash = ? WHERE state = ? AND status = 'pending' AND launched = 0",
          freshBrowserNonceHash,
          state
        );
        if (Number(updLaunch.rowsWritten || 0) === 0) {
          return renderOAuthResultPage({
            language,
            ok: false,
            provider,
            platform,
            state,
            intent,
            message: t(language, "linkUsed"),
            clearBindCookie: true
          });
        }
        const pkceVerifier = String(sessRow.pkce_verifier || "");
        const providerAuthUrl = await buildOAuthAuthorizeUrl(provider, provCfg, platform, state, pkceVerifier);
        const remainingSec = Math.max(60, Math.floor((Number(sessRow.expires_at) - now) / 1e3));
        return new Response(null, {
          status: 302,
          headers: {
            Location: providerAuthUrl,
            "Set-Cookie": formatOAuthBindCookie(state, freshBrowserNonce, remainingSec),
            "Cache-Control": "no-store, no-cache, must-revalidate, private",
            Pragma: "no-cache",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
          }
        });
      }
      const nativeApple = pathname === "/api/auth/oauth/apple/native" && method === "POST";
      const nativeGoogle = pathname === "/api/auth/oauth/google/native" && method === "POST";
      const nativeCallback = nativeApple || nativeGoogle;
      if (nativeCallback || (oauthCallbacks.has(pathname) && method === "GET")) {
        this._preFlightCheck(cfg, `oauth_cb:${clientIp}`, 60, 15 * 6e4, now);
        const cbProvider = nativeGoogle ? "google" : nativeApple ? "apple" : oauthCallbacks.get(pathname);
        let state, code, oauthErr = "", nativeToken = "", nativeProof = "";
        if (nativeCallback) {
          const secret = request.headers.get("X-OAuth-Secret") || "";
          if (!OPAQUE_ID_RE.test(secret)) return errJson(403, ERR.FORBIDDEN);
          const { parsed } = await readJsonBody(request, 24576);
          validateAuthBody(parsed, nativeApple ? ["state", "code", "id_token"] : ["state", "id_token"]);
          state = requireOptionalString(parsed.state).trim();
          code = requireOptionalString(parsed.code).trim();
          nativeToken = requireOptionalString(parsed.id_token);
          if ((nativeApple && !code) || !nativeToken || nativeToken.length > 16384) return errJson(400, ERR.INVALID_INPUT);
          nativeProof = await hmacHex(keys.authPepperKey, secret);
        } else {
          state = (url.searchParams.get("state") || "").trim();
          code = (url.searchParams.get("code") || "").trim();
          oauthErr = (url.searchParams.get("error") || "").trim();
        }
        const callbackResult = options => {
          if (!nativeCallback) return renderOAuthResultPage({ ...options, language });
          return options.ok ? okJson(ERR.OK, { submitted: true }) : errJson(400, ERR.OAUTH_FAILED);
        };
        if (!OPAQUE_ID_RE.test(state) || code.length > (cbProvider === "microsoft" ? 8192 : 2048)) {
          return callbackResult({
            ok: false,
            provider: cbProvider,
            message: t(language, "linkExpired")
          });
        }
        const rows = this.ctx.storage.sql.exec("SELECT * FROM oauth_login_sessions WHERE state = ?", state).toArray();
        if (!rows.length) {
          return callbackResult({
            ok: false,
            provider: cbProvider,
            state,
            message: t(language, "linkTimeout")
          });
        }
        const sessRow = rows[0];
        const intent = String(sessRow.intent || "login");
        const platform = resolveOAuthPlatform(sessRow.platform, intent);
        const bindUserId = String(sessRow.bind_user_id || "");
        if (intent === "login" && !validLoginFlow(state))
          return errJson(428, ERR.AGREEMENTS_REQUIRED);
        if (String(sessRow.provider) !== cbProvider || Number(sessRow.expires_at) <= now || String(sessRow.status) !== "pending") {
          return callbackResult({
            ok: false,
            provider: cbProvider,
            platform,
            state,
            intent,
            message: t(language, "linkExpired"),
            clearBindCookie: true
          });
        }
        const expectsNative = cbProvider === "apple" && sessRow.launch_token_hash === "apple-native";
        if (expectsNative !== nativeApple || (nativeApple && !["ios", "macos"].includes(platform)) ||
            (nativeGoogle && !supportsGoogleNative(cbProvider, platform, cfg.oauth.google))) {
          return errJson(403, ERR.FORBIDDEN);
        }
        const cbCookies = parseCookieHeader(request);
        const bindRaw = String(cbCookies[OAUTH_BIND_COOKIE_NAME] || "");
        const bindDot = bindRaw.indexOf(".");
        const bindState = bindDot > 0 ? bindRaw.slice(0, bindDot) : "";
        const bindNonce = bindDot > 0 ? bindRaw.slice(bindDot + 1) : "";
        const bindNonceHash = bindNonce ? await hmacHex(keys.authPepperKey, bindNonce) : "";
        const bindValid = nativeCallback
          ? Number(sessRow.launched) === 0 && timingSafeEqualStr(String(sessRow.poll_secret_hash), nativeProof)
          : Number(sessRow.launched || 0) === 1 &&
          bindState === state &&
          Boolean(sessRow.browser_nonce_hash) &&
          Boolean(bindNonceHash) &&
          timingSafeEqualStr(String(sessRow.browser_nonce_hash), bindNonceHash);
        if (!bindValid) {
          return callbackResult({
            ok: false,
            provider: cbProvider,
            platform,
            state,
            intent,
            message: t(language, "sessionInvalid"),
            clearBindCookie: true
          });
        }
        const claimOAuth = this.ctx.storage.sql.exec(
          "UPDATE oauth_login_sessions SET status = 'processing' WHERE state = ? AND status = 'pending' AND launched = ? AND expires_at > ?",
          state, nativeCallback ? 0 : 1, Date.now()
        );
        if (Number(claimOAuth.rowsWritten || 0) === 0) {
          return callbackResult({
            ok: false,
            provider: cbProvider,
            platform,
            state,
            intent,
            message: t(language, "linkExpired"),
            clearBindCookie: true
          });
        }
        if (oauthErr || (!nativeGoogle && !code)) {
          this.ctx.storage.sql.exec("UPDATE oauth_login_sessions SET status = 'failed', error_code = ? WHERE state = ?", ERR.OAUTH_FAILED, state);
          return callbackResult({
            ok: false,
            provider: cbProvider,
            platform,
            state,
            intent,
            message: t(language, "authCanceled"),
            clearBindCookie: true
          });
        }
        const provCfg = getOAuthProviderRuntimeConfig(cfg, cbProvider, loginOrigin(this.env, url.origin), platform, nativeApple);
        if (!provCfg.configured) {
          this.ctx.storage.sql.exec("UPDATE oauth_login_sessions SET status = 'failed', error_code = ? WHERE state = ?", ERR.OAUTH_NOT_CONFIGURED, state);
          return callbackResult({
            ok: false,
            provider: cbProvider,
            platform,
            state,
            intent,
            message: t(language, "linkUnsupported"),
            clearBindCookie: true
          });
        }
        const tracker = new D1UsageTracker();
        try {
          const authorizeOAuth = () => {
            const current = this.ctx.storage.sql.exec(
              "SELECT state FROM oauth_login_sessions WHERE state = ? AND status = 'processing' AND expires_at > ?",
              state, Date.now()
            ).toArray();
            if (!current.length) throw new AppError(410, ERR.OAUTH_EXPIRED);
            if (intent === "bind" && (!sessRow.device_id ||
                !this._hasActiveLtokenSession(bindUserId, sessRow.device_id, Date.now(), "client"))) {
              throw new AppError(403, ERR.FORBIDDEN);
            }
          };
          const oauthProfile = await exchangeOAuthCodeForProfile(cbProvider, code, provCfg, String(sessRow.pkce_verifier || ""), nativeToken);
          authorizeOAuth();
          const providerUid = String(oauthProfile.providerUid || "").trim();
          if (!providerUid || providerUid.length > 512) throw new AppError(502, ERR.OAUTH_FAILED);
          if (intent === "bind") {
            if (!bindUserId) throw new AppError(403, ERR.FORBIDDEN);
            let bindFailCode = 0;
            await this._execD1(tracker, async () => {
              const targetUser = tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, locked, has_email, has_password FROM users WHERE id = ?"
                ).bind(bindUserId).first()
              );
              if (!targetUser) {
                bindFailCode = ERR.FORBIDDEN;
                return;
              }
              if (targetUser.locked) {
                bindFailCode = ERR.ACCOUNT_LOCKED;
                return;
              }
              const uHasEmail = targetUser.has_email === void 0 || targetUser.has_email === null ? true : Boolean(targetUser.has_email);
              const uHasPassword = targetUser.has_password === void 0 || targetUser.has_password === null ? true : Boolean(targetUser.has_password);
              if (!uHasEmail || !uHasPassword) {
                bindFailCode = ERR.ACCOUNT_PROFILE_INCOMPLETE;
                return;
              }
              const existingOwner = tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT user_id FROM user_oauth_identities WHERE provider = ? AND provider_uid = ?"
                ).bind(cbProvider, providerUid).first()
              );
              if (existingOwner?.user_id && String(existingOwner.user_id) !== bindUserId) {
                bindFailCode = ERR.OAUTH_ALREADY_BOUND;
                return;
              }
              const existingForUser = tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT provider_uid FROM user_oauth_identities WHERE user_id = ? AND provider = ?"
                ).bind(bindUserId, cbProvider).first()
              );
              if (existingForUser?.provider_uid && String(existingForUser.provider_uid) !== providerUid) {
                bindFailCode = ERR.OAUTH_PROVIDER_ALREADY_BOUND;
                return;
              }
              authorizeOAuth();
              const linked = tracker.recordResult(
                await this.env.DB.prepare(
                  `INSERT INTO user_oauth_identities (provider, provider_uid, user_id, created_at, updated_at)
                                 VALUES (?, ?, ?, ?, ?)
                                 ON CONFLICT(provider, provider_uid) DO UPDATE SET updated_at = excluded.updated_at
                                 WHERE user_oauth_identities.user_id = excluded.user_id`
                ).bind(cbProvider, providerUid, bindUserId, now, now).run()
              );
              if (!linked.meta?.changes) bindFailCode = ERR.OAUTH_ALREADY_BOUND;
            });
            if (bindFailCode) {
              this.ctx.storage.sql.exec(
                "UPDATE oauth_login_sessions SET status = 'failed', error_code = ? WHERE state = ?",
                bindFailCode,
                state
              );
              const bindErrMsg = t(language, bindFailCode === ERR.OAUTH_ALREADY_BOUND ? "otherAccount" :
                bindFailCode === ERR.OAUTH_PROVIDER_ALREADY_BOUND ? "alreadyBound" : "bindFailed");
              return callbackResult({
                ok: false,
                provider: cbProvider,
                platform,
                state,
                intent: "bind",
                clearBindCookie: true,
                message: bindErrMsg
              });
            }
            await saveAppleGrant(this, keys, bindUserId, oauthProfile);
            const encBindPayload = await encryptField(
              keys.dataAesKey,
              JSON.stringify({ bound: true, provider: cbProvider }),
              state
            );
            this.ctx.storage.sql.exec(
              "UPDATE oauth_login_sessions SET status = 'completed', result_enc = ?, error_code = 0 WHERE state = ?",
              encBindPayload,
              state
            );
            return callbackResult({
              ok: true,
              provider: cbProvider,
              platform,
              state,
              intent: "bind",
              clearBindCookie: true
            });
          }
          let userRow = null;
          let registration = false;
          await this._execD1(tracker, async () => {
            const linkRow = tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT user_id FROM user_oauth_identities WHERE provider = ? AND provider_uid = ?"
              ).bind(cbProvider, providerUid).first()
            );
            if (linkRow?.user_id) {
              userRow = tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE id = ?"
                ).bind(String(linkRow.user_id)).first()
              );
            }
            if (!userRow && cbProvider === "google" && oauthProfile.hasEmail && oauthProfile.email) {
              const gEmailHmac = await hmacHex(keys.emailHmacKey, oauthProfile.email);
              const matched = tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE email_hmac = ?"
                ).bind(gEmailHmac).first()
              );
              if (matched) {
                if (!oauthProfile.authoritativeEmail) throw new AppError(409, ERR.EMAIL_ALREADY_REGISTERED);
                if (Boolean(matched.totp_enabled) || Boolean(matched.locked)) {
                  throw new AppError(403, matched.locked ? ERR.ACCOUNT_LOCKED : ERR.TWO_FA_REQUIRED);
                }
                authorizeOAuth();
                const linked = tracker.recordResult(
                  await this.env.DB.prepare(
                    `INSERT INTO user_oauth_identities (provider, provider_uid, user_id, created_at, updated_at)
                                     VALUES (?, ?, ?, ?, ?)
                                     ON CONFLICT(provider, provider_uid) DO UPDATE SET updated_at = excluded.updated_at
                                     WHERE user_oauth_identities.user_id = excluded.user_id`
                  ).bind(cbProvider, providerUid, matched.id, now, now).run()
                );
                if (!linked.meta?.changes) throw new AppError(409, ERR.OAUTH_ALREADY_BOUND);
                userRow = matched;
              }
            }
            if (!userRow) {
              if (!this.policy.registration) throw new AppError(403, ERR.FORBIDDEN);
              if (this.env.REGISTRATION_QUOTA?.exhausted) throw new AppError(429, ERR.REGISTRATION_DAILY_LIMIT);
              const newUserId = crypto.randomUUID();
              const hasEmailBool = cbProvider === "google" && oauthProfile.hasEmail && Boolean(oauthProfile.email);
              const emailHmacVal = hasEmailBool ? await hmacHex(keys.emailHmacKey, oauthProfile.email) : `noemail:${newUserId}`;
              if (hasEmailBool) {
                const recConflict = tracker.recordResult(
                  await this.env.DB.prepare("SELECT id FROM users WHERE recovery_email_hmac = ?").bind(emailHmacVal).first()
                );
                if (recConflict) {
                  throw new AppError(409, ERR.EMAIL_ALREADY_REGISTERED);
                }
              }
              const emailEncVal = hasEmailBool ? await encryptField(keys.dataAesKey, oauthProfile.email, newUserId) : "";
              let cleanUsername = sanitizeUsername(oauthProfile.username);
              if (!cleanUsername || openLayoutModeration().rejectedUsername(cleanUsername)) cleanUsername = generateDefaultUsername();
              const usernameEncVal = await encryptField(keys.dataAesKey, cleanUsername, newUserId);
              const hasEmailInt = hasEmailBool ? 1 : 0;
              const fetchedAvatar = await fetchOAuthAvatarDataUri(oauthProfile.avatarUrl);
              authorizeOAuth();
              tracker.recordBatch(
                await this.env.DB.batch([
                  this.env.DB.prepare(
                    `INSERT INTO users (id, email_hmac, email_enc, username_enc, avatar_enc, password_enc, token_version, locked, locked_at, has_email, has_password, last_accessed_at, created_at, updated_at)
                                     VALUES (?, ?, ?, ?, ?, '', 1, 0, 0, ?, 0, ?, ?, ?)`
                  ).bind(newUserId, emailHmacVal, emailEncVal, usernameEncVal, null, hasEmailInt, now, now, now),
                  this.env.DB.prepare(
                    `INSERT INTO user_oauth_identities (provider, provider_uid, user_id, created_at, updated_at)
                                     VALUES (?, ?, ?, ?, ?)`
                  ).bind(cbProvider, providerUid, newUserId, now, now)
                ])
              );
              registration = true;
              indexFeedbackName(newUserId, feedbackName(cleanUsername));
              if (fetchedAvatar) this.env.IMAGE_REVIEWS?.enqueue(newUserId, "avatar", fetchedAvatar, now);
              userRow = {
                id: newUserId,
                email_hmac: emailHmacVal,
                email_enc: emailEncVal,
                username_enc: usernameEncVal,
                avatar_enc: null,
                token_version: 1,
                locked: 0,
                locked_at: 0,
                has_email: hasEmailInt,
                has_password: 0,
                username_changed_at: 0,
                avatar_changed_at: 0,
                email_changed_at: 0,
                password_reset_at: 0
              };
            }
          });
          await saveAppleGrant(this, keys, userRow.id, oauthProfile);
          const oauthTokenScope = platform === "web" || isWebOsVersion(sessRow.os_version) ? "web" : "client";
          const loginIp = String((oauthTokenScope === "web" ? clientIp : sessRow.ip) || clientIp || "unknown").slice(0, 64);
          const oauthDevSecretHmac = String(sessRow.device_secret_hmac || "");
          if (Boolean(userRow.totp_enabled) && !userRow.totp_secret_enc) {
            this.ctx.storage.sql.exec(
              "UPDATE oauth_login_sessions SET status = 'failed', error_code = ? WHERE state = ?",
              ERR.TWO_FA_NOT_ENABLED,
              state
            );
            return callbackResult({
              ok: false,
              provider: cbProvider,
              platform,
              state,
              intent,
              clearBindCookie: true,
              message: t(language, "factorIncomplete")
            });
          }
          if (Boolean(userRow.totp_enabled) && userRow.totp_secret_enc) {
            const twoFaToken = toBase64Url(randomBytes(24));
            const twoFaExpiresAt = now + TWO_FA_LOGIN_TTL_MS;
            this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?", now);
            this.ctx.storage.sql.exec(
              `INSERT INTO two_fa_login_sessions (login_method, token, user_id, device_id, device_name, os_version, ip, failed_attempts, captcha_required, token_scope, device_secret_hmac, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
              `oauth_${cbProvider}`,
              twoFaToken,
              String(userRow.id),
              String(sessRow.device_id || "000000"),
              sanitizeDeviceText(sessRow.device_name, "Osmium PC", 64),
              sanitizeDeviceText(sessRow.os_version, oauthOsNames[platform], 64),
              loginIp,
              oauthTokenScope,
              oauthDevSecretHmac,
              now,
              twoFaExpiresAt
            );
            const encTwoFaPayload = await encryptField(
              keys.dataAesKey,
              JSON.stringify({
                two_fa_token: twoFaToken,
                expires_in: Math.floor(TWO_FA_LOGIN_TTL_MS / 1e3)
              }),
              state
            );
            const webFinishCode = platform === "web" ? toBase64Url(randomBytes(24)) : "";
            const webFinishCodeHash = webFinishCode ? await hmacHex(keys.authPepperKey, webFinishCode) : "";
            this.ctx.storage.sql.exec(
              "UPDATE oauth_login_sessions SET status = 'two_fa_required', result_enc = ?, web_finish_code_hash = ?, error_code = 0 WHERE state = ?",
              encTwoFaPayload,
              webFinishCodeHash,
              state
            );
            if (platform === "web" && webFinishCode) {
              return new Response(null, {
                status: 302,
                headers: {
                  Location: `https://web.osmium.org.cn/web-api/auth/oauth/callback?state=${encodeURIComponent(state)}&fc=${encodeURIComponent(webFinishCode)}`,
                  "Set-Cookie": clearOAuthBindCookie(),
                  "Cache-Control": "no-store, no-cache, must-revalidate, private",
                  "Referrer-Policy": "no-referrer",
                  "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
                }
              });
            }
            return callbackResult({
              ok: true,
              provider: cbProvider,
              platform,
              state,
              intent,
              clearBindCookie: true,
              message: t(language, "authSecond")
            });
          }
          const sessRes = await this._issueSessionForDevice(tracker, cfg, keys, userRow, {
            agreementsAccepted: state.startsWith(currentFlowPrefix),
            deviceId: String(sessRow.device_id || "000000"),
            deviceName: String(sessRow.device_name || "Osmium PC"),
            osVersion: String(sessRow.os_version || oauthOsNames[platform]),
            ip: loginIp,
            eventType: `oauth_${cbProvider}`,
            registration,
            tokenScope: oauthTokenScope,
            deviceSecretHmac: oauthDevSecretHmac,
            authorize: authorizeOAuth
          });
          if (!sessRes.ok) {
            this.ctx.storage.sql.exec("UPDATE oauth_login_sessions SET status = 'failed', error_code = ? WHERE state = ?", sessRes.code, state);
            return callbackResult({
              ok: false,
              provider: cbProvider,
              platform,
              state,
              intent,
              clearBindCookie: true,
              message: t(language, "authFailure")
            });
          }
          const encPayload = await encryptField(keys.dataAesKey, JSON.stringify(sessRes.data), state);
          const webFinishCode = platform === "web" ? toBase64Url(randomBytes(24)) : "";
          const webFinishCodeHash = webFinishCode ? await hmacHex(keys.authPepperKey, webFinishCode) : "";
          this.ctx.storage.sql.exec(
            "UPDATE oauth_login_sessions SET status = 'completed', result_enc = ?, web_finish_code_hash = ?, error_code = 0 WHERE state = ?",
            encPayload,
            webFinishCodeHash,
            state
          );
          if (platform === "web" && webFinishCode) {
            return new Response(null, {
              status: 302,
              headers: {
                Location: `https://web.osmium.org.cn/web-api/auth/oauth/callback?state=${encodeURIComponent(state)}&fc=${encodeURIComponent(webFinishCode)}`,
                "Set-Cookie": clearOAuthBindCookie(),
                "Cache-Control": "no-store, no-cache, must-revalidate, private",
                "Referrer-Policy": "no-referrer",
                "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
              }
            });
          }
          return callbackResult({
            ok: true,
            provider: cbProvider,
            platform,
            state,
            intent,
            clearBindCookie: true
          });
        } catch (err) {
          if (nativeGoogle && err instanceof GoogleKeysUnavailable) {
            const retry = this.ctx.storage.sql.exec(
              "UPDATE oauth_login_sessions SET status = 'pending' WHERE state = ? AND status = 'processing' AND launched = 0 AND expires_at > ?",
              state, Date.now()
            );
            if (Number(retry.rowsWritten) === 1) return errJson(503, ERR.OAUTH_FAILED, {}, { use_browser: true });
          }
          const errCode = err instanceof AppError ? err.code : ERR.OAUTH_FAILED;
          this.ctx.storage.sql.exec("UPDATE oauth_login_sessions SET status = 'failed', error_code = ? WHERE state = ?", errCode, state);
          const failMsg = errCode === ERR.TWO_FA_REQUIRED
            ? t(language, "manualBind")
            : errCode === ERR.ACCOUNT_LOCKED
            ? t(language, "locked")
            : errCode === ERR.REGISTRATION_DAILY_LIMIT ? t(language, "regLimit") : "";
          return callbackResult({
            ok: false,
            provider: cbProvider,
            platform,
            state,
            intent,
            clearBindCookie: true,
            message: failMsg
          });
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/oauth/status" && method === "GET") {
        this._preFlightCheck(cfg, `oauth_poll:${clientIp}`, 240, 15 * 6e4, now);
        const state = validateOpaqueId(url.searchParams.get("state") || "");
        const secret = (request.headers.get("X-OAuth-Secret") || "").trim();
        if (!secret) return errJson(403, ERR.FORBIDDEN);
        const rows = this.ctx.storage.sql.exec("SELECT * FROM oauth_login_sessions WHERE state = ?", state).toArray();
        if (!rows.length) return errJson(410, ERR.OAUTH_EXPIRED);
        const row = rows[0];
        const secretHash = await hmacHex(keys.authPepperKey, secret);
        if (!timingSafeEqualStr(String(row.poll_secret_hash), secretHash)) {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (Number(row.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE state = ?", state);
          return errJson(410, ERR.OAUTH_EXPIRED);
        }
        const st = String(row.status || "");
        const intent = String(row.intent || "login");
        if (st === "pending" || st === "processing") {
          return okJson(ERR.OK, {
            state: "pending",
            intent,
            expires_in: Math.max(1, Math.floor((Number(row.expires_at) - now) / 1e3))
          });
        }
        if (st === "two_fa_required" && row.result_enc) {
          if (String(row.platform || "") === "web" && row.web_finish_code_hash) {
            const fc = (request.headers.get("X-OAuth-Finish-Code") || "").trim();
            if (!fc) {
              return okJson(ERR.OK, {
                state: "pending",
                intent,
                expires_in: Math.max(1, Math.floor((Number(row.expires_at) - now) / 1e3))
              });
            }
            const fcHash = await hmacHex(keys.authPepperKey, fc);
            if (!timingSafeEqualStr(String(row.web_finish_code_hash), fcHash)) {
              return errJson(403, ERR.CSRF_INVALID);
            }
          }
          const freshTwoFa = this.ctx.storage.sql.exec(
            "SELECT result_enc FROM oauth_login_sessions WHERE state = ? AND status = 'two_fa_required'",
            state
          ).toArray();
          const resultEnc = freshTwoFa.length ? freshTwoFa[0].result_enc : null;
          const delTwoFa = this.ctx.storage.sql.exec(
            "DELETE FROM oauth_login_sessions WHERE state = ? AND status = 'two_fa_required'",
            state
          );
          if (Number(delTwoFa.rowsWritten || 0) === 0 || !resultEnc) {
            return errJson(410, ERR.OAUTH_EXPIRED);
          }
          const plain = await decryptField(keys.dataAesKey, String(resultEnc), state);
          const parsedData = JSON.parse(plain);
          return okJson(ERR.OK, {
            state: "two_fa_required",
            intent: "login",
            two_fa_token: String(parsedData.two_fa_token || ""),
            expires_in: Number(parsedData.expires_in || Math.floor(TWO_FA_LOGIN_TTL_MS / 1e3))
          });
        }
        if (st === "completed" && row.result_enc) {
          if (String(row.platform || "") === "web" && row.web_finish_code_hash) {
            const fc = (request.headers.get("X-OAuth-Finish-Code") || "").trim();
            if (!fc) {
              return okJson(ERR.OK, {
                state: "pending",
                intent,
                expires_in: Math.max(1, Math.floor((Number(row.expires_at) - now) / 1e3))
              });
            }
            const fcHash = await hmacHex(keys.authPepperKey, fc);
            if (!timingSafeEqualStr(String(row.web_finish_code_hash), fcHash)) {
              return errJson(403, ERR.CSRF_INVALID);
            }
          }
          const freshOAuth = this.ctx.storage.sql.exec(
            "SELECT result_enc FROM oauth_login_sessions WHERE state = ? AND status = 'completed'",
            state
          ).toArray();
          const resultEnc = freshOAuth.length ? freshOAuth[0].result_enc : null;
          const delOAuth = this.ctx.storage.sql.exec(
            "DELETE FROM oauth_login_sessions WHERE state = ? AND status = 'completed'",
            state
          );
          if (Number(delOAuth.rowsWritten || 0) === 0 || !resultEnc) {
            return errJson(410, ERR.OAUTH_EXPIRED);
          }
          const plain = await decryptField(keys.dataAesKey, String(resultEnc), state);
          const parsedData = JSON.parse(plain);
          if (intent === "bind") {
            return okJson(ERR.OK, {
              state: "completed",
              intent: "bind",
              provider: String(row.provider || ""),
              bound: true
            });
          }
          return okJson(ERR.OK, {
            state: "completed",
            intent: "login",
            session: parsedData
          });
        }
        const errCode = Number(row.error_code || ERR.OAUTH_FAILED) || ERR.OAUTH_FAILED;
        this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE state = ?", state);
        const errStatus = errCode === ERR.REGISTRATION_DAILY_LIMIT ? 429
          : errCode === ERR.OAUTH_NOT_CONFIGURED ? 503 : errCode === ERR.OAUTH_ALREADY_BOUND || errCode === ERR.OAUTH_PROVIDER_ALREADY_BOUND ? 409 : 400;
        return errJson(errStatus, errCode, {}, undefined, language);
      }
      if (pathname === "/api/auth/oauth/cancel" && method === "POST") {
        this._preFlightCheck(cfg, `oauth_cancel:${clientIp}`, 60, 15 * 6e4, now);
        const secret = (request.headers.get("X-OAuth-Secret") || "").trim();
        if (!secret) return errJson(403, ERR.FORBIDDEN);
        const {
          parsed
        } = await readJsonBody(request, 4096);
        validateAuthBody(parsed, ["state"]);
        const state = validateOpaqueId(parsed.state || "");
        const rows = this.ctx.storage.sql.exec("SELECT poll_secret_hash FROM oauth_login_sessions WHERE state = ?", state).toArray();
        if (rows.length) {
          const secretHash = await hmacHex(keys.authPepperKey, secret);
          if (!timingSafeEqualStr(String(rows[0].poll_secret_hash), secretHash)) {
            return errJson(403, ERR.FORBIDDEN);
          }
          this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE state = ?", state);
        }
        return okJson(ERR.OK);
      }
      if (pathname === "/api/auth/login/ticket" && method === "POST") {
        this._preFlightCheck(cfg, "auth_ticket:" + clientIp, 30, 15 * 6e4, now);
        const { parsed } = await readJsonBody(request, 4096);
        validateAuthBody(parsed, ["ticket", "state", "platform", "target", "scope", "target_scope",
          "token_scope", "device_id", "device_name", "os_version", "device_secret"]);
        const clientScope = request.headers.get("X-Osmium-Client-Scope");
        if (clientScope !== null && clientScope !== "web" && clientScope !== "client" ||
            resolveRequestTokenScope(request) !== (parsed.target === "web" ? "web" : "client"))
          return errJson(403, ERR.FORBIDDEN);
        const tracker = new D1UsageTracker();
        try {
          return await this._redeemLoginTicket(tracker, cfg, keys, parsed, clientIp,
            acceptedAgreements(request.headers), legacyClient);
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/login" && method === "POST") {
        this._preFlightCheck(cfg, `auth:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 16384);
        validateAuthBody(parsed, ["email", "password", "device_id", "device_name", "os_version", "device_secret"]);
        const email = validateEmail(parsed.email);
        const password = validatePassword(parsed.password);
        const loginDeviceId = requireValidDeviceId(parsed.device_id);
        const rawLoginDevName = requireOptionalString(parsed.device_name);
        const rawLoginOsVer = requireOptionalString(parsed.os_version);
        const loginOsVersion = sanitizeDeviceText(rawLoginOsVer, "Windows", 64);
        const loginScope = resolveRequestTokenScope(request, loginOsVersion);
        const loginRawDevSecret = loginScope === "web" ? "" : requireOptionalDeviceSecret(parsed.device_secret);
        const loginDevSecretHmac = loginRawDevSecret ? await hmacHex(keys.authPepperKey, loginRawDevSecret) : "";
        return await this._challengeOrExecute(
          url.origin,
          cfg,
          keys,
          "login",
          {
            legacyClient,
            email,
            password,
            deviceId: loginDeviceId,
            deviceName: sanitizeDeviceText(rawLoginDevName, loginScope === "web" ? "Osmium Web" : "Osmium PC", 64),
            osVersion: loginScope === "web" ? "Web" : loginOsVersion,
            tokenScope: loginScope,
            deviceSecretHmac: loginDevSecretHmac,
            ip: clientIp
          },
          clientIp,
          now
        );
      }
      if (pathname === "/api/auth/login/2fa/email/send-code" && method === "POST") {
        this._preFlightCheck(cfg, "auth_factor_mail:" + clientIp, 30, 15 * 60000, now);
        const { parsed } = await readJsonBody(request, 1024);
        validateAuthBody(parsed, ["two_fa_token"]);
        const twoFaToken = validateOpaqueId(parsed.two_fa_token);
        const session = loginChallenge(this, twoFaToken, now);
        const scope = resolveRequestTokenScope(request);
        if (legacyClient || session.token_scope !== scope) return errJson(403, ERR.FORBIDDEN);
        limitCredentialAction(this, "factor-mail:" + session.user_id, 5, 60000, now);
        return this._challengeOrExecute(url.origin, cfg, keys, "login_2fa_send_code",
          { twoFaToken, scope, ip: clientIp }, clientIp, now);
      }
      if (pathname === "/api/auth/login/2fa/verify" && method === "POST") {
        this._preFlightCheck(cfg, `auth_2fa:${clientIp}`, 60, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["two_fa_token", "code", "factor"]);
        const factor = parsed.factor === undefined ? "totp" : parsed.factor;
        if (factor !== "totp" && factor !== "email") return errJson(400, ERR.INVALID_INPUT);
        const twoFaToken = validateOpaqueId(parsed.two_fa_token);
        if (typeof parsed.code !== "string") {
          return errJson(400, ERR.INVALID_OTP_FORMAT);
        }
        const code = parsed.code.replace(/\s+/g, "");
        if (!/^\d{6}$/.test(code)) {
          return errJson(400, ERR.INVALID_OTP_FORMAT);
        }
        const rows = this.ctx.storage.sql.exec("SELECT failed_attempts, captcha_required, expires_at, token_scope, login_method FROM two_fa_login_sessions WHERE token = ?", twoFaToken).toArray();
        if (!rows.length) {
          return errJson(410, ERR.TWO_FA_EXPIRED);
        }
        const sess = rows[0];
        if ((factor === "email" || sess.login_method === "login_key") &&
            (factor === "email" && legacyClient || sess.token_scope !== resolveRequestTokenScope(request)))
          return errJson(403, ERR.FORBIDDEN);
        if (Number(sess.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE token = ?", twoFaToken);
          return errJson(410, ERR.TWO_FA_EXPIRED);
        }
        if (Number(sess.failed_attempts || 0) >= TWO_FA_CAPTCHA_THRESHOLD || Number(sess.captcha_required || 0) === 1) {
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "login_2fa_verify",
            {
              legacyClient,
              factor,
              twoFaToken,
              code,
              ip: clientIp
            },
            clientIp,
            now
          );
        }
        const tracker = new D1UsageTracker();
        try {
          const outcome = await this._verifyTwoFaLoginCode(tracker, cfg, keys, twoFaToken, code, legacyClient, now, factor);
          return new Response(JSON.stringify(outcome.body), {
            status: outcome.status,
            headers: API_SECURITY_HEADERS
          });
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/login/key" && method === "POST") {
        this._preFlightCheck(cfg, `auth_key:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["login_key", "device_id", "device_name", "os_version", "device_secret", "code"]);
        const loginKey = typeof parsed.login_key === "string" ? parsed.login_key.trim() : "";
        if (!/^osmk_[A-Za-z0-9_-]{19,123}$/.test(loginKey)) {
          this._recordLoginKeyFailure(clientIp, now);
          return errJson(401, ERR.LOGIN_KEY_INVALID);
        }
        let loginCode;
        if (parsed.code !== void 0) {
          if (typeof parsed.code !== "string" || parsed.code.length > 16) return errJson(400, ERR.INVALID_OTP_FORMAT);
          loginCode = parsed.code.replace(/\s+/g, "");
          if (!OTP_RE.test(loginCode)) return errJson(400, ERR.INVALID_OTP_FORMAT);
        }
        const deviceId = requireValidDeviceId(parsed.device_id);
        const rawKeyDevName = requireOptionalString(parsed.device_name);
        const rawKeyOsInput = requireOptionalString(parsed.os_version);
        const rawKeyOs = sanitizeDeviceText(rawKeyOsInput, "Windows", 64);
        const keyTokenScope = resolveRequestTokenScope(request, rawKeyOs);
        const deviceName = sanitizeDeviceText(rawKeyDevName, keyTokenScope === "web" ? "Osmium Web" : "Osmium PC", 64);
        const osVersion = keyTokenScope === "web" ? "Web" : rawKeyOs;
        const keyRawDevSecret = keyTokenScope === "web" ? "" : requireOptionalDeviceSecret(parsed.device_secret);
        const keyDevSecretHmac = keyRawDevSecret ? await hmacHex(keys.authPepperKey, keyRawDevSecret) : "";
        const inlineKeyHmac = await hmacHex(keys.authPepperKey, loginKey);
        const inlineFailure = this._getInlineTotpFailure(inlineKeyHmac);
        if (inlineFailure.pending) return errJson(409, ERR.CONCURRENT_OPERATION);
        if (Number(inlineFailure.failures || 0) >= 12) return errJson(410, ERR.TWO_FA_EXPIRED);
        const inlineTotpCaptchaRequired = Number(inlineFailure.failures || 0) >= TWO_FA_CAPTCHA_THRESHOLD;
        const loginKeyCaptchaRequired = this._checkLoginKeyNeedsCaptcha(clientIp, now);
        if (loginKeyCaptchaRequired || inlineTotpCaptchaRequired) {
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "login_key",
            {
              legacyClient,
              deviceId,
              deviceName,
              osVersion,
              tokenScope: keyTokenScope,
              deviceSecretHmac: keyDevSecretHmac,
              code: loginCode,
              loginKeyHmac: inlineKeyHmac,
              ip: clientIp
            },
            clientIp,
            now
          );
        }
        const tracker = new D1UsageTracker();
        try {
          const outcome = await this._verifyLoginKeyAndIssueSession(tracker, cfg, keys, {
            legacyClient,
            deviceId,
            deviceName,
            osVersion,
            clientIp,
            tokenScope: keyTokenScope,
            deviceSecretHmac: keyDevSecretHmac,
            code: loginCode,
            loginKeyHmac: inlineKeyHmac
          }, now);
          return new Response(JSON.stringify(outcome.body), {
            status: outcome.status,
            headers: API_SECURITY_HEADERS
          });
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/registration-config" && method === "GET") {
        return okJson(ERR.OK, { enabled: this.policy.registration && (!this.policy.verifyEmail || this.policy.sendEmailCodes),
          captcha: this.policy.captcha,
          verify_email: this.policy.verifyEmail, send_code: this.policy.sendEmailCodes });
      }
      if (pathname === "/api/auth/register/send-code" && method === "POST") {
        if (!this.policy.registration || !this.policy.sendEmailCodes) return errJson(403, ERR.FORBIDDEN);
        if (this.env.REGISTRATION_QUOTA?.exhausted) return errJson(429, ERR.REGISTRATION_DAILY_LIMIT, {}, undefined, language);
        this._preFlightCheck(cfg, `auth:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["email"]);
        const email = validateEmail(parsed.email);
        const emailHmac = await hmacHex(keys.emailHmacKey, email);
        const cd = this._checkOtpCooldown(`register:${emailHmac}`, cfg.ttl.otpCooldownMs, now);
        if (!cd.ok) {
          return errJson(429, ERR.OTP_COOLDOWN, {
            "Retry-After": String(cd.retryAfter)
          });
        }
        return await this._challengeOrExecute(
          url.origin,
          cfg,
          keys,
          "register_send_code",
          {
            email
          },
          clientIp,
          now
        );
      }
      if (pathname === "/api/auth/register/confirm" && method === "POST") {
        if (!registrationEnabled(this.env)) return errJson(403, ERR.FORBIDDEN);
        if (!this.policy.verifyEmail && this.env.REGISTRATION_QUOTA?.exhausted) return errJson(429, ERR.REGISTRATION_DAILY_LIMIT, {}, undefined, language);
        this._preFlightCheck(cfg, `reg_confirm:${clientIp}`, 20, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 16384);
        validateAuthBody(parsed, ["email", "username", "password", "code", "device_id", "device_name", "os_version", "device_secret"]);
        const email = validateEmail(parsed.email);
        const password = validatePassword(parsed.password);
        const regDeviceId = requireValidDeviceId(parsed.device_id);
        const rawRegDevName = requireOptionalString(parsed.device_name);
        const rawRegOsVer = requireOptionalString(parsed.os_version);
        const regScope = resolveRequestTokenScope(request, rawRegOsVer);
        const regRawDevSecret = regScope === "web" ? "" : requireOptionalDeviceSecret(parsed.device_secret);
        let username = sanitizeUsername(requireOptionalString(parsed.username));
        if (!username) username = generateDefaultUsername();
        validateRegistration(password, email, username);
        const registration = { email, password, username, regDeviceId, rawRegDevName, rawRegOsVer, regScope, regRawDevSecret,
          clientIp, agreementsAccepted: acceptedAgreements(request.headers) };
        if (!this.policy.verifyEmail) {
          return await this._challengeOrExecute(url.origin, cfg, keys, "register_confirm", registration, clientIp, now);
        }
        const code = validateOtpCode(parsed.code);
        const emailHmac = await hmacHex(keys.emailHmacKey, email);
        const scopeKey = `register:${emailHmac}`;
        const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
        const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
        if (otpCheck.code === ERR.OTP_EXPIRED && this.env.REGISTRATION_QUOTA?.exhausted) {
          return errJson(429, ERR.REGISTRATION_DAILY_LIMIT, {}, undefined, language);
        }
        if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
        return await this._completeRegistration(cfg, keys, registration);
      }
      if (pathname === "/api/auth/recovery/lookup" && method === "POST") {
        this._preFlightCheck(cfg, `recovery_lookup_ip:${clientIp}`, 10, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["email"]);
        const email = validateEmail(parsed.email);
        const emailHmac = await hmacHex(keys.emailHmacKey, email);
        this._preFlightCheck(cfg, `recovery_lookup_em:${emailHmac}`, 6, 15 * 6e4, now);
        const tracker = new D1UsageTracker();
        let matchedUser = null;
        let lookupKind = "synthetic";
        const channels = [];
        try {
          const byPrimary = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT id, email_hmac, email_enc, has_email, has_password, recovery_email_hmac, recovery_email_enc, has_recovery_email FROM users WHERE email_hmac = ?"
              ).bind(emailHmac).first()
            )
          );
          if (byPrimary) {
            matchedUser = byPrimary;
            lookupKind = "primary";
          } else {
            const byRecovery = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, email_hmac, email_enc, has_email, has_password, recovery_email_hmac, recovery_email_enc, has_recovery_email FROM users WHERE recovery_email_hmac = ?"
                ).bind(emailHmac).first()
              )
            );
            if (byRecovery && Boolean(byRecovery.has_recovery_email && byRecovery.recovery_email_enc)) {
              matchedUser = byRecovery;
              lookupKind = "recovery";
            }
          }
          if (!matchedUser) {
            channels.push({
              channel: "primary",
              masked: maskEmailForDisplay(email)
            });
          } else if (lookupKind === "recovery") {
            const decRec = await decryptField(keys.dataAesKey, matchedUser.recovery_email_enc, matchedUser.id);
            channels.push({
              channel: "recovery",
              masked: maskEmailForDisplay(decRec)
            });
          } else {
            const hasEmail = matchedUser.has_email === void 0 || matchedUser.has_email === null ? Boolean(matchedUser.email_enc) : Boolean(matchedUser.has_email);
            if (hasEmail && matchedUser.email_enc) {
              const decPrimary = await decryptField(keys.dataAesKey, matchedUser.email_enc, matchedUser.id);
              channels.push({
                channel: "primary",
                masked: maskEmailForDisplay(decPrimary)
              });
            } else {
              channels.push({
                channel: "primary",
                masked: maskEmailForDisplay(email)
              });
            }
            if (Boolean(matchedUser.has_recovery_email && matchedUser.recovery_email_enc && matchedUser.recovery_email_hmac)) {
              const decRec = await decryptField(keys.dataAesKey, matchedUser.recovery_email_enc, matchedUser.id);
              channels.push({
                channel: "recovery",
                masked: maskEmailForDisplay(decRec)
              });
            }
          }
        } finally {
          this._recordTracker(tracker, false);
        }
        const recoveryToken = toBase64Url(randomBytes(24));
        const expiresAt = now + RECOVERY_LOOKUP_TTL_MS;
        this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE expires_at <= ?", now);
        this.ctx.storage.sql.exec(
          "INSERT INTO recovery_lookup_sessions (token, user_id, client_ip, lookup_kind, failed_attempts, created_at, expires_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
          recoveryToken,
          matchedUser ? String(matchedUser.id) : "",
          String(clientIp || "unknown").slice(0, 64),
          matchedUser ? lookupKind : `decoy:${emailHmac}`,
          now,
          expiresAt
        );
        return okJson(ERR.OK, {
          recovery_token: recoveryToken,
          expires_in: Math.floor(RECOVERY_LOOKUP_TTL_MS / 1e3),
          channels
        });
      }
      if (pathname === "/api/auth/reset-password/send-code" && method === "POST") {
        this._preFlightCheck(cfg, `auth:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["recovery_token", "channel", "confirm_email"]);
        const recoveryToken = validateOpaqueId(parsed.recovery_token);
        const rawChannel = typeof parsed.channel === "string" ? parsed.channel.trim().toLowerCase() : "";
        if (rawChannel !== "primary" && rawChannel !== "recovery") {
          return errJson(400, ERR.INVALID_INPUT);
        }
        const confirmEmail = validateEmail(parsed.confirm_email);
        const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
        const sessRows = this.ctx.storage.sql.exec("SELECT * FROM recovery_lookup_sessions WHERE token = ?", recoveryToken).toArray();
        if (!sessRows.length) {
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        const sess = sessRows[0];
        if (Number(sess.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        if (!timingSafeEqualStr(String(sess.client_ip || ""), String(clientIp || "unknown").slice(0, 64))) {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (String(sess.lookup_kind || "") === "recovery" && rawChannel !== "recovery") {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (!sess.user_id) {
          if (rawChannel === "recovery") {
            return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
          }
          const decoyHmac = String(sess.lookup_kind || "").startsWith("decoy:") ? String(sess.lookup_kind).slice(6) : "";
          const decoyCheck = this._verifyConfirmEmailWithLimit(`rec:decoy:${recoveryToken}:${clientIp}`, confirmEmailHmac, decoyHmac, now);
          if (!decoyCheck.ok) {
            const nextFail = Number(sess.failed_attempts || 0) + 1;
            if (nextFail >= EMAIL_CONFIRM_MAX_ATTEMPTS || decoyCheck.code === ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS) {
              this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
              return errJson(429, ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS);
            }
            this.ctx.storage.sql.exec("UPDATE recovery_lookup_sessions SET failed_attempts = failed_attempts + 1 WHERE token = ?", recoveryToken);
            return errJson(decoyCheck.status, decoyCheck.code);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "reset_send_code",
            {
              syntheticNotFound: true, confirmEmail
            },
            clientIp,
            now
          );
        }
        const tracker = new D1UsageTracker();
        try {
          const user = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, password_reset_at, has_email, has_password FROM users WHERE id = ?"
              ).bind(String(sess.user_id)).first()
            )
          );
          if (!user) {
            this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
            return errJson(404, ERR.ACCOUNT_NOT_FOUND);
          }
          const hasEmail = user.has_email === void 0 || user.has_email === null ? Boolean(user.email_enc) : Boolean(user.has_email);
          const hasPassword = user.has_password === void 0 || user.has_password === null ? true : Boolean(user.has_password);
          if (!hasEmail || !hasPassword) {
            return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
          }
          const hasRecovery = Boolean(user.has_recovery_email && user.recovery_email_hmac && user.recovery_email_enc);
          if (rawChannel === "recovery" && !hasRecovery) {
            return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
          }
          const expectedHmac = rawChannel === "recovery" ? String(user.recovery_email_hmac) : String(user.email_hmac);
          const limitCheck = this._verifyConfirmEmailWithLimit(`rec:${user.id}:${clientIp}`, confirmEmailHmac, expectedHmac, now);
          if (!limitCheck.ok) {
            const nextFail = Number(sess.failed_attempts || 0) + 1;
            if (nextFail >= EMAIL_CONFIRM_MAX_ATTEMPTS || limitCheck.code === ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS) {
              this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
              return errJson(429, ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS);
            }
            this.ctx.storage.sql.exec("UPDATE recovery_lookup_sessions SET failed_attempts = failed_attempts + 1 WHERE token = ?", recoveryToken);
            return errJson(limitCheck.status, limitCheck.code);
          }
          const primaryHmac = String(user.email_hmac || "");
          const lastResetAt = Math.max(
            Number(user.password_reset_at || 0),
            this._getDoActionCooldownAt(`reset_user:${user.id}`),
            primaryHmac ? this._getDoActionCooldownAt(`reset_email:${primaryHmac}`) : 0
          );
          const resetWaitSec = this._computeCooldownRemainingSec(lastResetAt, PASSWORD_RESET_COOLDOWN_MS, now);
          if (resetWaitSec > 0) {
            this._setDoActionCooldownAt(`reset_user:${user.id}`, lastResetAt);
            if (primaryHmac) this._setDoActionCooldownAt(`reset_email:${primaryHmac}`, lastResetAt);
            return this._cooldownErrorResponse(ERR.PASSWORD_RESET_COOLDOWN, resetWaitSec);
          }
          const cd = this._checkOtpCooldown(`reset_pwd:${user.id}:${rawChannel}:${expectedHmac}`, cfg.ttl.otpCooldownMs, now);
          if (!cd.ok) {
            return errJson(429, ERR.OTP_COOLDOWN, {
              "Retry-After": String(cd.retryAfter)
            });
          }
        } finally {
          this._recordTracker(tracker, false);
        }
        return await this._challengeOrExecute(
          url.origin,
          cfg,
          keys,
          "reset_send_code",
          {
            userId: String(sess.user_id),
            channel: rawChannel,
            confirmEmailHmac
          },
          clientIp,
          now
        );
      }
      if (pathname === "/api/auth/reset-password/confirm" && method === "POST") {
        this._preFlightCheck(cfg, `reset_confirm:${clientIp}`, 20, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 16384);
        validateAuthBody(parsed, ["recovery_token", "channel", "confirm_email", "code", "new_password"]);
        const recoveryToken = validateOpaqueId(parsed.recovery_token);
        const rawChannel = typeof parsed.channel === "string" ? parsed.channel.trim().toLowerCase() : "";
        if (rawChannel !== "primary" && rawChannel !== "recovery") {
          return errJson(400, ERR.INVALID_INPUT);
        }
        const confirmEmail = validateEmail(parsed.confirm_email);
        const code = validateOtpCode(parsed.code);
        const newPassword = validatePassword(parsed.new_password);
        const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
        const sessRows = this.ctx.storage.sql.exec("SELECT * FROM recovery_lookup_sessions WHERE token = ?", recoveryToken).toArray();
        if (!sessRows.length) {
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        const sess = sessRows[0];
        if (Number(sess.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        if (!timingSafeEqualStr(String(sess.client_ip || ""), String(clientIp || "unknown").slice(0, 64))) {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (!sess.user_id) {
          if (rawChannel === "recovery") {
            return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
          }
          const decoyHmac = String(sess.lookup_kind || "").startsWith("decoy:") ? String(sess.lookup_kind).slice(6) : "";
          if (!timingSafeEqualStr(decoyHmac, confirmEmailHmac)) {
            return errJson(400, ERR.EMAIL_MISMATCH);
          }
          return errJson(400, ERR.OTP_INVALID);
        }
        if (String(sess.lookup_kind || "") === "recovery" && rawChannel !== "recovery") {
          return errJson(403, ERR.FORBIDDEN);
        }
        const targetUserId = String(sess.user_id);
        const tracker = new D1UsageTracker();
        let primaryEmailHmac = "";
        try {
          primaryEmailHmac = await this._execD1(tracker, async () => {
            return await this._withUserWriteLock(targetUserId, async () => {
              const freshUser = tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, password_reset_at, has_email, has_password FROM users WHERE id = ?"
                ).bind(targetUserId).first()
              );
              if (!freshUser) throw new AppError(404, ERR.ACCOUNT_NOT_FOUND);
              const hasEmail = freshUser.has_email === void 0 || freshUser.has_email === null ? Boolean(freshUser.email_enc) : Boolean(freshUser.has_email);
              const hasPassword = freshUser.has_password === void 0 || freshUser.has_password === null ? true : Boolean(freshUser.has_password);
              if (!hasEmail || !hasPassword) throw new AppError(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              const hasRecovery = Boolean(freshUser.has_recovery_email && freshUser.recovery_email_hmac && freshUser.recovery_email_enc);
              if (rawChannel === "recovery" && !hasRecovery) throw new AppError(403, ERR.RECOVERY_EMAIL_NOT_SET);
              const expectedHmac = rawChannel === "recovery" ? String(freshUser.recovery_email_hmac) : String(freshUser.email_hmac);
              if (!timingSafeEqualStr(expectedHmac, confirmEmailHmac)) {
                throw new AppError(400, ERR.EMAIL_MISMATCH);
              }
              const pHmac = String(freshUser.email_hmac || "");
              const lastResetAt = Math.max(
                Number(freshUser.password_reset_at || 0),
                this._getDoActionCooldownAt(`reset_user:${freshUser.id}`),
                pHmac ? this._getDoActionCooldownAt(`reset_email:${pHmac}`) : 0
              );
              const waitSec = this._computeCooldownRemainingSec(lastResetAt, PASSWORD_RESET_COOLDOWN_MS, now);
              if (waitSec > 0) {
                this._setDoActionCooldownAt(`reset_user:${freshUser.id}`, lastResetAt);
                if (pHmac) this._setDoActionCooldownAt(`reset_email:${pHmac}`, lastResetAt);
                throw new AppError(429, ERR.PASSWORD_RESET_COOLDOWN, waitSec);
              }
              const scopeKey = `reset_pwd:${freshUser.id}:${rawChannel}:${expectedHmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) throw new AppError(otpCheck.status, otpCheck.code);
              const pwHash = await hashPassword(newPassword, keys.authPepperKey, cfg.crypto.pbkdf2Iterations);
              const passwordEnc = await encryptField(keys.dataAesKey, pwHash, freshUser.id);
              tracker.recordBatch(
                await this.env.DB.batch([
                  this.env.DB.prepare(
                    "UPDATE users SET password_enc = ?, has_password = 1, token_version = token_version + 1, password_reset_at = ?, updated_at = ? WHERE id = ?"
                  ).bind(passwordEnc, now, now, freshUser.id),
                  this.env.DB.prepare("DELETE FROM user_devices WHERE user_id = ?").bind(freshUser.id),
                  this.env.DB.prepare("DELETE FROM user_login_keys WHERE user_id = ?").bind(freshUser.id)
                ])
              );
              return pHmac;
            });
          });
        } finally {
          this._recordTracker(tracker, false);
        }
        this._setDoActionCooldownAt(`reset_user:${targetUserId}`, now);
        if (primaryEmailHmac) this._setDoActionCooldownAt(`reset_email:${primaryEmailHmac}`, now);
        this._revokeAllUserLtokens(targetUserId);
        this._deleteAllSeenUserDevices(targetUserId);
        this._invalidateUserDevicesCache(targetUserId);
        this._invalidateUserProfileCache(targetUserId);
        this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ? OR user_id = ?", recoveryToken, targetUserId);
        this.ctx.storage.sql.exec("DELETE FROM otp_codes WHERE scope_key LIKE ? OR scope_key LIKE ?", `reset_pwd:${targetUserId}:%`, `recovery_login:${targetUserId}:%`);
        this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE user_id = ?", targetUserId);
        this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE user_id = ?", targetUserId);
        this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE mobile_user_id = ?", targetUserId);
        this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE bind_user_id = ?", targetUserId);
        this._detachAllUserSockets(targetUserId);
        await this._terminateSessionsForUser(targetUserId, { includeHost: true, now });
        return okJson(ERR.OK);
      }
      if (pathname === "/api/auth/recovery-login/send-code" && method === "POST") {
        this._preFlightCheck(cfg, `auth:${clientIp}`, 30, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 8192);
        validateAuthBody(parsed, ["recovery_token", "confirm_email"]);
        const recoveryToken = validateOpaqueId(parsed.recovery_token);
        const confirmEmail = validateEmail(parsed.confirm_email);
        const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
        const sessRows = this.ctx.storage.sql.exec("SELECT * FROM recovery_lookup_sessions WHERE token = ?", recoveryToken).toArray();
        if (!sessRows.length) {
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        const sess = sessRows[0];
        if (Number(sess.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        if (!timingSafeEqualStr(String(sess.client_ip || ""), String(clientIp || "unknown").slice(0, 64))) {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (!sess.user_id) {
          return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
        }
        const tracker = new D1UsageTracker();
        try {
          const user = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT id, recovery_email_hmac, recovery_email_enc, has_recovery_email FROM users WHERE id = ?"
              ).bind(String(sess.user_id)).first()
            )
          );
          if (!user) {
            this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
            return errJson(404, ERR.ACCOUNT_NOT_FOUND);
          }
          const hasRecovery = Boolean(user.has_recovery_email && user.recovery_email_hmac && user.recovery_email_enc);
          if (!hasRecovery) {
            return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
          }
          const limitCheck = this._verifyConfirmEmailWithLimit(`rec:${user.id}:${clientIp}`, confirmEmailHmac, String(user.recovery_email_hmac), now);
          if (!limitCheck.ok) {
            const nextFail = Number(sess.failed_attempts || 0) + 1;
            if (nextFail >= EMAIL_CONFIRM_MAX_ATTEMPTS || limitCheck.code === ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS) {
              this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
              return errJson(429, ERR.EMAIL_CONFIRM_TOO_MANY_ATTEMPTS);
            }
            this.ctx.storage.sql.exec("UPDATE recovery_lookup_sessions SET failed_attempts = failed_attempts + 1 WHERE token = ?", recoveryToken);
            return errJson(limitCheck.status, limitCheck.code);
          }
          const cd = this._checkOtpCooldown(`recovery_login:${user.id}:${user.recovery_email_hmac}`, cfg.ttl.otpCooldownMs, now);
          if (!cd.ok) {
            return errJson(429, ERR.OTP_COOLDOWN, {
              "Retry-After": String(cd.retryAfter)
            });
          }
        } finally {
          this._recordTracker(tracker, false);
        }
        return await this._challengeOrExecute(
          url.origin,
          cfg,
          keys,
          "recovery_login_send_code",
          {
            userId: String(sess.user_id),
            confirmEmailHmac
          },
          clientIp,
          now
        );
      }
      if (pathname === "/api/auth/recovery-login/confirm" && method === "POST") {
        this._preFlightCheck(cfg, `rec_login_cfm:${clientIp}`, 20, 15 * 6e4, now);
        const {
          parsed
        } = await readJsonBody(request, 16384);
        validateAuthBody(parsed, ["recovery_token", "confirm_email", "code", "device_id", "device_name", "os_version", "device_secret"]);
        const recoveryToken = validateOpaqueId(parsed.recovery_token);
        const confirmEmail = validateEmail(parsed.confirm_email);
        const code = validateOtpCode(parsed.code);
        const devId = requireValidDeviceId(parsed.device_id);
        const rawDevName = requireOptionalString(parsed.device_name);
        const rawOsVer = requireOptionalString(parsed.os_version);
        const tokenScope = resolveRequestTokenScope(request, rawOsVer);
        const rawDevSecret = tokenScope === "web" ? "" : requireOptionalDeviceSecret(parsed.device_secret);
        const devSecretHmac = rawDevSecret ? await hmacHex(keys.authPepperKey, rawDevSecret) : "";
        const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
        const sessRows = this.ctx.storage.sql.exec("SELECT * FROM recovery_lookup_sessions WHERE token = ?", recoveryToken).toArray();
        if (!sessRows.length) {
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        const sess = sessRows[0];
        if (Number(sess.expires_at) <= now) {
          this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
          return errJson(410, ERR.RECOVERY_SESSION_EXPIRED);
        }
        if (!timingSafeEqualStr(String(sess.client_ip || ""), String(clientIp || "unknown").slice(0, 64))) {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (!sess.user_id) {
          return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
        }
        const tracker = new D1UsageTracker();
        try {
          const user = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, recovery_email_changed_at, username_enc, avatar_enc, token_version, locked, locked_at, has_email, has_password, totp_enabled, totp_secret_enc, totp_last_step, username_changed_at, avatar_changed_at, email_changed_at, password_reset_at FROM users WHERE id = ?"
              ).bind(String(sess.user_id)).first()
            )
          );
          if (!user) {
            this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
            return errJson(404, ERR.ACCOUNT_NOT_FOUND);
          }
          const hasRecovery = Boolean(user.has_recovery_email && user.recovery_email_hmac && user.recovery_email_enc);
          if (!hasRecovery) {
            return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
          }
          if (!timingSafeEqualStr(String(user.recovery_email_hmac), confirmEmailHmac)) {
            return errJson(400, ERR.EMAIL_MISMATCH);
          }
          const scopeKey = `recovery_login:${user.id}:${user.recovery_email_hmac}`;
          const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
          const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
          if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
          if (Boolean(user.totp_enabled) && !user.totp_secret_enc) {
            return errJson(409, ERR.TWO_FA_NOT_ENABLED);
          }
          this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE token = ?", recoveryToken);
          const effDeviceName = sanitizeDeviceText(rawDevName, tokenScope === "web" ? "Osmium Web" : "Osmium PC", 64);
          const effOsVersion = tokenScope === "web" ? "Web" : sanitizeDeviceText(rawOsVer, "Windows", 64);
          if (Boolean(user.totp_enabled) && user.totp_secret_enc) {
            const twoFaToken = toBase64Url(randomBytes(24));
            const twoFaExpiresAt = now + TWO_FA_LOGIN_TTL_MS;
            this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE expires_at <= ?", now);
            this.ctx.storage.sql.exec(
              `INSERT INTO two_fa_login_sessions (login_method, token, user_id, device_id, device_name, os_version, ip, failed_attempts, captcha_required, token_scope, device_secret_hmac, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
              "recovery_login",
              twoFaToken,
              String(user.id),
              devId,
              effDeviceName,
              effOsVersion,
              String(clientIp || "unknown").slice(0, 64),
              tokenScope,
              devSecretHmac,
              now,
              twoFaExpiresAt
            );
            return okJson(ERR.TWO_FA_REQUIRED, {
              two_fa_token: twoFaToken,
              expires_in: Math.floor(TWO_FA_LOGIN_TTL_MS / 1e3)
            }, 202);
          }
          const sessRes = await this._issueSessionForDevice(tracker, cfg, keys, user, {
            agreementsAccepted: !legacyClient,
            deviceId: devId,
            deviceName: effDeviceName,
            osVersion: effOsVersion,
            ip: clientIp,
            eventType: "recovery_login",
            tokenScope,
            deviceSecretHmac: devSecretHmac
          });
          if (!sessRes.ok) return errJson(sessRes.status, sessRes.code);
          return okJson(ERR.OK, sessRes.data, 200);
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/ltoken" && method === "POST") {
        this._preFlightCheck(cfg, `ltoken:${clientIp}`, 60, 15 * 6e4, now);
        let rawStoken = extractBearerOrHeader(request, "X-SToken");
        const optBody = await readOptionalJsonBody(request, 8192);
        if (optBody !== null) {
          validateAuthBody(optBody, ["stoken"]);
          if (optBody.stoken !== void 0 && optBody.stoken !== null && typeof optBody.stoken !== "string") {
            return errJson(400, ERR.INVALID_INPUT);
          }
          if (typeof optBody.stoken === "string" && optBody.stoken.trim()) {
            const supplied = optBody.stoken.trim();
            if (rawStoken && rawStoken !== supplied) return errJson(400, ERR.INVALID_INPUT);
            rawStoken = supplied;
          }
        }
        if (!rawStoken || rawStoken.length < 44 || rawStoken.length > 160) {
          return errJson(403, ERR.FORBIDDEN);
        }
        const isWebStoken = rawStoken.startsWith("wst_");
        const isClientStoken = rawStoken.startsWith("st_");
        if (!isWebStoken && !isClientStoken) {
          return errJson(403, ERR.FORBIDDEN);
        }
        const reqScopeHdr = (request.headers.get("X-Osmium-Client-Scope") || "").trim().toLowerCase();
        if (reqScopeHdr === "web" && !isWebStoken) {
          return errJson(403, ERR.FORBIDDEN);
        }
        const reqStokenScope = isWebStoken ? "web" : "client";
        const prefixLen = isWebStoken ? 4 : 3;
        const dotIdx = rawStoken.indexOf(".");
        if (dotIdx !== prefixLen + 32) return errJson(403, ERR.FORBIDDEN);
        const hexId = rawStoken.slice(prefixLen, dotIdx);
        if (!/^[a-f0-9]{32}$/.test(hexId)) return errJson(403, ERR.FORBIDDEN);
        const userId = `${hexId.slice(0, 8)}-${hexId.slice(8, 12)}-${hexId.slice(12, 16)}-${hexId.slice(16, 20)}-${hexId.slice(20)}`;
        const actualDigest = await hmacHex(keys.authPepperKey, rawStoken);
        const nowSec = Math.floor(now / 1e3);
        const tracker = new D1UsageTracker();
        try {
          const devRow = await this._execD1(
            tracker,
            async () => tracker.recordResult(
              await this.env.DB.prepare(
                "SELECT user_id, device_id, stoken_hmac, stoken_expires_at, token_scope FROM user_devices WHERE user_id = ? AND stoken_hmac = ?"
              ).bind(userId, actualDigest).first()
            )
          );
          if (!devRow || Number(devRow.stoken_expires_at) <= nowSec || !timingSafeEqualStr(String(devRow.stoken_hmac), actualDigest)) {
            return errJson(403, ERR.FORBIDDEN);
          }
          const rowScope = String(devRow.token_scope || "client") === "web" ? "web" : "client";
          if (rowScope !== reqStokenScope) {
            return errJson(403, ERR.FORBIDDEN);
          }
          const profile = await this._getCachedUserProfile(tracker, keys, userId, true);
          if (!profile) return errJson(403, ERR.FORBIDDEN);
          const q = this._consumeUserDailyOp(getUtcDateKey(now), userId, cfg.quotas.userDailyMaxOps);
          if (!q.ok) return errJson(q.status, q.code);
          const ipEnc = await encryptField(keys.dataAesKey, clientIp, userId);
          const refreshed = await this._execD1(
            tracker,
            async () => tracker.recordBatch(
              await this.env.DB.batch([
                this.env.DB.prepare(
                  `UPDATE user_devices SET last_active_at = ?, last_ip_enc = ?
                   WHERE user_id = ? AND device_id = ? AND stoken_hmac = ? AND stoken_expires_at > ?
                     AND token_scope = ? AND EXISTS (
                       SELECT 1 FROM users WHERE id = ? AND token_version = ? AND locked = ?
                     )`
                ).bind(now, ipEnc, userId, devRow.device_id, actualDigest, Math.floor(Date.now() / 1000),
                  rowScope, userId, profile.tokenVersion, Number(profile.locked)),
                this.env.DB.prepare("UPDATE users SET last_accessed_at = ? WHERE id = ? AND changes() > 0").bind(now, userId)
              ])
            )
          );
          if (!refreshed[0]?.meta?.changes) return errJson(403, ERR.FORBIDDEN);
          this._upsertSeenUserDevice(userId, {
            deviceId: String(devRow.device_id),
            lastIp: clientIp,
            lastActiveAt: now
          });
          this._invalidateUserDevicesCache(userId);
          const ltokenTtlMs = rowScope === "web" ? cfg.ttl.webLtokenMs : cfg.ttl.ltokenMs;
          const ltokenInfo = this._issueLtokenSession(userId, String(devRow.device_id), ltokenTtlMs, now, {
            locked: profile.locked,
            lockedAt: profile.lockedAt || 0
          }, rowScope, actualDigest);
          return okJson(ERR.OK, {
            user_id: profile.id,
            device_id: String(devRow.device_id),
            email: profile.maskedEmail,
            recovery_email: profile.maskedRecoveryEmail,
            has_recovery_email: profile.hasRecoveryEmail,
            username: profile.username,
            avatar_data: profile.avatar,
            avatar_review: this.env.IMAGE_REVIEWS?.status(profile.id) ?? null,
            token_scope: rowScope,
            ltoken: ltokenInfo.ltoken,
            expires_in: ltokenInfo.expiresInSec,
            account_status: profile.locked ? "locked" : "active",
            locked: profile.locked,
            locked_at: profile.lockedAt,
            has_email: profile.hasEmail,
            has_password: profile.hasPassword,
            two_fa_enabled: Boolean(profile.twoFaEnabled),
            profile_complete: profile.profileComplete
          });
        } finally {
          this._recordTracker(tracker, false);
        }
      }
      if (pathname === "/api/auth/logout" && method === "POST") {
        const auth = this._authorizeSecurityOp(request, cfg, {
          rateKey: `logout:${clientIp}`,
          rateMax: 60,
          rateWindowMs: 15 * 6e4,
          requireUnlocked: false,
          allowWebScope: true
        });
        let revokeAll = false;
        let deviceId = auth.deviceId;
        const optBody = await readOptionalJsonBody(request, 4096);
        if (optBody !== null) {
          validateAuthBody(optBody, ["revoke_stoken", "device_id"]);
          if (optBody.revoke_stoken !== void 0 && typeof optBody.revoke_stoken !== "boolean") {
            return errJson(400, ERR.INVALID_INPUT);
          }
          revokeAll = optBody.revoke_stoken === true;
          if (auth.scope === "web" && revokeAll) {
            return errJson(403, ERR.FORBIDDEN);
          }
          if (optBody.device_id !== void 0 && optBody.device_id !== null && optBody.device_id !== "") {
            const reqDevId = requireValidDeviceId(optBody.device_id);
            if (auth.scope !== "web" && (!auth.deviceId || auth.deviceId === "000000")) {
              if (!auth.lockState.locked) {
                deviceId = reqDevId;
              }
            }
          }
        }
        const tracker = new D1UsageTracker();
        try {
          this._requireCurrentAuthorization(request, auth);
          if (revokeAll) {
            this._revokeAllUserLtokens(auth.userId);
            this._deleteAllSeenUserDevices(auth.userId);
            await this._execD1(
              tracker,
              async () => tracker.recordBatch(
                await this.env.DB.batch([
                  this.env.DB.prepare("UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?").bind(now, auth.userId),
                  this.env.DB.prepare("DELETE FROM user_devices WHERE user_id = ?").bind(auth.userId)
                ])
              )
            );
            this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE mobile_user_id = ?", auth.userId);
            this._detachAllUserSockets(auth.userId);
            await this._terminateSessionsForUser(auth.userId, { includeHost: true, now });
          } else {
            this._revokeDeviceLtoken(auth.userId, deviceId);
            this._deleteSeenUserDevice(auth.userId, deviceId);
            await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("DELETE FROM user_devices WHERE user_id = ? AND device_id = ?").bind(auth.userId, deviceId).run()
              )
            );
            await this._terminateSessionsForUser(auth.userId, { includeHost: false, deviceId, now });
            this._detachUserDeviceSocket(auth.userId, deviceId, false);
          }
        } finally {
          this._recordTracker(tracker, false);
        }
        this._invalidateUserDevicesCache(auth.userId);
        this.ctx.waitUntil(this._broadcastAccountDevicesSync(auth.userId));
        return okJson(ERR.OK);
      }
      if (pathname === "/api/account" || pathname.startsWith("/api/account/")) {
        const rawLtoken = extractBearerOrHeader(request, "X-LToken");
        if (!rawLtoken || !rawLtoken.startsWith("lt_") && !rawLtoken.startsWith("wlt_")) {
          return errJson(403, ERR.FORBIDDEN);
        }
        if (pathname === "/api/account/email/send-code" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `email_send:${clientIp}`,
            rateMax: 15,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "current_email", "new_email"]);
          const newEmail = validateEmail(parsed.new_email);
          let expectedPrimaryHmac = "";
          const tracker = new D1UsageTracker();
          try {
            const userRow = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("SELECT id, email_hmac, recovery_email_hmac, has_recovery_email, password_enc, locked, locked_at, has_email, has_password, email_changed_at FROM users WHERE id = ?").bind(auth.userId).first()
              )
            );
            if (!userRow) return errJson(403, ERR.FORBIDDEN);
            if (userRow.locked) {
              this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
              throw new AppError(423, ERR.ACCOUNT_LOCKED);
            }
            const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? true : Boolean(userRow.has_email);
            const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? Boolean(userRow.password_enc) : Boolean(userRow.has_password);
            if (hasEmail && !hasPassword) {
              return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
            }
            if (hasPassword) {
              const password = validatePassword(parsed.password);
              const storedHash = await decryptField(keys.dataAesKey, userRow.password_enc, userRow.id);
              const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
              if (!pwCheck.ok) {
                return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
              }
            }
            if (hasEmail) {
              const currentEmail = validateEmail(parsed.current_email);
              const currentEmailHmac = await hmacHex(keys.emailHmacKey, currentEmail);
              const checkRes = this._verifyConfirmEmailWithLimit(`auth:${auth.userId}`, currentEmailHmac, String(userRow.email_hmac || ""), now);
              if (!checkRes.ok) return errJson(checkRes.status, checkRes.code);
              expectedPrimaryHmac = String(userRow.email_hmac || "");
              const lastEmailAt = Math.max(
                Number(userRow.email_changed_at || 0),
                this._getDoActionCooldownAt(`email:${auth.userId}`)
              );
              const emailWaitSec = this._computeCooldownRemainingSec(lastEmailAt, EMAIL_CHANGE_COOLDOWN_MS, now);
              if (emailWaitSec > 0) {
                this._setDoActionCooldownAt(`email:${auth.userId}`, lastEmailAt);
                return this._cooldownErrorResponse(ERR.EMAIL_CHANGE_COOLDOWN, emailWaitSec);
              }
            }
            const newEmailHmac = await hmacHex(keys.emailHmacKey, newEmail);
            if (Boolean(userRow.has_recovery_email && userRow.recovery_email_hmac) && timingSafeEqualStr(String(userRow.recovery_email_hmac), newEmailHmac)) {
              return errJson(400, ERR.RECOVERY_EMAIL_SAME_AS_PRIMARY);
            }
            const exists = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(newEmailHmac, newEmailHmac).first()
              )
            );
            if (exists) return errJson(409, ERR.EMAIL_ALREADY_REGISTERED);
            const cd = this._checkOtpCooldown(`change_email:${auth.userId}:${newEmailHmac}`, cfg.ttl.otpCooldownMs, now);
            if (!cd.ok) {
              return errJson(429, ERR.OTP_COOLDOWN, {
                "Retry-After": String(cd.retryAfter)
              });
            }
          } finally {
            this._recordTracker(tracker, false);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "change_email_send_code",
            {
              userId: auth.userId,
              newEmail,
              expectedPrimaryHmac
            },
            clientIp,
            now
          );
        }
        if (pathname === "/api/account/email/confirm" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `email_cfm:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "new_email", "code"]);
          const newEmail = validateEmail(parsed.new_email);
          const code = validateOtpCode(parsed.code);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const userRow = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id, email_hmac, recovery_email_hmac, has_recovery_email, password_enc, locked, locked_at, has_email, has_password, email_changed_at, password_reset_at FROM users WHERE id = ?").bind(auth.userId).first()
                )
              );
              if (!userRow) return errJson(403, ERR.FORBIDDEN);
              if (userRow.locked) {
                this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
                throw new AppError(423, ERR.ACCOUNT_LOCKED);
              }
              const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? true : Boolean(userRow.has_email);
              const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? Boolean(userRow.password_enc) : Boolean(userRow.has_password);
              if (hasEmail && !hasPassword) {
                return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              }
              if (hasPassword) {
                const password = validatePassword(parsed.password);
                const storedHash = await decryptField(keys.dataAesKey, userRow.password_enc, userRow.id);
                const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
                if (!pwCheck.ok) {
                  return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
                }
              }
              if (hasEmail) {
                const lastEmailAt = Math.max(
                  Number(userRow.email_changed_at || 0),
                  this._getDoActionCooldownAt(`email:${auth.userId}`)
                );
                const emailWaitSec = this._computeCooldownRemainingSec(lastEmailAt, EMAIL_CHANGE_COOLDOWN_MS, now);
                if (emailWaitSec > 0) {
                  this._setDoActionCooldownAt(`email:${auth.userId}`, lastEmailAt);
                  return this._cooldownErrorResponse(ERR.EMAIL_CHANGE_COOLDOWN, emailWaitSec);
                }
              }
              const newEmailHmac = await hmacHex(keys.emailHmacKey, newEmail);
              if (Boolean(userRow.has_recovery_email && userRow.recovery_email_hmac) && timingSafeEqualStr(String(userRow.recovery_email_hmac), newEmailHmac)) {
                return errJson(400, ERR.RECOVERY_EMAIL_SAME_AS_PRIMARY);
              }
              const scopeKey = `change_email:${auth.userId}:${newEmailHmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
              const exists = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(newEmailHmac, newEmailHmac).first()
                )
              );
              if (exists) return errJson(409, ERR.EMAIL_ALREADY_REGISTERED);
              const newEmailEnc = await encryptField(keys.dataAesKey, newEmail, auth.userId);
              const nextEmailChangedAt = hasEmail ? now : 0;
              try {
                await this._execD1(
                  tracker,
                  async () => tracker.recordResult(
                    await this.env.DB.prepare(
                      "UPDATE users SET email_hmac = ?, email_enc = ?, has_email = 1, email_changed_at = ?, updated_at = ? WHERE id = ?"
                    ).bind(newEmailHmac, newEmailEnc, nextEmailChangedAt, now, auth.userId).run()
                  )
                );
              } catch (e) {
                if (String(e?.message || e).toLowerCase().includes("unique")) {
                  return errJson(409, ERR.EMAIL_ALREADY_REGISTERED);
                }
                throw e;
              }
              if (hasEmail) {
                this._setDoActionCooldownAt(`email:${auth.userId}`, now);
              }
              const oldEmailHmac = String(userRow.email_hmac || "");
              if (oldEmailHmac && oldEmailHmac !== newEmailHmac) {
                this.ctx.storage.sql.exec(
                  "DELETE FROM otp_codes WHERE scope_key IN (?, ?, ?, ?, ?) OR scope_key LIKE ? OR scope_key LIKE ?",
                  `lock:${oldEmailHmac}`,
                  `unlock:${oldEmailHmac}`,
                  `reset:${oldEmailHmac}`,
                  `set_password:${auth.userId}:${oldEmailHmac}`,
                  `login_key:${auth.userId}:${oldEmailHmac}`,
                  `reset_pwd:${auth.userId}:primary:%`,
                  `remove_recovery:${auth.userId}:%`
                );
                this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE user_id = ?", auth.userId);
              }
              const activeResetAt = Math.max(
                Number(userRow.password_reset_at || 0),
                this._getDoActionCooldownAt(`reset_user:${auth.userId}`),
                oldEmailHmac ? this._getDoActionCooldownAt(`reset_email:${oldEmailHmac}`) : 0
              );
              if (oldEmailHmac && oldEmailHmac !== newEmailHmac) {
                this._deleteDoActionCooldown(`reset_email:${oldEmailHmac}`);
              }
              if (this._computeCooldownRemainingSec(activeResetAt, PASSWORD_RESET_COOLDOWN_MS, now) > 0) {
                this._setDoActionCooldownAt(`reset_user:${auth.userId}`, activeResetAt);
                this._setDoActionCooldownAt(`reset_email:${newEmailHmac}`, activeResetAt);
              }
              this._invalidateUserProfileCache(auth.userId);
              return okJson(ERR.OK, {
                email: maskEmailForDisplay(newEmail),
                has_email: true,
                has_password: hasPassword,
                profile_complete: hasPassword
              });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/recovery-email/send-code" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `rec_email_send:${clientIp}`,
            rateMax: 15,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "current_email", "recovery_email"]);
          const password = validatePassword(parsed.password);
          const currentEmail = validateEmail(parsed.current_email);
          const recoveryEmail = validateEmail(parsed.recovery_email);
          let expectedPrimaryHmac = "";
          const tracker = new D1UsageTracker();
          try {
            const userRow = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("SELECT id, email_hmac, password_enc, locked, locked_at, has_email, has_password, has_recovery_email, recovery_email_changed_at FROM users WHERE id = ?").bind(auth.userId).first()
              )
            );
            if (!userRow) return errJson(403, ERR.FORBIDDEN);
            if (userRow.locked) {
              this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
              throw new AppError(423, ERR.ACCOUNT_LOCKED);
            }
            const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? true : Boolean(userRow.has_email);
            const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? Boolean(userRow.password_enc) : Boolean(userRow.has_password);
            if (!hasEmail || !hasPassword || !userRow.password_enc) {
              return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
            }
            const storedHash = await decryptField(keys.dataAesKey, userRow.password_enc, userRow.id);
            const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
            if (!pwCheck.ok) {
              return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
            }
            const currentEmailHmac = await hmacHex(keys.emailHmacKey, currentEmail);
            const checkRes = this._verifyConfirmEmailWithLimit(`auth:${auth.userId}`, currentEmailHmac, String(userRow.email_hmac || ""), now);
            if (!checkRes.ok) return errJson(checkRes.status, checkRes.code);
            expectedPrimaryHmac = String(userRow.email_hmac || "");
            const lastRecAt = Math.max(
              Number(userRow.recovery_email_changed_at || 0),
              this._getDoActionCooldownAt(`recovery_email:${auth.userId}`)
            );
            if (lastRecAt > 0) {
              const recWaitSec = this._computeCooldownRemainingSec(lastRecAt, RECOVERY_EMAIL_CHANGE_COOLDOWN_MS, now);
              if (recWaitSec > 0) {
                this._setDoActionCooldownAt(`recovery_email:${auth.userId}`, lastRecAt);
                return this._cooldownErrorResponse(ERR.RECOVERY_EMAIL_CHANGE_COOLDOWN, recWaitSec);
              }
            }
            const recEmailHmac = await hmacHex(keys.emailHmacKey, recoveryEmail);
            if (timingSafeEqualStr(recEmailHmac, expectedPrimaryHmac)) {
              return errJson(400, ERR.RECOVERY_EMAIL_SAME_AS_PRIMARY);
            }
            const exists = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(recEmailHmac, recEmailHmac).first()
              )
            );
            if (exists) return errJson(409, ERR.RECOVERY_EMAIL_ALREADY_USED);
            const cd = this._checkOtpCooldown(`bind_recovery:${auth.userId}:${recEmailHmac}`, cfg.ttl.otpCooldownMs, now);
            if (!cd.ok) {
              return errJson(429, ERR.OTP_COOLDOWN, {
                "Retry-After": String(cd.retryAfter)
              });
            }
          } finally {
            this._recordTracker(tracker, false);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "bind_recovery_email_send_code",
            {
              userId: auth.userId,
              recoveryEmail,
              expectedPrimaryHmac
            },
            clientIp,
            now
          );
        }
        if (pathname === "/api/account/recovery-email/confirm" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `rec_email_cfm:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "recovery_email", "code"]);
          const password = validatePassword(parsed.password);
          const recoveryEmail = validateEmail(parsed.recovery_email);
          const code = validateOtpCode(parsed.code);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const userRow = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id, email_hmac, password_enc, locked, locked_at, has_email, has_password, has_recovery_email, recovery_email_changed_at FROM users WHERE id = ?").bind(auth.userId).first()
                )
              );
              if (!userRow) return errJson(403, ERR.FORBIDDEN);
              if (userRow.locked) {
                this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
                throw new AppError(423, ERR.ACCOUNT_LOCKED);
              }
              const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? true : Boolean(userRow.has_email);
              const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? Boolean(userRow.password_enc) : Boolean(userRow.has_password);
              if (!hasEmail || !hasPassword || !userRow.password_enc) {
                return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              }
              const storedHash = await decryptField(keys.dataAesKey, userRow.password_enc, userRow.id);
              const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
              if (!pwCheck.ok) {
                return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
              }
              const lastRecAt = Math.max(
                Number(userRow.recovery_email_changed_at || 0),
                this._getDoActionCooldownAt(`recovery_email:${auth.userId}`)
              );
              if (lastRecAt > 0) {
                const recWaitSec = this._computeCooldownRemainingSec(lastRecAt, RECOVERY_EMAIL_CHANGE_COOLDOWN_MS, now);
                if (recWaitSec > 0) {
                  this._setDoActionCooldownAt(`recovery_email:${auth.userId}`, lastRecAt);
                  return this._cooldownErrorResponse(ERR.RECOVERY_EMAIL_CHANGE_COOLDOWN, recWaitSec);
                }
              }
              const recEmailHmac = await hmacHex(keys.emailHmacKey, recoveryEmail);
              if (timingSafeEqualStr(recEmailHmac, String(userRow.email_hmac || ""))) {
                return errJson(400, ERR.RECOVERY_EMAIL_SAME_AS_PRIMARY);
              }
              const scopeKey = `bind_recovery:${auth.userId}:${recEmailHmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
              const exists = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id FROM users WHERE email_hmac = ? OR recovery_email_hmac = ?").bind(recEmailHmac, recEmailHmac).first()
                )
              );
              if (exists) return errJson(409, ERR.RECOVERY_EMAIL_ALREADY_USED);
              const recEmailEnc = await encryptField(keys.dataAesKey, recoveryEmail, auth.userId);
              try {
                await this._execD1(
                  tracker,
                  async () => tracker.recordResult(
                    await this.env.DB.prepare(
                      "UPDATE users SET recovery_email_hmac = ?, recovery_email_enc = ?, has_recovery_email = 1, recovery_email_changed_at = ?, updated_at = ? WHERE id = ?"
                    ).bind(recEmailHmac, recEmailEnc, now, now, auth.userId).run()
                  )
                );
              } catch (e) {
                if (String(e?.message || e).toLowerCase().includes("unique")) {
                  return errJson(409, ERR.RECOVERY_EMAIL_ALREADY_USED);
                }
                throw e;
              }
              this._setDoActionCooldownAt(`recovery_email:${auth.userId}`, now);
              this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE user_id = ?", auth.userId);
              this.ctx.storage.sql.exec(
                "DELETE FROM otp_codes WHERE scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ?",
                `recovery_login:${auth.userId}:%`,
                `reset_pwd:${auth.userId}:recovery:%`,
                `unlock_recovery:${auth.userId}:%`
              );
              this._invalidateUserProfileCache(auth.userId);
              return okJson(ERR.OK, {
                recovery_email: maskEmailForDisplay(recoveryEmail),
                has_recovery_email: true
              });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/recovery-email/remove/send-code" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `rec_email_rm_send:${clientIp}`,
            rateMax: 15,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "confirm_email"]);
          const password = validatePassword(parsed.password);
          const confirmEmail = validateEmail(parsed.confirm_email);
          let expectedPrimaryHmac = "";
          const tracker = new D1UsageTracker();
          try {
            const userRow = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("SELECT id, email_hmac, password_enc, locked, locked_at, has_email, has_password, has_recovery_email FROM users WHERE id = ?").bind(auth.userId).first()
              )
            );
            if (!userRow) return errJson(403, ERR.FORBIDDEN);
            if (userRow.locked) {
              this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
              throw new AppError(423, ERR.ACCOUNT_LOCKED);
            }
            const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? true : Boolean(userRow.has_email);
            const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? Boolean(userRow.password_enc) : Boolean(userRow.has_password);
            if (!hasEmail || !hasPassword || !userRow.password_enc) {
              return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
            }
            if (!Boolean(userRow.has_recovery_email)) {
              return errJson(409, ERR.RECOVERY_EMAIL_NOT_SET);
            }
            const storedHash = await decryptField(keys.dataAesKey, userRow.password_enc, userRow.id);
            const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
            if (!pwCheck.ok) {
              return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
            }
            const confirmHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
            const checkRes = this._verifyConfirmEmailWithLimit(`auth:${auth.userId}`, confirmHmac, String(userRow.email_hmac || ""), now);
            if (!checkRes.ok) return errJson(checkRes.status, checkRes.code);
            expectedPrimaryHmac = String(userRow.email_hmac || "");
            const cd = this._checkOtpCooldown(`remove_recovery:${auth.userId}:${expectedPrimaryHmac}`, cfg.ttl.otpCooldownMs, now);
            if (!cd.ok) {
              return errJson(429, ERR.OTP_COOLDOWN, {
                "Retry-After": String(cd.retryAfter)
              });
            }
          } finally {
            this._recordTracker(tracker, false);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "remove_recovery_email_send_code",
            {
              userId: auth.userId,
              expectedPrimaryHmac
            },
            clientIp,
            now
          );
        }
        if (pathname === "/api/account/recovery-email/remove/confirm" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `rec_email_rm_cfm:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "code"]);
          const password = validatePassword(parsed.password);
          const code = validateOtpCode(parsed.code);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const userRow = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id, email_hmac, password_enc, locked, locked_at, has_email, has_password, has_recovery_email FROM users WHERE id = ?").bind(auth.userId).first()
                )
              );
              if (!userRow) return errJson(403, ERR.FORBIDDEN);
              if (userRow.locked) {
                this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
                throw new AppError(423, ERR.ACCOUNT_LOCKED);
              }
              const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? true : Boolean(userRow.has_email);
              const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? Boolean(userRow.password_enc) : Boolean(userRow.has_password);
              if (!hasEmail || !hasPassword || !userRow.password_enc) {
                return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              }
              if (!Boolean(userRow.has_recovery_email)) {
                return errJson(409, ERR.RECOVERY_EMAIL_NOT_SET);
              }
              const storedHash = await decryptField(keys.dataAesKey, userRow.password_enc, userRow.id);
              const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
              if (!pwCheck.ok) {
                return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
              }
              const scopeKey = `remove_recovery:${auth.userId}:${userRow.email_hmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "UPDATE users SET recovery_email_hmac = NULL, recovery_email_enc = NULL, has_recovery_email = 0, recovery_email_changed_at = ?, updated_at = ? WHERE id = ?"
                  ).bind(now, now, auth.userId).run()
                )
              );
              this._setDoActionCooldownAt(`recovery_email:${auth.userId}`, now);
              this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE user_id = ?", auth.userId);
              this.ctx.storage.sql.exec(
                "DELETE FROM otp_codes WHERE scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ?",
                `recovery_login:${auth.userId}:%`,
                `reset_pwd:${auth.userId}:recovery:%`,
                `unlock_recovery:${auth.userId}:%`,
                `bind_recovery:${auth.userId}:%`
              );
              this._invalidateUserProfileCache(auth.userId);
              return okJson(ERR.OK, {
                recovery_email: "",
                has_recovery_email: false
              });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/password/send-code" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `pwd_set_send:${clientIp}`,
            rateMax: 15,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["confirm_email"]);
          const confirmEmail = validateEmail(parsed.confirm_email);
          const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
          let expectedEmailHmac = "";
          const tracker = new D1UsageTracker();
          try {
            const userRow = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare("SELECT id, email_hmac, email_enc, locked, locked_at, has_email, has_password FROM users WHERE id = ?").bind(auth.userId).first()
              )
            );
            if (!userRow) return errJson(403, ERR.FORBIDDEN);
            if (userRow.locked) {
              this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
              throw new AppError(423, ERR.ACCOUNT_LOCKED);
            }
            const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? Boolean(userRow.email_enc) : Boolean(userRow.has_email);
            const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? true : Boolean(userRow.has_password);
            if (!hasEmail || !userRow.email_enc) {
              return errJson(403, ERR.ACCOUNT_EMAIL_REQUIRED);
            }
            if (hasPassword) {
              return errJson(409, ERR.PASSWORD_ALREADY_SET);
            }
            const checkRes = this._verifyConfirmEmailWithLimit(`auth:${auth.userId}`, confirmEmailHmac, String(userRow.email_hmac || ""), now);
            if (!checkRes.ok) return errJson(checkRes.status, checkRes.code);
            expectedEmailHmac = String(userRow.email_hmac || "");
            const cd = this._checkOtpCooldown(`set_password:${userRow.id}:${userRow.email_hmac}`, cfg.ttl.otpCooldownMs, now);
            if (!cd.ok) {
              return errJson(429, ERR.OTP_COOLDOWN, {
                "Retry-After": String(cd.retryAfter)
              });
            }
          } finally {
            this._recordTracker(tracker, false);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            "set_password_send_code",
            {
              userId: auth.userId,
              expectedEmailHmac
            },
            clientIp,
            now
          );
        }
        if (pathname === "/api/account/password/confirm" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `pwd_set_cfm:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["code", "new_password"]);
          const code = validateOtpCode(parsed.code);
          const newPassword = validatePassword(parsed.new_password);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const userRow = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id, email_hmac, email_enc, locked, locked_at, has_email, has_password FROM users WHERE id = ?").bind(auth.userId).first()
                )
              );
              if (!userRow) return errJson(403, ERR.FORBIDDEN);
              if (userRow.locked) {
                this._setUserLockState(userRow.id, true, Number(userRow.locked_at || now));
                throw new AppError(423, ERR.ACCOUNT_LOCKED);
              }
              const hasEmail = userRow.has_email === void 0 || userRow.has_email === null ? Boolean(userRow.email_enc) : Boolean(userRow.has_email);
              const hasPassword = userRow.has_password === void 0 || userRow.has_password === null ? true : Boolean(userRow.has_password);
              if (!hasEmail || !userRow.email_enc) {
                return errJson(403, ERR.ACCOUNT_EMAIL_REQUIRED);
              }
              if (hasPassword) {
                return errJson(409, ERR.PASSWORD_ALREADY_SET);
              }
              const scopeKey = `set_password:${userRow.id}:${userRow.email_hmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
              const pwHash = await hashPassword(newPassword, keys.authPepperKey, cfg.crypto.pbkdf2Iterations);
              const passwordEnc = await encryptField(keys.dataAesKey, pwHash, userRow.id);
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "UPDATE users SET password_enc = ?, has_password = 1, updated_at = ? WHERE id = ?"
                  ).bind(passwordEnc, now, userRow.id).run()
                )
              );
              this._invalidateUserProfileCache(auth.userId);
              this.ctx.waitUntil(this._broadcastAccountDevicesSync(auth.userId));
              return okJson(ERR.OK, {
                has_email: true,
                has_password: true,
                profile_complete: true
              });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/oauth/bindings" && method === "GET") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_oauth_list:${clientIp}`,
            rateMax: 120,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: false,
            countDailyOp: false
          });
          const platform = resolveOAuthPlatform(url.searchParams.get("platform"), "bind");
          const available = configuredOAuthProviders(cfg, loginOrigin(this.env, url.origin), platform, url.searchParams.get("apple_native") === "1");
          const tracker = new D1UsageTracker();
          try {
            const res = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT provider, created_at FROM user_oauth_identities WHERE user_id = ?"
                ).bind(auth.userId).all()
              )
            );
            const rows = Array.isArray(res?.results) ? res.results : [];
            const bound = Object.fromEntries([...oauthLabels.keys()].map(provider => [provider, false]));
            const bindings = [];
            for (const r of rows) {
              const p = String(r.provider || "").trim().toLowerCase();
              if (oauthLabels.has(p)) {
                bound[p] = true;
                bindings.push({
                  provider: p,
                  bound_at: Number(r.created_at || 0)
                });
              }
            }
            return okJson(ERR.OK, {
              available,
              bound,
              bindings
            });
          } finally {
            this._recordTracker(tracker, false);
          }
        }
        if (pathname === "/api/account/oauth/bind/start" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_oauth_bind:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 4096);
          validateAuthBody(parsed, ["provider", "platform", "apple_native"]);
          const provider = typeof parsed.provider === "string" ? parsed.provider.trim().toLowerCase() : "";
          if (!oauthLabels.has(provider)) {
            return errJson(400, ERR.OAUTH_PROVIDER_INVALID);
          }
          const platform = resolveOAuthPlatform(parsed.platform, "bind");
          const nativeApple = appleNativeSession(provider, platform, parsed.apple_native);
          const provCfg = getOAuthProviderRuntimeConfig(cfg, provider, loginOrigin(this.env, url.origin), platform, nativeApple);
          if (!provCfg.configured) {
            return errJson(503, ERR.OAUTH_NOT_CONFIGURED);
          }
          const tracker = new D1UsageTracker();
          try {
            const ownerProfile = await this._getCachedUserProfile(tracker, keys, auth.userId, false);
            if (!ownerProfile) return errJson(403, ERR.FORBIDDEN);
            if (ownerProfile.locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
            if (!ownerProfile.hasEmail || !ownerProfile.hasPassword) {
              return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
            }
            const existing = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT provider_uid FROM user_oauth_identities WHERE user_id = ? AND provider = ?"
                ).bind(auth.userId, provider).first()
              )
            );
            if (existing?.provider_uid) {
              return errJson(409, ERR.OAUTH_PROVIDER_ALREADY_BOUND);
            }
          } finally {
            this._recordTracker(tracker, false);
          }
          const state = toBase64Url(randomBytes(24));
          const pollSecret = toBase64Url(randomBytes(24));
          const pollSecretHash = await hmacHex(keys.authPepperKey, pollSecret);
          const launchToken = toBase64Url(randomBytes(24));
          const launchTokenHash = nativeApple ? "apple-native" : await hmacHex(keys.authPepperKey, launchToken);
          const browserNonce = toBase64Url(randomBytes(24));
          const browserNonceHash = nativeApple ? "" : await hmacHex(keys.authPepperKey, browserNonce);
          const pkceVerifier = toBase64Url(randomBytes(32));
          const ttlMs = cfg.ttl.oauthLoginMs;
          const expiresAt = now + ttlMs;
          this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE expires_at <= ?", now);
          this._requireCurrentAuthorization(request, auth);
          this.ctx.storage.sql.exec(
            `INSERT INTO oauth_login_sessions (
                        state, provider, platform, intent, bind_user_id, poll_secret_hash,
                        device_id, device_name, os_version, ip,
                        launch_token_hash, browser_nonce_hash, pkce_verifier, web_finish_code_hash, launched,
                        status, result_enc, error_code, created_at, expires_at
                    ) VALUES (?, ?, ?, 'bind', ?, ?, ?, '', '', ?, ?, ?, ?, '', 0, 'pending', NULL, 0, ?, ?)`,
            state,
            provider,
            platform,
            auth.userId,
            pollSecretHash,
            auth.deviceId,
            clientIp,
            launchTokenHash,
            browserNonceHash,
            pkceVerifier,
            now,
            expiresAt
          );
          const authorizeUrl = `${url.origin}/api/auth/oauth/launch?state=${encodeURIComponent(state)}&lt=${encodeURIComponent(launchToken)}`;
          return new Response(JSON.stringify({
            ok: true,
            code: ERR.OK,
            data: {
              provider,
              state,
              poll_secret: pollSecret,
              authorize_url: nativeApple ? "" : authorizeUrl,
              ...(nativeApple && { apple_nonce: await computePkceChallenge("apple:" + pkceVerifier) }),
              ...await googleGrant(provider, platform, provCfg, pkceVerifier),
              poll_url: `${url.origin}/api/auth/oauth/status?state=${encodeURIComponent(state)}`,
              expires_in: Math.floor(ttlMs / 1e3),
              poll_interval_ms: 1200
            }
          }), {
            status: 200,
            headers: {
              ...API_SECURITY_HEADERS,
              "Set-Cookie": formatOAuthBindCookie(state, browserNonce, Math.floor(ttlMs / 1e3))
            }
          });
        }
        if (pathname === "/api/account/oauth/unbind" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_oauth_unbind:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 4096);
          validateAuthBody(parsed, ["provider"]);
          const provider = typeof parsed.provider === "string" ? parsed.provider.trim().toLowerCase() : "";
          if (!oauthLabels.has(provider)) {
            return errJson(400, ERR.OAUTH_PROVIDER_INVALID);
          }
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const ownerProfile = await this._getCachedUserProfile(tracker, keys, auth.userId, false);
              if (!ownerProfile) return errJson(403, ERR.FORBIDDEN);
              if (ownerProfile.locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
              if (!ownerProfile.hasEmail || !ownerProfile.hasPassword) {
                return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              }
              if (provider === "apple") await revokeAppleGrants(this, cfg, keys, auth.userId);
              this._requireCurrentAuthorization(request, auth);
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "DELETE FROM user_oauth_identities WHERE user_id = ? AND provider = ?"
                  ).bind(auth.userId, provider).run()
                )
              );
              return okJson(ERR.OK, {
                provider,
                unbound: true
              });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if ((pathname === "/api/account/lock/send-code" || pathname === "/api/account/unlock/send-code") && method === "POST") {
          const isLock = pathname === "/api/account/lock/send-code";
          const mode = isLock ? "lock" : "unlock";
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `${mode}_send:${clientIp}`,
            rateMax: 15,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: isLock
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, isLock ? ["confirm_email"] : ["confirm_email", "channel"]);
          const confirmEmail = validateEmail(parsed.confirm_email);
          const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
          let channel = "primary";
          if (!isLock && parsed.channel !== void 0 && parsed.channel !== null && parsed.channel !== "") {
            const rawCh = typeof parsed.channel === "string" ? parsed.channel.trim().toLowerCase() : "";
            if (rawCh !== "primary" && rawCh !== "recovery") {
              return errJson(400, ERR.INVALID_INPUT);
            }
            channel = rawCh;
          }
          let expectedEmailHmac = "";
          const tracker = new D1UsageTracker();
          try {
            const user = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, email_hmac, email_enc, recovery_email_hmac, recovery_email_enc, has_recovery_email, locked, locked_at, has_email FROM users WHERE id = ?"
                ).bind(auth.userId).first()
              )
            );
            if (!user) return errJson(403, ERR.FORBIDDEN);
            const currentlyLocked = Boolean(user.locked);
            if (isLock && currentlyLocked) {
              this._setUserLockState(user.id, true, Number(user.locked_at || now));
              return errJson(409, ERR.ACCOUNT_ALREADY_LOCKED);
            }
            if (!isLock && !currentlyLocked) {
              this._setUserLockState(user.id, false, 0);
              return errJson(409, ERR.ACCOUNT_NOT_LOCKED);
            }
            if (channel === "recovery") {
              const hasRec = Boolean(user.has_recovery_email && user.recovery_email_hmac && user.recovery_email_enc);
              if (!hasRec) return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
              expectedEmailHmac = String(user.recovery_email_hmac);
            } else {
              const userHasEmail = user.has_email === void 0 || user.has_email === null ? Boolean(user.email_enc) : Boolean(user.has_email);
              if (!userHasEmail || !user.email_enc) {
                return errJson(403, ERR.ACCOUNT_EMAIL_REQUIRED);
              }
              expectedEmailHmac = String(user.email_hmac || "");
            }
            const checkRes = this._verifyConfirmEmailWithLimit(`auth:${auth.userId}`, confirmEmailHmac, expectedEmailHmac, now);
            if (!checkRes.ok) return errJson(checkRes.status, checkRes.code);
            const otpScopeKey = channel === "recovery" ? `unlock_recovery:${user.id}:${expectedEmailHmac}` : `${mode}:${expectedEmailHmac}`;
            const cd = this._checkOtpCooldown(otpScopeKey, cfg.ttl.otpCooldownMs, now);
            if (!cd.ok) {
              return errJson(429, ERR.OTP_COOLDOWN, {
                "Retry-After": String(cd.retryAfter)
              });
            }
          } finally {
            this._recordTracker(tracker, false);
          }
          return await this._challengeOrExecute(
            url.origin,
            cfg,
            keys,
            isLock ? "account_lock_send_code" : "account_unlock_send_code",
            {
              userId: auth.userId,
              channel,
              expectedEmailHmac
            },
            clientIp,
            now
          );
        }
        if ((pathname === "/api/account/lock/confirm" || pathname === "/api/account/unlock/confirm") && method === "POST") {
          const isLock = pathname === "/api/account/lock/confirm";
          const mode = isLock ? "lock" : "unlock";
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `${mode}_cfm:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: isLock
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, isLock ? ["code"] : ["code", "channel"]);
          const code = validateOtpCode(parsed.code);
          let channel = "primary";
          if (!isLock && parsed.channel !== void 0 && parsed.channel !== null && parsed.channel !== "") {
            const rawCh = typeof parsed.channel === "string" ? parsed.channel.trim().toLowerCase() : "";
            if (rawCh !== "primary" && rawCh !== "recovery") {
              return errJson(400, ERR.INVALID_INPUT);
            }
            channel = rawCh;
          }
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const user = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT id, email_hmac, recovery_email_hmac, has_recovery_email, locked, locked_at FROM users WHERE id = ?").bind(auth.userId).first()
                )
              );
              if (!user) return errJson(403, ERR.FORBIDDEN);
              const currentlyLocked = Boolean(user.locked);
              if (isLock && currentlyLocked) {
                this._setUserLockState(user.id, true, Number(user.locked_at || now));
                return errJson(409, ERR.ACCOUNT_ALREADY_LOCKED);
              }
              if (!isLock && !currentlyLocked) {
                this._setUserLockState(user.id, false, 0);
                return errJson(409, ERR.ACCOUNT_NOT_LOCKED);
              }
              if (channel === "recovery" && !Boolean(user.has_recovery_email && user.recovery_email_hmac)) {
                return errJson(403, ERR.RECOVERY_EMAIL_NOT_SET);
              }
              const scopeKey = channel === "recovery" ? `unlock_recovery:${user.id}:${user.recovery_email_hmac}` : `${mode}:${user.email_hmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
              const nextLockedInt = isLock ? 1 : 0;
              const nextLockedAt = isLock ? now : 0;
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("UPDATE users SET locked = ?, locked_at = ?, updated_at = ? WHERE id = ?").bind(nextLockedInt, nextLockedAt, now, user.id).run()
                )
              );
              this._setUserLockState(user.id, isLock, nextLockedAt);
              this._invalidateUserProfileCache(user.id);
              const onlineIds = this.userOnlineDevices.get(user.id);
              if (onlineIds) {
                for (const devId of onlineIds) {
                  const entry = this.devices.get(devId);
                  if (entry && entry.info.userId === user.id) {
                    entry.info.accountLocked = isLock;
                    entry.ws.serializeAttachment(entry.info);
                  }
                }
              }
              for (const entry of this.offlineDevices.values()) {
                if (entry.info.userId === user.id) {
                  entry.info.accountLocked = isLock;
                  try {
                    entry.ws.serializeAttachment(entry.info);
                  } catch {
                  }
                }
              }
              if (isLock) {
                this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE mobile_user_id = ?", user.id);
                this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE bind_user_id = ?", user.id);
                this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE user_id = ?", user.id);
                await this._terminateSessionsForUser(user.id, { includeHost: false, now });
              }
              return okJson(ERR.OK, {
                account_status: isLock ? "locked" : "active",
                locked: isLock,
                locked_at: isLock ? nextLockedAt : null
              });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/delete" && method === "POST" || pathname === "/api/account" && method === "DELETE") {
          if (!this.policy.deleteAccount) return errJson(403, ERR.FORBIDDEN);
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_del:${clientIp}`,
            rateMax: 10,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password", "confirm"]);
          if (parsed.confirm !== void 0 && typeof parsed.confirm !== "boolean") {
            throw new AppError(400, ERR.INVALID_INPUT);
          }
          if (parsed.confirm === false) {
            throw new AppError(400, ERR.ACCOUNT_DELETE_NOT_CONFIRMED);
          }
          const password = validatePassword(parsed.password);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const user = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "SELECT id, email_hmac, password_enc, locked, locked_at, has_password FROM users WHERE id = ?"
                  ).bind(auth.userId).first()
                )
              );
              if (!user) return errJson(403, ERR.FORBIDDEN);
              if (user.locked) {
                this._setUserLockState(user.id, true, Number(user.locked_at || now));
                throw new AppError(423, ERR.ACCOUNT_LOCKED);
              }
              const userHasPassword = user.has_password === void 0 || user.has_password === null ? Boolean(user.password_enc) : Boolean(user.has_password);
              if (!userHasPassword || !user.password_enc) {
                return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              }
              const storedHash = await decryptField(keys.dataAesKey, user.password_enc, user.id);
              const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
              if (!pwCheck.ok) {
                return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
              }
              await revokeAppleGrants(this, cfg, keys, user.id);
              this._requireCurrentAuthorization(request, auth);
              await this._execD1(
                tracker,
                async () => tracker.recordBatch(
                  await this.env.DB.batch([
                    this.env.DB.prepare("DELETE FROM user_oauth_identities WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM user_devices WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM login_history WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM remote_history WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM quick_launch_apps WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM web_shortcuts WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM user_login_keys WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM user_blacklist WHERE user_id = ? OR blocked_user_id = ?").bind(user.id, user.id),
                    this.env.DB.prepare("DELETE FROM remote_daily_usage WHERE user_id = ?").bind(user.id),
                    this.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id)
                  ], { durable: Boolean(this.env.ACCOUNT_STORAGE?.pool) })
                )
              );
              indexFeedbackName(user.id, "");
              await this._clearDeviceClaimOwner(tracker, user.id, null, now);
              this._detachAllUserSockets(user.id);
              await this._terminateSessionsForUser(user.id, { includeHost: true, now });
              this._purgeDeletedAccountInDo(user.id, String(user.email_hmac));
              return okJson(ERR.OK);
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/2fa/setup/start" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_2fa_start:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password"]);
          const password = validatePassword(parsed.password);
          const tracker = new D1UsageTracker();
          try {
            const user = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, email_enc, username_enc, password_enc, locked, locked_at, has_email, has_password, totp_enabled FROM users WHERE id = ?"
                ).bind(auth.userId).first()
              )
            );
            if (!user) return errJson(403, ERR.FORBIDDEN);
            if (user.locked) {
              this._setUserLockState(user.id, true, Number(user.locked_at || now));
              throw new AppError(423, ERR.ACCOUNT_LOCKED);
            }
            const userHasPassword = user.has_password === void 0 || user.has_password === null ? Boolean(user.password_enc) : Boolean(user.has_password);
            if (!userHasPassword || !user.password_enc) {
              return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
            }
            const storedHash = await decryptField(keys.dataAesKey, user.password_enc, user.id);
            const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
            if (!pwCheck.ok) {
              return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
            }
            if (Boolean(user.totp_enabled)) {
              return errJson(409, ERR.TWO_FA_ALREADY_ENABLED);
            }
            const secret = base32Encode(randomBytes(20));
            const secretEnc = await encryptField(keys.dataAesKey, secret, auth.userId);
            const setupToken = toBase64Url(randomBytes(24));
            const expiresAt = now + TOTP_SETUP_TTL_MS;
            this._requireCurrentAuthorization(request, auth);
            this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE expires_at <= ? OR user_id = ?", now, auth.userId);
            this.ctx.storage.sql.exec(
              "INSERT INTO totp_setup_sessions (setup_token, user_id, secret_enc, attempts, expires_at) VALUES (?, ?, ?, 0, ?)",
              setupToken,
              auth.userId,
              secretEnc,
              expiresAt
            );
            const hasEmail = user.has_email === void 0 || user.has_email === null ? Boolean(user.email_enc) : Boolean(user.has_email);
            let label = "Osmium";
            try {
              if (hasEmail && user.email_enc) {
                const rawEmail = await decryptField(keys.dataAesKey, user.email_enc, user.id);
                label = maskEmailForDisplay(rawEmail) || "Osmium";
              } else if (user.username_enc) {
                label = await decryptField(keys.dataAesKey, user.username_enc, user.id);
              }
            } catch {}
            return okJson(ERR.OK, {
              setup_token: setupToken,
              secret,
              otpauth_uri: buildOtpAuthUri(label, secret),
              expires_in: Math.floor(TOTP_SETUP_TTL_MS / 1e3)
            });
          } finally {
            this._recordTracker(tracker, false);
          }
        }
        if (pathname === "/api/account/2fa/setup/confirm" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_2fa_confirm:${clientIp}`,
            rateMax: 30,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["setup_token", "code"]);
          const setupToken = validateOpaqueId(parsed.setup_token);
          if (typeof parsed.code !== "string") {
            return errJson(400, ERR.INVALID_OTP_FORMAT);
          }
          const code = parsed.code.replace(/\s+/g, "");
          if (!/^\d{6}$/.test(code)) {
            return errJson(400, ERR.INVALID_OTP_FORMAT);
          }
          return await this._withAuthorizedWrite(request, auth, async () => {
            const rows = this.ctx.storage.sql.exec(
              "SELECT * FROM totp_setup_sessions WHERE setup_token = ? AND user_id = ?",
              setupToken,
              auth.userId
            ).toArray();
            if (!rows.length) return errJson(410, ERR.TWO_FA_EXPIRED);
            const setup = rows[0];
            if (Number(setup.expires_at) <= now) {
              this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE setup_token = ?", setupToken);
              return errJson(410, ERR.TWO_FA_EXPIRED);
            }
            let secret;
            try {
              secret = await decryptField(keys.dataAesKey, String(setup.secret_enc), auth.userId);
            } catch {
              return errJson(500, ERR.INTERNAL_ERROR);
            }
            const verifyRes = await verifyTotpCode(secret, code, now, 0);
            if (!verifyRes.ok) {
              const nextAttempts = Number(setup.attempts || 0) + 1;
              if (nextAttempts >= 8) {
                this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE setup_token = ?", setupToken);
                return errJson(410, ERR.TWO_FA_EXPIRED);
              }
              this.ctx.storage.sql.exec("UPDATE totp_setup_sessions SET attempts = ? WHERE setup_token = ?", nextAttempts, setupToken);
              return errJson(400, ERR.TWO_FA_INVALID);
            }
            const tracker = new D1UsageTracker();
            try {
              const ownerProfile = await this._getCachedUserProfile(tracker, keys, auth.userId, true);
              if (!ownerProfile) return errJson(403, ERR.FORBIDDEN);
              if (ownerProfile.locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
              if (ownerProfile.twoFaEnabled) return errJson(409, ERR.TWO_FA_ALREADY_ENABLED);
              const dbSecretEnc = await encryptField(keys.dataAesKey, secret, auth.userId);
              this._requireCurrentAuthorization(request, auth);
              const claimed = this.ctx.storage.sql.exec(
                "DELETE FROM totp_setup_sessions WHERE setup_token = ? AND user_id = ? AND expires_at > ?",
                setupToken, auth.userId, Date.now()
              );
              if (!claimed.rowsWritten) return errJson(410, ERR.TWO_FA_EXPIRED);
              const upd2fa = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "UPDATE users SET totp_enabled = 1, totp_secret_enc = ?, totp_last_step = ?, updated_at = ? WHERE id = ? AND totp_enabled = 0"
                  ).bind(dbSecretEnc, verifyRes.matchedStep, now, auth.userId).run()
                )
              );
              if (!upd2fa?.meta?.changes) {
                return errJson(409, ERR.TWO_FA_ALREADY_ENABLED);
              }
              this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE user_id = ?", auth.userId);
              this._invalidateUserProfileCache(auth.userId);
              return okJson(ERR.OK, { two_fa_enabled: true });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/2fa/remove" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_2fa_rm:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["password"]);
          const password = validatePassword(parsed.password);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const user = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "SELECT id, password_enc, locked, locked_at, has_password, totp_enabled FROM users WHERE id = ?"
                  ).bind(auth.userId).first()
                )
              );
              if (!user) return errJson(403, ERR.FORBIDDEN);
              if (user.locked) {
                this._setUserLockState(user.id, true, Number(user.locked_at || now));
                throw new AppError(423, ERR.ACCOUNT_LOCKED);
              }
              const userHasPassword = user.has_password === void 0 || user.has_password === null ? Boolean(user.password_enc) : Boolean(user.has_password);
              if (!userHasPassword || !user.password_enc) {
                return errJson(403, ERR.ACCOUNT_PROFILE_INCOMPLETE);
              }
              const storedHash = await decryptField(keys.dataAesKey, user.password_enc, user.id);
              const pwCheck = await this._verifyAccountPasswordWithLimit(auth.userId, password, storedHash, keys.authPepperKey, now);
              if (!pwCheck.ok) {
                return errJson(pwCheck.status, pwCheck.code, pwCheck.retryAfterSec ? { "Retry-After": String(pwCheck.retryAfterSec) } : {});
              }
              if (!Boolean(user.totp_enabled)) {
                return errJson(409, ERR.TWO_FA_NOT_ENABLED);
              }
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = 0, updated_at = ? WHERE id = ?"
                  ).bind(now, auth.userId).run()
                )
              );
              this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE user_id = ?", auth.userId);
              this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE user_id = ?", auth.userId);
              this._invalidateUserProfileCache(auth.userId);
              forgetPhone(this, auth.userId);
              return okJson(ERR.OK, { two_fa_enabled: false });
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/login-tickets/create" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: "acct_login_ticket_create:" + clientIp,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true,
            allowWebScope: true
          });
          const { parsed } = await readJsonBody(request, 4096);
          validateAuthBody(parsed, ["token_scope", "platform", "state", "code", "device_id", "device_name", "os_version", "device_secret"]);
          if (!acceptedAgreements(request.headers)) return errJson(428, ERR.AGREEMENTS_REQUIRED);
          const tracker = new D1UsageTracker();
          try {
            return await this._withAuthorizedWrite(request, auth, async () =>
              this._createLoginTicket(tracker, keys, auth, parsed, clientIp)
            );
          } finally {
            this._recordTracker(tracker, false);
          }
        }
        if (pathname === "/api/account/login-keys" && method === "GET") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_keys_list:${clientIp}`,
            rateMax: 120,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: false,
            countDailyOp: false
          });
          const tracker = new D1UsageTracker();
          try {
            const rows = await this._execD1(
              tracker,
              async () => tracker.recordResult(
                await this.env.DB.prepare(
                  "SELECT id, name_enc, key_prefix, created_at, last_used_at FROM user_login_keys WHERE user_id = ? ORDER BY created_at DESC"
                ).bind(auth.userId).all()
              )
            );
            const list = [];
            for (const r of rows?.results || []) {
              if (r.key_prefix === passkeyPrefix) {
                const data = JSON.parse(await decryptField(keys.dataAesKey, r.name_enc, auth.userId + ":" + r.id));
                list.push({ id: String(r.id), name: data.name, key_prefix: passkeyPrefix, kind: "passkey",
                  created_at: Number(r.created_at), last_used_at: Number(r.last_used_at) });
                continue;
              }
              let name = t(cfg.locale, "loginKey");
              try {
                name = await decryptField(keys.dataAesKey, r.name_enc, auth.userId);
              } catch {}
              list.push({
                id: String(r.id),
                name,
                key_prefix: String(r.key_prefix || ""),
                created_at: Number(r.created_at || 0),
                last_used_at: Number(r.last_used_at || 0)
              });
            }
            return okJson(ERR.OK, {
              keys: list,
              max_keys: LOGIN_KEY_MAX_COUNT
            });
          } finally {
            this._recordTracker(tracker, false);
          }
        }
        if (pathname === "/api/account/login-keys/send-code" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_keys_code:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["confirm_email"]);
          const confirmEmail = validateEmail(parsed.confirm_email);
          const confirmEmailHmac = await hmacHex(keys.emailHmacKey, confirmEmail);
          const tracker = new D1UsageTracker();
          try {
            const profile = await this._getCachedUserProfile(tracker, keys, auth.userId, true);
            if (!profile) return errJson(403, ERR.FORBIDDEN);
            if (profile.locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
            if (!profile.hasEmail || !profile.email) {
              return errJson(403, ERR.ACCOUNT_EMAIL_REQUIRED);
            }
            const checkRes = this._verifyConfirmEmailWithLimit(`auth:${auth.userId}`, confirmEmailHmac, profile.emailHmac, now);
            if (!checkRes.ok) return errJson(checkRes.status, checkRes.code);
            const scopeKey = `login_key:${profile.id}:${profile.emailHmac}`;
            const cd = this._checkOtpCooldown(scopeKey, cfg.ttl.otpCooldownMs, now);
            if (!cd.ok) {
              return errJson(429, ERR.OTP_COOLDOWN, {
                "Retry-After": String(cd.retryAfter)
              });
            }
            return await this._challengeOrExecute(
              url.origin,
              cfg,
              keys,
              "login_key_send_code",
              { userId: auth.userId, expectedEmailHmac: profile.emailHmac },
              clientIp,
              now
            );
          } finally {
            this._recordTracker(tracker, false);
          }
        }
        if (pathname === "/api/account/login-keys/create" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_keys_create:${clientIp}`,
            rateMax: 20,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 8192);
          validateAuthBody(parsed, ["code", "name"]);
          const code = validateOtpCode(parsed.code);
          const keyName = sanitizeLoginKeyName(parsed.name, cfg.locale);
          return await this._withAuthorizedWrite(request, auth, async () => {
            const tracker = new D1UsageTracker();
            try {
              const profile = await this._getCachedUserProfile(tracker, keys, auth.userId, true);
              if (!profile) return errJson(403, ERR.FORBIDDEN);
              if (profile.locked) throw new AppError(423, ERR.ACCOUNT_LOCKED);
              if (!profile.hasEmail || !profile.email) {
                return errJson(403, ERR.ACCOUNT_EMAIL_REQUIRED);
              }
              const scopeKey = `login_key:${profile.id}:${profile.emailHmac}`;
              const codeHash = await hmacHex(keys.authPepperKey, `${scopeKey}:${code}`);
              const otpCheck = this._verifyAndConsumeOtp(scopeKey, codeHash, now);
              if (!otpCheck.ok) return errJson(otpCheck.status, otpCheck.code);
              const cntRow = await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("SELECT COUNT(*) AS cnt FROM user_login_keys WHERE user_id = ?").bind(auth.userId).first()
                )
              );
              if (Number(cntRow?.cnt || 0) >= LOGIN_KEY_MAX_COUNT) {
                return errJson(403, ERR.LOGIN_KEY_LIMIT_EXCEEDED);
              }
              const id = crypto.randomUUID();
              const rawLoginKey = `osmk_${toBase64Url(randomBytes(32))}`;
              const keyHmac = await hmacHex(keys.authPepperKey, rawLoginKey);
              const keyPrefix = `${rawLoginKey.slice(0, 11)}...${rawLoginKey.slice(-4)}`;
              const nameEnc = await encryptField(keys.dataAesKey, keyName, auth.userId);
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare(
                    "INSERT INTO user_login_keys (id, user_id, name_enc, key_hmac, key_prefix, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, 0)"
                  ).bind(id, auth.userId, nameEnc, keyHmac, keyPrefix, now).run()
                )
              );
              return okJson(ERR.OK, {
                id,
                name: keyName,
                key_prefix: keyPrefix,
                login_key: rawLoginKey,
                created_at: now,
                last_used_at: 0
              }, 201);
            } finally {
              this._recordTracker(tracker, false);
            }
          });
        }
        if (pathname === "/api/account/login-keys/delete" && method === "POST") {
          const auth = this._authorizeSecurityOp(request, cfg, {
            rateKey: `acct_keys_del:${clientIp}`,
            rateMax: 60,
            rateWindowMs: 15 * 6e4,
            requireUnlocked: true
          });
          const {
            parsed
          } = await readJsonBody(request, 4096);
          validateAuthBody(parsed, ["id"]);
          const keyId = typeof parsed.id === "string" ? parsed.id.trim() : "";
          if (!keyId || keyId.length > 64) {
            return errJson(400, ERR.INVALID_INPUT);
          }
          const tracker = new D1UsageTracker();
          try {
            return await this._withAuthorizedWrite(request, auth, async () => {
              await this._execD1(
                tracker,
                async () => tracker.recordResult(
                  await this.env.DB.prepare("DELETE FROM user_login_keys WHERE id = ? AND user_id = ?").bind(keyId, auth.userId).run()
                )
              );
              return okJson(ERR.OK, { deleted: true });
            });
          } finally {
            this._recordTracker(tracker, false);
          }
        }
      }
      return null;
    },

    _purgeDeletedAccountInDo(userId, emailHmac) {
      this.env.LANGUAGE_PREFERENCES?.remove("account", userId);
      this.ctx.storage.sql.exec("DELETE FROM system_kv WHERE k=?", "steam-launch:v1:" + userId);
      this._revokeAllUserLtokens(userId);
      this._deleteAllSeenUserDevices(userId);
      this.userWriteLockMap.delete(userId);
      this._setUserLockState(userId, false, 0);
      this._invalidateUserDevicesCache(userId);
      this._invalidateUserProfileCache(userId);
      this.ctx.storage.sql.exec("DELETE FROM user_daily_quotas WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM totp_setup_sessions WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM two_fa_login_sessions WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM recovery_lookup_sessions WHERE user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM qr_login_sessions WHERE mobile_user_id = ?", userId);
      this.ctx.storage.sql.exec("DELETE FROM oauth_login_sessions WHERE bind_user_id = ?", userId);
      this.ctx.storage.sql.exec(
        "DELETE FROM otp_codes WHERE scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ? OR scope_key LIKE ?",
        `change_email:${userId}:%`,
        `set_password:${userId}:%`,
        `login_key:${userId}:%`,
        `bind_recovery:${userId}:%`,
        `remove_recovery:${userId}:%`,
        `reset_pwd:${userId}:%`,
        `recovery_login:${userId}:%`,
        `unlock_recovery:${userId}:%`
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM account_action_cooldowns WHERE scope_key IN (?, ?, ?, ?, ?)",
        `username:${userId}`,
        `avatar:${userId}`,
        `email:${userId}`,
        `recovery_email:${userId}`,
        `reset_user:${userId}`
      );
      if (this.confirmEmailFailMap) {
        this.confirmEmailFailMap.delete(`auth:${userId}`);
        const recPrefix = `rec:${userId}:`;
        for (const k of Array.from(this.confirmEmailFailMap.keys())) {
          if (k.startsWith(recPrefix)) this.confirmEmailFailMap.delete(k);
        }
      }
      if (emailHmac) {
        this.ctx.storage.sql.exec(
          "DELETE FROM otp_codes WHERE scope_key IN (?, ?, ?, ?, ?)",
          `lock:${emailHmac}`,
          `unlock:${emailHmac}`,
          `reset:${emailHmac}`,
          `register:${emailHmac}`,
          `login_key:${userId}:${emailHmac}`
        );
        this._deleteDoActionCooldown(`reset_email:${emailHmac}`);
      }
    },

    async _resolveWsAuthenticatedUser(tracker, ltoken, fallbackUserId, fallbackDeviceId) {
      const now = Date.now();
      let userId = null;
      let tokenScope = "client";
      const explicitToken = typeof ltoken === "string" ? ltoken.trim() : "";
      if (explicitToken) {
        const sess = this._validateLtokenSession(explicitToken, now);
        if (sess.ok && (!fallbackDeviceId || sess.deviceId === "000000" || sess.deviceId === fallbackDeviceId)) {
          userId = sess.userId;
          tokenScope = sess.scope;
        } else {
          return null;
        }
      }
      if (!userId && !explicitToken && fallbackUserId && fallbackDeviceId) {
        const key = `${fallbackUserId}:${fallbackDeviceId}`;
        const cachedTok = this.userDeviceLtokenMap.get(key);
        if (cachedTok) {
          const sess = this._validateLtokenSession(cachedTok, now);
          if (sess.ok) {
            userId = sess.userId;
            tokenScope = sess.scope;
          }
        } else {
          const rows = this.ctx.storage.sql.exec(
            "SELECT ltoken, expires_at, token_scope FROM ltoken_sessions WHERE user_id = ? AND device_id = ? AND expires_at > ?",
            fallbackUserId,
            fallbackDeviceId,
            now
          ).toArray();
          if (rows.length) {
            userId = fallbackUserId;
            tokenScope = String(rows[0].token_scope || "client") === "web" || String(rows[0].ltoken || "").startsWith("wlt_") ? "web" : "client";
          }
        }
      }
      if (!userId) return null;
      let cfg;
      try {
        cfg = getConfig(this.env);
      } catch {
        return null;
      }
      const keys = await getKeyRing(cfg.appSecret);
      const profile = await this._getCachedUserProfile(tracker, keys, userId, false);
      if (!profile) return null;
      const lockState = this._getUserLockState(userId);
      return {
        id: profile.id,
        username: profile.username,
        locked: lockState.locked || profile.locked,
        tokenScope
      };
    }
  };
  return { helpers: { DEFAULT_DAILY_CAPTCHA_STEP, base32Encode, buildOtpAuthUri, decryptField, encryptField, generateRandomToken, generateToken, getConfig, getKeyRing, hmacHex, maskEmailForDisplay, maskIpForDisplay, normalizeDeviceSecret, provisionAppAccount, randomBytes, registrationEnabled, sendCommunityOfflineNotice, sendCommunityUpgradeNotice, sendCommunityVerification, sendLayoutShareEmail, sendReleaseEmail, verifySmtpConnection, timingSafeEqualStr, validateAuthBody, validateEmail, verifyGeetestV4, verifyTotpCode }, methods };
}
