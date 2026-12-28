export function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children.filter(c => c !== null && c !== undefined));
    return node;
}
export function link(url, label, cls = '') {
    const node = el('a', cls, label);
    node.href = url;
    return node;
}
export function fadeSkeleton(node) {
    if (!node) return;
    const remove = () => node.remove();
    if (!node.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return remove();
    node.animate([{ opacity: getComputedStyle(node).opacity }, { opacity: 0 }],
        { duration: 240, fill: 'forwards' }).finished.then(remove, remove);
}
export function reveal(host, ...children) {
    const leaving = [...host.children].filter(node => node.matches('.sk-page,.sk-login,#results-loading,.sk-log,.sk-lines') ||
        node.matches('.line') && node.querySelector('.skeleton'));
    if (!leaving.length || !host.isConnected || !host.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        host.replaceChildren(...children);
        return;
    }
    const layer = el('div', 'sk-leaving', ...leaving);
    layer.inert = true;
    layer.setAttribute('aria-hidden', 'true');
    layer.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    host.replaceChildren(...children);
    for (const node of host.children) {
        node.animate([{ opacity: 0, translate: '0 5px' }, { opacity: 1, translate: '0 0' }],
            { duration: 310, easing: 'cubic-bezier(.22,.7,.32,1)' });
    }
    host.append(layer);
    const remove = () => layer.remove();
    layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 190, easing: 'ease-out', fill: 'forwards' }).finished.then(remove, remove);
}
export function imageLoading(image, host = image, onError = () => image.remove()) {
    host.setAttribute('aria-busy', 'true');
    if (host === image) host.classList.add('skeleton');
    function finish() {
        image.onload = image.onerror = null;
        host.removeAttribute('aria-busy');
        host.classList.remove('skeleton');
        if (!image.naturalWidth || !image.naturalHeight) onError();
    }
    image.onload = image.onerror = finish;
    if (image.complete && image.hasAttribute('src')) finish();
}
export function loadedImage(source, onLoad, onError) {
    if (typeof source !== 'string' || source.length > 92000 ||
        !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(source)) return false;
    const image = el('img');
    image.alt = '';
    image.decoding = 'async';
    image.onload = () => {
        if (image.naturalWidth && image.naturalHeight) onLoad(image);
        else onError();
    };
    image.onerror = onError;
    image.src = source;
    return true;
}
export function authorAvatar(source, name, anchor, cls = 'author-avatar') {
    const pending = el('span', cls + ' skeleton');
    pending.setAttribute('aria-hidden', 'true');
    if (loadedImage(source, image => {
        image.className = cls;
        image.title = name;
        pending.replaceWith(image);
    }, () => pending.remove())) anchor.before(pending);
}
