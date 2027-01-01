import { el, link, reveal } from './elements.js';

await OsmiumUI.ready;

const repository = 'https://github.com/OsmiumRemote/Osmium';
const platformLabels = {
    windows: 'area-Win', macos: 'area-Mac', linux: 'area-Linux', android: 'area-Android',
    ios: 'area-iOS', harmony: 'area-Harmony', web: 'area-Web'
};
const feedback = { open: OsmiumUI.text('app115'), draft: OsmiumUI.text('tracking1'), closed: OsmiumUI.text('app17'), merged: OsmiumUI.text('app223') };
const kinds = { description: OsmiumUI.text('tracking2'), comment: OsmiumUI.text('tracking3'), review: OsmiumUI.text('tracking4'), line: OsmiumUI.text('tracking5') };
const problems = {
    missing: OsmiumUI.text('tracking6'), mismatch: OsmiumUI.text('tracking7'), restricted: OsmiumUI.text('tracking8'),
    unavailable: OsmiumUI.text('tracking9'), throttled: OsmiumUI.text('tracking10'), large: OsmiumUI.text('tracking11')
};

function external(url, text, cls = 'link') {
    const node = link(url, text, cls);
    node.target = '_blank';
    node.rel = 'noopener noreferrer nofollow';
    return node;
}

function mark() {
    const node = el('span','sync-mark');
    node.setAttribute('aria-hidden','true');
    return node;
}

export function githubSource(row, open = false) {
    if (!row.importedNumber) return null;
    const label = el('span','sync-source',mark(),open ? OsmiumUI.text('tracking12') : 'GitHub');
    return open ? external(repository + '/issues/' + row.importedNumber,label) : label;
}

let renderer;
export function githubBody(value, documents=null) {
    const body = el('div','github-markdown');
    if (!value) return el('p','hint',OsmiumUI.text('tracking13'));
    body.setAttribute('aria-busy','true');
    body.append(el('div','sk-lines',el('span','skeleton sk-long'),el('span','skeleton sk-medium')));
    renderer ||= import('./github-md.js');
    body.ready = renderer.then(module => {
        if (!body.isConnected) return;
        reveal(body,module.renderGithub(value,documents));
    }).catch(() => {
        renderer = null;
        body.replaceChildren(el('p','body',value));
    }).finally(() => body.removeAttribute('aria-busy'));
    return body;
}

export function githubAuthor(profile, login, clickable = true) {
    const name = profile?.name || login;
    const account = profile?.login || login;
    const valid = /^[a-z0-9_-]{1,64}$/i.test(account);
    const entry = clickable && valid ? external('https://github.com/' + account,name,'reply-name github-author') :
        el('strong','github-author',name);
    entry.title = valid ? '@' + account : name;
    if (clickable && valid && account!==name) entry.append(el('span','github-login','@' + account));
    return entry;
}

export function githubMessageLink(item) {
    const caption = (item.target === 'pull' ? 'PR' : 'Issue') + ' #' + item.number + ' - ' + kinds[item.kind];
    return external(item.url,el('span','sync-source',mark(),caption),'reply-context');
}
export function githubReceipts(entries) {
    if (!entries?.length) return null;
    const row = el('div','line sync-receipts');
    for (const entry of entries) {
        const name = (entry.kind === 'pull' ? 'PR' : 'Issue') + (entry.number ? ' #' + entry.number : '');
        if (entry.parent) row.append(external(entry.parent,OsmiumUI.text('tracking14', entry.author),'reply-context'));
        if (entry.url) row.append(external(entry.url, OsmiumUI.text('tracking15', name),'reply-context'));
        else {
            if (!entry.failed) row.dataset.pending = 'true';
            row.append(el('small',entry.failed ? 'sync-warning' : 'sync-pending',name + (entry.failed ? OsmiumUI.text('tracking16') : OsmiumUI.text('tracking17'))));
        }
    }
    return row;
}

export function githubLabels(labels, limit = 100) {
    if (!labels?.length) return null;
    const tags = el('div','sync-labels');
    tags.setAttribute('aria-label',OsmiumUI.text('tracking18'));
    for (const { name, color } of labels.slice(0,limit)) {
        const item = el('span','sync-label',name);
        if (/^[a-f0-9]{6}$/i.test(color)) item.style.setProperty('--sync-label','#' + color);
        tags.append(item);
    }
    if (labels.length > limit) {
        const more = el('span','sync-label','+' + (labels.length - limit));
        more.title = labels.slice(limit).map(label => label.name).join(' / ');
        tags.append(more);
    }
    return tags;
}

