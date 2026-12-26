const motion = matchMedia('(prefers-reduced-motion: reduce)');
const pointer = matchMedia('(any-hover: hover) and (any-pointer: fine)');
const color = () => document.documentElement.dataset.theme === 'dark' ? '#ba9bff' : '#338fec';
let effect;
let revision = 0;

function stop() {
    revision++;
    effect?.destroy();
    effect = null;
}

async function sync() {
    stop();
    if (document.hidden || motion.matches || navigator.connection?.saveData) return;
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
                !event.target?.closest?.('input,textarea,iframe,[contenteditable],.photo,.preview-photo')
        });
    } catch {
        stop();
    }
}

new MutationObserver(() => effect?.updateConfig({ themeColor: color() }))
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
motion.addEventListener('change', sync);
pointer.addEventListener('change', sync);
document.addEventListener('visibilitychange', sync);
window.addEventListener('pagehide', stop);
sync();
