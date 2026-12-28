import { fadeSkeleton } from './elements.js';

const wallpaper = document.querySelector('body > .wallpaper');
const placeholder = document.querySelector('body > .sk-wallpaper');

function requestImage(url) {
    return new Promise(resolve => {
        wallpaper.onload = () => resolve(true);
        wallpaper.onerror = () => resolve(false);
        wallpaper.src = url;
    });
}

async function load() {
    const url = wallpaper.dataset.src;
    if (await requestImage(url)) return true;
    await new Promise(resolve => setTimeout(resolve, 1200));
    return requestImage(url + '&retry=1');
}

async function showWallpaper() {
    try {
        if (!wallpaper || matchMedia('(forced-colors: active), (prefers-reduced-transparency: reduce)').matches) return;
        const loaded = navigator.locks
            ? await navigator.locks.request('osmium-feedback-background', load).catch(load)
            : await load();
        wallpaper.onload = wallpaper.onerror = null;
        if (loaded) wallpaper.classList.add('loaded');
        else wallpaper.remove();
    } finally {
        fadeSkeleton(placeholder);
    }
}

showWallpaper();
