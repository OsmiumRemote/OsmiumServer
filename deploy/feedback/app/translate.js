import { el } from './elements.js';

await OsmiumUI.ready;

const services = { google:OsmiumUI.text('translate1'),memory:'MyMemory' };
const languages = {
    'zh-CN':OsmiumUI.text('translate2'),'zh-TW':OsmiumUI.text('translate3'),en:OsmiumUI.text('translate4'),ja:OsmiumUI.text('translate5'),ko:OsmiumUI.text('translate6'),ru:OsmiumUI.text('translate7'),fr:OsmiumUI.text('translate8'),de:OsmiumUI.text('translate9'),
    es:OsmiumUI.text('translate10'),pt:OsmiumUI.text('translate11'),it:OsmiumUI.text('translate12'),tr:OsmiumUI.text('translate13'),vi:OsmiumUI.text('translate14'),th:OsmiumUI.text('translate15'),id:OsmiumUI.text('translate16'),ar:OsmiumUI.text('translate17')
};
const stored = (key,list,defaultValue) => {
    try {
        const saved = localStorage.getItem('feedback-translate-'+key);
        if (Object.hasOwn(list,saved)) return saved;
    } catch {}
    return defaultValue;
};
function save(key,value) {
    try { localStorage.setItem('feedback-translate-'+key,value); } catch {}
}

function publicText(nodes) {
    const copy = el('div','',...nodes.filter(Boolean).map(node => node.cloneNode(true)));
    copy.querySelectorAll('button,pre,code,kbd,script,style,input,img,video,svg,form,.md-code-tools,.sync-attachment,.mentioned,.photos').forEach(node => node.remove());
    for (const a of copy.querySelectorAll('a')) {
        if (a.textContent.trim()===a.getAttribute('href')) a.remove();
    }
    for (const block of copy.querySelectorAll('p,li,blockquote,h1,h2,h3,h4,h5,h6,tr,section,div,br,td,th')) {
        block.after(block.matches('td,th') ? ' ' : '\n');
    }
    return copy.textContent.replace(/^\s*(?:\x60{3,}|~{3,})[\s\S]*?^\s*(?:\x60{3,}|~{3,})\s*$/gm,'')
        .replace(/(?:https?:\/\/|www\.)[^\s<>]+/gi,'').replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'')
        .replace(/\b(?:github_pat_|gh[pousr]_|w?[ls]t_|fb_|sk-)[\w-]{10,}/gi,'')
        .replace(/^[ \t]*(?:authorization|cookie|password|secret|token|密码|验证码|设备码)\s*[:=：].*$/gim,'')
        .replace(/\n{3,}/g,'\n\n').trim();
}

function guess(text) {
    if (/[\u3040-\u30ff]/u.test(text)) return 'ja';
    if (/\p{Script=Hangul}/u.test(text)) return 'ko';
    if (/\p{Script=Han}/u.test(text)) return 'zh-CN';
    if (/\p{Script=Cyrillic}/u.test(text)) return 'ru';
    if (/\p{Script=Arabic}/u.test(text)) return 'ar';
    if (/\p{Script=Thai}/u.test(text)) return 'th';
    return 'en';
}

function chunks(text,limit) {
    const result = [];
    const encoder = new TextEncoder();
    let buffer = '', size = 0;
    for (const part of text.split(/(?<=[。！？.!?;\n])/u)) {
        const bytes = encoder.encode(part).length;
        if (size && size+bytes>limit) {
            result.push(buffer);
            buffer = '';
            size = 0;
        }
        if (bytes<=limit) {
            buffer+=part;
            size+=bytes;
            continue;
        }
        for (const symbol of part) {
            const length = encoder.encode(symbol).length;
            if (size+length>limit) {
                result.push(buffer);
                size=0;
                buffer='';
            }
            buffer+=symbol;
            size+=length;
        }
    }
    if (buffer) result.push(buffer);
    return result.filter(item => item.trim());
}

async function translatePart(provider,text,from,to,signal) {
    const google = provider==='google';
    const address = new URL(google ? 'https://translate.googleapis.com/translate_a/single' : 'https://api.mymemory.translated.net/get');
    address.search = new URLSearchParams(google ? {client:'gtx',dt:'t',sl:from,tl:to,q:text} :
        {q:text,langpair:from+'|'+to}).toString();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort',cancel,{once:true});
    const timeout = setTimeout(cancel,14000);
    try {
        if (signal.aborted) throw new Error('cancelled');
        const res = await fetch(address,{method:'GET',mode:'cors',credentials:'omit',redirect:'error',
            cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal});
        if (res.status===429) throw new Error('quota');
        if (!res.ok) throw new Error('network');
        const data = await res.json();
        if (data?.quotaFinished || Number(data?.responseStatus)===429) throw new Error('quota');
        if (!google && Number(data?.responseStatus)!==200) throw new Error('language');
        const output = google ? data?.[0]?.map(row => typeof row?.[0]==='string' ? row[0] : '').join('') : data?.responseData?.translatedText;
        if (typeof output!=='string' || !output.trim() || output.length>12000) throw new Error('network');
        return output.replace(/[\u202a-\u202e\u2066-\u2069]/g,'');
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort',cancel);
    }
}

