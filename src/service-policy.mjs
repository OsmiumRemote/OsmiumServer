const defaultApiOrigin = "https://api.osmium.org.cn";

export function readPublicOrigin(env) {
  return (env.PUBLIC_ORIGIN || defaultApiOrigin).replace(/\/+$/, "");
}

export function readContributorOrigin(env) {
  if (env.CONTRIBUTOR_ORIGIN) return new URL(env.CONTRIBUTOR_ORIGIN);
  const api = new URL(readPublicOrigin(env));
  if (api.origin === defaultApiOrigin) return new URL("https://contrib.osmium.org.cn");
  api.port = "49382";
  return api;
}

export function readAllowedWebOrigins(env) {
  const configured = env.ALLOWED_WEB_ORIGINS || "https://web.osmium.org.cn,https://web.osmium.fufu.skin";
  const origins = new Set(configured.split(",").map(value => value.trim()).filter(Boolean));
  origins.add(new URL(readPublicOrigin(env)).origin);
  if (env.OSMIUM_LEGACY_API_ORIGIN) origins.add(env.OSMIUM_LEGACY_API_ORIGIN);
  return origins;
}

export function readServicePolicy(env) {
  const flag = (name, fallback) => {
    const value = String(env[name] ?? "").trim().toLowerCase();
    if (!value) return fallback;
    if (value === "true" || value === "false") return value === "true";
    throw new Error(`Invalid value for ${name}`);
  };
  const maxOnlineText = String(env.OSMIUM_MAX_ONLINE_USERS ?? "0").trim();
  const maxOnlineUsers = Number(maxOnlineText);
  if (!/^\d+$/.test(maxOnlineText) || !Number.isSafeInteger(maxOnlineUsers)) {
    throw new Error("Invalid value for OSMIUM_MAX_ONLINE_USERS");
  }
  return Object.freeze({
    registration: flag("OSMIUM_REGISTRATION_ENABLED", false),
    captcha: flag("OSMIUM_CAPTCHA_ENABLED", true),
    verifyEmail: flag("OSMIUM_EMAIL_VERIFICATION_ENABLED", true),
    sendEmailCodes: flag("OSMIUM_EMAIL_CODES_ENABLED", true),
    deleteAccount: flag("OSMIUM_ACCOUNT_DELETION_ENABLED", true),
    maxOnlineUsers,
    controllers: flag("OSMIUM_REGISTERED_CONTROLLER_ENABLED", true),
    guestControllers: flag("OSMIUM_GUEST_CONTROLLER_ENABLED", false),
    hosts: flag("OSMIUM_REGISTERED_HOST_ENABLED", true),
    guestHosts: flag("OSMIUM_GUEST_HOST_ENABLED", true),
    relay: flag("OSMIUM_RELAY_ENABLED", true),
    direct: flag("OSMIUM_HOLE_PUNCH_ENABLED", true)
  });
}
