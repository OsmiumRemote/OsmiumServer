import { el, link, authorAvatar } from './elements.js';

export function contributor(registry, id) {
    if (registry?.[id] !== true) return null;
    const badge = el('span', 'badge contributor', '贡献者');
    badge.title = 'GitHub项目贡献者';
    return badge;
}

export function featuredTag(active = true) {
    return el('span', active ? 'badge featured' : 'badge archived', active ? '精选' : '历史精选');
}

export function profileMenu(user, logout) {
    const name = el('span', 'who', user.name);
    const toggle = el('summary', '', name, el('span', 'short-name', '我的'));
    toggle.setAttribute('aria-label', '账户菜单');
    authorAvatar(user.avatar, user.name, name, 'account-avatar');
    const menu = el('details', 'profile', toggle, el('div', 'profile-list',
        link('/mentions', '@我的'), user.admin ? link('/moderation', '小黑屋') : null, logout));
    document.addEventListener('click', event => {
        if (!menu.contains(event.target)) menu.open = false;
    });
    menu.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        menu.open = false;
        toggle.focus();
    });
    menu.addEventListener('focusout', event => {
        if (!menu.contains(event.relatedTarget)) menu.open = false;
    });
    return menu;
}

export function mentionEditor(input, topic, request, notice) {
    const selected = new Map();
    const tags = el('div', 'line selected-people');
    const open = el('button', 'mention-toggle', '@提及');
    open.type = 'button';
    open.setAttribute('aria-expanded', 'false');
    const search = el('input');
    Object.assign(search, { type: 'search', maxLength: 60, placeholder: '输入完整用户名查找其他用户', autocomplete: 'off' });
    search.setAttribute('aria-label', '查找要提及的用户');
    const results = el('div', 'people-results');
    results.setAttribute('aria-live', 'polite');
    const close = el('button', 'ghost', '收起');
    close.type = 'button';
    const panel = el('div', 'people-picker', el('div', 'line', search, close), results);
    panel.hidden = true;
    const field = input.closest('.field');
    field.querySelector('label').after(open);
    input.before(tags, panel);
    field.classList.add('mention-field');
    let timer, generation = 0, trigger = -1;

    function hide(focus = true) {
        clearTimeout(timer);
        generation++;
        panel.hidden = true;
        open.setAttribute('aria-expanded', 'false');
        results.replaceChildren();
        if (focus) input.focus();
    }

    function pick(person) {
        if (selected.has(person.id)) return hide();
        if (selected.size >= 5) return notice('每条回复最多提及5人。');
        selected.set(person.id, person.proof);
        const chip = el('button', 'person-chip', '@' + person.name, el('span', '', '×'));
        chip.type = 'button';
        chip.setAttribute('aria-label', '移除对' + person.name + '的提及');
        chip.onclick = () => {
            selected.delete(person.id);
            chip.remove();
            if (!panel.hidden) refresh();
            input.focus();
        };
        tags.append(chip);
        if (trigger >= 0 && input.value[trigger] === '@') {
            input.setRangeText('', trigger, trigger + 1, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        hide();
    }

    function refresh(delay = 0) {
        clearTimeout(timer);
        const version = ++generation;
        results.setAttribute('aria-busy', 'true');
        results.replaceChildren(...Array.from({ length: 2 }, () =>
            el('div', 'line', el('span', 'skeleton sk-short'), el('span', 'skeleton sk-medium'))));
        timer = setTimeout(async () => {
            const name = search.value.trim();
            try {
                const { people } = await request('people', { topic, name });
                if (version !== generation) return;
                const buttons = people.filter(person => !selected.has(person.id)).map(person => {
                    const option = el('button', 'candidate', el('span', '', person.name),
                        el('small', '', (person.participant ? '本帖' : '全站') + ' #' + person.id));
                    option.type = 'button';
                    option.onclick = () => pick(person);
                    return option;
                });
                results.replaceChildren(...buttons);
                if (!buttons.length) results.append(el('small', 'hint', name ?
                    '未找到可提及的用户，请核对完整用户名。' : '暂无可提及的本帖用户，可输入完整用户名查找。'));
            } catch {
                if (version === generation) results.replaceChildren(el('small', 'hint', '候选人加载失败，请稍后重试。'));
            } finally {
                if (version === generation) results.removeAttribute('aria-busy');
            }
        }, delay);
    }

    function show(at = -1) {
        if (selected.size >= 5) return notice('每条回复最多提及5人。');
        trigger = at;
        panel.hidden = false;
        open.setAttribute('aria-expanded', 'true');
        search.value = '';
        search.focus();
        refresh();
    }

    close.onclick = () => hide();
    open.onclick = () => panel.hidden ? show() : hide();
    input.addEventListener('input', event => {
        if (!event.isComposing && event.data === '@' && !/[\w.]/.test(input.value[input.selectionStart - 2] ?? '')) {
            show(input.selectionStart - 1);
        }
    });
    input.addEventListener('focus', () => { if (!panel.hidden) hide(false); });
    search.oninput = event => { if (!event.isComposing) refresh(220); };
    search.oncompositionend = () => refresh(220);
    panel.onkeydown = event => {
        if (event.isComposing) return;
        const options = [...results.querySelectorAll('button')];
        const i = options.indexOf(document.activeElement);
        if (event.key === 'Escape') hide();
        else if (event.key === 'ArrowDown') (options[i + 1] ?? search).focus();
        else if (event.key === 'ArrowUp') (i < 0 ? options.at(-1) : options[i - 1] ?? search)?.focus();
        else if (event.key === 'Enter' && event.target === search) options[0]?.click();
        else return;
        event.preventDefault();
    };

    return () => [...selected].map(([id, proof]) => ({ id, proof }));
}
