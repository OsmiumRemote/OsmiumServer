import { uiLabel } from './language.js';
function boundary(container, offset, end) {
    const child = container.nodeType === Node.ELEMENT_NODE ? container.childNodes[offset - Number(end)] : null;
    const node = child || container;
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!element || element.closest('button,figcaption,.wiki-line-numbers')) return null;
    const block = element.closest('[data-wiki-range]');
    if (!block) return null;
    const [first, last] = block.dataset.wikiRange.split('-').map(Number);
    return end ? last : first;
}

export function selectedPassage(root, markdown) {
    const selection = window.getSelection();
    if (!root || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    const quote = selection.toString().trim();
    if (!quote) return null;
    let first = boundary(range.startContainer, range.startOffset, false);
    let last = boundary(range.endContainer, range.endOffset, true);
    if (!first || !last || last < first) return null;
    const lines = markdown.split('\n');
    while (last > first && !lines[last - 1]?.trim()) last--;
    const source = lines.slice(first - 1, last).join('\n');
    const index = source.indexOf(quote);
    if (index >= 0 && index === source.lastIndexOf(quote)) {
        first += source.slice(0, index).split('\n').length - 1;
        last = first + quote.split('\n').length - 1;
    }
    return { quote, first, last, range: range.cloneRange() };
}

export function lineLabel(first, last) {
    return first === last ? uiLabel('passage1', first) : uiLabel('passage2', first, last);
}

export function editorRange(source, original, location) {
    if (!location) return null;
    const [first, last] = location;
    const lines = original.split('\n');
    if (first < 2 || last < first || last > lines.length) return null;
    const block = lines.slice(first - 1, last).join('\n');
    if (!block) return null;
    let start;
    if (source === original) start = lines.slice(0, first - 1).join('\n').length + 1;
    else {
        const needle = '\n' + block + '\n';
        const buffer = source + '\n';
        const offset = buffer.indexOf(needle);
        if (offset === -1 || buffer.lastIndexOf(needle) !== offset) return null;
        start = offset + 1;
    }
    return [start, start + block.length];
}
