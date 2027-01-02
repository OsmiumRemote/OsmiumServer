import { el, link, authorAvatar, imageLoading, reveal } from './elements.js';
import { githubURL, githubCards, githubLines, imageEditor, imageGallery } from './media.js';
import { fileEditor, downloads, guardFileLinks } from './files.js';
import { contributor, featuredTag, profileMenu, mentionEditor } from './community.js';
import { markedText, referencePicker } from './references.js';
import { replyTree, reactionBar } from './replies.js';
import { bindEffects } from './effects.js';
import { githubActivity, githubLabels, issueOption, feedbackNumber, githubBody, githubSource, githubAuthor, watchGithub } from './tracking.js';
import { pager, pageAddress, rememberList, returnToList, sizeOf } from './pagination.js';
import { translator } from './translate.js';
import { bindSelection, replyMarkdown } from './selection.js';

await OsmiumUI.ready;

const $ = id => document.getElementById(id);
bindEffects($('pointer-effects'));
guardFileLinks($('main'), confirmAction);
const header = document.querySelector('header');
imageLoading(header.querySelector('.brand img'));
function syncHeaderHeight() {
    document.documentElement.style.setProperty('--header-height', header.offsetHeight + 'px');
}
syncHeaderHeight();
if ('ResizeObserver' in window) new ResizeObserver(syncHeaderHeight).observe(header);
else window.addEventListener('resize', syncHeaderHeight);

const wallpaper = document.querySelector('.wallpaper');
if (wallpaper) {
    const ready = () => fadeSkeleton(document.querySelector('.sk-wallpaper'));
    const load = () => new Promise(resolve => {
        let retried = false;
        wallpaper.onload = () => {
            ready();
            wallpaper.classList.add('loaded');
            resolve();
        };
        wallpaper.onerror = () => {
            if (retried) {
                ready();
                return resolve();
            }
            retried = true;
            setTimeout(() => { wallpaper.src = wallpaper.dataset.src + '&retry=1'; }, 1200);
        };
        wallpaper.src = wallpaper.dataset.src;
    });
    if (navigator.locks) navigator.locks.request('osmium-feedback-background', load).catch(load);
    else load();
}
function fadeSkeleton(node) {
    if (!node) return;
    const remove = () => node.remove();
    if (!node.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return remove();
    node.animate([{ opacity: getComputedStyle(node).opacity }, { opacity: 0 }],
        { duration: 240, fill: 'forwards' }).finished.then(remove, remove);
}
let bannerRequest = 0;
const bannerImages = new Map();
function prepareBanner(theme) {
    if (bannerImages.has(theme)) return bannerImages.get(theme);
    const image = new Image();
    image.src = theme === 'dark' ? '/sky-dark.webp' : '/sky.webp';
    const ready = image.decode().then(() => true, () => {
        bannerImages.delete(theme);
        return false;
    });
    bannerImages.set(theme, ready);
    return ready;
}
async function loadBanner() {
    const banner = document.querySelector('main > .skyline');
    if (!banner) return;
    const id = ++bannerRequest;
    const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    if (banner.dataset.art === theme) return;
    if (!banner.dataset.art) banner.classList.add('sk-cover');
    const loaded = await prepareBanner(theme);
    if (id !== bannerRequest) return;
    if (loaded) banner.dataset.art = theme;
    else if (!banner.dataset.art) banner.dataset.art = 'fallback';
    banner.classList.remove('sk-cover');
    if (!navigator.connection?.saveData) prepareBanner(theme === 'dark' ? 'light' : 'dark');
}
new MutationObserver(loadBanner).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
const address = new URL(location.href);
const ticket = new URLSearchParams(address.hash.slice(1)).get('ticket');
if (address.hash) history.replaceState(null, '', address.pathname + address.search);
const pages = { '/': OsmiumUI.text('app1'), '/featured': OsmiumUI.text('app2'), '/mine': OsmiumUI.text('app3'), '/following': OsmiumUI.text('app4') };
const platforms = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', harmony: OsmiumUI.text('app5'), web: 'Web' };
const targets = { ...platforms, general: OsmiumUI.text('app6') };
const suggestions = { feature: OsmiumUI.text('app7'), improvement: OsmiumUI.text('app8') };
const categories = { issue: OsmiumUI.text('app9'), suggestion: OsmiumUI.text('app10'), ...suggestions, github: OsmiumUI.text('app11') };
const states = { submitted: OsmiumUI.text('app12'), reviewing: OsmiumUI.text('app13'), need_info: OsmiumUI.text('app14'), in_progress: OsmiumUI.text('app15'), fixed: OsmiumUI.text('app16'), closed: OsmiumUI.text('app17') };
const suggestionStates = {
    submitted: OsmiumUI.text('app12'), reviewing: OsmiumUI.text('app18'), need_info: OsmiumUI.text('app14'), planned: OsmiumUI.text('app19'),
    in_progress: OsmiumUI.text('app20'), fixed: OsmiumUI.text('app21'), declined: OsmiumUI.text('app22'), closed: OsmiumUI.text('app17')
};
const allStates = { ...suggestionStates, reviewing: OsmiumUI.text('app23'), in_progress: OsmiumUI.text('app15'), fixed: OsmiumUI.text('app24') };
const roles = { controller: OsmiumUI.text('app25'), host: OsmiumUI.text('app26'), unknown: OsmiumUI.text('app27') };
const messages = {
    file: OsmiumUI.text('app28'), fileName: OsmiumUI.text('app29'),
    fileExpired: OsmiumUI.text('app30'), useImage: OsmiumUI.text('app31'),
    fileBusy: OsmiumUI.text('app32'), fileQuota: OsmiumUI.text('app33'),
    fileTicket: OsmiumUI.text('app34'), fileWarning: OsmiumUI.text('app35'),
    platform: OsmiumUI.text('app36'),
    category: OsmiumUI.text('app37'),
    github: OsmiumUI.text('app38'),
    githubLimit: OsmiumUI.text('app39'),
    trackingUrl: OsmiumUI.text('app40'),
    trackingLimit: OsmiumUI.text('app41'),
    trackingExists: OsmiumUI.text('app42'),
    trackingChanged: OsmiumUI.text('app43'),
    trackingBusy: OsmiumUI.text('app44'),
    docsLimit: OsmiumUI.text('app45'),
    mention: OsmiumUI.text('app46'), mentionText: OsmiumUI.text('app47'),
    suspended: OsmiumUI.text('app48'),
    image: OsmiumUI.text('app49'),
    imageExpired: OsmiumUI.text('app50'), processing: OsmiumUI.text('app51'),
    login: OsmiumUI.text('app52'), csrf: OsmiumUI.text('app53'),
    invalid: OsmiumUI.text('app54'), secret: OsmiumUI.text('app55'),
    captcha: OsmiumUI.text('app56'), denied: OsmiumUI.text('app57'), missing: OsmiumUI.text('app58'),
    unavailable: OsmiumUI.text('app59'), diagnostics: OsmiumUI.text('app60'),
    slow: OsmiumUI.text('app61'), limit: OsmiumUI.text('app62')
};
const metricNames = ['', OsmiumUI.text('app63'), OsmiumUI.text('app64'), OsmiumUI.text('app65'), OsmiumUI.text('app66'), OsmiumUI.text('app67'), OsmiumUI.text('app68'), OsmiumUI.text('app69'), OsmiumUI.text('app70'),
    OsmiumUI.text('app71'), OsmiumUI.text('app72'), OsmiumUI.text('app73'), OsmiumUI.text('app74'), OsmiumUI.text('app75'), OsmiumUI.text('app76'), OsmiumUI.text('app77'), OsmiumUI.text('app78'), OsmiumUI.text('app79'), OsmiumUI.text('app80'), OsmiumUI.text('app81'), OsmiumUI.text('app82')];
const loginUrl = 'https://web.osmium.org.cn/?feedback=login';
const page = Math.min(10000, Math.max(1, parseInt(address.searchParams.get('page'), 10) || 1));
const main = $('main');
let session = {};
let toastTimer;

function button(label, cls, action) {
    const node = el('button', cls, label);
    node.type = 'button';
    node.onclick = async () => {
        node.disabled = true;
        node.setAttribute('aria-busy', 'true');
        try { await action(); } catch (error) { failure(error); } finally {
            node.disabled = false;
            node.removeAttribute('aria-busy');
        }
    };
    return node;
}
function submit(label) {
    const node = el('button', 'primary', label);
    node.type = 'submit';
    return node;
}
function notice(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 5500);
}
function failure(error) {
    if (error.message === 'cancelled') return;
    notice(messages[error.message] || messages.unavailable);
}
function time(value) {
    const date = new Date(value * 1000);
    const node = el('time', '', date.toLocaleString(OsmiumUI.locale, { dateStyle: 'medium', timeStyle: 'short' }));
    node.dateTime = date.toISOString();
    return node;
}
let pickerSerial = 0;
let collapsePicker;

