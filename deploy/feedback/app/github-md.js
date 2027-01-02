import MarkdownIt from './markdown-it-15.2.1.js';
import DOMPurify from './dompurify-3.5.2.js';
import { el } from './elements.js';
import { markedText } from './references.js';
import { showPicture } from './media.js';

const repository = 'https://github.com/OsmiumRemote/Osmium/';
const markdown = new MarkdownIt({ html:false,linkify:true,breaks:true,maxNesting:28 });
markdown.linkify.set({ fuzzyEmail:false,fuzzyLink:false });
const escape = markdown.utils.escapeHtml;
const allowed = ['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','s','a',
    'br','hr','pre','code','table','thead','tbody','tr','th','td','kbd','details','summary','del','sup','sub','div'];

function destination(raw) {
    if (!raw || raw.length>2048 || /[\u0000-\u0020\\]|%(?:00|0a|0d)/i.test(raw) || raw.startsWith('//')) return '';
    try {
        const item = new URL(raw,repository);
        if (item.protocol!=='https:' || item.username || item.password || item.port) return '';
        if (!/^https:\/\//i.test(raw) && item.origin!=='https://github.com') return '';
        return item.href;
    } catch { return ''; }
}

function isUpload(url) {
    return (url.hostname==='github.com' && /^\/(?:user-attachments\/(?:assets|files)|[^/]+\/[^/]+\/(?:files|assets|releases\/download))\//i.test(url.pathname)) ||
        ['user-images.githubusercontent.com','private-user-images.githubusercontent.com','github-production-user-asset-6210df.s3.amazonaws.com'].includes(url.hostname);
}

function asset(source,label = '',image = true) {
    const href = destination(source);
    if (!href) return escape(label);
    const url = new URL(href);
    const name = url.pathname.split('/').pop();
    let file = label || (!/^[a-f0-9-]{30,}$/i.test(name) ? name : '');
    try { file=decodeURIComponent(file); } catch {}
    const title = (isUpload(url) ? OsmiumUI.text('githubMd1') : url.hostname) + (file ? ' - ' + file.slice(0,130) : '');
    return '<a class="' + (image ? 'github-image-link' : 'sync-attachment') + '" href="' + escape(href) + '">' + escape(title) + '</a>';
}

markdown.validateLink = raw => Boolean(destination(raw));
markdown.renderer.rules.image = (tokens,index) => asset(tokens[index].attrGet('src'),tokens[index].content);
markdown.renderer.rules.table_open = () => '<div class="md-table"><table>';
markdown.renderer.rules.table_close = () => '</table></div>';
markdown.inline.ruler.before('html_inline','github-media',(state,silent) => {
    if (state.src[state.pos]!=='<') return false;
    const text = state.src.slice(state.pos,state.pos+2800);
    const media = /^<(?:img|video|source)\b([^<>]{1,2750})>/i.exec(text);
    const allowedTag = /^<(\/?)(br|kbd|details|summary|sup|sub|del|video)\s*\/?>/i.exec(text);
    if (!media && !allowedTag) return false;
    const src = media && /\bsrc\s*=\s*["'](https:\/\/[^\s"'<>]+)["']/i.exec(media[1]);
    if (media && !src) return false;
    if (!silent) {
        const node = state.push('github_markup','',0);
        if (media) {
            const title = /\balt\s*=\s*["']([^"'<>]{0,180})["']/i.exec(media[1]);
            node.content = asset(markdown.utils.unescapeAll(src[1]),title?.[1] || '',/^<img\b/i.test(media[0]));
        } else {
            const name = allowedTag[2].toLowerCase();
            node.content = name==='video' ? '' : '<'+allowedTag[1]+name+'>';
        }
    }
    state.pos += (media || allowedTag)[0].length;
    return true;
});
markdown.renderer.rules.github_markup = (tokens,index) => tokens[index].content;
markdown.core.ruler.after('inline','github-tasks',state => {
    for (let i=0;i<state.tokens.length-2;i++) {
        const token = state.tokens[i];
        if (token.type!=='list_item_open' || state.tokens[i+1].type!=='paragraph_open') continue;
        const text = state.tokens[i+2].children?.[0];
        if (text?.type!=='text') continue;
        const task = /^\[([xX ])\]\s+/.exec(text.content);
        if (!task) continue;
        token.attrSet('class',task[1]===' ' ? 'task-empty' : 'task-done');
        text.content = text.content.slice(task[0].length);
    }
});

function codeTools(pre) {
    const name = /^language-([a-z0-9#+._-]{1,28})$/i.exec(pre.firstElementChild?.className || '');
    const control = el('button','md-copy',OsmiumUI.text('githubMd2'));
    control.type = 'button';
    control.onclick = async () => {
        try {
            await navigator.clipboard.writeText(pre.textContent);
            control.textContent = OsmiumUI.text('githubMd3');
        } catch {
            control.textContent = OsmiumUI.text('githubMd4');
        }
        setTimeout(() => { control.textContent=OsmiumUI.text('githubMd2'); },1800);
    };
    pre.before(el('div','md-code-tools',el('span','',name?.[1] || OsmiumUI.text('githubMd5')),control));
}

function previewUpload(link,url) {
    if (!isUpload(url) || url.search || url.hash) return;
    if (url.hostname==='github.com' && !/^\/(?:user-attachments\/(?:assets|files)|OsmiumRemote\/Osmium\/(?:assets|files))\//i.test(url.pathname)) return;
    const likelyImage=/\.(?:gif|png|jpe?g|webp|avif|bmp)$/i.test(url.pathname);
    if (!likelyImage && !link.classList.contains('github-image-link') && !/^\/user-attachments\/assets\/[0-9a-f-]{36}$/i.test(url.pathname)) return;
    const image=el('img');
    const prefix=OsmiumUI.text('githubMd1') + ' - ';
    const label=(link.textContent.startsWith(prefix) ? link.textContent.slice(prefix.length) : link.textContent) || OsmiumUI.text('githubMd6');
    const open=el('button','markdown-picture skeleton',image);
    open.type='button';
    open.setAttribute('aria-label',OsmiumUI.text('githubMd7', label));
    open.setAttribute('aria-busy','true');
    const box=el('span','markdown-upload',open);
    link.replaceWith(box);
    link.className='markdown-original';
    link.textContent=OsmiumUI.text('githubMd8');
    box.append(link);
    image.alt=label;
    image.referrerPolicy='no-referrer';
    image.decoding='async';
    image.loading='lazy';
    image.onload=() => {
        open.classList.remove('skeleton');
        open.removeAttribute('aria-busy');
        open.onclick=() => showPicture(url.href,label);
    };
    image.onerror=() => {
        open.remove();
        link.className='sync-attachment';
        link.textContent=OsmiumUI.text('githubMd9', label);
    };
    image.src=url.href;
}

export function renderGithub(text,documents) {
    if (!DOMPurify.isSupported || text.length>300000) return document.createTextNode(text);
    const fragment = DOMPurify.sanitize(markdown.render(text),{
        ALLOWED_TAGS:allowed,ALLOWED_ATTR:['href','class','title','start'],ALLOW_ARIA_ATTR:false,ALLOW_DATA_ATTR:false,
        RETURN_DOM_FRAGMENT:true,SANITIZE_NAMED_PROPS:true
    });
    for (const node of fragment.querySelectorAll('[class]')) {
        if (!/^(?:task-done|task-empty|sync-attachment|github-image-link|md-table|language-[a-z0-9#+._-]{1,28})$/i.test(node.className)) node.removeAttribute('class');
    }
    for (const link of fragment.querySelectorAll('a')) {
        const href = destination(link.getAttribute('href'));
        if (!href) {
            link.replaceWith(...link.childNodes);
            continue;
        }
        const url = new URL(href);
        if (isUpload(url)) {
            link.classList.add('sync-attachment');
            if (link.textContent.trim()===href) link.textContent = OsmiumUI.text('githubMd10');
        }
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';
        link.referrerPolicy = 'no-referrer';
        link.title = url.hostname+url.pathname;
        if (documents===null && !link.parentElement?.closest('a,pre,code')) previewUpload(link,url);
    }
    for (const pre of fragment.querySelectorAll('pre')) codeTools(pre);
    for (const cell of fragment.querySelectorAll('td')) {
        if (/^\d+(?:[.,]\d+)?\s*[kmgtp]?i?b$/i.test(cell.textContent.trim())) cell.classList.add('md-size');
    }
    if (documents) {
        const walker = document.createTreeWalker(fragment,NodeFilter.SHOW_TEXT);
        const references = [];
        for (let node=walker.nextNode();node;node=walker.nextNode()) {
            if (node.data.includes('[[') && !node.parentElement?.closest('a,code,pre,button')) references.push(node);
        }
        for (const node of references) node.replaceWith(markedText(node.data,documents));
    }
    return fragment;
}
