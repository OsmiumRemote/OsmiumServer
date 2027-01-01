import { el } from './elements.js';
import { githubBody } from './tracking.js';
import { translator } from './translate.js';

function action(text,run,style='ghost') {
    const node = el('button',style,text);
    node.type='button';
    node.onclick=run;
    return node;
}

export function replyMarkdown(form,editor,selectReply,notice,send) {
    const input = form.elements.content;
    const preview = el('div','reply-preview');
    preview.hidden=true;
    const edit = action(OsmiumUI.text('selection1'),() => set(false));
    const view = action(OsmiumUI.text('app153'),() => set(true));
    const controls = el('div','md-switch',edit,view,el('small','',OsmiumUI.text('selection2')));
    editor.before(controls);
    editor.after(preview);
    function set(show) {
        edit.setAttribute('aria-pressed',String(!show));
        view.setAttribute('aria-pressed',String(show));
        editor.hidden=show;
        preview.hidden=!show;
        if (show) preview.replaceChildren(input.value.trim() ? githubBody(input.value,{}) : el('p','hint',OsmiumUI.text('selection3')));
        else preview.replaceChildren();
    }
    set(false);
    input.addEventListener('input',() => { if (!preview.hidden) set(false); });
    form.addEventListener('submit',() => set(false),true);
    return (value,reply) => {
        if (send.disabled) return notice(OsmiumUI.text('selection4'));
        const escaped = value.replace(/\r\n?/g,'\n').replace(/([\\\x60*_{}[\]()<>~|])/g,'\\$1');
        const quote = escaped.split('\n').map(line => '> ' + line).join('\n');
        const next = [input.value,quote].filter(Boolean).join('\n\n') + '\n\n';
        if (next.length>input.maxLength) return notice(OsmiumUI.text('selection5'));
        set(false);
        input.value = next;
        input.dispatchEvent(new Event('input',{bubbles:true}));
        selectReply(reply);
        input.setSelectionRange(next.length,next.length);
    };
}

export function bindSelection(scope,{ findReply, insertQuote, notice, picker }) {
    const popup=el('div','feedback-selection');
    popup.setAttribute('role','menu');
    popup.setAttribute('aria-label',OsmiumUI.text('selection6'));
    popup.hidden=true;
    document.body.append(popup);
    let selected;
    let finger=false;
    let timer;
    function current() {
        const selection=window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return null;
        const range=selection.getRangeAt(0);
        const target=range.commonAncestorContainer;
        const region=(target.nodeType===1 ? target : target.parentElement)?.closest('[data-readable]');
        if (!region || !scope.contains(region) || region.closest('[inert]')) return null;
        const text=selection.toString().trim();
        if (!text || text.length>65000) return null;
        const reply=region.dataset.readable==='reply' ? findReply(Number(region.dataset.entry),region.dataset.origin) : null;
        if (region.dataset.readable==='reply' && !reply) return null;
        return { region,text,reply,rect:range.getBoundingClientRect() };
    }
    function dismiss() {
        clearTimeout(timer);
        popup.hidden=true;
        selected=null;
    }
    function translate({region,text}) {
        const host=region.closest('.reply-content,.panel');
        if (!host) return;
        scope.querySelector('.fragment-translation')?.remove();
        const close=action(OsmiumUI.text('markupcrashes30'),() => box.remove());
        const buttons=el('div','line');
        const box=el('div','fragment-translation',el('div','heading',el('strong','',OsmiumUI.text('selection7')),close),el('blockquote','',text),buttons);
        const toggle=translator(buttons,box,[el('span','',text)],picker);
        buttons.hidden=true;
        region.after(box);
        toggle.onclick().then(() => { buttons.hidden=!toggle.disabled; });
        if (box.getBoundingClientRect().top>innerHeight-170) box.scrollIntoView({block:'center'});
    }
    const choices = [
        action(OsmiumUI.text('selection8'),() => use(translate)),
        action(OsmiumUI.text('selection9'),() => use(({text,reply}) => {
            if (insertQuote) insertQuote(text,reply);
            else notice(OsmiumUI.text('selection10'));
        })),
        action(OsmiumUI.text('selection11'),() => use(async ({text}) => {
            try { await navigator.clipboard.writeText(text); notice(OsmiumUI.text('selection12')); }
            catch { notice(OsmiumUI.text('selection13')); }
        }))
    ];
    function use(run) {
        const value=selected;
        dismiss();
        if (!value?.region.isConnected) return;
        window.getSelection()?.removeAllRanges();
        run(value);
    }
    for (const choice of choices) choice.setAttribute('role','menuitem');
    popup.append(...choices);
    popup.onpointerdown = event => event.preventDefault();
    function show(value,x,y,focus=false) {
        selected=value;
        popup.hidden=false;
        const left=x ?? value.rect.left;
        const top=y ?? value.rect.bottom+7;
        popup.style.left=Math.max(8,Math.min(left,innerWidth-popup.offsetWidth-8))+'px';
        popup.style.top=Math.max(8,Math.min(top,innerHeight-popup.offsetHeight-8))+'px';
        if (focus) choices[0].focus({preventScroll:true});
    }
    scope.addEventListener('contextmenu',event => {
        const value=current();
        if (!value || !value.region.contains(event.target)) return;
        event.preventDefault();
        clearTimeout(timer);
        show(value,event.clientX || undefined,event.clientY || undefined);
    });
    document.addEventListener('pointerdown',event => {
        if (popup.contains(event.target)) return;
        finger=event.pointerType==='touch' || event.pointerType==='pen';
        dismiss();
    },true);
    document.addEventListener('selectionchange',() => {
        if (!finger || popup.contains(document.activeElement)) return;
        clearTimeout(timer);
        timer=setTimeout(() => {
            const value=current();
            if (value && value.rect.bottom>0 && value.rect.top<innerHeight) show(value);
            else dismiss();
        },340);
    });
    window.addEventListener('resize',dismiss);
    window.addEventListener('scroll',dismiss,true);
    document.addEventListener('keydown',event => {
        if (event.key==='Escape') dismiss();
        if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')) {
            const value=current();
            if (value) {event.preventDefault();show(value,undefined,undefined,true);}
        } else if (!popup.hidden && ['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            const next=choices.indexOf(document.activeElement)+(event.key==='ArrowDown'?1:-1);
            choices[(next+choices.length)%choices.length].focus({preventScroll:true});
        }
    });
}
