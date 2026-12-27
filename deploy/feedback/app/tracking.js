import { el, link, reveal } from './elements.js';

const repository = 'https://github.com/OsmiumRemote/Osmium';
const platformLabels = {
    windows: 'area-Win', macos: 'area-Mac', linux: 'area-Linux', android: 'area-Android',
    ios: 'area-iOS', harmony: 'area-Harmony', web: 'area-Web'
};
const feedback = { open: '开放中', draft: '草稿', closed: '已关闭', merged: '已合并' };
const kinds = { description: '原文', comment: '留言', review: '代码审核', line: '行内评论' };
const problems = {
    missing: '目标不存在或无法访问', mismatch: '仓库或类型不匹配', restricted: 'GitHub暂不接受同步',
    unavailable: '连接暂不可用，稍后重试', throttled: 'GitHub限流，稍后重试', large: '关联记录过多，请联系管理员'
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
    const label = el('span','sync-source',mark(),open ? '查看GitHub原帖' : 'GitHub');
    return open ? external(repository + '/issues/' + row.importedNumber,label) : label;
}

function attachment(value, title) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || value.length > 2048 ||
        /[\x00-\x20\\]|%(?:00|0a|0d|2f|5c|2e)|\/\.\.?\//i.test(value)) return null;
    const file = url.hostname === 'github.com' && /^\/(?:user-attachments\/(?:files|assets)\/|[^/]+\/[^/]+\/(?:files|assets|releases\/download)\/)/i.test(url.pathname);
    const uploaded = ['user-images.githubusercontent.com','private-user-images.githubusercontent.com','github-production-user-asset-6210df.s3.amazonaws.com'].includes(url.hostname);
    if (!file && !uploaded && url.hostname !== 'github.com' && url.hostname !== 'raw.githubusercontent.com') return null;
    let name = url.pathname.split('/').filter(Boolean).pop() || 'GitHub';
    try { name = decodeURIComponent(name); } catch {}
    if (/^[a-f0-9-]{30,}$/i.test(name)) name = '查看原附件';
    const hint = title?.trim().replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'').slice(0,100);
    const label = file || uploaded ? 'GitHub附件 - ' + (hint || name) : value;
    const card = external(url.href,label,file || uploaded ? 'sync-attachment' : 'link');
    card.title = url.hostname + url.pathname;
    return card;
}

