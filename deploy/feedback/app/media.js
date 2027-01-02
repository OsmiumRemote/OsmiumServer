import { el, link, loadedImage, imageLoading } from './elements.js';

const picture = document.getElementById('picture');
const fullImage = picture.querySelector('img');
document.getElementById('close-picture').onclick = () => picture.close();
picture.onclose = () => {
    fullImage.onload = fullImage.onerror = null;
    fullImage.removeAttribute('src');
    picture.removeAttribute('aria-busy');
    picture.querySelector('.picture-error')?.remove();
};
picture.onclick = event => { if (event.target === picture) picture.close(); };
const maxImages = 4;
const maxBytes = 5000000;

export function githubURL(raw) {
    if (typeof raw !== 'string' || raw.length > 512) return null;
    const match = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100})((?:\/[a-z0-9._+%@~-]+)*\/?)(?:#[a-z0-9._:-]+)?$/i.exec(raw.trim());
    if (!match || /^\.+$/.test(match[2]) ||
        /(?:^|\/)\.{1,2}(?:\/|$)|%(?:2e|2f|5c|25|0[0-9a-f]|1[0-9a-f]|7f)|%(?![a-f0-9]{2})/i.test(match[3])) return null;
    return new URL(match[0]);
}

export function githubLines(value) {
    return [...new Set(value.split(/\r?\n/).map(url => url.trim()).filter(Boolean))];
}

export function githubCards(links, text = '') {
    const previews = new Map();
    for (const item of Array.isArray(links) ? links : links ? [links] : []) {
        if (githubURL(item?.url) && previews.size < 5) previews.set(item.url, item);
    }
    for (const match of text.matchAll(/https:\/\/github\.com\/[a-z0-9._+%/@~#:-]+/gi)) {
        if (previews.size >= 5) break;
        const url = match[0].replace(/\.+$/, '');
        if (githubURL(url) && !previews.has(url)) previews.set(url, { url });
    }
    if (!previews.size) return null;
    return el('div', 'github-cards', ...[...previews.values()].map(githubCard));
}

function githubCard(item) {
    const url = githubURL(item.url);
    if (!url) return null;
    const [, owner, repo, kind, number] = url.pathname.split('/');
    const project = owner + '/' + repo;
    const type = { issues: 'Issue', pull: 'Pull Request', discussions: 'Discussion' }[kind];
    const context = type && /^[1-9]\d{0,9}$/.test(number) ? project + ' - ' + type + ' #' + number : project;
    const title = item?.title || context;
    const caption = title === context ? 'GitHub' : 'GitHub - ' + context;
    const copy = el('span', 'github-copy', el('small', '', caption), el('strong', '', title),
        el('span', 'github-summary', item?.description || url.pathname.slice(1) + url.hash));
    const art = el('span', 'github-art');
    if (loadedImage(item?.thumbnail, image => {
        art.replaceChildren(image);
        art.classList.remove('skeleton');
    }, () => art.classList.remove('skeleton'))) art.classList.add('skeleton');
    const card = link(url.href, copy, 'github-card');
    card.append(art);
    card.target = '_blank';
    card.rel = 'noopener noreferrer nofollow ugc';
    return card;
}

async function compressImage(file) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 48000000) {
        throw new Error('format');
    }
    const picture = new Image();
    const source = URL.createObjectURL(file);
    const canvas = document.createElement('canvas');
    try {
        picture.src = source;
        await picture.decode();
        const width = picture.naturalWidth, height = picture.naturalHeight;
        if (!width || !height || width * height > 64000000) throw new Error('format');
        let scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(8388608 / (width * height)));
        const context = canvas.getContext('2d', { alpha: false });
        for (let round = 0; round < 3; round++) {
            canvas.width = Math.max(1, Math.floor(width * scale));
            canvas.height = Math.max(1, Math.floor(height * scale));
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.imageSmoothingQuality = 'high';
            context.drawImage(picture, 0, 0, canvas.width, canvas.height);
            for (const quality of [0.93, 0.84, 0.73]) {
                const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
                if (blob?.type === 'image/jpeg' && blob.size > 0 && blob.size < maxBytes) return blob;
            }
            scale *= 0.75;
        }
        throw new Error('size');
    } finally {
        URL.revokeObjectURL(source);
        canvas.width = canvas.height = 0;
    }
}

export function showPicture(src,label) {
    fullImage.hidden = false;
    fullImage.alt = label;
    fullImage.referrerPolicy='no-referrer';
    imageLoading(fullImage, picture, () => {
        fullImage.hidden = true;
        picture.append(el('p', 'picture-error', OsmiumUI.text('media1')));
    });
    fullImage.src = src;
    picture.showModal();
}

