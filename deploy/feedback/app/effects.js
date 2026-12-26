const motion = matchMedia('(prefers-reduced-motion: reduce)');
const pointer = matchMedia('(any-hover: hover) and (any-pointer: fine)');
const color = () => document.documentElement.dataset.theme === 'dark' ? '#ba9bff' : '#338fec';
const toggle = document.getElementById('pointer-effects');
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
    toggle.title = enabled ? '关闭鼠标特效' : '开启鼠标特效';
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
                !event.target?.closest?.('input,textarea,iframe,[contenteditable],.photo,.preview-photo,#pointer-effects')
        });
    } catch {
        if (request !== revision) return;
        stop();
        indicate(false);
        toggle.title = '特效加载失败，点击重试';
    }
}

toggle.addEventListener('click', () => {
    preference = toggle.getAttribute('aria-pressed') !== 'true';
    const value = preference ? 'on' : 'off';
    try {
        localStorage.setItem(key, value);
        sessionStorage.removeItem(key);
    } catch {
        try { sessionStorage.setItem(key, value); } catch {}
    }
    sync();
});
window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    preference = readPreference('localStorage');
    try { sessionStorage.removeItem(key); } catch {}
    sync();
});
new MutationObserver(() => effect?.updateConfig({ themeColor: color() }))
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
motion.addEventListener('change', sync);
pointer.addEventListener('change', sync);
document.addEventListener('visibilitychange', sync);
window.addEventListener('pagehide', stop);
sync();
