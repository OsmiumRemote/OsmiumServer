import { el, link, reveal } from './elements.js';

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function markedText(text, names) {
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of text.matchAll(/\[\[(?:doc|文档):([a-z0-9-]{1,64})\]\]/gu)) {
        if (!slug.test(match[1])) continue;
        const name = Object.hasOwn(names ?? {}, match[1]) ? names[match[1]] : match[1];
        const entry = link('/docs/?doc=' + match[1], name, 'doc-ref');
        entry.dataset.documentLabel = OsmiumUI.text('markupindex2');
        entry.title = OsmiumUI.text('references1', name);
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
    const insert = el('button', 'choose-image', OsmiumUI.text('references2'));
    insert.type = 'button';
    const close = el('button', 'ghost', OsmiumUI.text('app186'));
    close.type = 'button';
    const search = el('input');
    Object.assign(search, { type: 'search', placeholder: OsmiumUI.text('references3'), maxLength: 64 });
    search.setAttribute('aria-label', OsmiumUI.text('references3'));
    const entries = el('div', 'reference-results');
    const popup = el('dialog', 'reference-picker', el('div', 'heading', el('h2', '', OsmiumUI.text('references2')), close), search, entries);
    popup.setAttribute('aria-label', OsmiumUI.text('references2'));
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
                if (!items.length) choices.push(el('p', 'hint', OsmiumUI.text('references4')));
                for (const item of items) {
                    const mark = '[[doc:' + item.slug + ']]';
                    const option = el('button', 'ref-choice', el('strong', '', item.title), el('small', '', mark));
                    option.type = 'button';
                    option.onclick = () => {
                        if (target.value.length - (target.selectionEnd - target.selectionStart) + mark.length > target.maxLength) {
                            entries.prepend(el('p', 'hint', OsmiumUI.text('references5')));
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
                        const button = el('button', '', next < page ? OsmiumUI.text('markupcrashes25') : OsmiumUI.text('markupcrashes26'));
                        button.type = 'button';
                        button.onclick = () => list(next);
                        pages.append(button);
                    }
                    choices.push(pages);
                }
                reveal(entries, ...choices);
                entries.scrollTop = 0;
            } catch {
                if (generation === version) reveal(entries, el('p', 'hint', OsmiumUI.text('references6')));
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
