import { requireRelease } from "./data.mjs";
import { normalizeMessageChange } from "../message-center.mjs";

const platformDownloadKinds = Object.freeze({
  windows: ["installer", "portable"],
  android: ["apk"],
  macos: ["dmg", "pkg"],
  ios: ["ipa"],
  linux: ["deb"],
  harmonyos: ["hap", "app"]
});
export const releasePlatforms = Object.keys(platformDownloadKinds);
export const releaseKinds = ["version", "limits", "routes", "message"];
export const minimumClientVersion = "1.4.1.0";
const versionPattern = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2,3}$/;
const rangeToken = /^(?:>=|<=|!=|==|>|<|=|\^|~)?[vV]?(?:\d{1,9}|[xX*])(?:\.(?:\d{1,9}|[xX*])){0,3}$/;

function text(value, max, required = false) {
  requireRelease(typeof value === "string" && value.length <= max && (!required || value.trim()) &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value));
  return value.trim();
}

export function releaseVersion(value) {
  requireRelease(typeof value === "string" && versionPattern.test(value));
  return value;
}

export function compareReleaseVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let i = 0; i < 4; i++) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta) return delta;
  }
  return 0;
}

export function releaseDownloadKinds(platform) {
  return platformDownloadKinds[platform];
}

export function releaseUsesVersionCode(platform, versionCode) {
  return platform === "android" || platform === "ios" || platform === "harmonyos" ||
    (platform === "macos" && versionCode !== undefined);
}

export function releaseUsesArchDownloads(platform) {
  return platform === "windows" || platform === "linux";
}

function windowsArmDownloads(release) {
  const arm = release.arm64?.downloads ?? {};
  if (release.arm64?.explicit) return arm;
  // Old manifests merged x64 defaults with at least one explicit ARM link.
  // Only strip inherited links when a distinct ARM download remains.
  const distinct = Object.entries(arm).filter(([kind, link]) => link !== release.downloads?.[kind]);
  return distinct.length ? Object.fromEntries(distinct) : arm;
}

export function releaseDownloadSource(release, platform, arch) {
  if (arch !== "arm64" || !releaseUsesArchDownloads(platform)) return release.downloads;
  if (platform === "windows" && release.fullPackageOnly) return windowsArmDownloads(release);
  return release.arm64?.downloads ?? (platform === "windows" ? release.downloads : undefined);
}

export function httpsUrl(raw) {
  requireRelease(typeof raw === "string" && raw.length <= 4096 && !/[\x00-\x20\x7f]/.test(raw));
  let url;
  try { url = new URL(raw); } catch { requireRelease(false); }
  requireRelease(url.protocol === "https:" && url.hostname && !url.username && !url.password);
  return url;
}

export function publishedVersion(platform, release) {
  const version = release?.version;
  if (typeof version !== "string" || !versionPattern.test(version)) return null;
  const versionCode = release.versionCode;
  if (!releaseUsesVersionCode(platform, versionCode)) return { version };
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2147483647) return null;
  return { version, versionCode };
}

export function publishedDownloads(platform, source) {
  const links = {};
  for (const kind of releaseDownloadKinds(platform)) {
    const link = source?.[kind];
    if (typeof link !== "string" || link.length > 4096) continue;
    const url = link.trim();
    if (!url.startsWith("https://")) continue;
    try {
      httpsUrl(url);
      links[kind] = url;
    } catch {}
  }
  return links;
}

function downloadFileName(url) {
  const segment = new URL(url).pathname.split("/").pop();
  if (!segment) return null;
  try {
    const name = decodeURIComponent(segment);
    return /[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) || name === "." || name === ".." ? null : name;
  } catch {
    return null;
  }
}

export function publicClientDownloads(manifests) {
  return releasePlatforms.map(platform => {
    const release = manifests?.[platform];
    const info = publishedVersion(platform, release);
    const files = [];
    if (info) {
      const arches = releaseUsesArchDownloads(platform) ? ["x64", "arm64"] : [null];
      for (const arch of arches) {
        const source = platform === "windows" && arch === "arm64"
          ? windowsArmDownloads(release) : releaseDownloadSource(release, platform, arch);
        for (const [kind, url] of Object.entries(publishedDownloads(platform, source))) {
          files.push({ arch, kind, fileName: downloadFileName(url), url });
        }
      }
    }
    return { platform, latestVersion: info?.version ?? null, versionCode: info?.versionCode ?? null, files };
  });
}

function downloads(input, kinds, allowEmpty = false) {
  const result = {};
  for (const kind of kinds) {
    const raw = input?.[kind];
    if (raw === "" || raw === undefined) continue;
    result[kind] = httpsUrl(raw).href;
  }
  requireRelease(allowEmpty || Object.keys(result).length > 0);
  return result;
}

function manifest(platform, input, fullPackageArch) {
  requireRelease(releasePlatforms.includes(platform));
  const kinds = releaseDownloadKinds(platform);
  const result = {
    version: releaseVersion(input?.version),
    downloads: downloads(input.downloads, kinds, platform === "linux" || fullPackageArch === "arm64"),
    notes: { "zh-CN": text(input.notes?.["zh-CN"] ?? "", 12000), "en-US": text(input.notes?.["en-US"] ?? "", 12000) }
  };
  if (releaseUsesArchDownloads(platform)) {
    const arm = downloads(input.arm64?.downloads, kinds, true);
    if (Object.keys(arm).length) {
      result.arm64 = { downloads: platform === "windows" && !fullPackageArch ? { ...result.downloads, ...arm } : arm };
    }
    requireRelease(Object.keys(result.downloads).length > 0 || result.arm64);
  }
  if (releaseUsesVersionCode(platform, input.versionCode)) {
    requireRelease(Number.isSafeInteger(input.versionCode) && input.versionCode > 0 && input.versionCode <= 2147483647);
    result.versionCode = input.versionCode;
  }
  return result;
}

