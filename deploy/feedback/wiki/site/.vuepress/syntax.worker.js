import { createHighlighterCoreSync } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguagesInfo } from 'shiki/langs';
import light from 'shiki/themes/github-light.mjs';
import dark from 'shiki/themes/github-dark.mjs';

const languages = new Map();
for (const info of bundledLanguagesInfo) {
    languages.set(info.id, info);
    for (const alias of info.aliases || []) languages.set(alias, info);
}
const extra = new Map([['xaml', 'xml'], ['arkts', 'typescript'], ['ets', 'typescript'], ['cxx', 'cpp'],
    ['hxx', 'cpp'], ['hpp', 'cpp'], ['csproj', 'xml'], ['psm1', 'powershell'], ['yml', 'yaml']]);
const highlighter = createHighlighterCoreSync({
    themes: [light, dark], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true })
});
const loaded = new Map();
const color = value => /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value) ? value : null;

function tokenize(source, lang) {
    const lines = highlighter.codeToTokensWithThemes(source, {
        lang, themes: { light: light.name, dark: dark.name }, tokenizeMaxLineLength: 4096, tokenizeTimeLimit: 40
    });
    const runs = [];
    let offset = 0;
    for (const line of lines) {
        for (const token of line) {
            const start = token.offset;
            if (start < offset || !source.startsWith(token.content, start)) return null;
            const day = color(token.variants.light.color);
            const night = color(token.variants.dark.color);
            const previous = runs.at(-1);
            if (start > offset && previous) previous.text += source.slice(offset, start);
            if (previous && previous.day === day && previous.night === night) previous.text += token.content;
            else runs.push({ text: previous ? token.content : source.slice(0, start) + token.content, day, night });
            if (runs.length > 8192) return null;
            offset = start + token.content.length;
        }
    }
    if (!runs.length) return null;
    runs.at(-1).text += source.slice(offset);
    return runs;
}

self.onmessage = async ({ data: { id, source, language } }) => {
    const info = languages.get(language) || languages.get(extra.get(language));
    if (!info || source.length > 32768) return self.postMessage({ id });
    try {
        if (!loaded.has(info.id)) loaded.set(info.id, highlighter.loadLanguage(info.import));
        await loaded.get(info.id);
        const label = extra.has(language) && !languages.has(language) ? language.toUpperCase() : info.name;
        self.postMessage({ id, label, runs: tokenize(source, info.id) });
    } catch {
        loaded.delete(info.id);
        self.postMessage({ id });
    }
};