export function issueOption(suggest, platform) {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = true;
    const note = el('p','sync-warning',OsmiumUI.text('tracking21', suggest ? OsmiumUI.text('tracking19') : OsmiumUI.text('tracking20')));
    note.setAttribute('role','status');
    const explain = el('p','hint',OsmiumUI.text('tracking22'));
    const preview = el('div','sync-label-preview');
    const update = () => {
        note.hidden = input.checked;
        explain.hidden = !input.checked;
        preview.hidden = !input.checked;
        const labels = [suggest ? 'enhancement' : 'bug', 'triage', platformLabels[platform.value]].filter(Boolean);
        preview.replaceChildren(el('small','',OsmiumUI.text('tracking18')),githubLabels(labels.map(name => ({ name }))));
    };
    input.onchange = update;
    platform.addEventListener('change',update);
    update();
    const root = el('div','sync-option rule',el('label','',input,mark(),OsmiumUI.text('tracking23')),explain,preview,note);
    return { root, input };
}

export function feedbackNumber(row) {
    return row.issueNumber ? '#' + row.issueNumber : row.pendingIssue ? OsmiumUI.text('tracking24') : 'F-' + row.topic;
}

export function watchGithub(request,refresh) {
    let version;
    let reading=false;
    async function read() {
        if (document.hidden || reading || !navigator.onLine) return;
        reading=true;
        try {
            const { revision } = await request('github/revision');
            if (version && revision!==version && await refresh()===false) return;
            version=revision;
        } catch {} finally { reading=false; }
    }
    read();
    setInterval(read,12000);
    document.addEventListener('visibilitychange',read);
    window.addEventListener('online',read);
}

