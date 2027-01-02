(() => {
    'use strict';

    const languages = Object.freeze({
        "de-DE": "Deutsch",
        "en-US": "English (US)",
        "es-ES": "Español (España)",
        "es-MX": "Español (México)",
        "fr-FR": "Français",
        "hi-IN": "हिन्दी",
        "id-ID": "Bahasa Indonesia",
        "it-IT": "Italiano",
        "ja-JP": "日本語",
        "ko-KR": "한국어",
        "pt-BR": "Português (Brasil)",
        "ru-RU": "Русский",
        "zh-CN": "简体中文",
        "zh-HK": "繁體中文（香港）",
        "zh-TW": "繁體中文（台灣）"
    });

    const spanishAmerica = new Set("419 AR BO BZ CL CO CR CU DO EC GT HN MX NI PA PE PR PY SV US UY VE".split(" "));

    function matchLanguage(value) {
        if (typeof value !== "string" || !value || value === "auto") return null;
        if (Object.hasOwn(languages, value)) return value;
        try {
            const { language, region, script } = new Intl.Locale(value.replaceAll("_", "-"));
            if (language === "zh") {
                if (script === "Hans") return "zh-CN";
                if (region === "HK" || region === "MO") return "zh-HK";
                return script === "Hant" || region === "TW" ? "zh-TW" : "zh-CN";
            }
            if (language === "es") return spanishAmerica.has(region) ? "es-MX" : "es-ES";
            return Object.keys(languages).find(tag => tag.startsWith(language + "-")) || null;
        } catch {
            return null;
        }
    }

    const source = document.currentScript;
    const site = source.dataset.site;
    const key = 'osmium.interfaceLanguage';
    const params = new URLSearchParams(location.search);
    const requested = matchLanguage(params.get('lang'));
    const stored = () => {
        try { return matchLanguage(localStorage.getItem(key)); } catch { return null; }
    };
    const detect = () => [navigator.language, ...(navigator.languages || [])].map(matchLanguage).find(Boolean) || 'en-US';
    const preference = requested || stored();
    let locale = preference || detect();
    let catalog;
    const root = document.documentElement;
    root.lang = locale;

    function text(id, ...values) {
        const phrase = catalog?.[id];
        return phrase == null ? '' : phrase.replace(/\{(\d+)\}/g, (token, index) => values[index] ?? token);
    }

    function join(...pieces) {
        return pieces.filter(value => value !== undefined && value !== null && value !== '').join(/^(zh|ja)-/.test(locale) ? '' : ' ');
    }

    function question(action) {
        if (locale.startsWith('es-')) return '¿' + action + '?';
        if (locale === 'fr-FR') return action + ' ?';
        return action + (/^(zh|ja)-/.test(locale) ? '？' : '?');
    }

    function request(address, options = {}) {
        const headers = new Headers(options.headers);
        if (new URL(address, location.href).origin === location.origin) headers.set('Accept-Language', locale);
        return fetch(address, { ...options, headers });
    }

    function fillSelector(select) {
        const entries = [['auto', text('follow')], ...Object.entries(languages)];
        select.replaceChildren(...entries.map(([value, name]) => {
            const option = new Option(name, value);
            if (value !== 'auto') option.lang = value;
            return option;
        }));
        select.value = preference || 'auto';
        select.setAttribute('aria-label', text('language'));
        select.title = text('language');
        select.onchange = () => {
            const value = matchLanguage(select.value);
            const url = new URL(location.href);
            url.searchParams.delete('lang');
            try {
                if (value) localStorage.setItem(key, value);
                else localStorage.removeItem(key);
            } catch {
                if (value) url.searchParams.set('lang', value);
            }
            if (location.href === url.href) location.reload();
            else location.replace(url.href);
        };
    }

    function spaceGuideText() {
        if (/^(zh|ja)-/.test(locale)) return;
        for (const line of document.querySelectorAll('.deploy-main li, .deploy-main dd, p')) {
            if (!line.querySelector('[data-ui]')) continue;
            let previous = '';
            for (const part of Array.from(line.childNodes)) {
                if (part.nodeType === Node.TEXT_NODE) {
                    part.data = part.data.replaceAll('。', '.').replaceAll('、', ',');
                }
                const current = part.textContent;
                if (previous && current && !/[\s(\[]$/.test(previous) && !/^[\s),.:;!?%\]]/.test(current)) part.before(' ');
                previous = current;
            }
        }
    }

    function apply() {
        root.lang = locale;
        for (const element of document.querySelectorAll('[data-ui]')) {
            const label = text(element.dataset.ui);
            if (label) element.textContent = label;
        }
        for (const attr of ['aria-label', 'title', 'placeholder', 'alt', 'content', 'value']) {
            const pointer = 'data-ui-' + attr;
            for (const element of document.querySelectorAll('[' + pointer + ']')) {
                const label = text(element.getAttribute(pointer));
                if (label) element.setAttribute(attr, label);
            }
        }
        if (site === 'contributor') spaceGuideText();
        for (const select of document.querySelectorAll('select.osmium-language')) fillSelector(select);
    }

    function load(tag) {
        return new Promise(resolve => {
            const bundle = document.createElement('script');
            bundle.src = new URL('./osmium-ui/' + tag + '.js', source.src).href;
            bundle.setAttribute('blocking', 'render');
            bundle.onerror = bundle.onload = () => {
                const dictionary = globalThis.OsmiumUILanguages?.[tag];
                if (dictionary?.[site]) {
                    catalog = dictionary[site];
                    if (site === 'release' && location.pathname.startsWith('/review/')) {
                        catalog = { ...catalog, markupindex1: dictionary.review.title, markupindex2: dictionary.review.brand };
                    }
                    locale = tag;
                }
                resolve();
            };
            document.head.append(bundle);
        });
    }

    function waitForRetry() {
        const labels = {
            'de-DE': 'Sprache konnte nicht geladen werden. Erneut versuchen',
            'en-US': 'Couldn’t load the display language. Try again',
            'es-ES': 'No se ha podido cargar el idioma. Volver a intentarlo',
            'es-MX': 'No se pudo cargar el idioma. Reintentar',
            'fr-FR': 'Impossible de charger la langue. Réessayer',
            'hi-IN': 'भाषा लोड नहीं हो सकी। फिर कोशिश करें',
            'id-ID': 'Bahasa tidak dapat dimuat. Coba lagi',
            'it-IT': 'Impossibile caricare la lingua. Riprova',
            'ja-JP': '表示言語を読み込めませんでした。再試行',
            'ko-KR': '표시 언어를 불러올 수 없습니다. 다시 시도',
            'pt-BR': 'Não foi possível carregar o idioma. Tentar novamente',
            'ru-RU': 'Не удалось загрузить язык интерфейса. Повторить',
            'zh-CN': '界面语言加载失败，点击重试',
            'zh-HK': '無法載入介面語言，按此重試',
            'zh-TW': '無法載入介面語言，請點選重試'
        };
        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.textContent = labels[locale];
            retry.onclick = () => {
                dialog.remove();
                resolve();
            };
            dialog.oncancel = event => event.preventDefault();
            dialog.append(retry);
            document.body.append(dialog);
            if (dialog.showModal) dialog.showModal();
            else dialog.setAttribute('open', '');
        });
    }

    async function initialize() {
        const parsed = document.readyState !== 'loading' ? Promise.resolve() : new Promise(resolve => {
            document.addEventListener('readystatechange', resolve, { once: true });
        });
        await Promise.all([parsed, load(locale)]);
        while (!catalog) {
            if (locale !== 'zh-CN') await load('zh-CN');
            if (catalog) break;
            await waitForRetry();
            await load(locale);
        }
        apply();
    }

    const ready = initialize();

    globalThis.OsmiumUI = Object.freeze({
        ready, languages, text, join, question, request, fillSelector,
        get locale() { return locale; },
        get captchaLanguage() {
            return ({ 'zh-CN': 'zho', 'zh-TW': 'zho-tw', 'zh-HK': 'zho-hk', 'de-DE': 'deu',
                'es-ES': 'spa', 'es-MX': 'spa', 'fr-FR': 'fra', 'id-ID': 'ind', 'ja-JP': 'jpn',
                'ko-KR': 'kor', 'pt-BR': 'pon', 'ru-RU': 'rus' })[locale] || 'eng';
        }
    });
})();
