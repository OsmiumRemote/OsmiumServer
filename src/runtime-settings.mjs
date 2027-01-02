import { logFailure } from "./relay-observation.mjs";
import { liveKeys } from "./hot/config.mjs";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "dotenv";
import { readServicePolicy } from "./service-policy.mjs";

const fields = [
  ["OSMIUM_REGISTRATION_ENABLED", "开放注册", "boolean", "registration"],
  ["OSMIUM_CAPTCHA_ENABLED", "启用人机验证", "boolean", "captcha"],
  ["OSMIUM_EMAIL_VERIFICATION_ENABLED", "注册时验证邮箱", "boolean", "verifyEmail"],
  ["OSMIUM_EMAIL_CODES_ENABLED", "发送邮件验证码", "boolean", "sendEmailCodes"],
  ["OSMIUM_ACCOUNT_DELETION_ENABLED", "允许账户注销", "boolean", "deleteAccount"],
  ["OSMIUM_MAX_ONLINE_USERS", "最高在线人数（0为不限）", "integer", "maxOnlineUsers"],
  ["OSMIUM_REGISTERED_CONTROLLER_ENABLED", "允许已登录用户主控", "boolean", "controllers"],
  ["OSMIUM_GUEST_CONTROLLER_ENABLED", "允许访客主控", "boolean", "guestControllers"],
  ["OSMIUM_REGISTERED_HOST_ENABLED", "允许已登录用户被控", "boolean", "hosts"],
  ["OSMIUM_GUEST_HOST_ENABLED", "允许访客被控", "boolean", "guestHosts"],
  ["OSMIUM_RELAY_ENABLED", "开放中转", "boolean", "relay"],
  ["OSMIUM_HOLE_PUNCH_ENABLED", "开放打洞直连", "boolean", "direct"],
  ["RELAY_GEO_WEIGHTS_JSON", "IP归属地评分权重", "text"],
  ["RELAY_ROUTING_PILOT_PERCENT", "路由试用百分比", "text"],
  ["OSMIUM_STUN_HOST", "STUN主机", "text"],
  ["OSMIUM_STUN_PORT", "STUN端口", "port"],
  ["SMTP_HOST", "SMTP主机", "text"],
  ["SMTP_PORT", "SMTP端口", "port"],
  ["SMTP_USER", "SMTP发件账号", "text"],
  ["SMTP_PASS", "SMTP密码", "secret"],
  ["SMTP_FROM_NAME", "发件人名称", "text"],
  ["GEETEST_CAPTCHA_ID", "极验ID", "text"],
  ["GEETEST_CAPTCHA_KEY", "极验密钥", "secret"],
  ["CONTRIBUTOR_TURNSTILE_SITE_KEY", "Turnstile站点密钥", "text"],
  ["CONTRIBUTOR_TURNSTILE_SECRET_KEY", "Turnstile私钥", "secret"]
];
const allowed = new Map(fields.map(([key, , kind]) => [key, kind]));
const releaseR2Key = "OSMIUM_RELEASE_R2_ENC";
const begin = "# BEGIN OSMIUM ADMIN SETTINGS";
const end = "# END OSMIUM ADMIN SETTINGS";
const managedBlock = /^# BEGIN OSMIUM ADMIN SETTINGS[ \t]*\r?\n([\s\S]*?)^# END OSMIUM ADMIN SETTINGS[ \t]*(?:\r?\n|$)/gm;

