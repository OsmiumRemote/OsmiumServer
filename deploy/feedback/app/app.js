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
const pages = { '/': '全部反馈', '/featured': '精选问题', '/mine': '我的反馈', '/following': '我关注的' };
const platforms = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', harmony: '鸿蒙', web: 'Web' };
const targets = { ...platforms, general: '全平台通用' };
const suggestions = { feature: '新增功能', improvement: '优化现有功能' };
const categories = { issue: '问题反馈', suggestion: '全部建议', ...suggestions, github: '来自GitHub' };
const states = { submitted: '已提交', reviewing: '排查中', need_info: '待补充', in_progress: '处理中', fixed: '已解决', closed: '已关闭' };
const suggestionStates = {
    submitted: '已提交', reviewing: '评估中', need_info: '待补充', planned: '已采纳',
    in_progress: '开发中', fixed: '已实现', declined: '暂不采纳', closed: '已关闭'
};
const allStates = { ...suggestionStates, reviewing: '排查或评估中', in_progress: '处理中', fixed: '已完成' };
const roles = { controller: '主控端', host: '被控端', unknown: '远控记录' };
const messages = {
    file: '请选择非空文件，每个文件不能超过30MB。', fileName: '文件名过长或含有不支持的字符，请重命名。',
    fileExpired: '附件暂存已过期，请重新提交。', useImage: '请使用“添加图片”上传图片。',
    fileBusy: '当前文件传输较多，请等待其他传输完成再试。', fileQuota: '文件传输量已达到限制，请稍后再试。',
    fileTicket: '下载授权已过期，请重新点击下载。', fileWarning: '请确认文件风险后再下载。',
    platform: '请选择适用平台。',
    category: '请选择新增功能或优化现有功能。',
    github: '请输入完整的GitHub仓库链接，不要附带查询参数。',
    githubLimit: '最多附带5个GitHub链接，每行一个。',
    trackingUrl: '请粘贴OsmiumRemote/Osmium仓库的完整Issue或PR链接。',
    trackingLimit: '每条反馈最多关联5个Issue或PR。',
    trackingExists: '该目标已经关联或正在等待审核。',
    trackingChanged: '关联状态已变化，请刷新后重试。',
    trackingBusy: '正在同步，请稍后再操作。',
    docsLimit: '每次最多引用12篇文档。',
    mention: '无法提及所选用户，请重新选择。', mentionText: '提及用户时，请写下具体的回复内容。',
    suspended: '该账户已被限制登录反馈社区。',
    image: '图片无效，请选择能压缩到5MB以下的图片。',
    imageExpired: '图片暂存已过期，请重新提交。', processing: '正在压缩图片，请稍候。',
    login: '登录已过期，请重新使用Osmium账户登录。', csrf: '登录状态已变化，请刷新页面。',
    invalid: '请检查必填内容和文本长度，空格不计入最少字数。', secret: '内容中可能包含凭据，请移除后再提交。',
    captcha: '人机验证未通过或已过期，请重试。', denied: '没有操作权限。', missing: '找不到这条反馈。',
    unavailable: '服务暂时不可用，请稍后重试。', diagnostics: '日志不可用或已过期，请重新选择。',
    slow: '操作过于频繁，请稍后重试。', limit: '单次最多附上6条记录，请检查内容长度。'
};
const metricNames = ['', '开始连接', '局域网直连', 'P2P直连', '中转连接', '已连接', '会话结束', '连接超时', '连接断开',
    '重新连接', '丢包率', '往返延迟', '帧率', '码率', '编码异常', '解码异常', '验证失败', '画面停滞', '连接失败', '收到首帧', '切换线路'];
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
    const node = el('time', '', date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }));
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
    if (!value) return input.required ? '请填写此项。' : '';
    if (input.name === 'github') {
        const urls = githubLines(value);
        if (urls.length > 5) return messages.githubLimit;
        return urls.every(githubURL) ? '' : messages.github;
    }
    if (/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
        return '请移除文本中的特殊控制字符。';
    }
    const count = Array.from(value.replace(/[\p{Z}\p{C}]/gu, '')).length;
    if (!count) return '不能只填写空格或换行。';
    if (count < input.minLength) {
        const excluded = /[\p{Z}\p{C}]/u.test(value) ? '空格和换行不计入字数。' : '';
        return '至少输入' + input.minLength + '个字符，已输入' + count + '个。' + excluded;
    }
    if (input.maxLength >= 0 && (input.validity.tooLong || Array.from(value).length > input.maxLength)) {
        return '最多输入' + input.maxLength + '个字符。';
    }
    return input.validity.valid ? '' : '请检查输入格式。';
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
function loginButton(text = '登录') {
    const action = link(loginUrl, text, 'btn primary');
    action.onclick = () => {
        try { sessionStorage.setItem('feedbackReturn', location.pathname + location.search); } catch {}
    };
    return action;
}
function loginPanel() {
    return el('section', 'panel empty', el('h2', '', '使用Osmium账户登录'), el('p', '', '在Osmium Web完成登录后，即可继续反馈。'), loginButton('使用Osmium登录'));
}
function navigation() {
    $('account').removeAttribute('aria-busy');
    for (const a of document.querySelectorAll('nav a')) {
        if (a.pathname === location.pathname) a.setAttribute('aria-current', 'page');
    }
    const user = session.user;
    if (!user) return reveal($('account'), loginButton('登录'));
    reveal($('account'), profileMenu(user, button('退出登录', 'ghost', async () => {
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
        const res = await fetch('/feedback/' + path, {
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
    if (suggest) return el('aside', 'panel guide', el('div', 'line', avatar, el('h2', '', '怎样描述你的建议')),
        el('ol', '', step('描述使用场景', '说说你在什么设备上，想完成什么操作。'),
            step('说明希望的变化', '具体写出想新增的功能，或现有操作中可以简化的步骤。'),
            step('补充示例', '可以附上示意图、文档或GitHub链接。功能建议无需上传日志。')));
    return el('aside', 'panel guide', el('div', 'line', avatar, el('h2', '', '如何提交有效反馈')),
        el('ol', '', step('写清使用环境', '注明主控端与被控端的系统、软件版本和连接方式。'),
            step('列出复现步骤', '按操作顺序描述现象，并说明你期望看到的结果。'),
            step('选择对应的远控记录', '在发生问题的设备上打开Osmium的反馈入口，选择本地日志后再提交。')));
}
async function list() {
    const path = location.pathname;
    if (['/mine', '/following'].includes(path) && !session.user) return reveal(main, loginPanel());
    const params = address.searchParams;
    const featured = path === '/featured';
    const historyView = featured && params.get('history') === '1';
    const title = pages[path];
    document.title = title + ' - Osmium反馈社区';
    const search = el('input');
    Object.assign(search, { type: 'search', name: 'q', placeholder: '搜索标题、正文或编号', maxLength: 64, value: (params.get('q') || '').slice(0,64) });
    search.setAttribute('aria-label', search.placeholder);
    const category = picker('category', categories, params.get('category'), '全部分类', '筛选分类');
    const kind = category.field.value;
    const platform = picker('platform', targets, params.get('platform'), '全部平台', '筛选平台');
    const progress = kind === 'issue' ? states : kind && kind !== 'github' ? suggestionStates : allStates;
    const groups = { open:'开放中', ended:'已关闭或结束', all:'全部进度' };
    const state = picker('state', { ...groups,...progress }, params.get('state') || 'open', null, '筛选进度');
    const controls = el('form', 'tools', search, category.root, platform.root, state.root, submit('搜索'));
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
    const subtitle = featured ? '查看精选反馈、功能建议和处理进度。' :
        path === '/mine' ? '查看处理进度，补充问题详情或完善建议。' :
        path === '/following' ? '查看你关注的反馈和最新回复。' : '搜索已有反馈，报告问题或提出功能建议。';
    const suggestionUrl = Object.hasOwn(suggestions, kind) ? '/suggest?category=' + kind : '/suggest';
    const heading = el('section', 'skyline', el('h1', '', title), el('p', '', subtitle),
        el('div', 'compose-actions', link('/new', '提交反馈', 'btn primary compose'),
            link(suggestionUrl, '功能建议', 'btn compose suggest')));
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
        column.prepend(el('div', 'line feature-tabs', tab('当前精选', false), tab('历史精选', true)));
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
                el('span', '', (Math.max(0, row.count - 1) + (row.githubCount || 0)) + '条回复'), time(featured ? row.featuredAt : row.updated));
            const badge = row.featured || historyView ? featuredTag(row.featured) : null;
            const tile = el('div', 'tile', el('h3', '', badge, row.title), tags, githubLabels(row.githubLabels,4));
            a.append(tile, stateTag(row.state, row.category));
            authorAvatar(row.importedNumber ? profile?.avatar : avatars?.[row.owner], profile?.name || row.author, tile);
            return a;
        });
        if (!rows.length) rows.push(el('div', 'empty', el('div', 'empty-icon'), el('h2', '', suggesting ? '暂无符合条件的建议' : featured ? '暂无精选问题' : '暂时没有反馈'),
            el('p', '', search.value || kind || state.field.value || platform.field.value ? '试试其他关键词或筛选条件。' :
                featured ? '管理员精选的问题会展示在这里。' :
                path === '/following' ? '在反馈详情中选择关注，即可在这里追踪进度。' : '遇到了问题？可以在这里提交反馈。')));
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
        el('small', '', (log.duration ? Math.floor(log.duration / 60) + '分' + (log.duration % 60) + '秒' : '时长未知'),
            ' / ', log.events.length + '条事件'));
}
function logSource(params, bytes) {
    const content = el('div');
    const details = el('details', '', el('summary', '', '查看日志原文（' + bytes.toLocaleString() + '字节）'), content);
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
            const result = await fetch('/feedback/source', {
                method: 'POST', body: JSON.stringify(params),
                headers: { 'Content-Type': 'application/json', 'X-Feedback-Request': '1', 'X-CSRF-Token': session.csrf },
                signal: controller.signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error'
            });
            if (!result.ok || !result.headers.get('content-type')?.startsWith('text/plain')) throw new Error();
            const raw = await result.text();
            if (content.isConnected && pending === controller) reveal(content, el('pre', 'log-text', raw));
        } catch {
            if (content.isConnected && pending === controller) {
                reveal(content, el('p', 'hint', '日志读取失败或已过期。'), button('重试', 'ghost', load));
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
                    button('重新加载', 'ghost', () => showLogs(source, scope)));
            }
            return;
        } finally {
            const current = root.querySelector('.sk-log');
            if (!current || current === placeholder) root.removeAttribute('aria-busy');
        }
        if (!dialog.open || placeholder.parentNode !== root) return;
    }
    const sections = [el('p', 'hint', '仅发帖人和管理员可见。')];
    for (const [index, log] of logs.entries()) {
        sections.push(logLabel(log));
        if (log.sourceBytes) sections.push(logSource({ index, ...scope }, log.sourceBytes));
        const table = el('table');
        table.append(el('thead', '', el('tr', '', el('th', '', '开始后'), el('th', '', '事件'), el('th', '', '数值'))));
        const body = el('tbody');
        for (const [offset, code, value] of log.events) {
            const metric = code === 10 ? value / 10 + '%' : code === 11 ? value + 'ms' : code === 12 ? value + 'fps' : code === 13 ? value + 'kbps' : '-';
            body.append(el('tr', '', el('td', '', offset + '秒'), el('td', '', metricNames[code]), el('td', '', metric)));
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
        frame.title = '安全验证';
        frame.src = '/challenge#' + encodeURIComponent(session.captcha);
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
    const github = textField('github', 'GitHub链接（可选，每行一个，最多5个）',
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
            send.textContent = '正在提交…';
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
    const update = () => { count.textContent = '已选择' + selected.size + '/' + drafts.length; };
    const ui = el('div', 'stack rule', el('div', 'line', el('h3', '', '本地远控日志（可选）'), count));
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
            button('预览', 'ghost', () => showLogs([log], { draft: session.draft.id, index: i }))));
    });
    const clear = button('清除暂存', 'ghost', async () => {
        await request('clear', {});
        selected.clear();
        session.draft = null;
        ui.remove();
    });
    update();
    const description = drafts.some(log => log.sourceBytes) ? '原文已移除公网IP，保留内网IP。' : '包含远控事件与性能指标。';
    ui.append(el('p', 'hint', description + '仅你和管理员可见。暂存30分钟，随帖提交后保留30天。'),
        list, el('div', 'line', clear));
    return { fields, ui };
}
function editor(suggest = false) {
    const title = suggest ? '提出功能建议' : '提交反馈';
    document.title = title + ' - Osmium反馈社区';
    if (!session.user) return reveal(main, loginPanel());
    const log = suggest ? null : attachments(true);
    const platformLabel = suggest ? '适用平台' : '出现问题的平台';
    const platform = picker('platform', suggest ? targets : platforms, session.draft?.platform, '选择平台', platformLabel);
    platform.trigger.setAttribute('aria-required', 'true');
    const form = el('form', 'panel editor');
    if (suggest) {
        const category = picker('category', suggestions, address.searchParams.get('category'), '选择建议类型', '建议类型');
        category.trigger.setAttribute('aria-required', 'true');
        form.append(
            textField('title', '建议标题', '简要描述希望新增或优化的功能', 4, 96),
            el('div', 'split', editorField('建议类型', category.field, category), editorField(platformLabel, platform.field, platform)),
            textField('scenario', '使用场景', '你在什么情况下需要它？目前遇到了哪些不便？', 6, 1500, 3),
            textField('proposal', '建议内容', '希望新增什么功能，或怎样改进现有操作？', 6, 2500, 5),
            textField('additional', '补充信息（可选）', '例如具体的操作示例或预期效果', 0, 2000, 3));
    } else form.append(
        textField('title', '问题标题', '简要说明出现了什么问题', 4, 96),
        el('div', 'split', editorField(platformLabel, platform.field, platform),
            textField('version', 'Osmium版本', '例如1.4.1', 1, 32, 0, session.draft?.version || '')),
        textField('system', '系统环境', '例如Android 15控制Windows 11，使用中转连接', 2, 96),
        textField('steps', '复现步骤', '从哪一步开始，依次做了哪些操作？是否每次都出现？', 6, 2000, 4),
        textField('expected', '期望结果', '正常情况下应该发生什么？', 2, 1000, 2),
        textField('actual', '实际情况', '实际表现、错误提示与出现频率', 5, 2500, 4),
        textField('additional', '补充信息（可选）', '例如问题出现的频率、尝试过的解决方法或其他线索', 0, 2000, 3));
    const sync = issueOption(suggest,platform.field);
    if (log?.ui) form.append(log.ui);
    form.append(sync.root);
    form.append(el('div', 'actions rule', el('small', 'hint', '正文将公开。请先检查并移除个人信息。'),
        link('/', '取消', 'btn'), submit(suggest ? '发布建议' : '发布反馈')));
    enablePublish(form, 'create', () => ({ ...Object.fromEntries(new FormData(form)), ...log?.fields(), createIssue:sync.input.checked }));
    const related = suggest ? link('/?category=suggestion', '浏览已有建议', 'btn') : link('/mine', '补充已有反馈', 'btn');
    reveal(main, link('/', '← 返回反馈列表', 'back'), el('div', 'heading skyline compact', el('h1', '', title), related),
        el('div', 'layout', form, guide(suggest)));
    loadBanner();
}
function formattedBody(value, names, suggest) {
    const parts = suggest ? value.match(/^使用场景\n([\s\S]*?)\n\n建议内容\n([\s\S]*?)(?:\n\n补充信息\n([\s\S]*))?$/)
        : value.match(/^系统环境\n([^\n]*)\n\n复现步骤\n([\s\S]*)\n\n期望结果\n([\s\S]*)\n\n实际情况\n([\s\S]*?)(?:\n\n补充信息\n([\s\S]*))?$/);
    if (!parts) return el('p', 'body', markedText(value, names));
    const titles = suggest ? ['使用场景', '建议内容'] : ['系统环境', '复现步骤', '期望结果', '实际情况'];
    if (parts[titles.length + 1]) titles.push('补充信息');
    return el('div', '', ...titles.map((title, i) => el('section', 'topic-section',
        el('h3', '', title), el('p', 'body', markedText(parts[i + 1], names)))));
}
function attachedFiles(files) {
    return downloads(files, { loggedIn: !!session.user, loginButton, confirmAction, request, failure });
}
function confirmRemoval(wholeTopic, linked, automatic = false) {
    const detail = wholeTopic ?
        '反馈和全部回复将从社区移除，随附的图片和诊断日志也会删除。此操作无法撤销。' :
        '留言及随附的图片和诊断日志将被删除。此操作无法撤销。';
    const github = automatic ? '由本帖自动创建的GitHub Issue也会永久删除。手动关联的Issue和PR会保留。' :
        wholeTopic ? (linked ? '手动关联的GitHub原帖会保留。' : '') :
        '如果这条留言已同步到GitHub，对应的机器人评论也将被删除。';
    return confirmAction(wholeTopic ? '删除这条反馈？' : '删除这条留言？', detail + github, '确认删除');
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
    actions.append(button('拉黑', 'ghost person-action', async () => {
        if (!await confirmAction('拉黑' + name + '？',
            '该用户的内容会在社区中隐藏，双方不能互相提及。此操作同步至远控账户黑名单，可在客户端解除。', '确认拉黑')) return;
        await request('block', { user: id });
        leave();
    }));
    if (session.user.admin) actions.append(button('加入小黑屋', 'ghost person-action', async () => {
        if (!await confirmAction('将' + name + '加入小黑屋？',
            '该用户将无法登录反馈社区，所有帖子与留言都会隐藏。其帖子自动创建的GitHub Issue将永久删除，解除限制后也不会恢复。手动关联的Issue和PR会保留。', '加入小黑屋')) return;
        await request('suspend', { user: id, suspended: true });
        leave();
    }));
}
async function communityList(moderation, listing = null) {
    if (!session.user) return reveal(main, loginPanel());
    if (moderation && !session.user.admin) throw new Error('denied');
    const title = moderation ? '小黑屋' : '@我的';
    document.title = title + ' - Osmium反馈社区';
    const path = (moderation ? 'moderation' : 'mentions') + '?page=' + page + '&pageSize=' + sizeOf('listing');
    listing ??= await request(path);
    const { items, avatars, contributors } = listing;
    if (!moderation) rememberList(listing.page,listing.pageSize);
    const rows = items.map(item => {
        if (moderation) {
            const identity = el('div', 'tile', el('h3', '', item.name), el('div', 'details',
                el('span', '', '#' + item.id), time(item.created)));
            const release = button('解除限制', '', async () => {
                if (!await confirmAction('解除对' + item.name + '的限制？', '该用户可重新登录，原有帖子和回复将重新显示。', '解除限制')) return;
                await request('suspend', { user: item.id, suspended: false });
                if (items.length === 1 && listing.page > 1) location.replace(pageAddress(listing.page-1,listing.pageSize));
                else location.reload();
            });
            return el('div', 'row', identity, release);
        }
        const by = el('span', 'author-name', item.author, contributor(contributors, item.owner));
        const tile = el('div', 'tile', el('h3', '', item.title), el('div', 'details', by, '在回复中提到了你', time(item.created)));
        const row = link('/d/' + item.topic + '?post=' + item.post, tile, 'row');
        authorAvatar(avatars?.[item.owner], item.author, tile);
        return row;
    });
    if (!rows.length) rows.push(el('section', 'empty', el('h2', '', moderation ? '暂无受限用户' : '暂时没有人提到你')));
    reveal(main, link('/', '← 返回反馈列表', 'back'),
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
    document.title = feedbackNumber(t) + ' ' + t.title + ' - Osmium反馈社区';
    const profile = data.githubAuthors?.[t.githubUser];
    const author = t.importedNumber ? githubAuthor(profile,t.author) : el('strong', '', t.author);
    const meta = el('div', 'avatarline', author, contributor(data.contributors, t.owner),
        t.admin ? el('span', 'badge', '管理员') : null, githubSource(t,true), time(t.created));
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
    if (t.tracking) postTools.title='支持同步的表情由社区机器人合并发送至GitHub，小丑表情仅在本站显示。';
    if (react || t.reactions?.length || Object.keys(t.githubReactions || {}).length) {
        postTools.append(reactionBar({ id:t.first_post_id, reactions:t.reactions, githubReactions:t.githubReactions }, { react, failure }));
    }
    details.append(postTools);
    const contents = [title,articleBody];
    translator(postTools,details,contents,picker);
    if (session.user) {
        const actions = el('div', 'line rule');
        if (t.hasLogs) actions.append(button('查看脱敏日志', '', () => showLogs('topics/' + topicId + '/logs', { topic: topicId })));
        if (!t.importedNumber) personActions(actions, t.owner, t.author, t.admin, t.owner);
        if (t.canDelete) actions.append(button('删除帖子', 'ghost remove-action', async () => {
            if (!await confirmRemoval(true,t.tracking,t.automaticIssue)) return;
            await request('delete-topic', { topic: topicId });
            location.replace('/');
        }));
        if (actions.childElementCount) details.append(actions);
    }
    const follow = button(t.followed ? '取消关注' : '关注进度', 'ghost', async () => {
        await request('follow', { topic: t.topic, follow: !t.followed });
        t.followed = !t.followed;
        follow.textContent = t.followed ? '取消关注' : '关注进度';
    });
    const timeline = el('ol','timeline');
    let statePicker;
    function refreshProgress(view) {
        const value = view.topic.state;
        status.dataset.state = value;
        status.textContent = progress[value] || allStates[value];
        if (statePicker && statePicker.field.value===t.state) statePicker.update(value);
        t.state = value;
        const captions = {closed:'已关闭',merged:'已合并',open:'已重新打开',label:'更新了进度标签',
            ready:'正在审核',draft:'已转为草稿',linked:'已关联',assigned:'已分配处理人',tasks:'更新了任务进度'};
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
        el('div','heading',el('h2','','处理进度'),session.user ? follow : null),timeline));
    if (session.user?.admin) {
        const state = picker('state', progress, t.state, null, '选择处理进度');
        statePicker = state;
        const toggle = button(t.featured ? '取消精选' : '设为精选', '', async () => {
            const updated = await request('feature', { topic: t.topic, featured: !t.featured });
            t.featured = updated.featured;
            featured.hidden = !t.featured;
            toggle.textContent = t.featured ? '取消精选' : '设为精选';
            notice(t.featured ? '已加入精选问题。' : '已取消精选，可在历史精选中查看。');
        });
        aside.append(el('section', 'panel stack', el('h2', '', '管理员操作'), state.root, button('更新进度', 'primary', async () => {
            await request('progress', { topic: t.topic, state: state.field.value });
            location.reload();
        }), toggle, link('/moderation', '小黑屋', 'btn ghost')));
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
        const editor = textField('content', owner ? '补充信息' : '添加留言',
            '请勿粘贴原始日志、凭据或个人信息。', 1, 2500, 4);
        const target = el('div', 'reply-target');
        target.hidden = true;
        const send = submit(owner ? '提交补充' : '发布留言');
        const form = el('form', 'panel editor', target, editor, log?.ui,
            t.tracking ? el('p','hint sync-reply-info','公开留言会同步到关联的GitHub项目。诊断日志不会同步。') : null,
            el('div', 'actions', session.user.admin && !owner ? el('span', 'hint', '管理员回复会通过邮件通知发帖人。') : null, send));
        selectReply = (reply, focus = true) => {
            if (send.disabled) return;
            replyTo = reply;
            target.hidden = !reply;
            target.replaceChildren();
            if (reply) target.append(el('strong', '', '回复 ' + reply.name),
                button('取消回复', 'ghost', () => selectReply(null)));
            editor.querySelector('label').textContent = reply ? '回复内容' : owner ? '补充信息' : '添加留言';
            send.textContent = reply ? '发布回复' : owner ? '提交补充' : '发布留言';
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
        const panel = el('section', 'panel reply-panel', el('h2', '', '留言与回复',el('small','reply-total',String(view.total))));
        if (!view.replies.length) panel.append(el('p', 'muted', '还没有留言。'));
        else panel.append(replyTree(view, {
            attachedFiles,
            failure,
            react,
            picker,
            actions(actions, reply, item) {
                if (selectReply) actions.append(button('回复', 'ghost reply-button', () => selectReply(reply)));
                if (reply.githubId) return;
                if (reply.hasLogs) actions.append(button('查看补充日志', 'ghost', () =>
                    showLogs('topics/' + topicId + '/logs?post=' + reply.id, { topic: topicId, post: reply.id })));
                personActions(actions, reply.authorId, reply.name, reply.admin, t.owner);
                if (reply.canDelete) actions.append(button('删除留言', 'ghost remove-action', async () => {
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
                        notice('留言已删除。');
                    } catch {
                        placeholder.replaceWith(link(url, '留言已删除，点击刷新回复列表', 'link'));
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
            document.title=feedbackNumber(t)+' '+t.title+' - Osmium反馈社区';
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
    reveal(main, link(returnToList(), '← 返回反馈列表', 'back'), el('div', 'layout thread', details, aside, comments));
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
            if (address.pathname === '/' && /^\/(?:mine|new|suggest|following|featured|mentions|moderation|docs\/|d\/\d+)(?:\?[^#]*)?$/.test(target || '')) {
                location.replace(target);
                return;
            }
        } catch (error) {
            reveal(main, el('section', 'panel empty', el('h2', '', '快捷登录未完成'),
                el('p', '', messages[error.message] || messages.login), loginButton('手动登录'), link('/', '返回社区', 'btn')));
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
        link('/', '返回反馈列表', 'btn')));
}).finally(() => {
    main.removeAttribute('aria-busy');
    if ($('account').hasAttribute('aria-busy')) navigation();
});
