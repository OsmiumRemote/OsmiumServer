'use strict';

(() => {
    const key = 'feedbackTheme';
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const root = document.documentElement;
    let toggle;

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

    function switchTheme() {
        preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
        apply();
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
        toggle.addEventListener('click', switchTheme);
        apply();
    }, { once: true });
})();