function pictureButton(src, label) {
    const image = el('img');
    image.alt = label;
    image.loading = 'lazy';
    image.decoding = 'async';
    const open = el('button', 'photo', image);
    open.type = 'button';
    open.onclick = () => showPicture(src,label);
    imageLoading(image, open, () => {
        open.textContent = OsmiumUI.text('app142');
        open.onclick = () => open.replaceWith(pictureButton(src, label));
    });
    image.src = src;
    return open;
}

export function imageEditor(form, notice) {
    const files = [];
    const input = el('input');
    Object.assign(input, { type: 'file', hidden: true, multiple: true, accept: 'image/png,image/jpeg,image/webp' });
    const choose = el('button', 'choose-image', OsmiumUI.text('media2'));
    choose.type = 'button';
    const list = el('div', 'photos');
    const hint = el('small', 'hint');
    hint.setAttribute('aria-live', 'polite');
    const root = el('div', 'image-editor', el('div', 'line', input, choose, hint), list);
    let processing = false, sending = false;
    function render() {
        choose.disabled = processing || sending || files.length >= maxImages;
        const reply = form.elements.namedItem('content');
        const required = !files.length && !Number(form.dataset.fileCount);
        if (reply && reply.required !== required) {
            reply.required = required;
            reply.dispatchEvent(new Event('input', { bubbles: true }));
        }
        hint.textContent = processing ? OsmiumUI.text('media3') : files.length ?
            OsmiumUI.text('media4', files.length, maxImages) : OsmiumUI.text('media5');
        for (const button of list.querySelectorAll('.remove-image')) button.disabled = sending || processing;
    }
    form.addEventListener('attachmentschange', render);
    async function add(picked) {
        if (processing || sending) return;
        processing = true;
        render();
        try {
            for (const file of picked) {
                if (files.length >= maxImages) {
                    notice(OsmiumUI.text('media6'));
                    break;
                }
                const placeholder = el('div', 'skeleton sk-compress');
                placeholder.setAttribute('aria-hidden', 'true');
                list.append(placeholder);
                try {
                    const blob = await compressImage(file);
                    const entry = { blob, url: URL.createObjectURL(blob), tile: null };
                    const remove = el('button', 'remove-image', '×');
                    remove.type = 'button';
                    remove.setAttribute('aria-label', OsmiumUI.text('media7'));
                    const tile = el('div', 'preview-photo', pictureButton(entry.url, OsmiumUI.text('media8')), remove);
                    entry.tile = tile;
                    remove.onclick = () => {
                        if (processing || sending) return;
                        URL.revokeObjectURL(entry.url);
                        files.splice(files.indexOf(entry), 1);
                        tile.remove();
                        render();
                    };
                    files.push(entry);
                    placeholder.replaceWith(tile);
                    render();
                } catch {
                    placeholder.remove();
                    notice(OsmiumUI.text('media9'));
                }
            }
        } finally {
            processing = false;
            render();
        }
    }
    choose.onclick = () => input.click();
    input.onchange = () => {
        const picked = Array.from(input.files);
        input.value = '';
        add(picked);
    };
    form.addEventListener('paste', event => {
        const pictures = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
        if (!pictures.length) return;
        event.preventDefault();
        add(pictures);
    });
    render();
    return {
        root,
        get processing() { return processing; },
        lock(value) { sending = value; render(); },
        expire() { for (const file of files) file.id = null; },
        async upload(request, send) {
            const ids = [];
            for (const file of files) {
                if (!file.id || Date.now() >= file.expires) {
                    send.textContent = OsmiumUI.join(OsmiumUI.text('media10'), ids.length + 1) + '/' + files.length + '…';
                    file.tile.setAttribute('aria-busy', 'true');
                    let result;
                    try {
                        result = await request('images', file.blob);
                    } finally {
                        file.tile.removeAttribute('aria-busy');
                    }
                    if (!/^[a-f0-9]{32}$/.test(result.id)) throw new Error('image');
                    file.id = result.id;
                    file.expires = Date.now() + 540000;
                }
                ids.push(file.id);
            }
            return ids;
        }
    };
}

export function imageGallery(images, post) {
    if (!images?.length) return null;
    const gallery = el('div', 'photos');
    gallery.dataset.post = post;
    const labels = { pending: OsmiumUI.text('media11'), rejected: OsmiumUI.text('media12'), unavailable: OsmiumUI.text('media13') };
    for (const [index, entry] of images.entries()) {
        if (entry.state === 'approved' && /^[a-f0-9]{32}$/.test(entry.id)) {
            gallery.append(pictureButton('/feedback/images/' + entry.id, OsmiumUI.join(OsmiumUI.text('media14'), index + 1)));
        } else if (labels[entry.state]) {
            const status = el('span', 'image-state', labels[entry.state]);
            status.dataset.review = entry.state;
            gallery.append(status);
        }
    }
    return gallery;
}