function readSettingsFile(filename) {
  try {
    if (statSync(filename).size > 1024 * 1024) throw new Error("Settings file too large");
    return readFileSync(filename, "utf8");
  }
  catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function extractManagedSettings(text) {
  const settings = new Map();
  const source = text.replace(managedBlock, (_, content) => {
    for (const [key, value] of Object.entries(parse(content))) {
      if (allowed.has(key) || key === releaseR2Key) settings.set(key, value);
    }
    return "";
  });
  return { source, settings };
}

function encode(value) {
  if (/^[A-Za-z0-9._@:/+-]*$/.test(value)) return value;
  const delimiter = ["'", '"', "`"].find(quote => !value.includes(quote));
  if (!delimiter || /[\r\n\u0000-\u001f]/.test(value)) throw new TypeError("Invalid setting");
  return delimiter + value + delimiter;
}

export function createRuntimeSettings(env, { file = env.DOTENV_CONFIG_PATH || ".env", changed = () => {},
  prepare = () => {}, audit = () => {} } = {}) {
  const filename = resolve(file);
  let last = readSettingsFile(filename);
  const startup = parse(last);
  const initial = extractManagedSettings(last).settings;
  let version = 0, busy = false, rejected = false, pendingRestart = [];
  Object.assign(env, Object.fromEntries(initial));
  let policy = readServicePolicy(env);

  function snapshot() {
    return fields.map(([key, label, kind, policyKey]) => ({
      key, label, kind, ...(kind === "secret" ? { configured: Boolean(env[key]) } :
        { value: policyKey ? policy[policyKey] : env[key] || (kind === "port" ? key === "SMTP_PORT" ? "465" : "3478" : "") })
    }));
  }

  function update(values) {
    if (!values || typeof values !== "object" || Array.isArray(values)) return 400;
    const entries = [];
    for (const [key, value] of Object.entries(values)) {
      const kind = allowed.get(key);
      if (!kind) return 400;
      if (kind === "boolean") {
        if (typeof value !== "boolean") return 400;
      } else if (kind === "integer" || kind === "port") {
        if (!Number.isSafeInteger(value) || value < (kind === "port" ? 1 : 0) ||
            value > (kind === "port" ? 65535 : 1_000_000)) return 400;
      } else if (typeof value !== "string" || value.length > 512 || /[\u0000-\u001f]/.test(value)) {
        return 400;
      }
      if (String(value) !== (env[key] ?? "")) entries.push([key, String(value)]);
    }
    return entries.length ? commit(entries) : 200;
  }

  function serialize(entries) {
    const { source, settings } = extractManagedSettings(last);
    for (const [key, value] of entries) settings.set(key, value);
    const serialized = [...settings].map(([key, value]) => key + "=" + encode(value)).join("\n");
    const updated = new Set(entries.map(([key]) => key));
    const definitions = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*(?:=[ \t]*|:[ \t]+)(?:'(?:\\'|[^'])*'[^\r\n]*|"(?:\\"|[^"])*"[^\r\n]*|`(?:\\`|[^`])*`[^\r\n]*|[^\r\n]*)/gm;
    const prefix = source.replace(definitions, (line, key) => updated.has(key) ? "" : line).trimEnd();
    const text = `${prefix}${prefix ? "\n\n" : ""}${begin}\n${serialized}\n${end}\n`;
    const saved = parse(text);
    if ([...settings].some(([key, value]) => saved[key] !== value)) throw new Error("Invalid setting");
    return text;
  }

  function save(text) {
    const temporary = filename + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temporary, text, { mode: 0o600, flag: "wx", flush: true });
      renameSync(temporary, filename);
    } catch (error) {
      try { unlinkSync(temporary); } catch {}
      throw error;
    }
  }

  function record(result, keys) {
    rejected = result !== 200;
    try { audit(result, keys); } catch (error) {
      logFailure({ module: "runtime-settings", operation: "audit", stage: "persistence", error });
    }
    return result;
  }

  async function commit(entries, source) {
    if (busy) return 409;
    busy = true;
    const keys = entries.map(([key]) => key);
    try {
      const text = source ?? serialize(entries);
      if (text === last) return 200;
      const saved = parse(text);
      const blocked = [...new Set([...Object.keys(startup), ...Object.keys(saved)])]
        .filter(key => !allowed.has(key) && !liveKeys.has(key) && key !== releaseR2Key && saved[key] !== startup[key]);
      const oldValues = Object.fromEntries(keys.map(key => [key, env[key]]));
      const incoming = Object.fromEntries(entries);
      const candidate = { ...env, ...incoming };
      const next = readServicePolicy(candidate);
      const apply = entries.length ? await prepare(candidate, keys) : null;
      if (readSettingsFile(filename) !== (source ?? last)) return record(409, keys);
      const previous = policy;
      if (source === undefined) save(text);
      try {
        Object.assign(env, incoming);
        policy = next;
        apply?.();
        if (keys.length) changed(previous, next);
      } catch (error) {
        Object.assign(env, oldValues);
        policy = previous;
        if (source === undefined) {
          try { save(last); } catch (rollbackError) {
            logFailure({ module: "runtime-settings", operation: "rollback", stage: "persistence", error: rollbackError });
          }
        }
        throw error;
      }
      last = text;
      pendingRestart = blocked;
      if (entries.length) version++;
      return record(200, keys);
    } catch (error) {
      logFailure({ module: "runtime-settings", operation: "apply", stage: "configuration", error, status: 400 });
      return record(400, keys);
    } finally {
      busy = false;
    }
  }

  async function reload() {
    if (busy) return 409;
    try {
      const text = readSettingsFile(filename);
      if (text === last) {
        rejected = false;
        return 200;
      }
      if (!text.trim() || text.length > 1024 * 1024 || text.includes("\0")) return record(400, []);
      const lines = text.split(/\r?\n/);
      if (lines.some(line => !/^\s*(?:#.*|(?:export\s+)?[\w.-]+\s*(?:=|:\s).*|)$/.test(line))) return record(400, []);
      for (const line of lines) {
        const value = line.match(/^\s*(?:export\s+)?[\w.-]+\s*=\s*(.*)$/)?.[1] ?? "";
        if (["'", '"', "\x60"].includes(value[0]) && value.lastIndexOf(value[0]) === 0) return record(400, []);
      }
      const prior = parse(last);
      const saved = parse(text);
      if (Object.keys(prior).some(key => !Object.hasOwn(saved, key)) ||
          saved[releaseR2Key] !== prior[releaseR2Key]) return record(400, []);
      const entries = Object.entries(saved)
        .filter(([key, value]) => (allowed.has(key) || liveKeys.has(key)) && value !== prior[key]);
      return await commit(entries, text);
    } catch (error) {
      logFailure({ module: "runtime-settings", operation: "reload", stage: "configuration", error, status: 400 });
      return record(400, []);
    }
  }

  function writeReleaseR2(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{40,12000}$/.test(value)) return 400;
    if (busy || readSettingsFile(filename) !== last) return 409;
    const text = serialize([[releaseR2Key, value]]);
    save(text);
    last = text;
    env[releaseR2Key] = value;
    return 200;
  }

  return {
    get policy() { return policy; }, get filename() { return filename; },
    status() { return { version, rejected, busy, pendingRestart }; },
    snapshot, update, reload, writeReleaseR2
  };
}
