import { readFileSync } from "node:fs";

export const verificationState = { usedGeetestLots: new Map(), inFlightGeetestLots: new Set(), passwordChecks: 0 };
export const relayUpgradeRate = new Map();

export async function readServiceText(response, limit = 65536) {
  if (!response.ok || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("Invalid upstream response");
  }
  const parts = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.byteLength;
    if (size > limit) throw new Error("Upstream response too large");
    parts.push(bytes);
  }
  return Buffer.concat(parts, size).toString("utf8");
}

export function readAsset(meta, path, encoding) {
  if (meta.asset) return meta.asset(path, encoding);
  return readFileSync(new URL(path, meta.url), encoding);
}
