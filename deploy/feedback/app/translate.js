import { el } from './elements.js';

const services = { google:'Google翻译',memory:'MyMemory' };
const languages = {
    'zh-CN':'简体中文','zh-TW':'繁体中文',en:'英语',ja:'日语',ko:'韩语',ru:'俄语',fr:'法语',de:'德语',
    es:'西班牙语',pt:'葡萄牙语',it:'意大利语',tr:'土耳其语',vi:'越南语',th:'泰语',id:'印度尼西亚语',ar:'阿拉伯语'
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
    const toggle = el('button','ghost translate-toggle','翻译');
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
            toggle.textContent = panel.hidden ? '翻译' : '收起翻译';
            toggle.setAttribute('aria-expanded',String(!panel.hidden));
            return;
        }
        toggle.disabled = true;
        try { await Promise.all(sources.map(node => node?.ready)); } finally { toggle.disabled = false; }
        if (!toggle.isConnected) return;
        const text = publicText(sources);
        if (!text) {
            toggle.textContent='没有可翻译的正文';
            toggle.disabled=true;
            return;
        }
        const guessed = guess(text);
        const provider = picker('translator',services,stored('provider',services,'google'),null,'翻译服务');
        const source = picker('from',{auto:'自动识别',...languages},'auto',null,'原文语言');
        const target = picker('to',languages,stored('target',languages,guessed.startsWith('zh') ? 'en' : 'zh-CN'),null,'目标语言');
        const output = el('div','translate-output');
        output.dir = 'auto';
        output.hidden = true;
        const note = el('p','translate-note');
        const status = el('span','translate-state');
        status.setAttribute('role','status');
        const start = el('button','primary','开始翻译');
        const switchView = el('button','ghost','查看原文');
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
            start.textContent='开始翻译';
            note.textContent='点击后，本机仅将待翻译的文字发送至'+services[provider.field.value]+'。';
            if (provider.field.value==='memory' && source.field.value==='auto') note.textContent+=' 识别为'+languages[guessed]+'，可手动纠正。';
        }
        provider.field.onchange=() => { save('provider',provider.field.value);reset(); };
        target.field.onchange=() => { save('target',target.field.value);reset(); };
        source.field.onchange=reset;
        switchView.onclick = () => {
            visible = !visible;
            output.hidden = !visible;
            switchView.textContent = visible ? '查看原文' : '显示译文';
        };
        start.onclick = async () => {
            if (running) { running.abort();return; }
            const engine = provider.field.value;
            const from = source.field.value==='auto' && engine==='memory' ? guessed : source.field.value;
            const to = target.field.value;
            if (from===to) {
                status.textContent='原文和目标语言相同，请更换语言。';
                return;
            }
            const task = new AbortController();
            running=task;
            start.textContent='取消';
            if (!parts.length) parts=chunks(text,engine==='memory' ? 490 : 1200);
            visible=true;
            switchView.textContent='查看原文';
            output.lang=to;
            try {
                for (;cursor<parts.length;cursor++) {
                    if (!panel.isConnected || task.signal.aborted) throw new Error('cancelled');
                    status.textContent='正在翻译 '+(cursor+1)+' / '+parts.length;
                    const result = await translatePart(engine,parts[cursor],from,to,task.signal);
                    if (running!==task || task.signal.aborted) throw new Error('cancelled');
                    output.append(el('p','',result));
                    output.hidden=!visible;
                    switchView.hidden=false;
                }
                status.textContent='翻译完成';
                start.hidden=true;
            } catch (error) {
                if (running!==task) return;
                status.textContent=task.signal.aborted ? '已取消' : error.message==='quota' ? '服务限流，可稍后重试或切换服务。' :
                    error.message==='language' ? '暂不支持该语言组合，请调整语言或切换服务。' : '服务暂时不可用，请重试或切换服务。';
            } finally {
                if (running===task) {
                    running=null;
                    start.textContent=cursor ? '继续翻译' : '重试';
                }
            }
        };
        const field = (title,choice) => el('div','translate-field',el('span','',title),choice.root);
        panel=el('section','translate-panel',
            el('div','translate-options',field('翻译服务',provider),field('原文',source),field('译为',target)),note,
            el('div','line',start,switchView,status),output);
        panel.setAttribute('aria-label','文本翻译');
        host.append(panel);
        toggle.textContent='收起翻译';
        toggle.setAttribute('aria-expanded','true');
        reset();
    };
    return toggle;
}
