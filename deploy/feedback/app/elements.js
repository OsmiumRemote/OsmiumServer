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
