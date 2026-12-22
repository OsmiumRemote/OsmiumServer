import { isIP } from "node:net";

function validIp(raw, ipv4) {
  if (typeof raw !== "string") return "";
  const candidate = ipv4(raw.trim());
  return isIP(candidate) ? candidate : "";
}

export function createProxyTrust(env, ipv4) {
  const mode = String(env.TRUST_PROXY ?? "").trim().toLowerCase();
  const peerIp = req => ipv4(req.socket.remoteAddress);

  function localProxyIp(req) {
    const source = peerIp(req);
    if (source !== "127.0.0.1" && source !== "::1") return "";
    return validIp(req.headers["x-osmium-peer-ip"], ipv4);
  }

  function verifiedIp(req) {
    if (!mode) return localProxyIp(req) || peerIp(req);
    if (mode !== "true") return peerIp(req);
    const chain = req.headers["x-forwarded-for"];
    const first = typeof chain === "string" ? chain.split(",", 1)[0] : "";
    return validIp(req.headers["x-real-ip"], ipv4) || validIp(first, ipv4) ||
      validIp(req.headers["cf-connecting-ip"], ipv4) || localProxyIp(req) || peerIp(req);
  }

  function forwardsRequest(req) {
    return mode === "true" || (!mode && Boolean(localProxyIp(req)));
  }

  return {
    verifiedIp,
    forwardsRequest,
    secureRelayTraffic(req) {
      return Boolean(req.socket.encrypted) || (forwardsRequest(req) && req.headers["x-forwarded-proto"] === "https");
    }
  };
}
