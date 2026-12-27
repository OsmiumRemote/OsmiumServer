'use strict';

(() => {
    const key = 'feedbackTheme';
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const root = document.documentElement;
    let toggle;
    let transition;

    function read(storage) {
        try {
            const value = window[storage].getItem(key);
            if (value === 'dark' || value === 'light') return value;
        } catch {}
        return null;
    }

    let preference = read('sessionStorage') || read('localStorage');

    function apply() {
        const theme = preference || (system.matches ? 'dark' : 'light');
        root.dataset.theme = theme;
        if (toggle) {
            toggle.title = theme === 'dark' ? '切换浅色主题' : '切换深色主题';
            toggle.setAttribute('aria-label', toggle.title);
        }
    }

    function switchTheme(event) {
        if (transition) return;
        preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
        if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const box = toggle.getBoundingClientRect();
            const x = event.detail ? event.clientX : box.left + box.width / 2;
            const y = event.detail ? event.clientY : box.top + box.height / 2;
            const radius = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))) + 2;
            root.style.setProperty('--theme-center', x + 'px ' + y + 'px');
            root.style.setProperty('--theme-radius', radius + 'px');
            root.classList.add('theme-switching');
            const finish = () => {
                root.classList.remove('theme-switching');
                root.style.removeProperty('--theme-center');
                root.style.removeProperty('--theme-radius');
                transition = null;
            };
            try {
                transition = document.startViewTransition(apply);
                transition.finished.then(finish, () => { apply(); finish(); });
            } catch {
                finish();
                apply();
            }
        } else apply();
        try {
            localStorage.setItem(key, preference);
        } catch {
            try { sessionStorage.setItem(key, preference); } catch {}
            return;
        }
        try { sessionStorage.removeItem(key); } catch {}
    }

    apply();
    if (system.addEventListener) system.addEventListener('change', apply);
    else system.addListener(apply);

    window.addEventListener('storage', event => {
        if (event.key !== key && event.key !== null) return;
        preference = read('localStorage');
        try { sessionStorage.removeItem(key); } catch {}
        apply();
    });

    document.addEventListener('DOMContentLoaded', () => {
        toggle = document.getElementById('theme');
        if (!toggle) return;
        toggle.addEventListener('click', switchTheme);
        apply();
    }, { once: true });
})();
