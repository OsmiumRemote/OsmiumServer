import { el } from './elements.js';

const maxBytes = 30000000;
const maxFiles = 3;
const images = /\.(?:avif|bmp|gif|ico|heic|heif|jpe?g|jfif|png|svgz?|tiff?|webp)$/i;

export function guardFileLinks(root, confirmAction) {
    const risky = /\.(?:exe|dll|sys|com|scr|cpl|ocx|pif|msi|mst|msu|msp|msix(?:bundle)?|appx(?:bundle)?|appinstaller|reg|inf|chm|lnk|url|scf|hta|vbs?|vbe|ws[fh]|ps(?:m|d)?1|cmd|bat|js[ex]?|mjs|cjs|jar|jnlp|class|war|apk[ms]?|xapk|aab|dex|hap|hsp|app|dmg|pkg|mpkg|ipa|kext|dylib|command|workflow|action|scpt|osascript|iso|img|vhdx?|so|elf|bin|run|appimage|flatpak|snap|desktop|deb|rpm|sh|bash|zsh|fish|py[wcz]?|pl|rb|php|lua|html?|xhtml|docm|xlsm|pptm)(?:\.|$)/i;
    const intercept = async event => {
        const link = event.target.closest?.('a[href]');
        if (!link || event.defaultPrevented || event.button > 1) return;
        const url = new URL(link.href);
        if (url.protocol !== 'https:' || url.origin === location.origin) return;
        let name = url.pathname.split('/').at(-1);
        try { name = decodeURIComponent(name); } catch {}
        if (!risky.test(name) && !(link.classList.contains('sync-attachment') && risky.test(link.textContent.trim()))) return;
        event.preventDefault();
        if (await confirmAction(OsmiumUI.text('files1'), OsmiumUI.text('files2', url.hostname, name.slice(0, 180)), OsmiumUI.text('files3'))) {
            window.open(url.href, '_blank', 'noopener,noreferrer');
        }
    };
    root.addEventListener('click', intercept);
    root.addEventListener('auxclick', intercept);
}

function sizeText(size) {
    if (size < 1000) return size + ' B';
    if (size < 1000000) return Number((size / 1000).toFixed(1)) + ' KB';
    return Number((size / 1000000).toFixed(2)) + ' MB';
}

function fileRow(file, action) {
    const suffix = file.name.split('.').at(-1);
    const tag = /^[a-z0-9]{1,5}$/i.test(suffix) && file.name.includes('.') ? suffix.toUpperCase() : 'FILE';
    const name = el('bdi', 'file-name', file.name);
    name.dir = 'ltr';
    name.title = file.name;
    const type = el('span', 'file-type', tag);
    type.setAttribute('aria-hidden', 'true');
    const info = el('div', 'file-info', name, el('small', '', sizeText(file.size), file.risky ? ' ' + OsmiumUI.text('files4') : ''));
    const row = el('div', 'file-row', type, info, action);
    if (file.risky) row.classList.add('file-risk');
    return row;
}

export function fileEditor(form, notice) {
    const entries = [];
    const input = el('input');
    Object.assign(input, { type: 'file', hidden: true, multiple: true });
    const choose = el('button', 'choose-image', OsmiumUI.text('files5'));
    choose.type = 'button';
    const rows = el('div', 'file-rows');
    const hint = el('small', 'hint', OsmiumUI.text('files6'));
    const root = el('div', 'file-editor', el('div', 'line', choose, input, hint), rows);
    let locked = false;
    function render() {
        choose.disabled = locked || entries.length >= maxFiles;
        for (const entry of entries) entry.remove.disabled = locked;
        rows.replaceChildren(...entries.map(entry => entry.row));
        form.dataset.fileCount = String(entries.length);
        form.dispatchEvent(new Event('attachmentschange'));
    }
    choose.onclick = () => input.click();
    input.onchange = () => {
        if (locked) return;
        const selected = Array.from(input.files);
        input.value = '';
        for (const file of selected) {
            if (entries.length >= maxFiles) {
                notice(OsmiumUI.text('files7'));
                break;
            }
            if (!file.size || file.size > maxBytes) {
                notice(OsmiumUI.text('files8'));
                continue;
            }
            if (images.test(file.name) || file.type.startsWith('image/')) {
                notice(OsmiumUI.text('files9'));
                continue;
            }
            if (entries.some(item => item.file.name === file.name && item.file.size === file.size &&
                item.file.lastModified === file.lastModified)) continue;
            const remove = el('button', 'ghost', OsmiumUI.text('files10'));
            remove.type = 'button';
            remove.setAttribute('aria-label', OsmiumUI.text('files11', file.name));
            const row = fileRow(file, remove);
            const progress = el('progress', 'file-progress');
            progress.hidden = true;
            progress.max = file.size;
            progress.setAttribute('aria-label', OsmiumUI.text('files12', file.name));
            row.append(progress);
            const entry = { file, row, remove, progress };
            remove.onclick = () => {
                if (locked) return;
                entries.splice(entries.indexOf(entry), 1);
                render();
            };
            entries.push(entry);
        }
        render();
    };
    return {
        root,
        lock(value) { locked = value; render(); },
        expire() { for (const entry of entries) entry.id = null; },
        async upload(request, send) {
            const ids = [];
            for (const entry of entries) {
                const { file, progress } = entry;
                if (!entry.id || Date.now() >= entry.expires) {
                    const info = await request('files/begin', { name: file.name, size: file.size });
                    if (!/^[a-f0-9]{32}$/.test(info.id) || info.partBytes !== 3000000) throw new Error('file');
                    progress.value = 0;
                    progress.hidden = false;
                    for (let start = 0, index = 0; start < file.size; start += info.partBytes, index++) {
                        const end = Math.min(start + info.partBytes, file.size);
                        send.textContent = OsmiumUI.text('files13') + ' ' + (ids.length + 1) + '/' + entries.length + ' - ' +
                            Math.floor(start * 100 / file.size) + '%';
                        const part = await request('files/part/' + info.id + '/' + index, file.slice(start, end));
                        if (part.received !== index + 1 || part.complete !== (end === file.size)) throw new Error('fileExpired');
                        progress.value = end;
                    }
                    entry.id = info.id;
                    entry.expires = Date.now() + 1740000;
                    progress.hidden = true;
                }
                ids.push(entry.id);
            }
            return ids;
        }
    };
}

