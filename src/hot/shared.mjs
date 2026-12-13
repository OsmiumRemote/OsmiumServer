import { readFileSync } from "node:fs";

export const verificationState = { usedGeetestLots: new Map(), inFlightGeetestLots: new Set() };
export const relayUpgradeRate = new Map();

export function readAsset(meta, path, encoding) {
  if (meta.asset) return meta.asset(path, encoding);
  return readFileSync(new URL(path, meta.url), encoding);
}
