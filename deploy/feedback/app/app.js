'use strict';

const $ = id => document.getElementById(id);
const address = new URL(location.href);
const ticket = new URLSearchParams(address.hash.slice(1)).get('ticket');
if (address.hash) history.replaceState(null, '', address.pathname + address.search);
const pages = { '/': '全部反馈', '/mine': '我的反馈', '/following': '我关注的' };
const platforms = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', harmony: '鸿蒙', web: 'Web' };
const states = { submitted: '已提交', reviewing: '排查中', need_info: '待补充', in_progress: '处理中', fixed: '已解决', closed: '已关闭' };
const roles = { controller: '主控端', host: '被控端', unknown: '远控记录' };
const messages = {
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

function setTheme(value) {
    document.documentElement.dataset.theme = value;
    $('theme').title = value === 'dark' ? '切换浅色主题' : '切换深色主题';
}
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let preference;
try { preference = localStorage.getItem('feedbackTheme'); } catch {}
if (!['light', 'dark'].includes(preference)) preference = null;
setTheme(preference || (systemTheme.matches ? 'dark' : 'light'));
systemTheme.addEventListener('change', event => {
    if (!preference) setTheme(event.matches ? 'dark' : 'light');
});
$('theme').onclick = () => {
    preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(preference);
    try { localStorage.setItem('feedbackTheme', preference); } catch {}
};

function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children.filter(c => c !== null && c !== undefined));
    return node;
}
function link(url, label, cls = '') {
    const node = el('a', cls, label);
    node.href = url;
    return node;
}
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
function picker(name, options, value, prompt) {
    const select = el('select');
    select.name = name;
    select.setAttribute('aria-label', prompt || name);
    if (prompt) select.add(new Option(prompt, ''));
    for (const [key, label] of Object.entries(options)) select.add(new Option(label, key));
    if (Object.hasOwn(options, value)) select.value = value;
    return select;
}
function textField(name, label, placeholder, min, max, lines = 0, initial = '') {
    const input = el(lines ? 'textarea' : 'input');
    Object.assign(input, { name, placeholder, required: min > 0, minLength: min, maxLength: max, value: initial });
    if (lines) input.rows = lines;
    return el('label', 'field', label, input);
}
function stateTag(value) { return el('span', 'state ' + value, states[value]); }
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
    $('account').replaceChildren(el('span', 'who', user.name), button('退出', 'ghost', async () => {
        await request('logout', {});
        location.replace('/');
    }));
}
async function request(path, data = null) {
    const headers = { Accept: 'application/json' };
    if (data) {
        headers['Content-Type'] = 'application/json';
        headers['X-Feedback-Request'] = '1';
        if (session.csrf) headers['X-CSRF-Token'] = session.csrf;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 38000);
    try {
        const res = await fetch('/feedback/' + path, {
            method: data ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', headers,
            body: data ? JSON.stringify(data) : undefined, cache: 'no-store', signal: controller.signal
        });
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
            step('选择对应的远控记录', '在发生问题的设备上打开Osmium的反馈入口，选择本地日志后再提交。')),
        el('p', 'hint rule', '帖子和留言公开可见。请勿写入邮箱、设备码、IP地址、密码或验证码。'));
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
    const platform = picker('platform', platforms, params.get('platform'), '全部平台');
    const state = picker('state', states, params.get('state'), '全部进度');
    const controls = el('form', 'tools', search, platform, state, submit('搜索'));
    controls.action = path;
    controls.method = 'get';
    platform.onchange = state.onchange = () => controls.requestSubmit();
    const filter = path === '/' ? 'all' : path.slice(1);
    const qs = new URLSearchParams({ filter, page, q: search.value, state: state.value, platform: platform.value });
    const { items, more } = await request('topics?' + qs);
    const subtitle = path === '/mine' ? '查看处理进度，补充说明或本地日志。' :
        path === '/following' ? '查看你关注的问题和最新回复。' : '搜索已有问题，或向我们反馈使用中遇到的困难。';
    const heading = el('section', 'skyline', el('h1', '', title), el('p', '', subtitle),
        link('/new', '提交反馈', 'btn primary compose'));
    const rows = items.map(row => {
        const a = link('/d/' + row.topic, '', 'row');
        const initial = el('div', 'initial', Array.from(row.author || 'O')[0].toUpperCase());
        initial.setAttribute('aria-hidden', 'true');
        const tags = el('div', 'details', el('span', '', '#' + row.topic), el('span', '', platforms[row.platform]),
            el('span', '', row.author), el('span', '', Math.max(0, row.count - 1) + '条回复'), time(row.updated));
        a.append(initial, el('div', 'tile', el('h3', '', row.title), tags), stateTag(row.state));
        return a;
    });
    if (!rows.length) rows.push(el('div', 'empty', el('div', 'empty-icon'), el('h2', '', '暂时没有反馈'),
        el('p', '', search.value || state.value || platform.value ? '试试其他关键词或筛选条件。' :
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
    let nonce = '', previous = '';
    form.onsubmit = async event => {
        event.preventDefault();
        const send = form.querySelector('[type="submit"]');
        if (send.disabled) return;
        const label = send.textContent;
        send.disabled = true;
        try {
            const body = fields();
            const current = JSON.stringify(body);
            if (current !== previous) {
                nonce = crypto.randomUUID().replaceAll('-', '');
                previous = current;
            }
            const validation = await challenge();
            send.textContent = '正在提交…';
            const result = await request(route, { ...body, validation, nonce });
            location.assign('/d/' + result.topic + (result.post ? '?post=' + result.post : ''));
        } catch (error) {
            failure(error);
        } finally {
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
    const platform = picker('platform', platforms, session.draft?.platform, '选择平台');
    platform.required = true;
    const form = el('form', 'panel editor',
        textField('title', '问题标题', '简要说明出现了什么问题', 4, 96),
        el('div', 'split', el('label', 'field', '出现问题的平台', platform),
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
async function thread(topicId) {
    const query = new URLSearchParams({ page });
    const wanted = address.searchParams.get('post');
    if (/^[0-9]{1,12}$/.test(wanted || '')) query.set('post', wanted);
    const data = await request('topics/' + topicId + '?' + query);
    const t = data.topic;
    document.title = t.title + ' - Osmium反馈社区';
    const details = el('section', 'panel stack',
        el('div', 'tags', stateTag(t.state), el('span', 'platform', platforms[t.platform] + ' ' + t.version), el('small', '', '#' + t.topic)),
        el('h1', 'topic-title', t.title), el('div', 'details', el('span', '', t.author), time(t.created)),
        formattedBody(t.body));
    if (t.hasLogs) {
        details.append(el('div', 'rule', button('查看脱敏日志', '', async () => showLogs((await request('topics/' + topicId + '/logs')).logs))));
    }
    const follow = button(t.followed ? '取消关注' : '关注进度', 'ghost', async () => {
        await request('follow', { topic: t.topic, follow: !t.followed });
        t.followed = !t.followed;
        follow.textContent = t.followed ? '取消关注' : '关注进度';
    });
    const aside = el('aside', 'aside stack', el('div', 'panel',
        el('div', 'heading', el('h2', '', '处理进度'), session.user ? follow : null),
        el('ol', 'timeline', ...data.changes.map(c => el('li', '', states[c.state], time(c.created))))));
    if (session.user?.admin) {
        const state = picker('state', states, t.state);
        state.setAttribute('aria-label', '选择处理进度');
        aside.append(el('section', 'panel stack', el('h2', '', '管理员操作'), state, button('更新进度', 'primary', async () => {
            await request('progress', { topic: t.topic, state: state.value });
            location.reload();
        })));
    }
    const replies = el('section', 'panel', el('h2', '', '留言与回复'));
    if (!data.replies.length) replies.append(el('p', 'muted', '还没有留言。'));
    for (const reply of data.replies) {
        const item = el('article', 'reply', el('div', 'avatarline', el('strong', '', reply.name),
            reply.admin ? el('span', 'badge', '管理员') : null, reply.supplement ? el('span', 'badge', '作者补充') : null,
            time(reply.time)), el('p', 'body', reply.content));
        if (reply.hasLogs) item.append(button('查看补充日志', '', async () =>
            showLogs((await request('topics/' + topicId + '/logs?post=' + reply.id)).logs)));
        item.id = 'post-' + reply.id;
        replies.append(item);
    }
    const comments = el('div', 'comments stack', replies, pagination(data.page, data.more));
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
