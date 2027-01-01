await OsmiumUI.ready;
export function bindEffects(toggle) {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const pointer = matchMedia('(any-hover: hover) and (any-pointer: fine)');
    const color = () => document.documentElement.dataset.theme === 'dark' ? '#ba9bff' : '#338fec';
    const key = 'feedbackPointerEffects';
    function readPreference(storage) {
        try {
            const value = window[storage].getItem(key);
            if (value === 'on' || value === 'off') return value === 'on';
        } catch {}
        return null;
    }
    let preference = readPreference('sessionStorage') ?? readPreference('localStorage');
    let effect;
    let revision = 0;

    function indicate(enabled) {
        toggle.setAttribute('aria-pressed', String(enabled));
        toggle.title = enabled ? OsmiumUI.text('effects1') : OsmiumUI.text('effects2');
    }

    function stop() {
        revision++;
        effect?.destroy();
        effect = null;
    }

    async function sync() {
        stop();
        const enabled = preference ?? !(motion.matches || navigator.connection?.saveData);
        indicate(enabled);
        if (document.hidden || !enabled) return;
        const request = revision;
        try {
            const { BAClickFX } = await import('/ba-click-fx-1.3.15.js');
            if (request !== revision || document.hidden) return;
            effect = new BAClickFX({
                outputCompositing: 'browser-overlay',
                hostCompositing: 'screen',
                hostCompositingSurface: 'dom-backdrop',
                themeColor: color(),
                opacity: 0.82,
                scale: 0.78,
                maxDpr: 1,
                inputSamplingRate: 45,
                trailEnabled: pointer.matches,
                trailAlways: pointer.matches,
                touchAction: 'auto',
                inputFilter: event => !document.querySelector('dialog[open]') &&
                    !event.target?.closest?.('input,textarea,iframe,[contenteditable],.photo,.preview-photo,pre,table,video,#pointer-effects')
            });
        } catch {
            if (request !== revision) return;
            stop();
            indicate(false);
            toggle.title = OsmiumUI.text('effects3');
        }
    }

    function toggleEffect() {
        preference = toggle.getAttribute('aria-pressed') !== 'true';
        const value = preference ? 'on' : 'off';
        try {
            localStorage.setItem(key, value);
            sessionStorage.removeItem(key);
        } catch {
            try { sessionStorage.setItem(key, value); } catch {}
        }
        sync();
    }
    function updatePreference(event) {
        if (event.key !== key && event.key !== null) return;
        preference = readPreference('localStorage');
        try { sessionStorage.removeItem(key); } catch {}
        sync();
    }

    const observer = new MutationObserver(() => effect?.updateConfig({ themeColor: color() }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    toggle.addEventListener('click', toggleEffect);
    window.addEventListener('storage', updatePreference);
    window.addEventListener('pageshow', restore);
    motion.addEventListener('change', sync);
    pointer.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', stop);
    sync();

    function restore(event) {
        if (!event.persisted) return;
        preference = readPreference('sessionStorage') ?? readPreference('localStorage');
        sync();
    }

    return () => {
        stop();
        observer.disconnect();
        toggle.removeEventListener('click', toggleEffect);
        window.removeEventListener('storage', updatePreference);
        window.removeEventListener('pageshow', restore);
        window.removeEventListener('pagehide', stop);
        motion.removeEventListener('change', sync);
        pointer.removeEventListener('change', sync);
        document.removeEventListener('visibilitychange', sync);
    };
}
