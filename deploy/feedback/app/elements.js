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
export function loadedImage(source, onLoad) {
    if (typeof source !== 'string' || source.length > 92000 ||
        !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(source)) return;
    const image = el('img');
    image.alt = '';
    image.decoding = 'async';
    image.onload = () => {
        if (image.naturalWidth && image.naturalHeight) onLoad(image);
    };
    image.src = source;
}
export function authorAvatar(source, name, anchor, cls = 'author-avatar') {
    loadedImage(source, image => {
        image.className = cls;
        image.title = name;
        if (anchor.isConnected) anchor.before(image);
    });
}