export function translator(actions, host, sources, picker) {
    const toggle = el('button','ghost translate-toggle',OsmiumUI.text('translate18'));
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded','false');
    let panel;
    let running;
    let visible = true;
    actions.append(toggle);
    toggle.onclick = async () => {
        if (panel) {
            panel.hidden = !panel.hidden;
            if (panel.hidden) running?.abort();
            toggle.textContent = panel.hidden ? OsmiumUI.text('translate18') : OsmiumUI.text('translate19');
            toggle.setAttribute('aria-expanded',String(!panel.hidden));
            return;
        }
        toggle.disabled = true;
        try { await Promise.all(sources.map(node => node?.ready)); } finally { toggle.disabled = false; }
        if (!toggle.isConnected) return;
        const text = publicText(sources);
        if (!text) {
            toggle.textContent=OsmiumUI.text('translate20');
            toggle.disabled=true;
            return;
        }
        const guessed = guess(text);
        const provider = picker('translator',services,stored('provider',services,'google'),null,OsmiumUI.text('translate21'));
        const source = picker('from',{auto:OsmiumUI.text('translate22'),...languages},'auto',null,OsmiumUI.text('translate23'));
        const preferred = OsmiumUI.locale === 'zh-HK' ? 'zh-TW' : OsmiumUI.locale;
        const wanted = Object.hasOwn(languages, preferred) ? preferred : preferred.split('-')[0];
        const fallback = guessed.startsWith('zh') ? 'en' : 'zh-CN';
        const target = picker('to',languages,stored('target',languages,wanted !== guessed && Object.hasOwn(languages, wanted) ? wanted : fallback),null,OsmiumUI.text('translate24'));
        const output = el('div','translate-output');
        output.dir = 'auto';
        output.hidden = true;
        const note = el('p','translate-note');
        const status = el('span','translate-state');
        status.setAttribute('role','status');
        const start = el('button','primary',OsmiumUI.text('translate25'));
        const switchView = el('button','ghost',OsmiumUI.text('translate26'));
        start.type=switchView.type='button';
        switchView.hidden=true;
        let parts = [];
        let cursor = 0;
        function reset() {
            running?.abort();
            running=null;
            parts=[];
            cursor=0;
            output.hidden=switchView.hidden=true;
            output.replaceChildren();
            status.textContent='';
            start.hidden=false;
            start.textContent=OsmiumUI.text('translate25');
            note.textContent=OsmiumUI.text('translate27', services[provider.field.value]);
            if (provider.field.value==='memory' && source.field.value==='auto') note.textContent+=' ' + OsmiumUI.text('translate28', languages[guessed]);
        }
        provider.field.onchange=() => { save('provider',provider.field.value);reset(); };
        target.field.onchange=() => { save('target',target.field.value);reset(); };
        source.field.onchange=reset;
        switchView.onclick = () => {
            visible = !visible;
            output.hidden = !visible;
            switchView.textContent = visible ? OsmiumUI.text('translate26') : OsmiumUI.text('translate29');
        };
        start.onclick = async () => {
            if (running) { running.abort();return; }
            const engine = provider.field.value;
            const from = source.field.value==='auto' && engine==='memory' ? guessed : source.field.value;
            const to = target.field.value;
            if (from===to) {
                status.textContent=OsmiumUI.text('translate30');
                return;
            }
            const task = new AbortController();
            running=task;
            start.textContent=OsmiumUI.text('app186');
            if (!parts.length) parts=chunks(text,engine==='memory' ? 490 : 1200);
            visible=true;
            switchView.textContent=OsmiumUI.text('translate26');
            output.lang=to;
            try {
                for (;cursor<parts.length;cursor++) {
                    if (!panel.isConnected || task.signal.aborted) throw new Error('cancelled');
                    status.textContent=OsmiumUI.text('translate31') + ' '+(cursor+1)+' / '+parts.length;
                    const result = await translatePart(engine,parts[cursor],from,to,task.signal);
                    if (running!==task || task.signal.aborted) throw new Error('cancelled');
                    output.append(el('p','',result));
                    output.hidden=!visible;
                    switchView.hidden=false;
                }
                status.textContent=OsmiumUI.text('translate32');
                start.hidden=true;
            } catch (error) {
                if (running!==task) return;
                status.textContent=task.signal.aborted ? OsmiumUI.text('translate33') : error.message==='quota' ? OsmiumUI.text('translate34') :
                    error.message==='language' ? OsmiumUI.text('translate35') : OsmiumUI.text('translate36');
            } finally {
                if (running===task) {
                    running=null;
                    start.textContent=cursor ? OsmiumUI.text('translate37') : OsmiumUI.text('app141');
                }
            }
        };
        const field = (title,choice) => el('div','translate-field',el('span','',title),choice.root);
        panel=el('section','translate-panel',
            el('div','translate-options',field(OsmiumUI.text('translate21'),provider),field(OsmiumUI.text('tracking2'),source),field(OsmiumUI.text('translate38'),target)),note,
            el('div','line',start,switchView,status),output);
        panel.setAttribute('aria-label',OsmiumUI.text('translate39'));
        host.append(panel);
        toggle.textContent=OsmiumUI.text('translate19');
        toggle.setAttribute('aria-expanded','true');
        reset();
    };
    return toggle;
}
