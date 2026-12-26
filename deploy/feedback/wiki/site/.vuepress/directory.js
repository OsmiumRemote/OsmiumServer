import { api } from './client-api.js';

const categories = [
    { id: 'guide', title: '使用指南', slugs: ['getting-started', 'feedback-logs'] },
    { id: 'community', title: '社区协作', slugs: ['community', 'contributing'] }
];

export function groupDocuments(items) {
    const remaining = new Map(items.map(item => [item.slug, item]));
    const groups = categories.map(({ id, title, slugs }) => {
        const pages = slugs.map(slug => remaining.get(slug)).filter(Boolean);
        for (const page of pages) remaining.delete(page.slug);
        return { id, title, pages };
    });
    if (remaining.size) groups.push({ id: 'more', title: '更多文档', pages: [...remaining.values()] });
    return groups.filter(group => group.pages.length);
}

export const docRoute = (slug, options) => ({ path: '/', query: { doc: slug, ...options } });
export const listDocuments = (search, page) => api('docs?q=' + encodeURIComponent(search) + '&page=' + page);
