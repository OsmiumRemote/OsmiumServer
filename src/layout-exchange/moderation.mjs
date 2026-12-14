import { readAsset } from "../hot/shared.mjs";

const normalize = value => value.normalize("NFKC").toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu, "");
const compact = value => value.replace(/[^\p{L}\p{N}]/gu, "");
let moderation;

export function openLayoutModeration() {
  if (moderation) return moderation;
  const file = name => readAsset(import.meta, "./words/" + name, "utf8");
  const han = new Map();
  for (const line of file("zh.txt").split(/\r?\n/)) {
    const word = compact(normalize(line));
    if (!/\p{Script=Han}/u.test(word) || [...word].length < 2) continue;
    const first = word.codePointAt(0);
    if (!han.has(first)) han.set(first, new Set());
    han.get(first).add(word);
  }
  const latin = new Map();
  const wholeWords = new Set();
  for (const line of file("en.txt").split(/\r?\n/)) {
    const word = normalize(line).trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (!word.length || word.join("").length < 3) continue;
    const head = word[0];
    wholeWords.add(word.join(""));
    if (!latin.has(head)) latin.set(head, []);
    latin.get(head).push(word);
  }
  if (!han.size || !latin.size) throw new Error("Missing layout moderation dictionaries");

  function matches(text) {
    if (!text) return false;
    const value = normalize(text);
    const joined = compact(value);
    if (wholeWords.has(joined)) return true;
    for (let i = 0; i < joined.length;) {
      const point = joined.codePointAt(i);
      const candidates = han.get(point);
      if (candidates) for (const word of candidates) if (joined.startsWith(word, i)) return true;
      i += point > 0xffff ? 2 : 1;
    }
    const tokens = value.split(/[^\p{Script=Latin}\p{N}]+/u).filter(Boolean);
    return tokens.some((token, i) => latin.get(token)?.some(word =>
      word.every((part, j) => part === tokens[i + j])));
  }

  function rejectedUsername(name) {
    if (typeof name !== "string" || !name || name.length > 32 || /\p{Bidi_Control}/u.test(name)) return true;
    const value = normalize(name).normalize("NFKD").replace(/\p{M}/gu, "");
    if (!value.trim() || matches(value)) return true;
    const parts = value.match(/\p{Script=Latin}+/gu) ?? [];
    for (let i = 0; i < parts.length; i++) {
      let word = "";
      for (let j = i; j < parts.length; j++) {
        word += parts[j];
        if (wholeWords.has(word)) return true;
      }
    }
    return false;
  }

  function rejectedButtons(layout) {
    return layout.buttons.some(button => matches(button.label) || matches(button.keyLabel) ||
      button.comboLabels.some(matches) || button.stickLabels.some(matches));
  }

  function rejectedSubmission({ layout, game, description }) {
    return matches(layout.name) || matches(game) || matches(description) || rejectedButtons(layout);
  }

  moderation = Object.freeze({ rejectedText: matches, rejectedUsername, rejectedButtons, rejectedSubmission });
  return moderation;
}
