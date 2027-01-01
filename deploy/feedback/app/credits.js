const host = document.querySelector('.vp-footer-wrapper, footer');
const credit = document.createElement('template');
credit.innerHTML = '<span class="cloud-credit"><span class="provider"><span class="lambda-mark" aria-hidden="true">Λ</span>Lambda</span><span class="provider"><img src="/aliyun.png" alt="" width="16" height="13"></span></span>';

function localizeCredits() {
    const [lambda, aliyun] = credit.content.querySelectorAll('.provider');
    lambda.before(OsmiumUI.text('cloudBy'));
    lambda.after(OsmiumUI.text('cloudAnd'));
    aliyun.append(OsmiumUI.text('cloudAli'));
}

function localizeTheme(target) {
    const powered = target.querySelector('[data-powered-by]');
    if (!powered || powered.lang === OsmiumUI.locale) return;
    const project = powered.querySelector('a[href*="vuejs.press"]');
    const theme = powered.querySelector('a[href*="theme-hope.vuejs.press"]');
    if (!project || !theme) return;
    powered.lang = OsmiumUI.locale;
    const names = { '{project}': project, '{theme}': theme };
    const parts = OsmiumUI.text('poweredBy').split(/(\{project\}|\{theme\})/);
    powered.replaceChildren(...parts.map(part => Object.hasOwn(names, part) ? names[part] : part));
}

function attach() {
    const target = document.querySelector('.vp-footer-wrapper .vp-footer') || document.querySelector('footer .filing')?.parentElement;
    if (!target) return;
    localizeTheme(target);
    if (target.querySelector('.cloud-credit')) return;
    target.append(credit.content.cloneNode(true));
    const wrapper = target.closest('.vp-footer-wrapper');
    if (wrapper && 'ResizeObserver' in window) {
        new ResizeObserver(() => {
            const height = Math.ceil(wrapper.getBoundingClientRect().height);
            if (height) document.documentElement.style.setProperty('--wiki-footer-height', height + 'px');
        }).observe(wrapper);
    }
}

OsmiumUI.ready.then(() => {
    localizeCredits();
    if (host?.querySelector('.filing')) return attach();
    const mount = () => {
        attach();
        const wrapper = document.querySelector('.vp-footer-wrapper');
        if (!wrapper) return;
        ready.disconnect();
        new MutationObserver(attach).observe(wrapper, { childList: true, subtree: true });
    };
    const ready = new MutationObserver(mount);
    ready.observe(document.body, { childList: true, subtree: true });
    mount();
});
