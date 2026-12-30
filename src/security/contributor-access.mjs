import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { contributorCredentials, hashContributorPassword } from "./contributor-accounts.mjs";
import { passwordMatchesAccount } from "./password-policy.mjs";
import { readServicePolicy } from "../service-policy.mjs";
import { REGISTRATION_LIMIT_MESSAGE } from "../registration-quota.mjs";
import { sqliteTransaction } from "../storage-records.mjs";
import { readServiceText } from "../hot/shared.mjs";

const cookie = "__Host-osmium-contributor";
const ttl = 12 * 3_600_000;
const resetOtpLifetime = 600_000;
const resetMailLimit = 8;
const digest = value => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("hex");

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.byteLength === bufB.byteLength && timingSafeEqual(bufA, bufB);
}

async function body(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) throw new Error("请求格式无效");
  const cl = req.headers["content-length"];
  if (cl !== undefined) {
    const declared = Number(cl);
    if (!Number.isFinite(declared) || declared < 0 || declared > 8192) throw new Error("请求体过大");
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 8192) throw new Error("请求体过大");
    chunks.push(chunk);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString());
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("请求格式无效");
  return parsed;
}

export function createContributorAccess(relay, env, origin, { sendCommunityVerification, verifyCaptcha, alternateOrigins = [], state = {} }) {
  const { db } = relay;
  const origins = new Map([origin, ...alternateOrigins].map(url => [url.origin, url]));
  const getPolicy = () => env.RUNTIME_SETTINGS?.policy ?? readServicePolicy(env);
  const canSend = policy => policy.sendEmailCodes && (env.SMTP_UPSTREAM_ROUTER || env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
  const siteKey = () => env.CONTRIBUTOR_TURNSTILE_SITE_KEY ?? "";
  const turnstileReady = () => Boolean(siteKey() && env.CONTRIBUTOR_TURNSTILE_SECRET_KEY);
  const captchaId = () => env.GEETEST_CAPTCHA_ID?.trim() || "";
  const captchaReady = () => Boolean(captchaId() && env.GEETEST_CAPTCHA_KEY?.trim());
  const canRegister = policy => Boolean(policy.registration &&
    captchaReady() && (!policy.verifyEmail || canSend(policy)));
  const canResetPassword = policy => Boolean(captchaReady() && canSend(policy));
  const rate = state.rate ??= new Map();
  const creatingNodes = state.creatingNodes ??= new Set();
  const resettingPasswords = state.resettingPasswords ??= new Set();
  state.resetMailPending ??= 0;
  state.passwordJobs ??= 0;
  async function passwordHash(...args) {
    if (state.passwordJobs >= 8) return null;
    state.passwordJobs++;
    try {
      return await hashContributorPassword(...args);
    } finally {
      state.passwordJobs--;
    }
  }
  function allow(key, limit, duration) {
    const now = Date.now();
    let window = rate.get(key);
    if (!window || window.end <= now) {
      if (rate.size >= 50_000 && !rate.has(key)) return false;
      rate.set(key, window = { end: now + duration, count: 0 });
    }
    return ++window.count <= limit;
  }
  state.cleanup ??= setInterval(() => {
    const now = Date.now();
    for (const [key, window] of rate) if (window.end <= now) rate.delete(key);
    db.prepare("DELETE FROM contributor_sessions WHERE expires<=?").run(now);
    db.prepare("DELETE FROM contributor_otps WHERE expires<=?").run(now);
    db.prepare("DELETE FROM contributor_password_reset_otps WHERE expires<=?").run(now);
    db.prepare("DELETE FROM contributor_node_otps WHERE expires<=?").run(now);
  }, 60_000).unref();

  async function human(token, ip, action, hostname) {
    const captchaSecret = env.CONTRIBUTOR_TURNSTILE_SECRET_KEY;
    if (!siteKey() || !captchaSecret || typeof token !== "string" || !token || token.length > 2048) return false;
    try {
      const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST", body: new URLSearchParams({ secret: captchaSecret, response: token, remoteip: ip }),
        redirect: "error", signal: AbortSignal.timeout(5000)
      });
    const verified = JSON.parse(await readServiceText(response));
      return verified.success === true && verified.hostname === hostname && verified.action === action;
    } catch { return false; }
  }

  async function verifyAuthCaptcha(proof) {
    if (!captchaReady()) return 503;
    if (!proof || typeof proof !== "object" || Array.isArray(proof)) return 403;
    try {
      await verifyCaptcha(captchaId(), env.GEETEST_CAPTCHA_KEY.trim(), proof);
      return 200;
    } catch (error) { return error?.status === 403 ? 403 : 503; }
  }

  async function verifyNodeCaptcha(proof, ip, action, hostname) {
    if (!captchaReady() && !turnstileReady()) return 503;
    if (captchaReady() && proof && typeof proof === "object" && !Array.isArray(proof)) {
      return verifyAuthCaptcha(proof);
    }
    if (turnstileReady() && typeof proof === "string" && proof.length > 0) {
      return (await human(proof, ip, action, hostname)) ? 200 : 403;
    }
    return 403;
  }

  function identify(req, now) {
    const cookies = (req.headers.cookie ?? "").split(";").map(value => value.trim())
      .filter(value => value.startsWith(cookie + "="));
    const sent = cookies.length === 1 && cookies[0].slice(cookie.length + 1);
    if (!sent || !/^[a-f0-9]{64}$/.test(sent)) return {};
    const token = sent && digest(sent);
    const account = token && db.prepare(`SELECT a.id,a.email FROM contributor_sessions s INNER JOIN contributor_accounts a
      ON a.id=s.owner WHERE s.token=? AND s.expires>?`).get(token, now);
    return { token, account };
  }

  function resetCodeHash(account, nonce, code) {
    return createHmac("sha256", relay.maskKey)
      .update(JSON.stringify(["contributor-password-reset", account.id, account.password, nonce, code])).digest("hex");
  }

  async function deliverPasswordResetCode(email, receipt) {
    const user = db.prepare("SELECT id,email,password FROM contributor_accounts WHERE email=?").get(email);
    if (!user || !canSend(getPolicy())) {
      if (receipt) env.MAIL_RECEIPTS.finish(receipt.id, "closed");
      return;
    }
    const nonce = randomUUID();
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    db.prepare(`INSERT INTO contributor_password_reset_otps(owner,nonce,code,expires) VALUES(?,?,?,?)
      ON CONFLICT(owner) DO UPDATE SET nonce=excluded.nonce,code=excluded.code,expires=excluded.expires,attempts=0`)
      .run(user.id, nonce, resetCodeHash(user, nonce, code), Date.now() + resetOtpLifetime);
    try {
      await sendCommunityVerification(env, user.email, code, "password_reset", receipt);
    } catch (error) {
      db.prepare("DELETE FROM contributor_password_reset_otps WHERE owner=? AND nonce=?").run(user.id, nonce);
      throw error;
    }
  }

  async function confirmPasswordReset(email, password, code) {
    const user = db.prepare("SELECT id,password FROM contributor_accounts WHERE email=?").get(email);
    if (!user || resettingPasswords.has(user.id)) return null;
    const now = Date.now();
    const otp = db.prepare(`SELECT nonce,code FROM contributor_password_reset_otps
      WHERE owner=? AND expires>? AND attempts<5`).get(user.id, now);
    if (!otp) return null;
    const attempted = db.prepare(`UPDATE contributor_password_reset_otps SET attempts=attempts+1
      WHERE owner=? AND nonce=? AND expires>? AND attempts<5`).run(user.id, otp.nonce, now);
    if (!attempted.changes || !same(otp.code, resetCodeHash(user, otp.nonce, code))) return null;

    resettingPasswords.add(user.id);
    try {
      const encoded = await passwordHash(password);
      if (!encoded) return null;
      return sqliteTransaction(db, () => {
        const consumed = db.prepare(`DELETE FROM contributor_password_reset_otps
          WHERE owner=? AND nonce=? AND expires>? AND EXISTS (
            SELECT 1 FROM contributor_accounts WHERE id=? AND password=?
          )`).run(user.id, otp.nonce, Date.now(), user.id, user.password);
        if (!consumed.changes) return null;
        db.prepare("UPDATE contributor_accounts SET password=? WHERE id=?").run(encoded, user.id);
        db.prepare("DELETE FROM contributor_sessions WHERE owner=?").run(user.id);
        db.prepare("DELETE FROM contributor_node_otps WHERE owner=?").run(user.id);
        relay.audit(user.id, "password_reset");
        return user.id;
      });
    } finally {
      resettingPasswords.delete(user.id);
    }
  }

  async function post(req, res, { path, ip, now, send, fail, respond }) {
    const requestOrigin = origins.get(req.headers.origin);
    if (req.method !== "POST" || !requestOrigin || req.headers.host?.toLowerCase() !== requestOrigin.host ||
        (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))) return fail(403);
    if (!allow(`post:${ip}`, 45, 60_000)) return fail(429);
    let data;
    try { data = await body(req); } catch { return fail(400); }
    if (path === "/api/email/delivery") {
      return send(200, { ok: true, state: env.MAIL_RECEIPTS?.status(data?.token) ?? "expired" });
    }
    const { email, password, validEmail } = contributorCredentials(data);
    const { token, account } = identify(req, Date.now());
    const authorized = () => Boolean(account && identify(req, Date.now()).account?.id === account.id);
    const policy = getPolicy();
    const quotaExceeded = () => send(429, { code: "CP-4026", message: REGISTRATION_LIMIT_MESSAGE });
    const otpHash = code => createHmac("sha256", relay.maskKey).update(JSON.stringify(["contributor-otp", email, code])).digest("hex");

    if (path === "/api/password-reset/send-code") {
      if (!policy.sendEmailCodes) return fail(403);
      if (!canResetPassword(policy)) return fail(503);
      if (!validEmail) return fail(400);
      if (!allow(`reset-send-ip:${ip}`, 8, 600_000)) return fail(429);
      const verification = await verifyAuthCaptcha(data.captcha);
      if (verification !== 200) return fail(verification);
      if (state.resetMailPending >= resetMailLimit) return fail(503);
      if (!allow(`reset-send-email:${digest(email)}`, 1, 60_000)) return fail(429);
      const receipt = env.MAIL_RECEIPTS?.issue(600, true);
      state.resetMailPending++;
      setImmediate(() => {
        void deliverPasswordResetCode(email, receipt).catch(() => {
          console.warn("[contributor] Password reset code delivery failed");
        }).finally(() => { state.resetMailPending--; });
      });
      return send(202, { ok: true, delivery: receipt?.client });
    }
    if (path === "/api/password-reset/confirm") {
      if (!validEmail || !password || typeof data.code !== "string" || !/^\d{6}$/.test(data.code)) return fail(400);
      if (passwordMatchesAccount(password, email)) return send(400, { code: "CP-1015" });
      if (!allow(`reset-confirm-ip:${ip}`, 16, 600_000)) return fail(429);
      const verification = await verifyAuthCaptcha(data.captcha);
      if (verification !== 200) return fail(verification);
      const owner = await confirmPasswordReset(email, password, data.code);
      if (!owner) return fail(400);
      if (account?.id === owner) {
        res.setHeader("Set-Cookie", `${cookie}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
      }
      return send(200, { ok: true });
    }
    if (path === "/api/send-code") {
      if (!policy.registration || !policy.sendEmailCodes) return fail(403);
      if (env.REGISTRATION_QUOTA?.exhausted) return quotaExceeded();
      if (!canRegister(policy) || !canSend(policy)) return fail(503);
      if (!validEmail) return fail(400);
      if (!allow(`otp-ip:${ip}`, 8, 600_000)) return fail(429);
      const verification = await verifyAuthCaptcha(data.captcha);
      if (verification !== 200) return fail(verification);
      if (env.REGISTRATION_QUOTA?.exhausted) return quotaExceeded();
      if (!allow(`otp-email:${digest(email)}`, 1, 60_000)) return fail(429);
      const receipt = env.MAIL_RECEIPTS?.issue(600, true);
      if (!db.prepare("SELECT 1 FROM contributor_accounts WHERE email=?").get(email)) {
        const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
        const hash = otpHash(code);
        db.prepare("INSERT OR REPLACE INTO contributor_otps VALUES(?,?,?,0)").run(email, hash, now + 600_000);
        try { await sendCommunityVerification(env, email, code, "register", receipt); }
        catch (error) {
          db.prepare("DELETE FROM contributor_otps WHERE email=? AND code=?").run(email, hash);
          if (!receipt || error.code !== 5008) return fail(503);
        }
      } else if (receipt) env.MAIL_RECEIPTS.finish(receipt.id, "closed");
      return send(200, { ok: true, delivery: receipt?.client });
    }
    if (path === "/api/register") {
      if (!policy.registration) return fail(403);
      if (!policy.verifyEmail && env.REGISTRATION_QUOTA?.exhausted) return quotaExceeded();
      if (!canRegister(policy)) return fail(503);
      if (!validEmail || !password) return fail(400);
      if (passwordMatchesAccount(password, email)) return send(400, { code: "CP-1015" });
      let otp;
      if (policy.verifyEmail) {
        if (typeof data.code !== "string" || !/^\d{6}$/.test(data.code)) return fail(400);
        otp = db.prepare("SELECT * FROM contributor_otps WHERE email=?").get(email);
        if (!otp || otp.expires <= now || otp.attempts >= 5) {
          return env.REGISTRATION_QUOTA?.exhausted ? quotaExceeded() : fail(400);
        }
      }
      const verification = await verifyAuthCaptcha(data.captcha);
      if (verification !== 200) return fail(verification);
      if (otp) {
        const attempted = db.prepare("UPDATE contributor_otps SET attempts=attempts+1 WHERE email=? AND code=? AND expires>? AND attempts<5")
          .run(email, otp.code, Date.now());
        if (!attempted.changes || !same(otp.code, otpHash(data.code))) return fail(400);
      }
      const encoded = await passwordHash(password);
      if (!encoded) return fail(503);
      if (!otp && env.REGISTRATION_QUOTA?.exhausted) return quotaExceeded();
      const id = randomUUID();
      if (otp && !db.prepare("DELETE FROM contributor_otps WHERE email=? AND code=? AND expires>?").run(email, otp.code, Date.now()).changes ||
          !db.prepare("INSERT INTO contributor_accounts VALUES(?,?,?) ON CONFLICT DO NOTHING").run(id, email, encoded).changes) {
        return fail(400);
      }
      relay.audit(id, "account_registered");
      return send(201, { ok: true });
    }
    if (path === "/api/login") {
      if (!validEmail || !password) return fail(401);
      if (!allow(`login-ip:${ip}`, 16, 600_000)) return fail(429);
      const verification = await verifyAuthCaptcha(data.captcha);
      if (verification !== 200) return fail(verification);
      if (!allow(`login-email:${digest(email)}`, 8, 600_000)) return fail(429);
      const user = db.prepare("SELECT * FROM contributor_accounts WHERE email=?").get(email);
      const expected = user?.password ?? `${"0".repeat(32)}:${"0".repeat(128)}`;
      const actual = await passwordHash(password, expected.split(":")[0]);
      if (!actual) return fail(503);
      if (!same(actual, expected) || !user ||
          db.prepare("SELECT password FROM contributor_accounts WHERE id=?").get(user.id)?.password !== expected) {
        if (user) relay.audit(user.id, "login_failed");
        return fail(401);
      }
      if (token) db.prepare("DELETE FROM contributor_sessions WHERE token=?").run(token);
      const session = secret();
      db.prepare("INSERT INTO contributor_sessions VALUES(?,?,?)").run(digest(session), user.id, now + ttl);
      res.setHeader("Set-Cookie", `${cookie}=${session}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ttl / 1000}`);
      relay.audit(user.id, "login");
      return send(200, { ok: true });
    }
    if (!account) return fail(401);
    if (path === "/api/logout") {
      db.prepare("DELETE FROM contributor_sessions WHERE token=?").run(token);
      res.setHeader("Set-Cookie", `${cookie}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
      relay.audit(account.id, "logout");
      return send(200, { ok: true });
    }

    const nodeOtpHash = code => createHmac("sha256", relay.maskKey)
      .update(JSON.stringify(["contributor-node-otp", account.id, account.email, code])).digest("hex");

    if (path === "/api/nodes/send-code") {
      if (!policy.sendEmailCodes) return fail(403);
      if (!canSend(policy)) return fail(503);
      if (!allow(`node-otp-ip:${ip}`, 10, 600_000)) return fail(429);
      const verification = await verifyNodeCaptcha(data.captcha, ip, "create_node", requestOrigin.hostname);
      if (verification !== 200) return fail(verification);
      if (!authorized()) return fail(401);
      if (!allow(`node-otp-acct:${account.id}`, 1, 60_000)) return fail(429);
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const hash = nodeOtpHash(code);
      db.prepare("INSERT OR REPLACE INTO contributor_node_otps VALUES(?,?,?,0)").run(account.id, hash, now + 600_000);
      const receipt = env.MAIL_RECEIPTS?.issue();
      try { await sendCommunityVerification(env, account.email, code, "node_create", receipt); }
      catch (error) {
        db.prepare("DELETE FROM contributor_node_otps WHERE owner=? AND code=?").run(account.id, hash);
        if (!receipt || error.code !== 5008) return fail(503);
      }
      return send(200, { ok: true, delivery: receipt?.client });
    }
    if (path === "/api/nodes") {
      if (!allow(`create:${account.id}`, 10, 600_000)) return fail(429);
      if (typeof data.code !== "string" || !/^\d{6}$/.test(data.code)) return fail(400);
      const otp = db.prepare("SELECT * FROM contributor_node_otps WHERE owner=?").get(account.id);
      if (!otp || otp.expires <= now || otp.attempts >= 5) return fail(400);
      const verification = await verifyNodeCaptcha(data.captcha, ip, "create_node", requestOrigin.hostname);
      if (verification !== 200) return fail(verification);
      if (!authorized()) return fail(401);
      const attempted = db.prepare("UPDATE contributor_node_otps SET attempts=attempts+1 WHERE owner=? AND code=? AND expires>? AND attempts<5")
        .run(account.id, otp.code, Date.now());
      if (!attempted.changes || !same(otp.code, nodeOtpHash(data.code))) return fail(400);
      if (creatingNodes.has(account.id)) return fail(409);
      creatingNodes.add(account.id);
      try {
        const valid = () => authorized() && Boolean(db.prepare(
          "SELECT 1 FROM contributor_node_otps WHERE owner=? AND code=? AND expires>?"
        ).get(account.id, otp.code, Date.now()));
        if (await respond("create", account.id, data, valid)) {
          db.prepare("DELETE FROM contributor_node_otps WHERE owner=? AND code=?").run(account.id, otp.code);
        }
      } finally {
        creatingNodes.delete(account.id);
      }
      return;
    }
    if (path === "/api/nodes/edit") {
      if (!allow(`edit:${account.id}`, 24, 600_000)) return fail(429);
      return respond("edit", account.id, data, authorized);
    }
    if (path === "/api/nodes/bandwidth") {
      if (!allow(`bandwidth:${account.id}`, 24, 600_000)) return fail(429);
      return respond("bandwidth", account.id, data);
    }
    if (path === "/api/nodes/pause") {
      if (!allow(`pause:${account.id}`, 24, 600_000)) return fail(429);
      return respond("pause", account.id, data);
    }
    if (path === "/api/nodes/remove") {
      if (!allow(`remove:${account.id}`, 8, 600_000)) return fail(429);
      const user = db.prepare("SELECT password FROM contributor_accounts WHERE id=?").get(account.id);
      if (!password || !user || !same(await passwordHash(password, user.password.split(":")[0]), user.password)) {
        return fail(403);
      }
      if (!authorized()) return fail(401);
      return typeof data.id === "string" ? respond("remove", account.id, data.id) : fail(404);
    }

    return fail(404);
  }

  return {
    identify,
    post,
    loginConfig() {
      const policy = getPolicy();
      const registration = canRegister(policy);
      return { canRegister: registration, canResetPassword: canResetPassword(policy),
        ...(captchaReady() ? { captchaId: captchaId() } : {}),
        ...(registration ? { verifyEmail: policy.verifyEmail } : {}) };
    },
    dashboardConfig: account => ({
      email: account.email,
      siteKey: turnstileReady() ? siteKey() : "",
      captchaId: captchaReady() ? captchaId() : "",
      canSendCode: Boolean(canSend(getPolicy()))
    }),
    allowRead: ip => allow(`get:${ip}`, 180, 60_000),
    allowDownload: ip => allow(`download:${ip}`, 20, 60_000),
    close: () => clearInterval(state.cleanup)
  };
}
