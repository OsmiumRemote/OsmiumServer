import vm from "node:vm";
import { modules } from "./bundle.mjs";

const root = new URL("../", import.meta.url);
const allowed = new Set([
  "cf-compat.mjs", "hot/shared.mjs", "account-storage.mjs", "storage-protocol.mjs", "storage-records.mjs",
  "security/contributor-accounts.mjs", "security/password-policy.mjs", "registration-quota.mjs",
  "service-policy.mjs", "relay-path-history.mjs", "relay-attempt-feedback.mjs", "release/data.mjs",
  "release/objects.mjs", "release/remote-objects.mjs", "release/processor-protocol.mjs",
  "release/windows-updates.mjs", "release/windows-format.mjs"
]);
const external = new Set(["ws", "markdown-it", "maxmind", "node:crypto", "node:http", "node:https", "node:zlib",
  "node:stream/promises", "node:net", "node:dns/promises", "node:url", "node:fs", "node:path", "node:util"]);

function relative(path, base) {
  const url = new URL(path, base);
  if (!url.href.startsWith(root.href)) throw new Error("Invalid module path");
  return url.href.slice(root.href.length);
}

export async function loadBusiness(files) {
  const graph = new Map();
  for (const name of modules) {
    const identifier = new URL(name, root).href;
    const code = new TextDecoder("utf-8", { fatal: true }).decode(files.get(name));
    const module = new vm.SourceTextModule(code, {
      identifier,
      initializeImportMeta(meta) {
        meta.url = identifier;
        meta.asset = (path, encoding) => {
          const data = files.get(relative(path, identifier));
          if (!data) throw new Error("Missing asset");
          return encoding ? data.toString(encoding) : data;
        };
      }
    });
    graph.set(name, module);
  }

  const entry = graph.get("business.mjs");
  await entry.link((specifier, parent) => {
    const local = specifier.startsWith(".");
    const name = local ? relative(specifier, parent.identifier) : specifier;
    if (graph.has(name)) return graph.get(name);
    if (!(local ? allowed : external).has(name)) throw new Error("Unsupported dependency: " + name);
    const dependency = import(local ? new URL(name, root).href : name).then(api =>
      new vm.SyntheticModule(Object.keys(api), function () {
        for (const key of Object.keys(api)) this.setExport(key, api[key]);
      }, { identifier: name }));
    graph.set(name, dependency);
    return dependency;
  });
  await entry.evaluate({ timeout: 3000 });
  if (modules.some(name => graph.get(name).status !== "evaluated")) throw new Error("Unreachable module");
  return entry.namespace;
}