function follow(address, name) {
    const link = el('a');
    link.href = address;
    link.download = name;
    link.referrerPolicy = 'no-referrer';
    document.body.append(link);
    link.click();
    link.remove();
}

function encodeChunk(bytes) {
    if (bytes.toBase64) return bytes.toBase64();
    let raw = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(raw);
}

async function saveNative(blob, name) {
    if (window.osmiumAttachment || window !== top || location.origin !== 'https://feedback.osmium.org.cn' ||
        !/^\/d\/[1-9][0-9]{0,11}$/.test(location.pathname)) throw new Error('unavailable');
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (window.osmiumAttachment) throw new Error('unavailable');
    const header = encodeChunk(new TextEncoder().encode(JSON.stringify({ name, size: bytes.length })));
    let timeout;
    try {
        await new Promise((resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('unavailable')), 300000);
            window.osmiumAttachment = (token, offset) => {
                if (token !== nonce) return '';
                if (offset === 'finish' || offset === 'fail') {
                    if (offset === 'finish') resolve();
                    else reject(new Error('unavailable'));
                    return '';
                }
                if (offset === 'header') return header;
                if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) return '';
                return encodeChunk(bytes.subarray(offset, offset + 98304));
            };
            window.OsmiumFileHost.postMessage(nonce);
        });
    } finally {
        clearTimeout(timeout);
        delete window.osmiumAttachment;
    }
}

async function save(file, ticket) {
    if (!/^[a-f0-9]{64}$/.test(ticket) || !/^[a-f0-9]{32}$/.test(file.id)) throw new Error('fileTicket');
    const path = '/feedback/files/download/' + file.id + '/' + ticket;
    if (window.chrome?.webview) return follow(path, file.name);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 125000);
    try {
        const response = await OsmiumUI.request(path, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error((await response.json()).error || 'unavailable');
        if (!response.headers.get('Content-Type')?.startsWith('application/octet-stream')) throw new Error('unavailable');
        const blob = await response.blob();
        if (!blob.size || blob.size !== file.size || blob.size > maxBytes) throw new Error('unavailable');
        if (typeof window.OsmiumFileHost?.postMessage === 'function') return await saveNative(blob, file.name);
        const address = URL.createObjectURL(blob);
        try { follow(address, file.name); }
        finally { setTimeout(() => URL.revokeObjectURL(address), 60000); }
    } finally { clearTimeout(timeout); }
}

export function downloads(files, options) {
    if (!files?.length) return null;
    const list = el('div', 'file-rows');
    for (const file of files) {
        if (!options.loggedIn) {
            list.append(fileRow(file, options.loginButton(OsmiumUI.text('files14'))));
            continue;
        }
        const action = el('button', 'ghost', OsmiumUI.text('files15'));
        action.type = 'button';
        action.setAttribute('aria-label', OsmiumUI.text('files16', file.name));
        action.onclick = async () => {
            if (action.disabled) return;
            action.disabled = true;
            try {
                if (file.risky && !await options.confirmAction(OsmiumUI.text('files17'),
                    OsmiumUI.text('files18', file.name, sizeText(file.size)), OsmiumUI.text('files19'))) return;
                action.textContent = OsmiumUI.text('files20');
                const result = await options.request('files/ticket', { id: file.id, confirmed: file.risky === true });
                await save(file, result.ticket);
            } catch (error) {
                options.failure(error);
            } finally {
                action.disabled = false;
                action.textContent = OsmiumUI.text('files15');
            }
        };
        list.append(fileRow(file, action));
    }
    return list;
}
