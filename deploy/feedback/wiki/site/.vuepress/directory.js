import { api } from './client-api.js';

export function groupDocuments(items, sections, includeEmpty = false, search = '') {
    const groups = new Map(sections.map(section => [section.id, { ...section, pages: [] }]));
    for (const item of items) {
        const group = groups.get(item.section) || groups.get('more');
        group?.pages.push(item);
    }
    return [...groups.values()].filter(group => {
        if (group.pages.length) return true;
        if (group.id === 'more' && !group.total) return false;
        return includeEmpty || (!group.total && search && group.title.toLowerCase().includes(search.toLowerCase()));
    });
}

export const newDocumentRoute = section => ({ path: '/', query: { view: 'create', section } });
export const docRoute = (slug, options) => ({ path: '/', query: { doc: slug, ...options } });
export const listDocuments = (search, page) => api('docs?q=' + encodeURIComponent(search) + '&page=' + page);