export function githubBody(value) {
    const body = el('div','sync-message-body');
    if (!value) return el('p','hint','原帖未填写正文。');
    const pattern = /!?\[([^\]\n]{0,240})\]\((https:\/\/[^\s"'<>()]+)\)|<(?:img|video|source)\b[^<>]{0,680}?\bsrc=["'](https:\/\/[^\s"'<>()]+)["'][^<>]{0,680}>|https:\/\/[^\s"'<>()[\]，。！？、；]+/gi;
    let offset = 0;
    for (const found of value.matchAll(pattern)) {
        const raw = found[2] || found[3] || found[0].replace(/[.,;:!]+$/,'');
        const item = attachment(raw,found[1]);
        if (!item) continue;
        body.append(value.slice(offset,found.index),item);
        offset = found.index + (found[2] || found[3] ? found[0].length : raw.length);
    }
    body.append(value.slice(offset));
    return body;
}

export function githubReceipts(entries) {
    if (!entries?.length) return null;
    const row = el('div','line sync-receipts');
    for (const entry of entries) {
        const name = (entry.kind === 'pull' ? 'PR' : 'Issue') + (entry.number ? ' #' + entry.number : '');
        if (entry.parent) row.append(external(entry.parent,'回复 ' + entry.author + '（GitHub）','reply-context'));
        if (entry.url) row.append(external(entry.url, name + '上的留言','reply-context'));
        else {
            if (!entry.failed) row.dataset.pending = 'true';
            row.append(el('small',entry.failed ? 'sync-warning' : 'sync-pending',name + (entry.failed ? '同步失败' : '已入队，正在同步')));
        }
    }
    return row;
}

export function githubLabels(labels, limit = 100) {
    if (!labels?.length) return null;
    const tags = el('div','sync-labels');
    tags.setAttribute('aria-label','GitHub标签');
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
    const note = el('p','sync-warning','不创建GitHub Issue，' + (suggest ? '建议' : '问题') + '可能得不到及时处理。');
    note.setAttribute('role','status');
    const explain = el('p','hint','将标题、平台和公开正文同步到Osmium仓库，自动关联后互通留言和进度。不会附加远控日志和账户资料。');
    const preview = el('div','sync-label-preview');
    const update = () => {
        note.hidden = input.checked;
        explain.hidden = !input.checked;
        preview.hidden = !input.checked;
        const labels = [suggest ? 'enhancement' : 'bug', 'triage', platformLabels[platform.value]].filter(Boolean);
        preview.replaceChildren(el('small','','GitHub标签'),githubLabels(labels.map(name => ({ name }))));
    };
    input.onchange = update;
    platform.addEventListener('change',update);
    update();
    const root = el('div','sync-option rule',el('label','',input,mark(),'同步创建GitHub Issue'),explain,preview,note);
    return { root, input };
}

export function feedbackNumber(row) {
    return row.issueNumber ? '#' + row.issueNumber : row.pendingIssue ? '正在获取Issue编号' : 'F-' + row.topic;
}

export function githubActivity({ topic, user, aside, comments, selectReply, request, notice, challenge, button, time,
    confirmAction, failure, reactionBar, number }) {
    const owner = user?.id === topic.owner;
    const admin = Boolean(user?.admin);
    if (!owner && !admin && !topic.tracking) return;
    const box = el('section','panel sync-panel stack');
    const links = el('div','sync-targets',el('div','sk-lines',el('span','skeleton sk-long'),el('span','skeleton sk-medium')));
    const pending = el('span','sync-count');
    const feed = el('section','panel sync-feed');
    feed.hidden = true;
    const discussion = el('div','sync-messages');
    const pages = el('div','line sync-pages');
    let active = 1;
    let sequence = 0;
    let delayed;
    let interval = 2000;
    let watching = false;
    box.append(el('div','heading',el('h2','sync-heading',mark(),'GitHub关联'),button('刷新','ghost',() => load(active))), links);
    aside.append(box);
    const legend = el('small','sync-vote-hint','表情总数包含本站和GitHub的回应。本站同类表情会合并为一枚机器人表情。小丑、代码审核和行内评论的表情仅在本站显示。');
    feed.append(el('div','heading',el('h2','sync-heading',mark(),'GitHub动态'),pending), legend, discussion, pages);
    comments.prepend(feed);

    async function act(item, action, label, description) {
        if (!await confirmAction(label + '？', description, label)) return;
        await request('github/bind', { topic: topic.topic, link: item.id, action });
        location.reload();
    }

    function target(item) {
        const number = (item.kind === 'pull' ? 'PR' : 'Issue') + (item.number ? ' #' + item.number : '');
        const heading = item.number ? external(repository + (item.kind === 'pull' ? '/pull/' : '/issues/') + item.number, number) :
            el('strong','',number);
        const label = item.status === 'requested' ? '待审核' : item.status === 'failed' ? '同步失败' :
            item.status === 'queued' ? (item.number ? '正在关联' : '已入队，正在创建') :
            item.kind === 'pull' && item.remote_state === 'closed' ? '未合并' : feedback[item.remote_state];
        const state = el('span','sync-state',label);
        state.dataset.status = item.status === 'active' ? item.remote_state : item.status;
        const tile = el('article','sync-target',el('div','heading',heading,state));
        if (item.title) tile.append(el('div','sync-title',item.title));
        if (item.labels?.length) tile.append(githubLabels(item.labels));
        if (item.failure) tile.append(el('small','sync-warning',problems[item.failure] || '暂未同步'));
        if (item.waiting) tile.append(el('small','',item.waiting + '条消息等待同步'));
        if (item.checked) tile.append(el('small','','已同步 ',time(item.checked)));
        const controls = el('div','line');
        if (item.status === 'requested') {
            if (admin) {
                controls.append(button('批准关联','ghost',() => act(item,'approve','批准关联','核对目标后，将同步后续公开留言和处理进度。')),
                    button('退回','ghost',() => act(item,'reject','退回申请','该关联申请将被移除。')));
            } else if (owner) controls.append(button('撤回','ghost',() => act(item,'cancel','撤回申请','该申请将不再进入审核。')));
        } else if (admin || owner) {
            if (item.status === 'failed') controls.append(button('重试','ghost',() => act(item,'retry','重试同步','将重新核对关联目标并继续同步。')));
            if (!item.imported) controls.append(button('解除关联','ghost',() => act(item,'unlink','解除关联','停止双向同步并移除本站的相关GitHub动态。' +
                (item.automatic ? '本帖被删除或作者被加入小黑屋时，自动创建的Issue仍将删除。' : 'GitHub上已发布的内容会保留。'))));
        }
        if (controls.childElementCount) tile.append(controls);
        return tile;
    }

    function message(item) {
        const caption = (item.target === 'pull' ? 'PR' : 'Issue') + ' #' + item.number + ' - ' + kinds[item.kind];
        const meta = el('div','line sync-message-meta',el('strong','',item.author),external(item.url,caption),time(item.created));
        const actions = el('div','reply-actions');
        if (user || item.reactions?.length || Object.keys(item.githubReactions || {}).length) {
            actions.append(reactionBar(item,{
                react:user && ((message,kind,active,source) => request('reaction',{ topic:topic.topic, message, kind, active, source })),
                failure
            }));
        }
        if (user) actions.append(button('回复','ghost reply-button',() => selectReply({
            githubId:item.id, source:item.source, name:item.author + '（GitHub）'
        })));
        const article = el('article','sync-message',meta,githubBody(item.body));
        if (actions.childElementCount) article.append(actions);
        return article;
    }

    function schedule() {
        clearTimeout(delayed);
        if (!watching || document.hidden || !box.isConnected) return;
        delayed = setTimeout(() => load(active, true), interval);
        interval = Math.min(30000,Math.round(interval * 1.4));
    }

    document.addEventListener('visibilitychange',() => {
        if (document.hidden) clearTimeout(delayed);
        else if (watching && box.isConnected) load(active,true);
    });

    async function load(page = 1, silent = false) {
        clearTimeout(delayed);
        const seq = ++sequence;
        if (!silent) {
            interval = 2000;
            links.setAttribute('aria-busy','true');
        }
        const waiting = [...comments.querySelectorAll('.reply .sync-receipts[data-pending]')];
        const posts = waiting.map(el => el.closest('.reply').id.slice(5)).join(',');
        try {
            const data = await request('topics/' + topic.topic + '/github?page=' + page + (posts ? '&posts=' + posts : ''));
            if (seq !== sequence) return;
            if (page > 1 && !data.messages.length) return load(page - 1);
            active = page;
            topic.issueNumber = data.issueNumber;
            topic.pendingIssue = data.links.some(item => item.automatic && !item.number && item.status === 'queued');
            number.textContent = feedbackNumber(topic);
            document.title = feedbackNumber(topic) + ' ' + topic.title + ' - Osmium反馈社区';
            for (const row of waiting) {
                const post = row.closest('.reply')?.id.slice(5);
                const updated = data.receipts?.[post];
                if (updated?.length) row.replaceWith(githubReceipts(updated));
                else if (row.isConnected) row.remove();
            }
            watching = data.links.some(item => item.status === 'queued' || (item.waiting && item.status === 'active'));
            if (!silent || !links.contains(document.activeElement)) {
                reveal(links,...(data.links.length ? data.links.map(target) : [el('p','hint','尚未关联Issue或PR。')]));
            }
            if (silent && (discussion.contains(document.activeElement) || discussion.querySelector('[aria-busy=true]') ||
                discussion.contains(getSelection()?.anchorNode))) return;
            feed.hidden = !data.messages.length;
            if (!feed.hidden) {
                pending.textContent = '第' + page + '页';
                const top = silent ? discussion.scrollTop : 0;
                discussion.replaceChildren(...data.messages.map(message));
                pages.replaceChildren();
                if (page > 1) pages.append(button('上一页','ghost',() => load(page - 1)));
                if (data.more) pages.append(button('下一页','ghost',() => load(page + 1)));
                discussion.scrollTop = top;
            }
        } catch {
            if (seq !== sequence) return;
            if (topic.pendingIssue || waiting.length) watching = true;
            if (!silent) links.replaceChildren(el('p','hint','暂时无法加载关联，请刷新。'));
        } finally {
            if (seq === sequence) {
                links.removeAttribute('aria-busy');
                schedule();
            }
        }
    }

    if (admin || owner) {
        const input = el('input');
        Object.assign(input,{ type:'url', placeholder:'粘贴Issue或PR链接', maxLength:256, autocomplete:'off', spellcheck:false });
        input.setAttribute('aria-label','Osmium仓库的Issue或PR链接');
        const bind = button(admin ? '关联已有Issue或PR' : '申请关联Issue或PR','ghost',async () => {
            const url = input.value.trim();
            if (!/^https:\/\/github\.com\/OsmiumRemote\/Osmium\/(?:issues|pull)\/[1-9]\d{0,9}\/?(?:#[a-z0-9_-]+)?$/i.test(url)) {
                input.focus();
                throw new Error('trackingUrl');
            }
            const validation = await challenge();
            const result = await request('github/bind',{ topic:topic.topic, action:'bind', url, validation });
            if (result.status === 'requested') {
                input.value = '';
                notice('已提交关联申请，等待管理员审核。');
                await load();
            } else location.reload();
        });
        box.append(el('div','sync-bind rule',input,
            el('small','','仅支持OsmiumRemote/Osmium。关联后，后续公开留言和进度将同步到GitHub。'),bind));
    }
    load();
}