function picker(name, options, initial, prompt, label) {
    const id = 'picker-' + ++pickerSerial;
    const entries = Object.entries(options);
    if (prompt) entries.unshift(['', prompt]);
    const field = el('input');
    field.type = 'hidden';
    field.name = name;
    const caption = el('span');
    const trigger = el('button', 'choice-trigger', caption);
    trigger.type = 'button';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', id);
    const root = el('div', 'choice', trigger, field);
    const menu = el('div', 'choice-menu');
    menu.id = id;
    menu.hidden = true;
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', label);
    const rows = entries.map(([key, title], index) => {
        const row = el('div', 'choice-option', title);
        if (name === 'state' && key) row.dataset.state = key;
        row.id = id + '-' + index;
        row.setAttribute('role', 'option');
        row.onpointerdown = event => {
            if (event.pointerType === 'mouse') event.preventDefault();
        };
        row.onclick = () => select(index, true);
        row.onpointermove = event => {
            if (event.pointerType === 'mouse') highlight(index, false);
        };
        menu.append(row);
        return row;
    });
    let active = 0, selected = 0, prefix = '', lastKey = 0;
    function highlight(index, scroll) {
        active = Math.max(0, Math.min(index, entries.length - 1));
        rows.forEach((row, i) => row.classList.toggle('active', active === i));
        trigger.setAttribute('aria-activedescendant', rows[active].id);
        if (scroll) rows[active].scrollIntoView({ block: 'nearest' });
    }
    function select(index, user) {
        const changed = index !== selected;
        selected = index;
        [field.value, caption.textContent] = entries[index];
        if (name === 'state') caption.dataset.state = field.value;
        rows.forEach((row, i) => row.setAttribute('aria-selected', String(selected === i)));
        if (!user) return;
        close();
        trigger.focus({ preventScroll: true });
        if (changed) field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function position() {
        const rect = trigger.getBoundingClientRect();
        const gap = 7, margin = 10;
        const width = Math.min(innerWidth - 2 * margin, Math.max(rect.width, 164));
        const below = innerHeight - rect.bottom - margin - gap;
        const above = rect.top - header.getBoundingClientRect().bottom - margin - gap;
        const up = below < Math.min(menu.scrollHeight + 2, 344) && above > below;
        menu.style.width = width + 'px';
        menu.style.maxHeight = Math.max(0, Math.min(344, up ? above : below)) + 'px';
        menu.style.left = Math.max(margin, Math.min(innerWidth - margin - width, rect.left)) + 'px';
        menu.style.top = (up ? rect.top - gap - menu.offsetHeight : rect.bottom + gap) + 'px';
        menu.classList.toggle('above', up);
    }
    function dismiss(event) {
        if (!(event.target instanceof Node) || (!root.contains(event.target) && !menu.contains(event.target))) close();
    }
    function close() {
        if (menu.hidden) return;
        menu.hidden = true;
        menu.remove();
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
        document.removeEventListener('pointerdown', dismiss, true);
        document.removeEventListener('focusin', dismiss, true);
        window.removeEventListener('resize', position);
        window.removeEventListener('scroll', dismiss, true);
        collapsePicker = null;
        prefix = '';
    }
    function open() {
        if (!menu.hidden) return;
        collapsePicker?.();
        collapsePicker = close;
        document.body.append(menu);
        menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        position();
        highlight(selected, true);
        document.addEventListener('pointerdown', dismiss, true);
        document.addEventListener('focusin', dismiss, true);
        window.addEventListener('resize', position);
        window.addEventListener('scroll', dismiss, true);
    }
    trigger.onclick = () => menu.hidden ? open() : close();
    trigger.onkeydown = event => {
        if (event.key === 'Tab') return close();
        if (event.ctrlKey || event.metaKey) return;
        const shown = !menu.hidden;
        if (event.key === 'Escape') {
            if (!shown) return;
            close();
        } else if (['Enter', ' '].includes(event.key)) {
            if (shown) select(active, true);
            else open();
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            open();
            if (event.key === 'Home') highlight(0, true);
            else if (event.key === 'End') highlight(rows.length - 1, true);
            else if (shown) highlight(active + (event.key === 'ArrowDown' ? 1 : -1), true);
        } else if (!event.altKey && event.key.length === 1) {
            open();
            const now = performance.now();
            prefix = (now - lastKey < 700 ? prefix : '') + event.key.toLowerCase();
            lastKey = now;
            const index = entries.findIndex(([, text]) => text.toLowerCase().startsWith(prefix));
            if (index !== -1) highlight(index, true);
        } else return;
        event.preventDefault();
    };
    select(Math.max(0, entries.findIndex(([key]) => initial === key)), false);
    return { root, field, trigger, update(value) {
        const index = entries.findIndex(([key]) => key===value);
        if (index>=0) select(index,false);
    } };
}
function editorField(label, input, choice = null) {
    const control = choice?.trigger ?? input;
    const caption = el('label', '', label);
    control.id = 'editor-' + input.name;
    caption.htmlFor = control.id;
    return el('div', 'field', caption, choice?.root ?? input);
}
function textField(name, label, placeholder, min, max, lines = 0, initial = '') {
    const input = el(lines ? 'textarea' : 'input');
    Object.assign(input, { name, placeholder, required: min > 0, minLength: min, maxLength: max, value: initial });
    if (lines) input.rows = lines;
    return editorField(label, input);
}
function fieldError(input) {
    if (input.name === 'platform' || input.name === 'category') return input.value ? '' : messages[input.name];
    const value = input.value;
    if (!value) return input.required ? OsmiumUI.text('app83') : '';
    if (input.name === 'github') {
        const urls = githubLines(value);
        if (urls.length > 5) return messages.githubLimit;
        return urls.every(githubURL) ? '' : messages.github;
    }
    if (/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
        return OsmiumUI.text('app84');
    }
    const count = Array.from(value.replace(/[\p{Z}\p{C}]/gu, '')).length;
    if (!count) return OsmiumUI.text('app85');
    if (count < input.minLength) {
        const excluded = /[\p{Z}\p{C}]/u.test(value) ? OsmiumUI.text('app86') : '';
        return OsmiumUI.text('app87', input.minLength, count, excluded);
    }
    if (input.maxLength >= 0 && (input.validity.tooLong || Array.from(value).length > input.maxLength)) {
        return OsmiumUI.text('app88', input.maxLength);
    }
    return input.validity.valid ? '' : OsmiumUI.text('app89');
}
function publishValidator(form) {
    form.noValidate = true;
    const hint = el('span', 'field-error');
    hint.setAttribute('aria-live', 'polite');
    hint.setAttribute('aria-atomic', 'true');
    const fields = Array.from(form.querySelectorAll('.field'), root => {
        const input = root.querySelector('input,textarea');
        return { root, input, control: root.querySelector('.choice-trigger') ?? input };
    });
    let active;
    function clear() {
        if (!active) return;
        active.control.removeAttribute('aria-invalid');
        active.control.removeAttribute('aria-describedby');
        hint.remove();
        active = null;
    }
    function refresh(event) {
        if (!active || event.target !== active.input || event.isComposing) return;
        const message = fieldError(active.input);
        if (!message) clear();
        else if (hint.textContent !== message) hint.textContent = message;
    }
    form.addEventListener('input', refresh);
    form.addEventListener('compositionend', refresh);
    form.addEventListener('change', refresh);
    return () => {
        clear();
        for (const field of fields) {
            const message = fieldError(field.input);
            if (!message) continue;
            active = field;
            hint.id = field.control.id + '-error';
            hint.textContent = message;
            field.root.append(hint);
            field.control.setAttribute('aria-invalid', 'true');
            field.control.setAttribute('aria-describedby', hint.id);
            field.control.focus({ preventScroll: true });
            field.root.scrollIntoView({ block: 'nearest' });
            return false;
        }
        return true;
    };
}
function categoryTag(category) {
    const tag = el('span', 'category', categories[category] || categories.issue);
    tag.dataset.category = category || 'issue';
    return tag;
}
function stateTag(value, category) {
    const tag = el('span', 'state', (Object.hasOwn(suggestions, category) ? suggestionStates : states)[value]);
    tag.dataset.state = value;
    return tag;
}
function loginButton(text = OsmiumUI.text('app90')) {
    const action = link(loginUrl, text, 'btn primary');
    action.onclick = () => {
        try { sessionStorage.setItem('feedbackReturn', location.pathname + location.search); } catch {}
    };
    return action;
}
function loginPanel() {
    return el('section', 'panel empty', el('h2', '', OsmiumUI.text('app91')), el('p', '', OsmiumUI.text('app92')), loginButton(OsmiumUI.text('app93')));
}
function navigation() {
    $('account').removeAttribute('aria-busy');
    for (const a of document.querySelectorAll('nav a')) {
        if (a.pathname === location.pathname) a.setAttribute('aria-current', 'page');
    }
    const user = session.user;
    if (!user) return reveal($('account'), loginButton(OsmiumUI.text('app90')));
    reveal($('account'), profileMenu(user, button(OsmiumUI.text('app94'), 'ghost', async () => {
        await request('logout', {});
        location.replace('/');
    })));
}
async function request(path, data = null) {
    const headers = { Accept: 'application/json' };
    const binary = data instanceof Blob;
    const image = binary && path === 'images';
    if (data) {
        headers['Content-Type'] = image ? 'image/jpeg' : binary ? 'application/octet-stream' : 'application/json';
        headers['X-Feedback-Request'] = '1';
        if (session.csrf) headers['X-CSRF-Token'] = session.csrf;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), binary ? 90000 : 38000);
    try {
        const res = await OsmiumUI.request('/feedback/' + path, {
            method: data ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', headers,
            body: binary ? data : data ? JSON.stringify(data) : undefined, cache: 'no-store', signal: controller.signal
        });
        if (res.status === 413 && binary) throw new Error(image ? 'image' : 'file');
        const json = await res.json();
        if (!res.ok) {
            if (res.status === 401) { session = {}; navigation(); }
            throw new Error(json.error || 'unavailable');
        }
        return json;
    } finally { clearTimeout(timeout); }
}
function pagination(view) {
    return pager(view,picker,'listing',(page,size) => location.assign(pageAddress(page,size)));
}
function guide(suggest = false) {
    const step = (title, info) => el('li', '', el('strong', '', title), el('p', '', info));
    const avatar = el('img', 'guide-icon');
    imageLoading(avatar);
    Object.assign(avatar, { src: '/guide.webp', width: 46, height: 46, alt: '' });
    if (suggest) return el('aside', 'panel guide', el('div', 'line', avatar, el('h2', '', OsmiumUI.text('app95'))),
        el('ol', '', step(OsmiumUI.text('app96'), OsmiumUI.text('app97')),
            step(OsmiumUI.text('app98'), OsmiumUI.text('app99')),
            step(OsmiumUI.text('app100'), OsmiumUI.text('app101'))));
    return el('aside', 'panel guide', el('div', 'line', avatar, el('h2', '', OsmiumUI.text('app102'))),
        el('ol', '', step(OsmiumUI.text('app103'), OsmiumUI.text('app104')),
            step(OsmiumUI.text('app105'), OsmiumUI.text('app106')),
            step(OsmiumUI.text('app107'), OsmiumUI.text('app108'))));
}
async function list() {
    const path = location.pathname;
    if (['/mine', '/following'].includes(path) && !session.user) return reveal(main, loginPanel());
    const params = address.searchParams;
    const featured = path === '/featured';
    const historyView = featured && params.get('history') === '1';
    const title = pages[path];
    document.title = OsmiumUI.text('app109', title);
    const search = el('input');
    Object.assign(search, { type: 'search', name: 'q', placeholder: OsmiumUI.text('app110'), maxLength: 64, value: (params.get('q') || '').slice(0,64) });
    search.setAttribute('aria-label', search.placeholder);
    const category = picker('category', categories, params.get('category'), OsmiumUI.text('app111'), OsmiumUI.text('app112'));
    const kind = category.field.value;
    const platform = picker('platform', targets, params.get('platform'), OsmiumUI.text('app113'), OsmiumUI.text('app114'));
    const progress = kind === 'issue' ? states : kind && kind !== 'github' ? suggestionStates : allStates;
    const groups = { open:OsmiumUI.text('app115'), ended:OsmiumUI.text('app116'), all:OsmiumUI.text('app117') };
    const state = picker('state', { ...groups,...progress }, params.get('state') || 'open', null, OsmiumUI.text('app118'));
    const controls = el('form', 'tools', search, category.root, platform.root, state.root, submit(OsmiumUI.text('app119')));
    controls.noValidate = true;
    controls.action = path;
    controls.method = 'get';
    controls.onsubmit = () => controls.querySelector('[type="submit"]').setAttribute('aria-busy', 'true');
    controls.onchange = event => {
        if (event.target === category.field && category.field.value === 'issue') {
            if (!Object.hasOwn(states,state.field.value) && !Object.hasOwn(groups,state.field.value)) state.field.value = 'open';
        }
        if (event.target !== search) controls.requestSubmit();
    };
    const filter = path === '/' ? 'all' : path.slice(1);
    const pageSize = sizeOf('listing');
    const perPage = el('input');
    Object.assign(perPage,{type:'hidden',name:'pageSize',value:String(pageSize)});
    controls.append(perPage);
    const qs = new URLSearchParams({ filter, page, pageSize, q: search.value, category: kind, state: state.field.value, platform: platform.field.value });
    if (historyView) {
        const saved = el('input');
        Object.assign(saved, { type: 'hidden', name: 'history', value: '1' });
        controls.append(saved);
        qs.set('history', '1');
    }
    const subtitle = featured ? OsmiumUI.text('app120') :
        path === '/mine' ? OsmiumUI.text('app121') :
        path === '/following' ? OsmiumUI.text('app122') : OsmiumUI.text('app123');
    const suggestionUrl = Object.hasOwn(suggestions, kind) ? '/suggest?category=' + kind : '/suggest';
    const heading = el('section', 'skyline', el('h1', '', title), el('p', '', subtitle),
        el('div', 'compose-actions', link('/new', OsmiumUI.text('app124'), 'btn primary compose'),
            link(suggestionUrl, OsmiumUI.text('app125'), 'btn compose suggest')));
    const results = el('div', 'result-slot', $('results-loading')?.cloneNode(true));
    const column = el('div', 'stack', controls, results);
    if (featured) {
        const tab = (label, history) => {
            const url = new URL(location.href);
            url.searchParams.delete('page');
            if (history) url.searchParams.set('history', '1');
            else url.searchParams.delete('history');
            const item = link(url.pathname + url.search, label, 'btn');
            if (history === historyView) item.setAttribute('aria-current', 'page');
            return item;
        };
        column.prepend(el('div', 'line feature-tabs', tab(OsmiumUI.text('app126'), false), tab(OsmiumUI.text('app127'), true)));
    }
    const suggesting = Boolean(kind && kind !== 'issue' && kind !== 'github');
    reveal(main, heading, el('div', 'layout', column, guide(suggesting)));
    loadBanner();
    let previous='';
    const pagesHost=el('div','page-host');
    column.append(pagesHost);
    async function showItems() {
        const listing = await request('topics?' + qs);
        const signature=JSON.stringify(listing);
        if (signature===previous) return;
        previous=signature;
        const { items, avatars, contributors, githubAuthors } = listing;
        rememberList(listing.page,listing.pageSize);
        const rows = items.map(row => {
            const profile = githubAuthors?.[row.githubUser];
            const a = link('/d/' + row.topic, '', 'row');
            const tags = el('div', 'details', categoryTag(row.category), githubSource(row), el('span', '', feedbackNumber(row)), el('span', '', targets[row.platform]),
                el('span', 'author-name', row.importedNumber ? githubAuthor(profile,row.author,false) : row.author, contributor(contributors, row.owner)),
                el('span', '', OsmiumUI.text('app128', Math.max(0, row.count - 1), row.githubCount || 0)), time(featured ? row.featuredAt : row.updated));
            const badge = row.featured || historyView ? featuredTag(row.featured) : null;
            const tile = el('div', 'tile', el('h3', '', badge, row.title), tags, githubLabels(row.githubLabels,4));
            a.append(tile, stateTag(row.state, row.category));
            authorAvatar(row.importedNumber ? profile?.avatar : avatars?.[row.owner], profile?.name || row.author, tile);
            return a;
        });
        if (!rows.length) rows.push(el('div', 'empty', el('div', 'empty-icon'), el('h2', '', suggesting ? OsmiumUI.text('app129') : featured ? OsmiumUI.text('app130') : OsmiumUI.text('app131')),
            el('p', '', search.value || kind || state.field.value || platform.field.value ? OsmiumUI.text('app132') :
                featured ? OsmiumUI.text('app133') :
                path === '/following' ? OsmiumUI.text('app134') : OsmiumUI.text('app135'))));
        reveal(results, el('section', 'panel list', ...rows));
        pagesHost.replaceChildren(pagination(listing));
    }
    await showItems();
    watchGithub(request,() => {
        if (column.contains(document.activeElement) || column.contains(getSelection()?.anchorNode)) return false;
        return showItems();
    });
}
function logLabel(log) {
    return el('div', '', el('div', '', roles[log.role], ' - ', time(log.at)),
        el('small', '', (log.duration ? OsmiumUI.text('app136', Math.floor(log.duration / 60), log.duration % 60) : OsmiumUI.text('app137')),
            ' / ', OsmiumUI.text('app138', log.events.length)));
}
function logSource(params, bytes) {
    const content = el('div');
    const details = el('details', '', el('summary', '', OsmiumUI.text('app139', bytes.toLocaleString(OsmiumUI.locale))), content);
    let pending;
    async function load() {
        const controller = new AbortController();
        pending = controller;
        const timer = setTimeout(() => controller.abort(), 95000);
        const close = () => controller.abort();
        $('private').addEventListener('close', close, { once: true });
        content.setAttribute('aria-busy', 'true');
        content.replaceChildren(el('div', 'sk-lines', el('div', 'skeleton sk-long'), el('div', 'skeleton sk-medium')));
        try {
            const result = await OsmiumUI.request('/feedback/source', {
                method: 'POST', body: JSON.stringify(params),
                headers: { 'Content-Type': 'application/json', 'X-Feedback-Request': '1', 'X-CSRF-Token': session.csrf },
                signal: controller.signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error'
            });
            if (!result.ok || !result.headers.get('content-type')?.startsWith('text/plain')) throw new Error();
            const raw = await result.text();
            if (content.isConnected && pending === controller) reveal(content, el('pre', 'log-text', raw));
        } catch {
            if (content.isConnected && pending === controller) {
                reveal(content, el('p', 'hint', OsmiumUI.text('app140')), button(OsmiumUI.text('app141'), 'ghost', load));
            }
        } finally {
            clearTimeout(timer);
            $('private').removeEventListener('close', close);
            if (pending === controller) {
                pending = null;
                content.removeAttribute('aria-busy');
            }
        }
    }
    details.ontoggle = () => {
        if (details.open && !content.hasChildNodes()) load();
    };
    return details;
}
async function showLogs(source, scope) {
    const root = $('log-body');
    const dialog = $('private');
    if (!dialog.open) dialog.showModal();
    let logs = source;
    if (typeof source === 'string') {
        const placeholder = el('div', 'sk-log', el('span', 'skeleton sk-medium'));
        placeholder.setAttribute('aria-hidden', 'true');
        for (let row = 0; row < 5; row++) {
            placeholder.append(el('div', 'line', ...Array.from({ length: 3 }, () => el('span', 'skeleton'))));
        }
        root.setAttribute('aria-busy', 'true');
        root.replaceChildren(placeholder);
        try {
            logs = (await request(source)).logs;
        } catch (error) {
            if (dialog.open && placeholder.parentNode === root) {
                reveal(root, el('p', 'hint', messages[error.message] || messages.unavailable),
                    button(OsmiumUI.text('app142'), 'ghost', () => showLogs(source, scope)));
            }
            return;
        } finally {
            const current = root.querySelector('.sk-log');
            if (!current || current === placeholder) root.removeAttribute('aria-busy');
        }
        if (!dialog.open || placeholder.parentNode !== root) return;
    }
    const sections = [el('p', 'hint', OsmiumUI.text('app143'))];
    for (const [index, log] of logs.entries()) {
        sections.push(logLabel(log));
        if (log.sourceBytes) sections.push(logSource({ index, ...scope }, log.sourceBytes));
        const table = el('table');
        table.append(el('thead', '', el('tr', '', el('th', '', OsmiumUI.text('app144')), el('th', '', OsmiumUI.text('app145')), el('th', '', OsmiumUI.text('app146')))));
        const body = el('tbody');
        for (const [offset, code, value] of log.events) {
            const metric = code === 10 ? value / 10 + '%' : code === 11 ? value + 'ms' : code === 12 ? value + 'fps' : code === 13 ? value + 'kbps' : '-';
            body.append(el('tr', '', el('td', '', OsmiumUI.text('app147', offset)), el('td', '', metricNames[code]), el('td', '', metric)));
        }
        table.append(body);
        sections.push(table);
    }
    reveal(root, ...sections);
}
function challenge() {
    if (!session.captcha) throw new Error('unavailable');
    return new Promise((resolve, reject) => {
        const dialog = $('verify');
        const frame = el('iframe');
        frame.setAttribute('sandbox', 'allow-scripts allow-forms');
        frame.title = OsmiumUI.text('app148');
        frame.src = '/challenge?lang=' + OsmiumUI.locale + '#' + encodeURIComponent(session.captcha);
        const host = $('challenge');
        const pending = el('div', 'sk-challenge', el('span', 'skeleton sk-short'), el('span', 'skeleton sk-input'));
        pending.setAttribute('aria-hidden', 'true');
        function ready() {
            clearTimeout(timeout);
            if (host.hasAttribute('aria-busy')) fadeSkeleton(pending);
            host.removeAttribute('aria-busy');
        }
        const timeout = setTimeout(ready, 21000);
        let done = false;
        const finish = result => {
            if (done) return;
            done = true;
            ready();
            window.removeEventListener('message', receive);
            frame.remove();
            dialog.onclose = null;
            dialog.close();
            if (result) resolve(result);
            else reject(new Error('cancelled'));
        };
        function receive(event) {
            if (event.source !== frame.contentWindow || event.origin !== 'null') return;
            if (event.data?.type === 'feedback-captcha-ready') return ready();
            if (event.data?.type !== 'feedback-captcha') return;
            finish(event.data.validation);
        }
        dialog.onclose = () => finish(null);
        $('cancel-check').onclick = () => finish(null);
        window.addEventListener('message', receive);
        host.setAttribute('aria-busy', 'true');
        host.replaceChildren(frame, pending);
        dialog.showModal();
    });
}
function enablePublish(form, route, fields, topic) {
    const github = textField('github', OsmiumUI.text('app149'),
        'https://github.com/OsmiumRemote/Osmium/issues/123', 0, 2564, 2);
    const url = github.querySelector('textarea');
    Object.assign(url, { spellcheck: false, autocomplete: 'off' });
    const preview = el('div', 'link-preview');
    url.oninput = () => {
        const card = githubCards(githubLines(url.value).map(url => ({ url })));
        preview.replaceChildren(...(card ? [card] : []));
    };
    github.append(preview);
    const images = imageEditor(form, notice);
    const files = fileEditor(form, notice);
    form.querySelector('.rule, .actions').before(github, images.root, files.root);
    const validate = publishValidator(form);
    const recipients = topic ? mentionEditor(form.elements.content, topic, request, notice) : null;
    referencePicker(form, request);
    let nonce = '', previous = '';
    form.onsubmit = async event => {
        event.preventDefault();
        const send = form.querySelector('[type="submit"]');
        if (images.processing) return failure(new Error('processing'));
        if (send.disabled || !validate()) return;
        const label = send.textContent;
        send.disabled = true;
        send.setAttribute('aria-busy', 'true');
        images.lock(true);
        files.lock(true);
        try {
            const body = { ...fields(), github: githubLines(url.value) };
            if (recipients) {
                body.mentions = recipients();
                if (body.mentions.length && !/[\p{L}\p{N}]/u.test(body.content)) throw new Error('mentionText');
            }
            body.files = await files.upload(request, send);
            send.textContent = label;
            const validation = await challenge();
            body.images = await images.upload(request, send);
            const current = JSON.stringify(body);
            if (current !== previous) {
                nonce = crypto.randomUUID().replaceAll('-', '');
                previous = current;
            }
            send.textContent = OsmiumUI.text('app150');
            const result = await request(route, { ...body, validation, nonce });
            location.assign('/d/' + result.topic + (result.post ? '?post=' + result.post : ''));
        } catch (error) {
            if (error.message === 'imageExpired') images.expire();
            if (error.message === 'fileExpired') files.expire();
            failure(error);
        } finally {
            images.lock(false);
            files.lock(false);
            send.disabled = false;
            send.removeAttribute('aria-busy');
            send.textContent = label;
        }
    };
}
function attachments(preselect) {
    const drafts = session.draft?.logs || [];
    const selected = new Set();
    const list = el('div', 'attachment-list');
    const count = el('span', 'hint');
    const update = () => { count.textContent = OsmiumUI.text('app151', selected.size, drafts.length); };
    const ui = el('div', 'stack rule', el('div', 'line', el('h3', '', OsmiumUI.text('app152')), count));
    const fields = () => ({ logs: [...selected], draft: session.draft?.id });
    if (!drafts.length) return { fields, ui: null };
    drafts.forEach((log, i) => {
        const input = el('input');
        input.type = 'checkbox';
        input.checked = preselect;
        if (preselect) selected.add(i);
        input.onchange = () => {
            if (input.checked) selected.add(i);
            else selected.delete(i);
            update();
        };
        list.append(el('div', 'log-item', el('label', '', input, logLabel(log)),
            button(OsmiumUI.text('app153'), 'ghost', () => showLogs([log], { draft: session.draft.id, index: i }))));
    });
    const clear = button(OsmiumUI.text('app154'), 'ghost', async () => {
        await request('clear', {});
        selected.clear();
        session.draft = null;
        ui.remove();
    });
    update();
    const description = drafts.some(log => log.sourceBytes) ? OsmiumUI.text('app155') : OsmiumUI.text('app156');
    ui.append(el('p', 'hint', OsmiumUI.text('app157', description)),
        list, el('div', 'line', clear));
    return { fields, ui };
}
function editor(suggest = false) {
    const title = suggest ? OsmiumUI.text('app158') : OsmiumUI.text('app124');
    document.title = OsmiumUI.text('app109', title);
    if (!session.user) return reveal(main, loginPanel());
    const log = suggest ? null : attachments(true);
    const platformLabel = suggest ? OsmiumUI.text('app159') : OsmiumUI.text('app160');
    const platform = picker('platform', suggest ? targets : platforms, session.draft?.platform, OsmiumUI.text('app161'), platformLabel);
    platform.trigger.setAttribute('aria-required', 'true');
    const form = el('form', 'panel editor');
    if (suggest) {
        const category = picker('category', suggestions, address.searchParams.get('category'), OsmiumUI.text('app162'), OsmiumUI.text('app163'));
        category.trigger.setAttribute('aria-required', 'true');
        form.append(
            textField('title', OsmiumUI.text('app164'), OsmiumUI.text('app165'), 4, 96),
            el('div', 'split', editorField(OsmiumUI.text('app163'), category.field, category), editorField(platformLabel, platform.field, platform)),
            textField('scenario', OsmiumUI.text('app166'), OsmiumUI.text('app167'), 6, 1500, 3),
            textField('proposal', OsmiumUI.text('app168'), OsmiumUI.text('app169'), 6, 2500, 5),
            textField('additional', OsmiumUI.text('app170'), OsmiumUI.text('app171'), 0, 2000, 3));
    } else form.append(
        textField('title', OsmiumUI.text('app172'), OsmiumUI.text('app173'), 4, 96),
        el('div', 'split', editorField(platformLabel, platform.field, platform),
            textField('version', OsmiumUI.text('app174'), OsmiumUI.text('app175'), 1, 32, 0, session.draft?.version || '')),
        textField('system', OsmiumUI.text('app176'), OsmiumUI.text('app177'), 2, 96),
        textField('steps', OsmiumUI.text('app178'), OsmiumUI.text('app179'), 6, 2000, 4),
        textField('expected', OsmiumUI.text('app180'), OsmiumUI.text('app181'), 2, 1000, 2),
        textField('actual', OsmiumUI.text('app182'), OsmiumUI.text('app183'), 5, 2500, 4),
        textField('additional', OsmiumUI.text('app170'), OsmiumUI.text('app184'), 0, 2000, 3));
    const sync = issueOption(suggest,platform.field);
    if (log?.ui) form.append(log.ui);
    form.append(sync.root);
    form.append(el('div', 'actions rule', el('small', 'hint', OsmiumUI.text('app185')),
        link('/', OsmiumUI.text('app186'), 'btn'), submit(suggest ? OsmiumUI.text('app187') : OsmiumUI.text('app188'))));
    enablePublish(form, 'create', () => ({ ...Object.fromEntries(new FormData(form)), ...log?.fields(), createIssue:sync.input.checked }));
    const related = suggest ? link('/?category=suggestion', OsmiumUI.text('app189'), 'btn') : link('/mine', OsmiumUI.text('app190'), 'btn');
    reveal(main, link('/', OsmiumUI.text('app191'), 'back'), el('div', 'heading skyline compact', el('h1', '', title), related),
        el('div', 'layout', form, guide(suggest)));
    loadBanner();
}
function formattedBody(value, names, suggest) {
    const parts = suggest ? value.match(/^使用场景\n([\s\S]*?)\n\n建议内容\n([\s\S]*?)(?:\n\n补充信息\n([\s\S]*))?$/)
        : value.match(/^系统环境\n([^\n]*)\n\n复现步骤\n([\s\S]*)\n\n期望结果\n([\s\S]*)\n\n实际情况\n([\s\S]*?)(?:\n\n补充信息\n([\s\S]*))?$/);
    if (!parts) return el('p', 'body', markedText(value, names));
    const titles = suggest ? [OsmiumUI.text('app166'), OsmiumUI.text('app168')] : [OsmiumUI.text('app176'), OsmiumUI.text('app178'), OsmiumUI.text('app180'), OsmiumUI.text('app182')];
    if (parts[titles.length + 1]) titles.push(OsmiumUI.text('app192'));
    return el('div', '', ...titles.map((title, i) => el('section', 'topic-section',
        el('h3', '', title), el('p', 'body', markedText(parts[i + 1], names)))));
}
function attachedFiles(files) {
    return downloads(files, { loggedIn: !!session.user, loginButton, confirmAction, request, failure });
}
function confirmRemoval(wholeTopic, linked, automatic = false) {
    const detail = wholeTopic ?
        OsmiumUI.text('app193') :
        OsmiumUI.text('app194');
    const github = automatic ? OsmiumUI.text('app195') :
        wholeTopic ? (linked ? OsmiumUI.text('app196') : '') :
        OsmiumUI.text('app197');
    return confirmAction(wholeTopic ? OsmiumUI.text('app198') : OsmiumUI.text('app199'), OsmiumUI.join(detail, github), OsmiumUI.text('app200'));
}
function confirmAction(title, description, accept) {
    return new Promise(resolve => {
        const dialog = $('remove');
        $('remove-title').textContent = title;
        $('remove-description').textContent = description;
        $('accept-remove').textContent = accept;
        dialog.returnValue = '';
        $('cancel-remove').onclick = () => dialog.close('cancel');
        $('accept-remove').onclick = () => dialog.close('accept');
        dialog.onclose = () => resolve(dialog.returnValue === 'accept');
        dialog.showModal();
    });
}
function personActions(actions, id, name, admin, owner) {
    if (!session.user || session.user.id === id || admin) return;
    const leave = () => id === owner ? location.replace('/') : location.reload();
    actions.append(button(OsmiumUI.text('app201'), 'ghost person-action', async () => {
        if (!await confirmAction(OsmiumUI.text('app202', name),
            OsmiumUI.text('app203'), OsmiumUI.text('app204'))) return;
        await request('block', { user: id });
        leave();
    }));
    if (session.user.admin) actions.append(button(OsmiumUI.text('app205'), 'ghost person-action', async () => {
        if (!await confirmAction(OsmiumUI.text('app206', name),
            OsmiumUI.text('app207'), OsmiumUI.text('app205'))) return;
        await request('suspend', { user: id, suspended: true });
        leave();
    }));
}
async function communityList(moderation, listing = null) {
    if (!session.user) return reveal(main, loginPanel());
    if (moderation && !session.user.admin) throw new Error('denied');
    const title = moderation ? OsmiumUI.text('app208') : OsmiumUI.text('app209');
    document.title = OsmiumUI.text('app109', title);
    const path = (moderation ? 'moderation' : 'mentions') + '?page=' + page + '&pageSize=' + sizeOf('listing');
    listing ??= await request(path);
    const { items, avatars, contributors } = listing;
    if (!moderation) rememberList(listing.page,listing.pageSize);
    const rows = items.map(item => {
        if (moderation) {
            const identity = el('div', 'tile', el('h3', '', item.name), el('div', 'details',
                el('span', '', '#' + item.id), time(item.created)));
            const release = button(OsmiumUI.text('app210'), '', async () => {
                if (!await confirmAction(OsmiumUI.text('app211', item.name), OsmiumUI.text('app212'), OsmiumUI.text('app210'))) return;
                await request('suspend', { user: item.id, suspended: false });
                if (items.length === 1 && listing.page > 1) location.replace(pageAddress(listing.page-1,listing.pageSize));
                else location.reload();
            });
            return el('div', 'row', identity, release);
        }
        const by = el('span', 'author-name', item.author, contributor(contributors, item.owner));
        const tile = el('div', 'tile', el('h3', '', item.title), el('div', 'details', by, OsmiumUI.text('app213'), time(item.created)));
        const row = link('/d/' + item.topic + '?post=' + item.post, tile, 'row');
        authorAvatar(avatars?.[item.owner], item.author, tile);
        return row;
    });
    if (!rows.length) rows.push(el('section', 'empty', el('h2', '', moderation ? OsmiumUI.text('app214') : OsmiumUI.text('app215'))));
    reveal(main, link('/', OsmiumUI.text('app191'), 'back'),
        el('section', 'skyline compact heading', el('h1', '', title)),
        el('div', 'stack', el('section', 'panel list', ...rows), pagination(listing)));
    if (!moderation && listing.version) {
        const watch = async () => {
            if (location.pathname !== '/mentions' || !session.user) return;
            if (!document.hidden) {
                try {
                    const latest = await request(path + '&version=' + listing.version);
                    if (!latest.unchanged) return communityList(false, latest);
                } catch (error) {
                    if (!session.user) return reveal(main, loginPanel());
                }
            }
            setTimeout(watch, 8000);
        };
        setTimeout(watch, 8000);
    }
    loadBanner();
}
function watchImages(topicId, currentPage) {
    const pending = () => main.querySelector('[data-review="pending"]');
    async function refresh() {
        if (!pending()) return;
        if (!document.hidden) {
            try {
                const data = await request('topics/' + topicId + '?' + currentPage());
                const images = new Map(data.replies.filter(reply => !reply.githubId).map(reply => [String(reply.id), reply.images]));
                images.set(String(data.topic.first_post_id), data.topic.images);
                for (const gallery of main.querySelectorAll('.photos[data-post]')) {
                    const post = gallery.dataset.post;
                    const next = images.get(post);
                    if (!next || !gallery.querySelector('[data-review="pending"]')) continue;
                    if (next.filter(entry => entry.state === 'pending').length === gallery.querySelectorAll('[data-review="pending"]').length) continue;
                    const replacement = imageGallery(next, post);
                    if (replacement) gallery.replaceWith(replacement);
                    else gallery.remove();
                }
            } catch (error) {
                if (['missing', 'login', 'denied'].includes(error.message)) return;
            }
        }
        if (pending()) setTimeout(refresh, 9000);
    }
    if (pending()) setTimeout(refresh, 5000);
}
async function thread(topicId) {
    const query = new URLSearchParams({ page, pageSize:sizeOf('thread') });
    const focusKey = address.searchParams.has('post') ? 'post' : 'github';
    const wanted = address.searchParams.get(focusKey);
    if (/^[0-9]{1,12}$/.test(wanted || '')) query.set(focusKey, wanted);
    const data = await request('topics/' + topicId + '?' + query);
    const t = data.topic;
    const suggest = Object.hasOwn(suggestions, t.category);
    const progress = suggest ? suggestionStates : states;
    document.title = OsmiumUI.text('app216', feedbackNumber(t), t.title);
    const profile = data.githubAuthors?.[t.githubUser];
    const author = t.importedNumber ? githubAuthor(profile,t.author) : el('strong', '', t.author);
    const meta = el('div', 'avatarline', author, contributor(data.contributors, t.owner),
        t.admin ? el('span', 'badge', OsmiumUI.text('app217')) : null, githubSource(t,true), time(t.created));
    const featured = featuredTag();
    featured.hidden = !t.featured;
    const number = el('small', '', feedbackNumber(t));
    const react = session.user && ((post,kind,active,source) => request('reaction',{
        topic:topicId,kind,active,...(source ? {message:post,source} : {post})
    }));
    const title = el('h1','topic-title',t.title);
    let articleBody = t.importedNumber ? githubBody(t.body) : formattedBody(t.body,data.documents,suggest);
    const status = stateTag(t.state,t.category);
    const details = el('section', 'panel stack',
        el('div', 'tags', categoryTag(t.category), status, featured,
            el('span', 'platform', [targets[t.platform], t.version].filter(Boolean).join(' ')), number),
        title, meta, articleBody,
        t.importedNumber ? null : githubCards(t.github, t.body), imageGallery(t.images, t.first_post_id), attachedFiles(t.files));
    authorAvatar(t.importedNumber ? profile?.avatar : data.avatars?.[t.owner],profile?.name || t.author,author);
    const postTools = el('div','reply-actions');
    if (t.tracking) postTools.title=OsmiumUI.text('app218');
    if (react || t.reactions?.length || Object.keys(t.githubReactions || {}).length) {
        postTools.append(reactionBar({ id:t.first_post_id, reactions:t.reactions, githubReactions:t.githubReactions }, { react, failure }));
    }
    details.append(postTools);
    const contents = [title,articleBody];
    translator(postTools,details,contents,picker);
    if (session.user) {
        const actions = el('div', 'line rule');
        if (t.hasLogs) actions.append(button(OsmiumUI.text('app219'), '', () => showLogs('topics/' + topicId + '/logs', { topic: topicId })));
        if (!t.importedNumber) personActions(actions, t.owner, t.author, t.admin, t.owner);
        if (t.canDelete) actions.append(button(OsmiumUI.text('app220'), 'ghost remove-action', async () => {
            if (!await confirmRemoval(true,t.tracking,t.automaticIssue)) return;
            await request('delete-topic', { topic: topicId });
            location.replace('/');
        }));
        if (actions.childElementCount) details.append(actions);
    }
    const follow = button(t.followed ? OsmiumUI.text('app221') : OsmiumUI.text('app222'), 'ghost', async () => {
        await request('follow', { topic: t.topic, follow: !t.followed });
        t.followed = !t.followed;
        follow.textContent = t.followed ? OsmiumUI.text('app221') : OsmiumUI.text('app222');
    });
    const timeline = el('ol','timeline');
    let statePicker;
    function refreshProgress(view) {
        const value = view.topic.state;
        status.dataset.state = value;
        status.textContent = progress[value] || allStates[value];
        if (statePicker && statePicker.field.value===t.state) statePicker.update(value);
        t.state = value;
        const captions = {closed:OsmiumUI.text('app17'),merged:OsmiumUI.text('app223'),open:OsmiumUI.text('app224'),label:OsmiumUI.text('app225'),
            ready:OsmiumUI.text('app226'),draft:OsmiumUI.text('app227'),linked:OsmiumUI.text('app228'),assigned:OsmiumUI.text('app229'),tasks:OsmiumUI.text('app230')};
        timeline.replaceChildren(...view.changes.map(change => {
            const step = el('li','',el('strong','',progress[change.state] || allStates[change.state]),time(change.created));
            if (change.number) step.append(el('small','sync-progress','GitHub ' + (change.kind==='pull' ? 'PR' : 'Issue') +
                ' #' + change.number + (captions[change.remote_state] || '')));
            step.dataset.state=change.state;
            return step;
        }));
    }
    refreshProgress(data);
    const aside = el('aside','aside stack',el('div','panel',
        el('div','heading',el('h2','',OsmiumUI.text('app231')),session.user ? follow : null),timeline));
    if (session.user?.admin) {
        const state = picker('state', progress, t.state, null, OsmiumUI.text('app232'));
        statePicker = state;
        const toggle = button(t.featured ? OsmiumUI.text('app233') : OsmiumUI.text('app234'), '', async () => {
            const updated = await request('feature', { topic: t.topic, featured: !t.featured });
            t.featured = updated.featured;
            featured.hidden = !t.featured;
            toggle.textContent = t.featured ? OsmiumUI.text('app233') : OsmiumUI.text('app234');
            notice(t.featured ? OsmiumUI.text('app235') : OsmiumUI.text('app236'));
        });
        aside.append(el('section', 'panel stack', el('h2', '', OsmiumUI.text('app237')), state.root, button(OsmiumUI.text('app238'), 'primary', async () => {
            await request('progress', { topic: t.topic, state: state.field.value });
            location.reload();
        }), toggle, link('/moderation', OsmiumUI.text('app208'), 'btn ghost')));
    }
    let currentPage = data.page;
    let currentSize = data.pageSize;
    let currentView = data;
    let sequence = 0;
    let replyTo = null;
    let selectReply;
    let insertQuote;
    const threadReplies = el('div', 'stack');
    const comments = el('div', 'comments stack', threadReplies);
    if (session.user) {
        const owner = session.user.id === t.owner;
        const log = owner && !suggest ? attachments(false) : null;
        const editor = textField('content', owner ? OsmiumUI.text('app192') : OsmiumUI.text('app239'),
            OsmiumUI.text('app240'), 1, 2500, 4);
        const target = el('div', 'reply-target');
        target.hidden = true;
        const send = submit(owner ? OsmiumUI.text('app241') : OsmiumUI.text('app242'));
        const form = el('form', 'panel editor', target, editor, log?.ui,
            t.tracking ? el('p','hint sync-reply-info',OsmiumUI.text('app243')) : null,
            el('div', 'actions', session.user.admin && !owner ? el('span', 'hint', OsmiumUI.text('app244')) : null, send));
        selectReply = (reply, focus = true) => {
            if (send.disabled) return;
            replyTo = reply;
            target.hidden = !reply;
            target.replaceChildren();
            if (reply) target.append(el('strong', '', OsmiumUI.text('app245', reply.name)),
                button(OsmiumUI.text('app246'), 'ghost', () => selectReply(null)));
            editor.querySelector('label').textContent = reply ? OsmiumUI.text('app247') : owner ? OsmiumUI.text('app192') : OsmiumUI.text('app239');
            send.textContent = reply ? OsmiumUI.text('app248') : owner ? OsmiumUI.text('app241') : OsmiumUI.text('app242');
            if (focus) {
                form.elements.content.focus({ preventScroll: true });
                form.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
            }
        };
        insertQuote = replyMarkdown(form,editor,selectReply,notice,send);
        enablePublish(form, 'reply', () => {
            const attachments = log?.fields();
            return { topic: t.topic, parent: replyTo?.githubId ? undefined : replyTo?.id, content: form.elements.content.value,
                githubReply: replyTo?.githubId, githubSource: replyTo?.source, shareGithub: Boolean(t.tracking || replyTo?.githubId),
                supplement: owner && (!replyTo || Boolean(attachments?.logs.length)), ...attachments };
        }, t.topic);
        comments.append(form);
    } else comments.append(loginPanel());

    function renderReplies(view) {
        currentView=view;
        currentPage=view.page;
        currentSize=view.pageSize;
        const panel = el('section', 'panel reply-panel', el('h2', '', OsmiumUI.text('app249'),el('small','reply-total',String(view.total))));
        if (!view.replies.length) panel.append(el('p', 'muted', OsmiumUI.text('app250')));
        else panel.append(replyTree(view, {
            attachedFiles,
            failure,
            react,
            picker,
            actions(actions, reply, item) {
                if (selectReply) actions.append(button(OsmiumUI.text('app251'), 'ghost reply-button', () => selectReply(reply)));
                if (reply.githubId) return;
                if (reply.hasLogs) actions.append(button(OsmiumUI.text('app252'), 'ghost', () =>
                    showLogs('topics/' + topicId + '/logs?post=' + reply.id, { topic: topicId, post: reply.id })));
                personActions(actions, reply.authorId, reply.name, reply.admin, t.owner);
                if (reply.canDelete) actions.append(button(OsmiumUI.text('app253'), 'ghost remove-action', async () => {
                    if (!await confirmRemoval(false,t.tracking)) return;
                    await request('delete-reply', { topic: topicId, post: reply.id });
                    if (!replyTo?.githubId && replyTo?.id === reply.id) selectReply(null, false);
                    const placeholder = el('div', 'reply sk-lines', el('span', 'skeleton sk-medium'), el('span', 'skeleton sk-long'));
                    placeholder.setAttribute('aria-hidden', 'true');
                    item.replaceWith(placeholder);
                    if (view.replies.length === 1 && !view.more) currentPage = Math.max(1, currentPage - 1);
                    const url = pageAddress(currentPage,currentSize);
                    history.replaceState(null, '', url);
                    try {
                        await updateReplies(currentPage,currentSize,true);
                        notice(OsmiumUI.text('app254'));
                    } catch {
                        placeholder.replaceWith(link(url, OsmiumUI.text('app255'), 'link'));
                    }
                }));
            }
        }));
        threadReplies.replaceChildren(panel);
        if (view.total) threadReplies.append(pager(view,picker,'thread',async (target,size) => {
            try {
                await updateReplies(target,size,true);
                threadReplies.scrollIntoView({block:'start'});
            } catch (error) { failure(error); }
        }));
    }
    async function updateReplies(target=currentPage,size=currentSize,navigate=false) {
        const serial=++sequence;
        const view=await request('topics/'+topicId+'?'+new URLSearchParams({page:target,pageSize:size}));
        if (serial!==sequence || !main.isConnected) return;
        refreshProgress(view);
        if (view.topic.importedNumber && (view.topic.body!==t.body || view.topic.title!==t.title)) {
            t.title=view.topic.title;
            title.textContent=t.title;
            document.title=OsmiumUI.text('app216', feedbackNumber(t), t.title);
            t.body=view.topic.body;
            const nextBody=githubBody(t.body);
            nextBody.dataset.readable='topic';
            articleBody.replaceWith(nextBody);
            contents[1]=articleBody=nextBody;
        }
        if (navigate) history.replaceState(null,'',pageAddress(view.page,view.pageSize));
        if (navigate || (!threadReplies.contains(document.activeElement) &&
            !threadReplies.querySelector('.translate-panel:not([hidden]),[aria-busy=true]') &&
            !threadReplies.contains(getSelection()?.anchorNode) && (view.total!==currentView.total ||
            JSON.stringify(view.replies)!==JSON.stringify(currentView.replies) ||
            JSON.stringify(view.githubAuthors)!==JSON.stringify(currentView.githubAuthors)))) {
            renderReplies(view);
        }
    }
    renderReplies(data);
    articleBody.dataset.readable='topic';
    title.dataset.readable='topic';
    githubActivity({ topic:t,user:session.user,aside,comments,request,notice,challenge,
        button,time,confirmAction,number,onRefresh:updateReplies });
    reveal(main, link(returnToList(), OsmiumUI.text('app191'), 'back'), el('div', 'layout thread', details, aside, comments));
    bindSelection(main,{ findReply:(id,kind) => currentView.replies.find(row =>
        row.id===id && Boolean(row.githubId)===(kind==='github')), insertQuote, notice, picker });
    watchImages(topicId, () => new URLSearchParams({page:currentPage,pageSize:currentSize}));
    const focusId=focusKey+'-'+wanted;
    if (wanted && $(focusId)) {
        history.replaceState(null,'',location.pathname+location.search+'#'+focusId);
        $(focusId).scrollIntoView({block:'center'});
    }
}
async function start() {
    $('close-logs').onclick = () => $('private').close();
    $('private').onclose = () => {
        $('log-body').removeAttribute('aria-busy');
        $('log-body').replaceChildren();
    };
    if (ticket && /^fb_[\w-]{43}$/.test(ticket)) {
        try {
            await request('session', { ticket });
            let target;
            try {
                target = sessionStorage.getItem('feedbackReturn');
                sessionStorage.removeItem('feedbackReturn');
            } catch {}
            if (address.pathname === '/' && /^\/(?:mine|new|suggest|following|featured|mentions|moderation|plugins|docs\/|d\/\d+)(?:\?[^#]*)?$/.test(target || '')) {
                location.replace(target);
                return;
            }
        } catch (error) {
            reveal(main, el('section', 'panel empty', el('h2', '', OsmiumUI.text('app256')),
                el('p', '', messages[error.message] || messages.login), loginButton(OsmiumUI.text('app257')), link('/', OsmiumUI.text('app258'), 'btn')));
            return;
        }
    }
    session = await request('session');
    navigation();
    if (address.pathname === '/new' || address.pathname === '/suggest') return editor(address.pathname === '/suggest');
    if (address.pathname === '/mentions' || address.pathname === '/moderation') return communityList(address.pathname === '/moderation');
    if (address.pathname.startsWith('/d/')) return thread(Number(address.pathname.slice(3)));
    return list();
}
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
start().catch(error => {
    reveal(main, el('div', 'panel empty', el('h2', '', messages[error.message] || messages.unavailable),
        link('/', OsmiumUI.text('app259'), 'btn')));
}).finally(() => {
    main.removeAttribute('aria-busy');
    if ($('account').hasAttribute('aria-busy')) navigation();
});