function limits(input) {
  const minimum = releaseVersion(input?.minimum);
  requireRelease(compareReleaseVersions(minimum, minimumClientVersion) >= 0);
  requireRelease(Array.isArray(input.blocked) && input.blocked.length <= 64);
  const blocked = input.blocked.map(value => {
    const expression = text(value, 160, true);
    requireRelease(expression.split("||").every(branch => branch.trim() &&
      branch.trim().split(/\s+/).every(token => rangeToken.test(token))));
    return expression;
  });
  return { minimum, blocked: [...new Set(blocked)] };
}

function route(value) {
  const platform = value?.platform;
  const arch = value?.arch || "any";
  requireRelease(releasePlatforms.includes(platform) &&
    (arch === "any" || (releaseUsesArchDownloads(platform) && ["x64", "arm64"].includes(arch))));
  const from = value.from ? releaseVersion(value.from) : "";
  const through = value.through ? releaseVersion(value.through) : "";
  requireRelease(!from || !through || compareReleaseVersions(from, through) <= 0);
  const fullPackageArch = value.release?.fullPackageOnly === true ? arch : null;
  const release = manifest(platform, value.release, fullPackageArch);
  if (fullPackageArch) {
    requireRelease(platform === "windows" && through && compareReleaseVersions(through, release.version) < 0);
    release.fullPackageOnly = true;
    if (arch !== "x64") requireRelease(release.arm64);
    if (release.arm64) release.arm64.explicit = true;
  }
  if (platform === "linux" && arch !== "any") {
    requireRelease(releaseDownloadSource(release, platform, arch)?.deb);
  }
  return { platform, arch, from, through, release };
}

export function routeRelease(routes, platform, arch, clientVersion) {
  if (!Array.isArray(routes) || typeof clientVersion !== "string") return null;
  const core = clientVersion.trim().replace(/^[vV]/, "").split(/[+-]/)[0];
  if (!versionPattern.test(core)) return null;
  return routes.find(item => item.platform === platform && (item.arch === "any" || item.arch === arch) &&
    (platform !== "linux" || releaseDownloadSource(item.release, platform, arch)?.deb) &&
    (!item.from || compareReleaseVersions(core, item.from) >= 0) &&
    (!item.through || compareReleaseVersions(core, item.through) <= 0))?.release ?? null;
}

export function validateReleaseChange(kind, input) {
  if (kind === "message") {
    const value = normalizeMessageChange(input?.value);
    requireRelease(value);
    return { value };
  }
  requireRelease(Number.isSafeInteger(input?.revision) && input.revision >= 0);
  const revision = input.revision;
  if (kind === "version") {
    const platform = input.platform;
    return { platform, revision, value: manifest(platform, input.value) };
  }
  if (kind === "limits") return { revision, value: limits(input.value) };
  requireRelease(kind === "routes" && Array.isArray(input.value) && input.value.length <= 16);
  return { revision, value: input.value.map(route) };
}

export function openReleaseVersions(store, env) {
  const read = value => {
    try { return JSON.parse(value || "{}") ?? {}; } catch { return {}; }
  };
  function settings() {
    const existing = read(env.OSMIUM_UPDATE_MANIFEST_JSON);
    const previousLimits = read(env.OSMIUM_VERSION_COMPAT_JSON);
    const minimum = previousLimits.globalMinVersion || minimumClientVersion;
    const base = { minimum: versionPattern.test(minimum) ? minimum : minimumClientVersion,
      blocked: Array.isArray(previousLimits.blockedVersions) ? previousLimits.blockedVersions : [] };
    const saved = store.getSetting("limits", base);
    const floor = saved.value.minimum;
    const limits = versionPattern.test(floor) && compareReleaseVersions(floor, minimumClientVersion) >= 0
      ? saved : { ...saved, value: { ...saved.value, minimum: minimumClientVersion } };
    return {
      manifests: Object.fromEntries(releasePlatforms.map(platform =>
        [platform, store.getSetting("manifest:" + platform, existing[platform] ?? null)])),
      limits,
      routes: store.getSetting("routes", [])
    };
  }

  function snapshot() {
    // Routes can be seeded from the current release or resubmitted without editing.
    const current = structuredClone(settings());
    const windows = current.manifests.windows.value;
    for (const { platform, release } of [...current.routes.value, { platform: "windows", release: windows }]) {
      if (platform === "windows" && release?.arm64) release.arm64.downloads = windowsArmDownloads(release);
    }
    return current;
  }

  function refresh() {
    const current = settings();
    env.RELEASE_UPDATES = {
      manifests: Object.fromEntries(releasePlatforms.map(platform => [platform, current.manifests[platform].value])),
      routes: current.routes.value,
      limits: current.limits.value
    };
  }

  function apply(kind, data) {
    requireRelease(releaseKinds.includes(kind), 409);
    if (kind === "message") {
      const outcome = env.MESSAGE_CENTER.apply(data.value);
      requireRelease(outcome.status === 200 || outcome.status === 201, outcome.status);
      return { messageId: outcome.id };
    }
    const name = kind === "version" ? "manifest:" + data.platform : kind;
    requireRelease(store.getSetting(name, null).revision === data.revision, 409, 2001);
    return { revision: store.setSetting(name, data.value, data.revision) };
  }

  refresh();
  return { snapshot, refresh, apply };
}
