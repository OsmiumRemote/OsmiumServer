import { el } from './elements.js';

const storageKey = kind => 'osmium-feedback-page-size-' + kind;

export function sizeOf(kind) {
    let value = new URL(location.href).searchParams.get('pageSize');
    if (!value) {
        try { value = localStorage.getItem(storageKey(kind)); } catch {}
    }
    const max = kind === 'thread' ? 50 : 100;
    return /^[1-9]\d{0,2}$/.test(value || '') && Number(value)<=max ? Number(value) : kind==='thread' ? 25 : 20;
}

export function pageAddress(current, size) {
    const url = new URL(location.href);
    url.hash = '';
    url.searchParams.delete('post');
    url.searchParams.delete('github');
    if (current===1) url.searchParams.delete('page');
    else url.searchParams.set('page',String(current));
    url.searchParams.set('pageSize',String(size));
    return url.pathname + url.search;
}

export function rememberList(current,size) {
    const path = pageAddress(current,size);
    try { sessionStorage.setItem('feedback-list-path',path); } catch {}
    if (new URL(location.href).searchParams.has('page')) history.replaceState(null,'',path);
}

export function returnToList() {
    let url;
    try { url = new URL(sessionStorage.getItem('feedback-list-path') || '/',location.origin); } catch { return '/'; }
    if (url.origin!==location.origin || !/^\/(?:featured|mine|following|mentions)?$/.test(url.pathname)) return '/';
    return url.pathname + url.search;
}

function button(text,title,active,click) {
    const node = el('button','page-step',text);
    node.type = 'button';
    node.title = title;
    node.setAttribute('aria-label',title);
    if (active) node.setAttribute('aria-current','page');
    node.disabled = active || !click;
    node.onclick = click || null;
    return node;
}

export function pager(view, picker, kind, change) {
    const { page, pageSize:size, totalPages:pages, total } = view;
    const root = el('div','community-pager');
    root.setAttribute('role','navigation');
    root.setAttribute('aria-label',kind==='thread' ? OsmiumUI.text('pagination1') : OsmiumUI.text('pagination2'));
    const summary = el('div','page-summary',el('span','',OsmiumUI.text('pagination3', total)),
        el('span','page-current',OsmiumUI.text('pagination4', page, pages)));
    const max = kind==='thread' ? 50 : 100;
    const options = Object.fromEntries([...new Set([5,10,15,20,25,30,50,100,size])].filter(n => n<=max).map(n => [n,OsmiumUI.text('pagination5', n)]));
    const count = picker('pageSize',options,String(size),null,OsmiumUI.text('pagination6'));
    const navigate = async (target,nextSize = size) => {
        if (root.hasAttribute('aria-busy') || (target===page && nextSize===size)) return;
        root.setAttribute('aria-busy','true');
        try { await change(target,nextSize); }
        finally { root.removeAttribute('aria-busy'); }
    };
    count.field.onchange = () => {
        const value = Number(count.field.value);
        try { localStorage.setItem(storageKey(kind),String(value)); } catch {}
        navigate(1,value);
    };
    summary.append(count.root);
    const controls = el('div','page-numbers');
    controls.append(button('‹',OsmiumUI.text('markupcrashes25'),false,page>1 && (() => navigate(page-1))));
    const start = Math.max(1,Math.min(page-1,pages-2));
    const numbers = [...new Set([1,start,start+1,start+2,pages])].filter(n => n<=pages).sort((a,b) => a-b);
    let last = 0;
    for (const n of numbers) {
        if (n>last+1) {
            const skip = el('span','page-skip','…');
            skip.setAttribute('aria-hidden','true');
            controls.append(skip);
        }
        controls.append(button(String(n),OsmiumUI.text('pagination7', n),n===page,() => navigate(n)));
        last=n;
    }
    controls.append(button('›',OsmiumUI.text('markupcrashes26'),false,page<pages && (() => navigate(page+1))));
    const input = el('input','page-position');
    Object.assign(input,{ type:'text', inputMode:'numeric', enterKeyHint:'go', autocomplete:'off',
        maxLength:Math.max(3,String(pages).length),value:String(page),disabled:pages<=1 });
    input.setAttribute('aria-label',OsmiumUI.text('pagination8', pages));
    input.onfocus = () => input.select();
    input.oninput = () => { input.value = input.value.replace(/[^\d]/g,''); };
    const go = el('button','page-submit',OsmiumUI.text('pagination9'));
    go.type = 'submit';
    go.disabled = pages<=1;
    const jump = el('form','page-jump',input,go);
    jump.onsubmit = event => {
        event.preventDefault();
        const n = Math.min(pages,Math.max(1,parseInt(input.value,10) || 1));
        input.value = String(n);
        navigate(n);
    };
    root.append(summary,controls,jump);
    return root;
}
