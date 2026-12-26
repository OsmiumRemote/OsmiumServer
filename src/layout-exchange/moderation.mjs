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

  const segments = new Intl.Segmenter("zh", { granularity: "grapheme" });
  const longestWord = Math.max(...Array.from(wholeWords, word => word.length));

  function maskFeedbackText(text) {
    const parts = [], offsets = [], compactOffsets = [];
    let value = "", joined = "";
    for (const { segment } of segments.segment(text)) {
      const index = parts.push(segment) - 1;
      const normalized = normalize(segment).normalize("NFKD").replace(/\p{M}/gu, "");
      const letters = compact(normalized);
      value += normalized;
      joined += letters;
      for (let i = 0; i < normalized.length; i++) offsets.push(index);
      for (let i = 0; i < letters.length; i++) compactOffsets.push(index);
    }
    for (let i = 0; i < joined.length;) {
      const point = joined.codePointAt(i);
      const words = han.get(point);
      if (words) for (const word of words) {
        if (!joined.startsWith(word, i)) continue;
        for (let j = i; j < i + word.length; j++) parts[compactOffsets[j]] = "*";
      }
      i += point > 0xffff ? 2 : 1;
    }
    const tokens = Array.from(value.matchAll(/[\p{Script=Latin}\p{N}]+/gu));
    for (let i = 0; i < tokens.length; i++) {
      let phrase = "";
      for (let j = i; j < tokens.length; j++) {
        if (j > i && /\p{L}/u.test(value.slice(tokens[j - 1].index + tokens[j - 1][0].length, tokens[j].index))) break;
        phrase += tokens[j][0];
        if (phrase.length > longestWord) break;
        if (!wholeWords.has(phrase)) continue;
        for (let k = i; k <= j; k++) {
          const token = tokens[k];
          for (let n = 0; n < token[0].length; n++) parts[offsets[token.index + n]] = "*";
        }
      }
    }
    return parts.join("");
  }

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

  moderation = Object.freeze({ rejectedText: matches, rejectedUsername, rejectedButtons, rejectedSubmission, maskFeedbackText });
  return moderation;
}
