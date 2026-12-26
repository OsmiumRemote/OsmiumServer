import { el, link, authorAvatar } from './elements.js';
import { githubURL, githubCard, imageEditor, imageGallery } from './media.js';

const $ = id => document.getElementById(id);
const header = document.querySelector('header');
function syncHeaderHeight() {
    document.documentElement.style.setProperty('--header-height', header.offsetHeight + 'px');
}
syncHeaderHeight();
if ('ResizeObserver' in window) new ResizeObserver(syncHeaderHeight).observe(header);
else window.addEventListener('resize', syncHeaderHeight);

const wallpaper = document.querySelector('.wallpaper');
if (wallpaper) {
    const load = () => new Promise(resolve => {
        let retried = false;
        wallpaper.onload = () => {
            wallpaper.classList.add('loaded');
            resolve();
        };
        wallpaper.onerror = () => {
            if (retried) return resolve();
            retried = true;
            setTimeout(() => { wallpaper.src = wallpaper.dataset.src + '&retry=1'; }, 1200);
        };
        wallpaper.src = wallpaper.dataset.src;
    });
    if (navigator.locks) navigator.locks.request('osmium-feedback-background', load).catch(load);
    else load();
}
const address = new URL(location.href);
const ticket = new URLSearchParams(address.hash.slice(1)).get('ticket');
if (address.hash) history.replaceState(null, '', address.pathname + address.search);
const pages = { '/': '全部反馈', '/mine': '我的反馈', '/following': '我关注的' };
const platforms = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', harmony: '鸿蒙', web: 'Web' };
const states = { submitted: '已提交', reviewing: '排查中', need_info: '待补充', in_progress: '处理中', fixed: '已解决', closed: '已关闭' };
const roles = { controller: '主控端', host: '被控端', unknown: '远控记录' };
const messages = {
    platform: '请选择出现问题的平台。',
    github: '请输入完整的GitHub仓库链接，不要附带查询参数。',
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
        try { await action(); } catch (error) { failure(error); } finally { node.disabled = false; }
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
    document.body.append(menu);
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
    return { root, field, trigger };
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
    if (input.name === 'platform') return input.value ? '' : messages.platform;
    const value = input.value;
    if (!value) return input.required ? '请填写此项。' : '';
    if (input.name === 'github') return githubURL(value) ? '' : messages.github;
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
function stateTag(value) {
    const tag = el('span', 'state', states[value]);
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
    for (const a of document.querySelectorAll('nav a')) {
        if (a.pathname === location.pathname) a.setAttribute('aria-current', 'page');
    }
    const user = session.user;
    if (!user) return $('account').replaceChildren(loginButton('登录'));
    const name = el('span', 'who', user.name);
    $('account').replaceChildren(name, button('退出', 'ghost', async () => {
        await request('logout', {});
        location.replace('/');
    }));
    authorAvatar(user.avatar, user.name, name, 'account-avatar');
}
async function request(path, data = null) {
    const headers = { Accept: 'application/json' };
    const image = data instanceof Blob;
    if (data) {
        headers['Content-Type'] = image ? 'image/jpeg' : 'application/json';
        headers['X-Feedback-Request'] = '1';
        if (session.csrf) headers['X-CSRF-Token'] = session.csrf;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), image ? 90000 : 38000);
    try {
        const res = await fetch('/feedback/' + path, {
            method: data ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', headers,
            body: image ? data : data ? JSON.stringify(data) : undefined, cache: 'no-store', signal: controller.signal
        });
        if (res.status === 413 && image) throw new Error('image');
        const json = await res.json();
        if (!res.ok) {
            if (res.status === 401) { session = {}; navigation(); }
            throw new Error(json.error || 'unavailable');
        }
        return json;
    } finally { clearTimeout(timeout); }
}
function pagination(current, more) {
    if (current === 1 && !more) return null;
    const to = n => {
        const url = new URL(location.href);
        url.hash = '';
        url.searchParams.delete('post');
        url.searchParams.set('page', String(n));
        return url.pathname + url.search;
    };
    return el('div', 'pages', current > 1 ? link(to(current - 1), '上一页', 'btn') : null,
        '第' + current + '页', more ? link(to(current + 1), '下一页', 'btn') : null);
}
function guide() {
    const step = (title, info) => el('li', '', el('strong', '', title), el('p', '', info));
    const avatar = el('img', 'guide-icon');
    Object.assign(avatar, { src: '/guide.webp', width: 46, height: 46, alt: '' });
    return el('aside', 'panel guide', el('div', 'line', avatar, el('h2', '', '如何提交有效反馈')),
        el('ol', '', step('写清使用环境', '注明主控端与被控端的系统、软件版本和连接方式。'),
            step('列出复现步骤', '按操作顺序描述现象，并说明你期望看到的结果。'),
            step('选择对应的远控记录', '在发生问题的设备上打开Osmium的反馈入口，选择本地日志后再提交。')));
}
async function list() {
    const path = location.pathname;
    if (path !== '/' && !session.user) return main.replaceChildren(loginPanel());
    const params = address.searchParams;
    const title = pages[path];
    document.title = title + ' - Osmium反馈社区';
    const search = el('input');
    Object.assign(search, { type: 'search', name: 'q', placeholder: '搜索标题或反馈编号', maxLength: 64, value: (params.get('q') || '').slice(0,64) });
    search.setAttribute('aria-label', search.placeholder);
    const platform = picker('platform', platforms, params.get('platform'), '全部平台', '筛选平台');
    const state = picker('state', states, params.get('state'), '全部进度', '筛选进度');
    const controls = el('form', 'tools', search, platform.root, state.root, submit('搜索'));
    controls.noValidate = true;
    controls.action = path;
    controls.method = 'get';
    controls.onchange = event => {
        if (event.target !== search) controls.requestSubmit();
    };
    const filter = path === '/' ? 'all' : path.slice(1);
    const qs = new URLSearchParams({ filter, page, q: search.value, state: state.field.value, platform: platform.field.value });
    const { items, more, avatars } = await request('topics?' + qs);
    const subtitle = path === '/mine' ? '查看处理进度，补充说明或本地日志。' :
        path === '/following' ? '查看你关注的问题和最新回复。' : '搜索已有问题，或向我们反馈使用中遇到的困难。';
    const heading = el('section', 'skyline', el('h1', '', title), el('p', '', subtitle),
        link('/new', '提交反馈', 'btn primary compose'));
    const rows = items.map(row => {
        const a = link('/d/' + row.topic, '', 'row');
        const tags = el('div', 'details', el('span', '', '#' + row.topic), el('span', '', platforms[row.platform]),
            el('span', '', row.author), el('span', '', Math.max(0, row.count - 1) + '条回复'), time(row.updated));
        const tile = el('div', 'tile', el('h3', '', row.title), tags);
        a.append(tile, stateTag(row.state));
        authorAvatar(avatars?.[row.owner], row.author, tile);
        return a;
    });
    if (!rows.length) rows.push(el('div', 'empty', el('div', 'empty-icon'), el('h2', '', '暂时没有反馈'),
        el('p', '', search.value || state.field.value || platform.field.value ? '试试其他关键词或筛选条件。' :
            path === '/following' ? '在反馈详情中选择关注，即可在这里追踪进度。' : '遇到了问题？可以在这里提交反馈。')));
    main.replaceChildren(heading, el('div', 'layout', el('div', 'stack', controls, el('section', 'panel list', ...rows), pagination(page, more)), guide()));
}
function logLabel(log) {
    return el('div', '', el('div', '', roles[log.role], ' - ', time(log.at)),
        el('small', '', (log.duration ? Math.floor(log.duration / 60) + '分' + (log.duration % 60) + '秒' : '时长未知'),
            ' / ', log.events.length + '条事件'));
}
function showLogs(logs) {
    const root = $('log-body');
    root.replaceChildren(el('p', 'hint', '仅发帖人和管理员可见。页面只显示已脱敏的诊断事件。'));
    for (const log of logs) {
        const table = el('table');
        table.append(el('thead', '', el('tr', '', el('th', '', '开始后'), el('th', '', '事件'), el('th', '', '数值'))));
        const body = el('tbody');
        for (const [offset, code, value] of log.events) {
            const metric = code === 10 ? value / 10 + '%' : code === 11 ? value + 'ms' : code === 12 ? value + 'fps' : code === 13 ? value + 'kbps' : '-';
            body.append(el('tr', '', el('td', '', offset + '秒'), el('td', '', metricNames[code]), el('td', '', metric)));
        }
        table.append(body);
        root.append(logLabel(log), table);
    }
    $('private').showModal();
}
function challenge() {
    if (!session.captcha) throw new Error('unavailable');
    return new Promise((resolve, reject) => {
        const dialog = $('verify');
        const frame = el('iframe');
        frame.setAttribute('sandbox', 'allow-scripts allow-forms');
        frame.title = '安全验证';
        frame.src = '/challenge#' + encodeURIComponent(session.captcha);
        let done = false;
        const finish = result => {
            if (done) return;
            done = true;
            window.removeEventListener('message', receive);
            frame.remove();
            dialog.onclose = null;
            dialog.close();
            if (result) resolve(result);
            else reject(new Error('cancelled'));
        };
        function receive(event) {
            if (event.source !== frame.contentWindow || event.origin !== 'null' || event.data?.type !== 'feedback-captcha') return;
            finish(event.data.validation);
        }
        dialog.onclose = () => finish(null);
        $('cancel-check').onclick = () => finish(null);
        window.addEventListener('message', receive);
        $('challenge').replaceChildren(frame);
        dialog.showModal();
    });
}
function enablePublish(form, route, fields) {
    const github = textField('github', 'GitHub链接（可选）', 'https://github.com/OsmiumRemote/Osmium/issues/123', 0, 512);
    const url = github.querySelector('input');
    Object.assign(url, { type: 'url', spellcheck: false, autocomplete: 'off' });
    const preview = el('div', 'link-preview');
    url.oninput = () => {
        const card = githubCard({ url: url.value });
        preview.replaceChildren(...(card ? [card] : []));
    };
    github.append(preview);
    const images = imageEditor(form, notice);
    form.querySelector('.rule, .actions').before(github, images.root);
    const validate = publishValidator(form);
    let nonce = '', previous = '';
    form.onsubmit = async event => {
        event.preventDefault();
        const send = form.querySelector('[type="submit"]');
        if (images.processing) return failure(new Error('processing'));
        if (send.disabled || !validate()) return;
        const label = send.textContent;
        send.disabled = true;
        images.lock(true);
        try {
            const body = { ...fields(), github: url.value.trim() };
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
            failure(error);
        } finally {
            images.lock(false);
            send.disabled = false;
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
    const hint = el('p', 'hint', '如需附上日志，请在发生问题的设备上打开Osmium的反馈入口，选择本地远控记录。');
    const ui = el('div', 'stack rule', el('div', 'line', el('h3', '', '本地远控日志（可选）'), count));
    const fields = () => ({ logs: [...selected], draft: session.draft?.id });
    if (!drafts.length) {
        ui.append(hint);
        return { fields, ui };
    }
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
        list.append(el('div', 'log-item', el('label', '', input, logLabel(log)), button('预览', 'ghost', () => showLogs([log]))));
    });
    const clear = button('清除暂存', 'ghost', async () => {
        await request('clear', {});
        selected.clear();
        session.draft = null;
        ui.replaceChildren(hint);
    });
    update();
    ui.append(el('p', 'hint', '仅包含时间、时长、角色、连接事件与性能指标。只有你和管理员可见。未提交的日志暂存30分钟，提交后保留30天。'),
        list, el('div', 'line', clear));
    return { fields, ui };
}
function editor() {
    document.title = '提交反馈 - Osmium反馈社区';
    if (!session.user) return main.replaceChildren(loginPanel());
    const log = attachments(true);
    const platform = picker('platform', platforms, session.draft?.platform, '选择平台', '出现问题的平台');
    platform.trigger.setAttribute('aria-required', 'true');
    const form = el('form', 'panel editor',
        textField('title', '问题标题', '简要说明出现了什么问题', 4, 96),
        el('div', 'split', editorField('出现问题的平台', platform.field, platform),
            textField('version', 'Osmium版本', '例如1.4.1', 1, 32, 0, session.draft?.version || '')),
        textField('system', '系统环境', '例如Android 15控制Windows 11，使用中转连接', 2, 96),
        textField('steps', '复现步骤', '从哪一步开始，依次做了哪些操作？是否每次都出现？', 6, 2000, 4),
        textField('expected', '期望结果', '正常情况下应该发生什么？', 2, 1000, 2),
        textField('actual', '实际情况', '实际表现、错误提示与出现频率', 5, 2500, 4),
        textField('additional', '补充信息（可选）', '例如问题出现的频率、尝试过的解决方法或其他线索', 0, 2000, 3),
        log.ui,
        el('div', 'actions rule', el('small', 'hint', '正文将公开。请先检查并移除个人信息。'), link('/', '取消', 'btn'), submit('发布反馈')));
    enablePublish(form, 'create', () => ({ ...Object.fromEntries(new FormData(form)), ...log.fields() }));
    main.replaceChildren(link('/', '← 返回反馈列表', 'back'), el('div', 'heading skyline compact', el('h1', '', '提交反馈'), link('/mine', '补充已有反馈', 'btn')),
        el('div', 'layout', form, guide()));
}
function formattedBody(value) {
    const parts = value.match(/^系统环境\n([^\n]*)\n\n复现步骤\n([\s\S]*)\n\n期望结果\n([\s\S]*)\n\n实际情况\n([\s\S]*?)(?:\n\n补充信息\n([\s\S]*))?$/);
    if (!parts) return el('p', 'body', value);
    const titles = ['系统环境', '复现步骤', '期望结果', '实际情况'];
    if (parts[5]) titles.push('补充信息');
    return el('div', '', ...titles.map((title, i) => el('section', 'topic-section', el('h3', '', title), el('p', 'body', parts[i + 1]))));
}
function confirmRemoval(wholeTopic) {
    return new Promise(resolve => {
        const dialog = $('remove');
        $('remove-title').textContent = wholeTopic ? '删除这条反馈？' : '删除这条留言？';
        $('remove-description').textContent = wholeTopic ?
            '反馈和全部回复将从社区移除，随附的图片和诊断日志也会删除。此操作无法撤销。' :
            '留言及随附的图片和诊断日志将被删除。此操作无法撤销。';
        dialog.returnValue = '';
        $('cancel-remove').onclick = () => dialog.close('cancel');
        $('accept-remove').onclick = () => dialog.close('delete');
        dialog.onclose = () => resolve(dialog.returnValue === 'delete');
        dialog.showModal();
    });
}
function watchImages(topicId, currentPage) {
    const pending = () => main.querySelector('[data-review="pending"]');
    async function refresh() {
        if (!pending()) return;
        if (!document.hidden) {
            try {
                const data = await request('topics/' + topicId + '?page=' + currentPage());
                const images = new Map(data.replies.map(reply => [String(reply.id), reply.images]));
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
    const query = new URLSearchParams({ page });
    const wanted = address.searchParams.get('post');
    if (/^[0-9]{1,12}$/.test(wanted || '')) query.set('post', wanted);
    const data = await request('topics/' + topicId + '?' + query);
    const t = data.topic;
    document.title = t.title + ' - Osmium反馈社区';
    const author = el('strong', '', t.author);
    const meta = el('div', 'avatarline', author, time(t.created));
    const details = el('section', 'panel stack',
        el('div', 'tags', stateTag(t.state), el('span', 'platform', platforms[t.platform] + ' ' + t.version), el('small', '', '#' + t.topic)),
        el('h1', 'topic-title', t.title), meta, formattedBody(t.body),
        githubCard(t.github, t.body), imageGallery(t.images, t.first_post_id));
    authorAvatar(data.avatars?.[t.owner], t.author, author);
    if (t.hasLogs || t.canDelete) {
        const actions = el('div', 'line rule');
        if (t.hasLogs) actions.append(button('查看脱敏日志', '', async () => showLogs((await request('topics/' + topicId + '/logs')).logs)));
        if (t.canDelete) actions.append(button('删除帖子', 'ghost remove-action', async () => {
            if (!await confirmRemoval(true)) return;
            await request('delete-topic', { topic: topicId });
            location.replace('/');
        }));
        details.append(actions);
    }
    const follow = button(t.followed ? '取消关注' : '关注进度', 'ghost', async () => {
        await request('follow', { topic: t.topic, follow: !t.followed });
        t.followed = !t.followed;
        follow.textContent = t.followed ? '取消关注' : '关注进度';
    });
    const aside = el('aside', 'aside stack', el('div', 'panel',
        el('div', 'heading', el('h2', '', '处理进度'), session.user ? follow : null),
        el('ol', 'timeline', ...data.changes.map(c => {
            const step = el('li', '', el('strong', '', states[c.state]), time(c.created));
            step.dataset.state = c.state;
            return step;
        }))));
    if (session.user?.admin) {
        const state = picker('state', states, t.state, null, '选择处理进度');
        aside.append(el('section', 'panel stack', el('h2', '', '管理员操作'), state.root, button('更新进度', 'primary', async () => {
            await request('progress', { topic: t.topic, state: state.field.value });
            location.reload();
        })));
    }
    let currentPage = data.page;
    const threadReplies = el('div', 'stack');
    function renderReplies(view) {
        const replies = el('section', 'panel', el('h2', '', '留言与回复'));
        if (!view.replies.length) replies.append(el('p', 'muted', '还没有留言。'));
        for (const reply of view.replies) {
            const name = el('strong', '', reply.name);
            const item = el('article', 'reply', el('div', 'avatarline', name,
                reply.admin ? el('span', 'badge', '管理员') : null, reply.supplement ? el('span', 'badge', '作者补充') : null,
                time(reply.time)), el('p', 'body', reply.content), githubCard(reply.github, reply.content),
                imageGallery(reply.images, reply.id));
            authorAvatar(view.avatars?.[reply.authorId], reply.name, name);
            const actions = el('div', 'line');
            if (reply.hasLogs) actions.append(button('查看补充日志', '', async () =>
                showLogs((await request('topics/' + topicId + '/logs?post=' + reply.id)).logs)));
            if (reply.canDelete) actions.append(button('删除留言', 'ghost remove-action', async () => {
                if (!await confirmRemoval(false)) return;
                await request('delete-reply', { topic: topicId, post: reply.id });
                item.remove();
                if (view.replies.length === 1 && !view.more) currentPage = Math.max(1, currentPage - 1);
                history.replaceState(null, '', '/d/' + topicId + (currentPage > 1 ? '?page=' + currentPage : ''));
                renderReplies(await request('topics/' + topicId + '?page=' + currentPage));
                notice('留言已删除。');
            }));
            if (actions.childElementCount) item.append(actions);
            item.id = 'post-' + reply.id;
            replies.append(item);
        }
        threadReplies.replaceChildren(replies);
        const pages = pagination(view.page, view.more);
        if (pages) threadReplies.append(pages);
    }
    renderReplies(data);
    const comments = el('div', 'comments stack', threadReplies);
    if (session.user) {
        const owner = session.user.id === t.owner;
        const log = owner ? attachments(false) : null;
        const form = el('form', 'panel editor', textField('content', owner ? '补充信息' : '添加留言',
            '请勿粘贴原始日志、凭据或个人信息。', 1, 2500, 4), log?.ui,
            el('div', 'actions', session.user.admin && !owner ? el('span', 'hint', '管理员回复会通过邮件通知发帖人。') : null,
                submit(owner ? '提交补充' : '发布留言')));
        enablePublish(form, 'reply', () => ({ topic: t.topic, content: form.elements.content.value,
            supplement: owner, ...log?.fields() }));
        comments.append(form);
    } else comments.append(loginPanel());
    main.replaceChildren(link('/', '← 返回反馈列表', 'back'), el('div', 'layout thread', details, aside, comments));
    watchImages(topicId, () => currentPage);
    if (wanted && $('post-' + wanted)) {
        location.hash = 'post-' + wanted;
        $('post-' + wanted).scrollIntoView({block: 'center'});
    }
}
async function start() {
    $('close-logs').onclick = () => $('private').close();
    $('private').onclose = () => $('log-body').replaceChildren();
    if (ticket && /^fb_[\w-]{43}$/.test(ticket)) {
        try {
            await request('session', { ticket });
            let target;
            try {
                target = sessionStorage.getItem('feedbackReturn');
                sessionStorage.removeItem('feedbackReturn');
            } catch {}
            if (address.pathname === '/' && /^\/(?:mine|new|following|d\/\d+)(?:\?[^#]*)?$/.test(target || '')) {
                location.replace(target);
                return;
            }
        } catch (error) {
            main.replaceChildren(el('section', 'panel empty', el('h2', '', '快捷登录未完成'),
                el('p', '', messages[error.message] || messages.login), loginButton('手动登录'), link('/', '返回社区', 'btn')));
            return;
        }
    }
    session = await request('session');
    navigation();
    if (address.pathname === '/new') return editor();
    if (address.pathname.startsWith('/d/')) return thread(Number(address.pathname.slice(3)));
    return list();
}
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
start().catch(error => {
    main.replaceChildren(el('div', 'panel empty', el('h2', '', messages[error.message] || messages.unavailable),
        link('/', '返回反馈列表', 'btn')));
});