export function githubActivity({ topic, user, aside, comments, request, notice, challenge, button, time,
    confirmAction, number, onRefresh }) {
    const owner = user?.id === topic.owner;
    const admin = Boolean(user?.admin);
    if (!owner && !admin && !topic.tracking) return;
    const box = el('section','panel sync-panel stack');
    const links = el('div','sync-targets',el('div','sk-lines',el('span','skeleton sk-long'),el('span','skeleton sk-medium')));
    let refreshOnLoad = false;
    let sequence = 0;
    let delayed;
    let interval = 2000;
    let watching = false;
    box.append(el('div','heading',el('h2','sync-heading',mark(),OsmiumUI.text('tracking25')),button(OsmiumUI.text('markupcrashes10'),'ghost',() => {
        refreshOnLoad = true;
        return load();
    })), links);
    aside.append(box);
    async function act(item, action, label, description) {
        if (!await confirmAction(OsmiumUI.question(label), description, label)) return;
        await request('github/bind', { topic: topic.topic, link: item.id, action });
        location.reload();
    }

    function target(item) {
        const number = (item.kind === 'pull' ? 'PR' : 'Issue') + (item.number ? ' #' + item.number : '');
        const heading = item.number ? external(repository + (item.kind === 'pull' ? '/pull/' : '/issues/') + item.number, number) :
            el('strong','',number);
        const label = item.status === 'requested' ? OsmiumUI.text('tracking26') : item.status === 'failed' ? OsmiumUI.text('tracking16') :
            item.status === 'queued' ? (item.number ? OsmiumUI.text('tracking27') : OsmiumUI.text('tracking28')) :
            item.kind === 'pull' && item.remote_state === 'closed' ? OsmiumUI.text('tracking29') : feedback[item.remote_state];
        const state = el('span','sync-state',label);
        state.dataset.status = item.status === 'active' ? item.remote_state : item.status;
        const tile = el('article','sync-target',el('div','heading',heading,state));
        if (item.title) tile.append(el('div','sync-title',item.title));
        if (item.labels?.length) tile.append(githubLabels(item.labels));
        if (item.milestone) tile.append(el('small','sync-milestone',OsmiumUI.text('tracking30', item.milestone)));
        if (item.total>0) {
            const gauge=el('progress','sync-meter');
            gauge.max=item.total;
            gauge.value=item.done;
            gauge.setAttribute('aria-label',OsmiumUI.text('tracking31'));
            const percent=Math.floor(item.done*100/item.total);
            tile.append(el('div','sync-completion',el('small','',OsmiumUI.text('tracking32', item.done, item.total, percent)),gauge));
        }
        if (item.failure) tile.append(el('small','sync-warning',problems[item.failure] || OsmiumUI.text('tracking33')));
        if (item.waiting) tile.append(el('small','',OsmiumUI.text('tracking34', item.waiting)));
        if (item.checked) tile.append(el('small','',OsmiumUI.text('tracking35') + ' ',time(item.checked)));
        const controls = el('div','line');
        if (item.status === 'requested') {
            if (admin) {
                controls.append(button(OsmiumUI.text('tracking36'),'ghost',() => act(item,'approve',OsmiumUI.text('tracking36'),OsmiumUI.text('tracking37'))),
                    button(OsmiumUI.text('tracking38'),'ghost',() => act(item,'reject',OsmiumUI.text('tracking39'),OsmiumUI.text('tracking40'))));
            } else if (owner) controls.append(button(OsmiumUI.text('tracking41'),'ghost',() => act(item,'cancel',OsmiumUI.text('tracking42'),OsmiumUI.text('tracking43'))));
        } else if (admin || owner) {
            if (item.status === 'failed') controls.append(button(OsmiumUI.text('app141'),'ghost',() => act(item,'retry',OsmiumUI.text('tracking44'),OsmiumUI.text('tracking45'))));
            if (!item.imported) controls.append(button(OsmiumUI.text('tracking46'),'ghost',() => act(item,'unlink',OsmiumUI.text('tracking46'),OsmiumUI.text('tracking49', item.automatic ? OsmiumUI.text('tracking47') : OsmiumUI.text('tracking48')))));
        }
        if (controls.childElementCount) tile.append(controls);
        return tile;
    }

    function schedule() {
        clearTimeout(delayed);
        if (!watching || document.hidden || !box.isConnected) return;
        delayed = setTimeout(() => load(true), interval);
        interval = Math.min(30000,Math.round(interval * 1.4));
    }

    document.addEventListener('visibilitychange',() => {
        if (document.hidden) clearTimeout(delayed);
        else if (watching && box.isConnected) load(true);
    });

    async function load(silent = false) {
        clearTimeout(delayed);
        const seq = ++sequence;
        if (!silent) {
            interval = 2000;
            links.setAttribute('aria-busy','true');
        }
        const waiting = [...comments.querySelectorAll('.reply .sync-receipts[data-pending]')];
        const posts = waiting.map(el => el.closest('.reply').id.slice(5)).join(',');
        try {
            const data = await request('topics/' + topic.topic + '/github?summary=1' + (posts ? '&posts=' + posts : ''));
            if (seq !== sequence) return;
            topic.issueNumber = data.issueNumber;
            topic.pendingIssue = data.links.some(item => item.automatic && !item.number && item.status === 'queued');
            number.textContent = feedbackNumber(topic);
            document.title = OsmiumUI.text('app216', feedbackNumber(topic), topic.title);
            for (const row of waiting) {
                const post = row.closest('.reply')?.id.slice(5);
                const updated = data.receipts?.[post];
                if (updated?.length) row.replaceWith(githubReceipts(updated));
                else if (row.isConnected) row.remove();
            }
            watching = data.links.some(item => item.status === 'queued' || (item.waiting && item.status === 'active'));
            if (!silent || !links.contains(document.activeElement)) {
                reveal(links,...(data.links.length ? data.links.map(target) : [el('p','hint',OsmiumUI.text('tracking50'))]));
            }
            if (refreshOnLoad || (silent && !watching)) await onRefresh();
            refreshOnLoad = false;
        } catch {
            if (seq !== sequence) return;
            if (topic.pendingIssue || waiting.length) watching = true;
            if (!silent) links.replaceChildren(el('p','hint',OsmiumUI.text('tracking51')));
        } finally {
            if (seq === sequence) {
                links.removeAttribute('aria-busy');
                schedule();
            }
        }
    }

    if (admin || owner) {
        const input = el('input');
        Object.assign(input,{ type:'url', placeholder:OsmiumUI.text('tracking52'), maxLength:256, autocomplete:'off', spellcheck:false });
        input.setAttribute('aria-label',OsmiumUI.text('tracking53'));
        const bind = button(admin ? OsmiumUI.text('tracking54') : OsmiumUI.text('tracking55'),'ghost',async () => {
            const url = input.value.trim();
            if (!/^https:\/\/github\.com\/OsmiumRemote\/Osmium\/(?:issues|pull)\/[1-9]\d{0,9}\/?(?:#[a-z0-9_-]+)?$/i.test(url)) {
                input.focus();
                throw new Error('trackingUrl');
            }
            const validation = await challenge();
            const result = await request('github/bind',{ topic:topic.topic, action:'bind', url, validation });
            if (result.status === 'requested') {
                input.value = '';
                notice(OsmiumUI.text('tracking56'));
                await load();
            } else location.reload();
        });
        box.append(el('div','sync-bind rule',input,
            el('small','',OsmiumUI.text('tracking57')),bind));
    }
    watchGithub(request,() => {
        if (watching || links.contains(document.activeElement)) return false;
        return load(true);
    });
    load();
}
