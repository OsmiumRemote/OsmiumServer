import { createHash, createPublicKey, sign, verify } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

export const maxPackage = 8 * 1024 * 1024;
const magic = Buffer.from("OsmiumServer:main:v1\n");
const root = new URL("../", import.meta.url);
const maxSize = 16 * 1024 * 1024;
const names = text => text.trim().split(/\s+/).sort();
export const modules = names(`
business.mjs i18n.mjs i18n-messages.mjs portal-languages.mjs core.mjs community-relay.mjs contributor.mjs message-center.mjs login-alerts.mjs legal.mjs
device-annotations.mjs touch-layouts.mjs relay-geo.mjs relay-dns.mjs relay-observation.mjs
relay-account-limits.mjs relay-node-lifecycle.mjs relay-routing-health.mjs
security/core-security.mjs security/relay-security.mjs security/contributor-access.mjs
layout-exchange/store.mjs layout-exchange/moderation.mjs layout-exchange/image.mjs layout-exchange/review.mjs
release/portal.mjs release/auth.mjs release/versions.mjs release/mobile-artifacts.mjs
`);
const assets = names(`
legal/terms.md legal/privacy.md legal/cross-border.md legal/recipients.md
ui/osmium-ui.js
ui/languages/de-DE.js ui/languages/en-US.js ui/languages/es-ES.js ui/languages/es-MX.js
ui/languages/fr-FR.js ui/languages/hi-IN.js ui/languages/id-ID.js ui/languages/it-IT.js
ui/languages/ja-JP.js ui/languages/ko-KR.js ui/languages/pt-BR.js ui/languages/ru-RU.js
ui/languages/zh-CN.js ui/languages/zh-HK.js ui/languages/zh-TW.js
portal-ui/logo.png portal-ui/base.css portal-ui/auth.css portal-ui/workspace.css
contributor/index.html contributor/login.js contributor/deploy.html contributor/deploy.css contributor/deploy.js
contributor/portal.css contributor/portal.js contributor/node-map.js contributor/observations.js contributor/workspace.html
contributor/map/china.json contributor/map/world.json
layout-exchange/words/en.txt layout-exchange/words/zh.txt layout-exchange/ui/workspace.css
layout-exchange/ui/workspace.html layout-exchange/ui/workspace.js
release/ui/index.html release/ui/common.js release/ui/login.js release/ui/workspace.js release/ui/workspace.css
release/ui/workspace.html release/ui/forms.js release/ui/publishing.js release/ui/storage.js
`);
const fixed = names(`
../package.json ../package-lock.json server.mjs host.mjs https-events.mjs http3-edge.mjs cf-compat.mjs db-sqlite.mjs hybrid-state-store.mjs sqlite-schema.mjs image-review.mjs review-supervisor.mjs
hot/shared.mjs hot/bundle.mjs hot/runtime.mjs hot/loader.mjs hot/preflight.mjs hot/config.mjs
runtime-settings.mjs service-policy.mjs smtp-upstreams.mjs registration-quota.mjs security/proxy-trust.mjs
account-storage.mjs account-storage-backup.mjs storage-link.mjs storage-protocol.mjs storage-channel.mjs storage-records.mjs
security/admin-portal.mjs security/admin/index.html security/admin/login.js security/admin/workspace.html
security/admin/workspace.js security/admin/workspace.css security/password-policy.mjs security/contributor-accounts.mjs
relay-path-history.mjs relay-attempt-feedback.mjs release/data.mjs release/objects.mjs release/remote-objects.mjs
release/windows-updates.mjs release/windows-archive-worker.mjs release/windows-format.mjs release/processor-protocol.mjs
`);
const contents = [...modules, ...assets];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function read(name) {
  const path = fileURLToPath(new URL(name, root));
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maxSize) throw new Error("Invalid source");
  return readFileSync(path);
}

export function fingerprint(files) {
  return hash(JSON.stringify([...files].map(([name, bytes]) => [name, hash(bytes)])));
}

export function installed() {
  const files = new Map(contents.map(name => [name, read(name)]));
  return { kernel: fingerprint(fixed.map(name => [name, read(name)])), id: fingerprint(files), files };
}

export function pack(privateKey) {
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 signing key");
  const { kernel, files } = installed();
  const json = Buffer.from(JSON.stringify({ kernel, issued: Date.now(),
    body: [...files.values()].map(bytes => bytes.toString("base64")) }));
  if (json.length > maxSize) throw new Error("Release too large");
  const payload = Buffer.concat([magic, gzipSync(json, { level: 9 })]);
  const bytes = Buffer.concat([sign(null, payload, privateKey), payload]);
  if (bytes.length > maxPackage) throw new Error("Release too large");
  return bytes;
}

export function unpack(bytes, publicKey, baseline) {
  if (!publicKey || bytes.length > maxPackage || bytes.length < 96) throw new Error("Invalid package");
  const key = createPublicKey(publicKey);
  const payload = bytes.subarray(64);
  if (key.asymmetricKeyType !== "ed25519" || !payload.subarray(0, magic.length).equals(magic) ||
      !verify(null, payload, key, bytes.subarray(0, 64))) throw new Error("Invalid signature");
  const { kernel, issued, body } = JSON.parse(gunzipSync(payload.subarray(magic.length),
    { maxOutputLength: maxSize }).toString("utf8"));
  if (kernel !== baseline.kernel || !Number.isSafeInteger(issued) || issued <= 0 ||
      !Array.isArray(body) || contents.length !== body.length) throw new Error("Incompatible package");
  const files = new Map(contents.map((name, i) => {
    if (typeof body[i] !== "string") throw new Error("Invalid file");
    const data = Buffer.from(body[i], "base64");
    if (!data.length || data.toString("base64") !== body[i]) throw new Error("Invalid file");
    return [name, data];
  }));
  return { id: fingerprint(files), issued, files };
}
