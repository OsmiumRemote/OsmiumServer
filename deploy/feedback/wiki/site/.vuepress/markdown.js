import { uiLabel } from './language.js';
import MarkdownIt from 'markdown-it';
import createDOMPurify from 'dompurify';
import cjk from 'markdown-it-cjk-friendly';
import definitionLists from 'markdown-it-deflist';
import footnotes from 'markdown-it-footnote';
import insertions from 'markdown-it-ins';
import mark from 'markdown-it-mark';
import subscript from 'markdown-it-sub';
import superscript from 'markdown-it-sup';
import { defineComponent, h } from 'vue';
import WikiCode from './WikiCode.vue';

const parser = new MarkdownIt({ html: false, linkify: true, typographer: false, maxNesting: 32 })
    .use(cjk).use(definitionLists).use(footnotes).use(insertions).use(mark).use(subscript).use(superscript);
parser.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
const relative = /^(?:\.\/)?([a-z0-9]+(?:-[a-z0-9]+)*)\.md(?:#(.*))?$/u;
const generatedId = /^(?:section-[\p{L}\p{N}_-]{1,108}|fn(?:ref)?[0-9]+(?::[0-9]+)?)$/u;
const internalLink = /^\/docs\/\?doc=[a-z0-9-]{1,64}(?:#[\w%-]+)?$/;
const allowedClass = /^(?:footnotes?(?:-sep|-list|-item|-ref|-backref)?|md-(?:table|checked|unchecked|left|right|center|note|tip|important|warning|caution)|language-[a-z0-9_+#.-]{1,32})$/i;
const alerts = new Map([['NOTE', 'markdown1'], ['TIP', 'markdown2'], ['IMPORTANT', 'markdown3'], ['WARNING', 'markdown4'], ['CAUTION', 'markdown5']]);
const anchor = text => Array.from(text.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-')).slice(0, 96).join('');
const fragment = value => {
    if (!value) return '';
    try {
        const id = decodeURIComponent(value);
        if (/^fn(?:ref)?[0-9]+(?::[0-9]+)?$/.test(id)) return '#' + id;
        if (generatedId.test(id) || ['wiki-references','wiki-credits'].includes(id)) {
            return '#' + encodeURIComponent(id);
        }
        return '#section-' + encodeURIComponent(anchor(id));
    } catch {
        return '';
    }
};
const external = raw => {
    if (!/^https:\/\//i.test(raw) || /[\s\\\p{Cc}]/u.test(raw)) return '';
    try {
        const url = new URL(raw);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch {}
    return '';
};
const href = raw => {
    if (raw.startsWith('#')) return fragment(raw.slice(1));
    if (internalLink.test(raw)) return raw;
    const match = relative.exec(raw);
    if (match && match[1].length <= 64) return '/docs/?doc=' + match[1] + fragment(match[2]);
    return external(raw);
};
parser.validateLink = raw => Boolean(href(raw));
parser.core.ruler.after('inline', 'wiki-blocks', state => {
    const { tokens, Token } = state;
    for (let i = 0; i < tokens.length; i++) {
        const block = tokens[i];
        if (state.env.trackLines && block.map && (block.nesting === 1 || block.type === 'fence' || block.type === 'code_block')) {
            const first = block.map[0] + 2;
            const last = block.map[1] + 1;
            if (first <= last) block.attrSet('data-wiki-range', first + '-' + last);
        }
        if (block.type === 'td_open' || block.type === 'th_open') {
            const align = /^text-align:(left|center|right)$/.exec(block.attrGet('style') || '');
            if (align) block.attrs = [['class', 'md-' + align[1]]];
            continue;
        }
        if (block.type !== 'list_item_open' && block.type !== 'blockquote_open') continue;
        if (tokens[i + 1]?.type !== 'paragraph_open' || tokens[i + 2]?.type !== 'inline') continue;
        const inline = tokens[i + 2];
        const first = inline.children[0];
        if (first?.type !== 'text') continue;
        if (block.type === 'list_item_open') {
            const task = /^\[([ xX])\][ \t]+/.exec(inline.content);
            if (!task || !first.content.startsWith(task[0])) continue;
            block.attrSet('class', task[1] === ' ' ? 'md-unchecked' : 'md-checked');
            first.content = first.content.slice(task[0].length);
        } else {
            const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(first.content);
            if (!alert || !inline.content.startsWith(first.content)) continue;
            const type = alert[1].toUpperCase();
            block.attrSet('class', 'md-' + type.toLowerCase());
            first.content = uiLabel(alerts.get(type));
            inline.children.splice(0, 1, new Token('strong_open', 'strong', 1), first, new Token('strong_close', 'strong', -1));
            if (inline.children[3]?.type === 'softbreak') inline.children[3] = new Token('hardbreak', 'br', 0);
        }
    }
});
parser.renderer.rules.table_open = () => '<div class="md-table"><table>';
parser.renderer.rules.table_close = () => '</table></div>\n';
parser.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    token.attrSet('href', href(token.attrGet('href') || ''));
    token.attrSet('rel', 'noopener noreferrer nofollow');
    token.attrSet('referrerpolicy', 'no-referrer');
    return renderer.renderToken(tokens, index, options);
};
parser.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const url = external(token.attrGet('src') || '');
    if (!url) return parser.utils.escapeHtml(token.content);
    token.attrSet('src', url);
    token.attrSet('alt', token.content);
    token.attrSet('referrerpolicy', 'no-referrer');
    token.attrSet('loading', 'lazy');
    return renderer.renderToken(tokens, index, options);
};
parser.renderer.rules.heading_open = (tokens, index, options, env, renderer) => {
    const text = tokens[index + 1].children.map(child => child.content).join('');
    const base = 'section-' + (anchor(text) || 'heading');
    let id = base;
    let suffix = env.anchors.get(base) || 0;
    while (env.anchors.has(id)) id = base + '-' + ++suffix;
    env.anchors.set(base, suffix);
    env.anchors.set(id, 0);
    tokens[index].attrSet('id', id);
    return renderer.renderToken(tokens, index, options);
};

const purifier = typeof window === 'undefined' ? null : createDOMPurify(window);
purifier?.addHook('uponSanitizeAttribute', (node, data) => {
    const { attrName, attrValue } = data;
    if (attrName === 'class') data.keepAttr = allowedClass.test(attrValue);
    if (attrName === 'id') data.keepAttr = generatedId.test(attrValue);
    if (attrName === 'data-wiki-range') data.keepAttr = /^\d{1,5}-\d{1,5}$/.test(attrValue);
    if (attrName === 'href') data.keepAttr = node.nodeName === 'A' && href(attrValue) === attrValue && !!attrValue;
    if (attrName === 'src') data.keepAttr = node.nodeName === 'IMG' && !!external(attrValue);
});

function toNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.data;
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    if (node.localName === 'pre') {
        const language = /^language-([a-z0-9_+#.-]{1,32})$/i.exec(node.firstElementChild?.className || '');
        return h(WikiCode, {
            source: node.textContent, language: language?.[1] || '',
            'data-wiki-range': node.dataset.wikiRange || node.firstElementChild?.dataset.wikiRange
        });
    }
    const attrs = Object.fromEntries(Array.from(node.attributes, attr => [attr.name, attr.value]));
    if (node.localName === 'li' && (attrs.class === 'md-checked' || attrs.class === 'md-unchecked')) {
        attrs['data-check-state'] = uiLabel(attrs.class === 'md-checked' ? 'checked' : 'unchecked');
    }
    return h(node.localName, attrs, Array.from(node.childNodes, toNode));
}

function render(value, trackLines) {
    if (!purifier || !value) return '';
    if (new TextEncoder().encode(value).length > 32768) return uiLabel('markdown6');
    const fragment = purifier.sanitize(parser.render(value, { anchors: new Map(), trackLines }), {
        ALLOWED_TAGS: ['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','s','img',
            'div','table','thead','tbody','tr','th','td','pre','code','a','br','hr','section','dl','dt','dd','sup','sub','mark','ins'],
        ALLOWED_ATTR: ['href','src','alt','title','rel','referrerpolicy','loading','id','start','class','data-wiki-range'],
        ALLOW_ARIA_ATTR: false,
        ALLOW_DATA_ATTR: false,
        RETURN_DOM_FRAGMENT: true
    });
    return Array.from(fragment.childNodes, toNode);
}

export const WikiMarkdown = defineComponent({
    name: 'WikiMarkdown',
    props: { source: { type: String, required: true }, trackLines: Boolean },
    setup: props => () => h('article', { class: 'wiki-text' }, render(props.source, props.trackLines))
});
