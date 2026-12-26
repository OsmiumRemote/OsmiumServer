import { el, link, reveal } from './elements.js';

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function markedText(text, names) {
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of text.matchAll(/\[\[(?:doc|文档):([a-z0-9-]{1,64})\]\]/gu)) {
        if (!slug.test(match[1])) continue;
        const name = Object.hasOwn(names ?? {}, match[1]) ? names[match[1]] : match[1];
        const entry = link('/docs/?doc=' + match[1], name, 'doc-ref');
        entry.title = '打开文档 - ' + name;
        fragment.append(text.slice(offset, match.index), entry);
        offset = match.index + match[0].length;
    }
    fragment.append(text.slice(offset));
    return fragment;
}

export function referencePicker(form, request) {
    const fields = [...form.querySelectorAll('textarea:not([name="github"])')];
    let target = fields.at(-1);
    if (!target) return;
    for (const field of fields) field.addEventListener('focus', () => { target = field; });
    const insert = el('button', 'choose-image', '引用文档');
    insert.type = 'button';
    const close = el('button', 'ghost', '取消');
    close.type = 'button';
    const search = el('input');
    Object.assign(search, { type: 'search', placeholder: '查找文档', maxLength: 64 });
    search.setAttribute('aria-label', '查找文档');
    const entries = el('div', 'reference-results');
    const popup = el('dialog', 'reference-picker', el('div', 'heading', el('h2', '', '引用文档'), close), search, entries);
    popup.setAttribute('aria-label', '引用文档');
    document.body.append(popup);
    let timer, generation = 0;
    function list(page = 1, delay = 0) {
        const version = ++generation;
        clearTimeout(timer);
        entries.replaceChildren(...Array.from({ length: 3 }, () => el('div', 'sk-lines',
            el('span', 'skeleton sk-medium'), el('span', 'skeleton sk-long'))));
        timer = setTimeout(async () => {
            try {
                const { items, more } = await request('docs?' + new URLSearchParams({ q: search.value.trim(), page }));
                if (generation !== version) return;
                const choices = [];
                if (!items.length) choices.push(el('p', 'hint', '没有找到符合条件的文档。'));
                for (const item of items) {
                    const mark = '[[doc:' + item.slug + ']]';
                    const option = el('button', 'ref-choice', el('strong', '', item.title), el('small', '', mark));
                    option.type = 'button';
                    option.onclick = () => {
                        if (target.value.length - (target.selectionEnd - target.selectionStart) + mark.length > target.maxLength) {
                            entries.prepend(el('p', 'hint', '当前文本框长度不足，请缩短内容。'));
                            return;
                        }
                        target.setRangeText(mark, target.selectionStart, target.selectionEnd, 'end');
                        target.dispatchEvent(new Event('input', { bubbles: true }));
                        popup.close();
                        target.focus();
                    };
                    choices.push(option);
                }
                if (page > 1 || more) {
                    const pages = el('div', 'line');
                    for (const next of [page - 1, page + 1]) {
                        if (!next || (next > page && !more)) continue;
                        const button = el('button', '', next < page ? '上一页' : '下一页');
                        button.type = 'button';
                        button.onclick = () => list(next);
                        pages.append(button);
                    }
                    choices.push(pages);
                }
                reveal(entries, ...choices);
                entries.scrollTop = 0;
            } catch {
                if (generation === version) reveal(entries, el('p', 'hint', '文档暂时无法加载，请重试。'));
            }
        }, delay);
    }
    search.oninput = event => { if (!event.isComposing) list(1, 220); };
    search.oncompositionend = () => list(1, 220);
    close.onclick = () => popup.close();
    popup.onclose = () => { clearTimeout(timer); generation++; };
    insert.onclick = () => {
        search.value = '';
        popup.showModal();
        search.focus();
        list();
    };
    form.querySelector('.choose-image').after(insert);
    const initial = new URL(location.href).searchParams.get('doc');
    if (initial && initial.length <= 64 && slug.test(initial) && target.name === 'additional' && !target.value) {
        target.value = '[[doc:' + initial + ']]\n';
    }
}
