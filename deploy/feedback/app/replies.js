import { el, link, authorAvatar } from './elements.js';
import { contributor } from './community.js';
import { githubCards, imageGallery } from './media.js';
import { markedText } from './references.js';
import { githubReceipts } from './tracking.js';

const reactions = [
    ['like','👍','赞同'], ['dislike','👎','不赞同'], ['laugh','😄','开心'],
    ['celebrate','🎉','庆祝'], ['confused','😕','困惑'], ['heart','❤️','喜欢'],
    ['rocket','🚀','加油'], ['eyes','👀','关注'], ['clown','🤡','小丑']
];
const relative = new Intl.RelativeTimeFormat('zh-CN');
const periods = [[31536000,'year'],[2592000,'month'],[86400,'day'],[3600,'hour'],[60,'minute']];
let picker;

function postedAt(timestamp) {
    const ago = Math.max(0, Date.now() / 1000 - timestamp);
    const period = periods.find(([size]) => ago >= size);
    const date = new Date(timestamp * 1000);
    const label = period ? relative.format(-Math.floor(ago / period[0]), period[1]) : '刚刚';
    const node = el('time', '', label);
    node.dateTime = date.toISOString();
    node.title = date.toLocaleString('zh-CN');
    return node;
}

function closePicker(focus = false) {
    if (!picker) return;
    const { choices, trigger } = picker;
    picker = null;
    choices.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (focus) trigger.focus({ preventScroll: true });
}

function outside(event) {
    if (picker && !picker.root.contains(event.target)) closePicker();
}
document.addEventListener('pointerdown', outside);
document.addEventListener('focusin', outside);
document.addEventListener('keydown', event => {
    if (picker && event.key === 'Escape') {
        event.preventDefault();
        closePicker(true);
    }
});

function smile() {
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M13.5 3.7A9 9 0 1 0 20 12M7.6 14a4.3 4.3 0 0 0 6.8 0M8 9.6v.5m6-.5v.5M19 2v6m-3-3h6');
    icon.append(path);
    return icon;
}

export function reactionBar(reply, options) {
    const root = el('div', 'reactions');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', '表情回应');
    const counts = el('div', 'reaction-counts');
    root.append(counts);
    let items = reply.reactions || [];
    let busy = false;
    const trigger = el('button', 'reaction-trigger', smile());
    const choices = el('div', 'reaction-choices');
    async function setReaction(kind, active) {
        if (busy) return;
        busy = true;
        closePicker(true);
        root.setAttribute('aria-busy', 'true');
        try {
            const result = await options.react(reply.id, kind, active, reply.source);
            const focus = counts.contains(document.activeElement);
            items = result.reactions;
            render();
            if (focus) (counts.querySelector('[data-kind="' + kind + '"]') || trigger).focus({ preventScroll: true });
        } catch (error) {
            options.failure(error);
        } finally {
            busy = false;
            root.removeAttribute('aria-busy');
        }
    }
    function pill(kind, emoji, text, item, showCount) {
        const canReact = Boolean(options.react);
        const node = el(canReact ? 'button' : 'span', 'reaction-pill', el('span', 'emoji', emoji));
        const local = item?.count || 0;
        const github = reply.githubReactions?.[kind] || 0;
        if (showCount) node.append(String(local + github));
        const summary = github ? '，本站' + local + '，GitHub' + github : local ? '，本站' + local : '';
        node.title = text + summary;
        node.dataset.kind = kind;
        node.setAttribute('aria-label', node.title);
        if (canReact) {
            node.type = 'button';
            node.setAttribute('aria-pressed', String(!!item?.mine));
            node.onclick = () => setReaction(kind, !item?.mine);
        }
        return node;
    }
    function render() {
        counts.replaceChildren();
        choices.replaceChildren();
        for (const [kind, emoji, label] of reactions) {
            const item = items.find(row => row.kind === kind);
            if (item?.count || reply.githubReactions?.[kind]) counts.append(pill(kind, emoji, label, item, true));
            if (options.react && !choices.hidden) choices.append(pill(kind, emoji, label, item, false));
        }
    }
    if (options.react) {
        trigger.type = 'button';
        trigger.title = '添加表情回应';
        trigger.setAttribute('aria-label', trigger.title);
        trigger.setAttribute('aria-expanded', 'false');
        choices.id = 'reactions-' + (reply.source ? 'github-' : 'post-') + reply.id;
        choices.hidden = true;
        trigger.setAttribute('aria-controls', choices.id);
        trigger.onclick = event => {
            if (busy) return;
            if (picker?.root === root) return closePicker();
            closePicker();
            picker = { root, trigger, choices };
            trigger.setAttribute('aria-expanded', 'true');
            choices.hidden = false;
            render();
            if (!event.detail) choices.firstElementChild.focus({ preventScroll: true });
        };
        root.append(trigger, choices);
    }
    render();
    return root;
}

export function replyTree(view, options) {
    closePicker();
    const root = el('div', 'reply-tree');
    const nodes = new Map();
    const jump = post => '/d/' + view.topic.topic + '?post=' + post;
    for (const reply of view.replies) {
        const parent = nodes.get(reply.parent?.id);
        const depth = parent ? parent.depth + 1 : 0;
        const name = el('strong', 'reply-name', reply.name);
        const header = el('div', 'reply-header', name, contributor(view.contributors, reply.authorId),
            reply.admin ? el('span', 'badge', '管理员') : null, reply.supplement ? el('span', 'badge', '作者补充') : null,
            postedAt(reply.time));
        if (reply.parent) {
            const context = link(jump(reply.parent.id), '回复 ' + reply.parent.name, 'reply-context');
            if (parent) {
                context.classList.add('same-page');
                context.href = '#post-' + reply.parent.id;
            }
            header.append(context);
        }
        const body = el('p', 'body', ...(reply.mentions || []).map(value => el('span', 'mentioned', '@' + value)),
            markedText(reply.content, view.documents));
        const actions = el('div', 'reply-actions');
        if (options.react || reply.reactions?.length || Object.keys(reply.githubReactions || {}).length) {
            actions.append(reactionBar(reply, options));
        }
        const content = el('div', 'reply-content', header, githubReceipts(reply.githubSync), body, githubCards(reply.github, reply.content),
            imageGallery(reply.images, reply.id));
        const item = el('article', 'reply', content);
        item.id = 'post-' + reply.id;
        authorAvatar(view.avatars?.[reply.authorId], reply.name, content);
        options.actions(actions, reply, item);
        if (actions.childElementCount) content.append(actions);
        const branch = el('div', 'reply-branch', item);
        branch.dataset.depth = Math.min(depth, 3);
        if (reply.later) branch.append(link(jump(reply.later.id), '查看后续' + reply.later.count + '条回复', 'reply-later'));
        if (parent) {
            if (!parent.children) {
                parent.children = el('div', 'reply-children');
                parent.branch.querySelector('.reply').after(parent.children);
            }
            parent.children.append(branch);
        } else root.append(branch);
        nodes.set(reply.id, { branch, depth });
    }
    return root;
}
