import { messages } from "./i18n-messages.mjs";

export const supportedLanguages = Object.freeze(Object.keys(messages));
const spanishAmerica = new Set("419 AR BO BZ CL CO CR CU DO EC GT HN MX NI PA PE PR PY SV US UY VE".split(" "));
const captchaLanguages = {
  "zh-CN": "zho", "zh-HK": "zho-hk", "zh-TW": "zho-tw", "de-DE": "deu", "fr-FR": "fra",
  "es-ES": "spa", "es-MX": "spa", "pt-BR": "pon", "ru-RU": "rus", "id-ID": "ind",
  "ja-JP": "jpn", "ko-KR": "kor"
};

export function matchLanguage(value) {
  if (typeof value !== "string" || !value || value.length > 96 || value === "auto") return null;
  if (Object.hasOwn(messages, value)) return value;
  try {
    const { language, region, script } = new Intl.Locale(value.replaceAll("_", "-"));
    if (language === "zh") {
      if (script === "Hans") return "zh-CN";
      if (region === "HK" || region === "MO") return "zh-HK";
      return script === "Hant" || region === "TW" ? "zh-TW" : "zh-CN";
    }
    if (language === "es") return spanishAmerica.has(region) ? "es-MX" : "es-ES";
    return supportedLanguages.find(tag => tag.startsWith(language + "-")) ?? null;
  } catch {
    return null;
  }
}

export function preferredLanguage(request, fallback = "zh-CN") {
  const headers = request?.headers;
  const value = headers?.get?.("Accept-Language") ?? headers?.["accept-language"];
  if (typeof value !== "string") return fallback;
  let best = fallback;
  let quality = 0;
  for (const item of value.split(",", 32)) {
    const match = /^\s*([a-z0-9_-]+)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(item);
    if (!match) continue;
    const weight = Number(match[2] ?? 1);
    if (weight <= quality) continue;
    const tag = matchLanguage(match[1]);
    if (!tag) continue;
    if (weight === 1) return tag;
    quality = weight;
    best = tag;
  }
  return best;
}

export function captchaLanguage(tag) {
  return captchaLanguages[matchLanguage(tag)] ?? "eng";
}

export function t(tag, key, params) {
  const table = messages[matchLanguage(tag) ?? "zh-CN"];
  const template = table[key] ?? messages["zh-CN"][key];
  if (typeof template !== "string") throw new Error("Unknown translation key: " + key);
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(params, name) ? String(params[name]) : match);
}

export function releaseNotes(notes, language) {
  const tag = matchLanguage(language) ?? "zh-CN";
  const fallbacks = [tag];
  if (tag === "zh-HK") fallbacks.push("zh-TW");
  if (tag === "zh-TW") fallbacks.push("zh-HK");
  if (tag === "es-ES") fallbacks.push("es-MX");
  if (tag === "es-MX") fallbacks.push("es-ES");
  if (tag.startsWith("zh-")) fallbacks.push("zh-CN", "zh", "en-US", "en");
  else fallbacks.push("en-US", "en", "zh-CN", "zh");
  for (const key of fallbacks) {
    const value = notes?.[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 12000);
  }
  return "";
}

export function openLanguagePreferences(db) {
  const read = db.prepare("SELECT v FROM system_kv WHERE k=?");
  const write = db.prepare("INSERT INTO system_kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE v<>excluded.v");
  const remove = db.prepare("DELETE FROM system_kv WHERE k=?");
  const key = (kind, id) => "locale:" + kind + ":" + id;
  return {
    get(kind, id) {
      if (!id) return "zh-CN";
      try {
        return matchLanguage(read.get(key(kind, id))?.v) ?? "zh-CN";
      } catch {
        console.warn("[Locale] Could not read language preference");
        return "zh-CN";
      }
    },
    save(kind, id, language) {
      if (!id || !Object.hasOwn(messages, language)) return;
      try {
        const name = key(kind, id);
        if (read.get(name)?.v !== language) write.run(name, language);
      } catch {
        console.warn("[Locale] Could not save language preference");
      }
    },
    remove(kind, id) {
      remove.run(key(kind, id));
    }
  };
}
