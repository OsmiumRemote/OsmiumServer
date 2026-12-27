const host = document.querySelector('.vp-footer-wrapper, footer');
const credit = document.createElement('template');
credit.innerHTML = '<span class="cloud-credit"><span>云计算服务由：</span><span class="provider"><span class="lambda-mark" aria-hidden="true">Λ</span>Lambda</span><span>和</span><span class="provider"><img src="/aliyun.png" alt="" width="16" height="13">Aliyun</span><span>提供</span></span>';

function attach() {
    const target = document.querySelector('.vp-footer-wrapper .vp-footer') || document.querySelector('footer .filing')?.parentElement;
    if (!target || target.querySelector('.cloud-credit')) return;
    target.append(credit.content.cloneNode(true));
    const wrapper = target.closest('.vp-footer-wrapper');
    if (wrapper && 'ResizeObserver' in window) {
        new ResizeObserver(() => {
            const height = Math.ceil(wrapper.getBoundingClientRect().height);
            if (height) document.documentElement.style.setProperty('--wiki-footer-height', height + 'px');
        }).observe(wrapper);
    }
}

if (host?.querySelector('.filing')) attach();
else {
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
}
