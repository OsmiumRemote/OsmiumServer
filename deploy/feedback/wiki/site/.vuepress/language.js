export const uiLabel = (key, ...values) => globalThis.OsmiumUI?.text(key, ...values) || '';
export const uiQuestion = action => globalThis.OsmiumUI?.question(action) || action;
export const uiLocale = () => globalThis.OsmiumUI?.locale || 'zh-CN';

export function localizeNavigation() {
    const names = new Map([
        ['Osmium文档', 'docs'],
        ['文档首页', 'docsHome'],
        ['反馈社区', 'community']
    ]);
    const update = () => {
        if (document.documentElement.lang !== uiLocale()) document.documentElement.lang = uiLocale();
        if (document.title === 'Osmium文档') document.title = uiLabel('docs');
        const description = document.head.querySelector('meta[name="description"]');
        if (description && description.content !== uiLabel('description')) description.content = uiLabel('description');
        const links = document.querySelectorAll('.vp-navbar .vp-site-name, .vp-navbar a, .vp-nav-links a, .vp-sidebar .vp-nav-link');
        for (const link of links) {
            const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
            for (let part = walker.nextNode(); part; part = walker.nextNode()) {
                const original = part.data.trim();
                const name = names.get(original);
                const label = name && uiLabel(name);
                if (label && original !== label) part.data = part.data.replace(original, label);
            }
        }
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    for (const nav of document.querySelectorAll('.vp-navbar, .vp-nav-links, .vp-sidebar')) {
        observer.observe(nav, { childList: true, subtree: true, characterData: true });
    }
    return () => observer.disconnect();
}
