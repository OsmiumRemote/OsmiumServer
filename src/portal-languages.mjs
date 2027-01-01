import { readAsset } from "./hot/shared.mjs";

const tags = "de-DE en-US es-ES es-MX fr-FR hi-IN id-ID it-IT ja-JP ko-KR pt-BR ru-RU zh-CN zh-HK zh-TW".split(" ");
const files = [
  ["/osmium-ui.js", "./ui/osmium-ui.js"],
  ...tags.map(tag => [`/osmium-ui/${tag}.js`, `./ui/languages/${tag}.js`])
];
const resources = files.map(([path, file]) => [path, readAsset(import.meta, file)]);
const type = "text/javascript; charset=utf-8";

export function languageAssets(prefix = "") {
  return resources.map(([path, body]) => [prefix + path, [type, body]]);
}

export function releaseLanguageAssets(prefix) {
  return resources.map(([path, body]) => [prefix + path, { type, body, protected: false }]);
}
