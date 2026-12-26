import MarkdownIt from 'markdown-it';
import sanitize from 'dompurify';

const parser = new MarkdownIt({ html: false, linkify: false, typographer: false });
const relative = /^(?:\.\/)?([a-z0-9]+(?:-[a-z0-9]+)*)\.md(#[\p{L}\p{N}_-]+)?$/u;
const href = raw => {
    const match = relative.exec(raw);
    if (match) return '/docs/?doc=' + match[1] + (match[2] || '');
    if (/^#[\p{L}\p{N}_-]+$/u.test(raw)) return raw;
    try {
        const url = new URL(raw);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch {}
    return '';
};
parser.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    token.attrSet('href', href(token.attrGet('href') || ''));
    token.attrSet('rel', 'noopener noreferrer nofollow');
    return renderer.renderToken(tokens, index, options);
};
parser.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const url = href(token.attrGet('src') || '');
    if (!url.startsWith('https://')) return parser.utils.escapeHtml(token.content);
    token.attrSet('src', url);
    token.attrSet('alt', token.content);
    token.attrSet('referrerpolicy', 'no-referrer');
    token.attrSet('loading', 'lazy');
    return renderer.renderToken(tokens, index, options);
};
parser.renderer.rules.heading_open = (tokens, index, options, env, renderer) => {
    const id = tokens[index+1].content.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 96);
    if (id) tokens[index].attrSet('id', 'section-' + id);
    return renderer.renderToken(tokens, index, options);
};

export function render(value) {
    if (typeof window === 'undefined') return '';
    return sanitize.sanitize(parser.render(value), {
        ALLOWED_TAGS: ['p','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','s','img',
            'table','thead','tbody','tr','th','td','pre','code','a','br','hr'],
        ALLOWED_ATTR: ['href','src','alt','title','rel','referrerpolicy','loading','id','start'],
        ALLOW_DATA_ATTR: false
    });
}
