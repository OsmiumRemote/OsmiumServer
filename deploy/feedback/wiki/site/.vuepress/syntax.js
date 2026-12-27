const pending = new Map();
let worker;
let sequence = 0;
let idle;

function dispose() {
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    for (const job of pending.values()) clearTimeout(job.timeout);
    pending.clear();
}

function finish(id) {
    const job = pending.get(id);
    if (!job) return;
    clearTimeout(job.timeout);
    pending.delete(id);
    if (!pending.size) idle = setTimeout(dispose, 30000);
    return job;
}

export function highlight(source, language, apply) {
    if (!language || !source || source.length > 32768 || pending.size >= 48 ||
        /^(?:text|txt|plain|plaintext|none)$/.test(language)) return;
    const id = ++sequence;
    try {
        clearTimeout(idle);
        if (!worker) {
            const active = new Worker(new URL('./syntax.worker.js', import.meta.url), { type: 'module' });
            active.onmessage = ({ data }) => finish(data.id)?.apply(data);
            active.onerror = () => { if (active === worker) dispose(); };
            worker = active;
        }
        pending.set(id, { apply, timeout: setTimeout(dispose, 12000) });
        worker.postMessage({ id, source, language });
        return () => finish(id);
    } catch {
        dispose();
    }
}
