import { uiLabel } from './language.js';
export const repository = 'https://github.com/OsmiumRemote/OsmiumDocs';

const messages = {
    login: 'clientApi1', invalid: 'clientApi2', csrf: 'clientApi3',
    suspended: 'clientApi4', slow: 'clientApi5', denied: 'clientApi6',
    secret: 'clientApi7', captcha: 'clientApi8',
    missing: 'clientApi9', slug: 'clientApi10',
    pending: 'clientApi11',
    conflict: 'clientApi12',
    document: 'clientApi13',
    unchanged: 'clientApi14', limit: 'clientApi15',
    selection: 'clientApi16',
    noteStale: 'clientApi17',
    noteConflict: 'clientApi18',
    sectionTitle: 'clientApi19',
    sectionIcon: 'clientApi20',
    sectionRole: 'clientApi21',
    sectionExists: 'clientApi22',
    sectionPending: 'clientApi23',
    sectionMissing: 'clientApi24',
    sectionConflict: 'clientApi25'
};

export async function api(path, body, csrf) {
    const headers = { Accept: 'application/json' };
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', 'X-Feedback-Request': '1', 'X-CSRF-Token': csrf });
    const request = body ? JSON.stringify(body) : undefined;
    if (request && new TextEncoder().encode(request).length > 49152) throw new Error(uiLabel(messages.limit));
    const response = await OsmiumUI.request('/feedback/' + path, {
        headers, method: body ? 'POST' : 'GET', body: request, credentials: 'same-origin',
        signal: AbortSignal.timeout(25000), redirect: 'error', cache: 'no-store'
    });
    const data = await response.json();
    if (path === 'logout' && response.status === 401 && data.error === 'login') return [];
    if (!response.ok) throw new Error(uiLabel(messages[data.error] || 'clientApi26'));
    return data;
}

export function login() {
    try { sessionStorage.setItem('feedbackReturn', location.pathname + location.search); } catch {}
    location.href = 'https://web.osmium.org.cn/?feedback=login';
}

export function verify(dialog, captcha) {
    return new Promise((resolve, reject) => {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts allow-forms');
        frame.title = uiLabel('WikiEditor33');
        frame.src = '/challenge?lang=' + OsmiumUI.locale + '#' + encodeURIComponent(captcha);
        const timer = setTimeout(() => finish(), 120000);
        const receive = event => {
            if (event.source !== frame.contentWindow || event.origin !== 'null') return;
            if (event.data?.type === 'feedback-captcha-ready') dialog.removeAttribute('aria-busy');
            if (event.data?.type === 'feedback-captcha') finish(event.data.validation);
        };
        const cancel = () => finish();
        const finish = result => {
            clearTimeout(timer);
            window.removeEventListener('message', receive);
            dialog.removeEventListener('close', cancel);
            dialog.removeAttribute('aria-busy');
            frame.remove();
            if (dialog.open) dialog.close();
            if (result) resolve(result);
            else reject(new Error(uiLabel(messages.captcha)));
        };
        window.addEventListener('message', receive);
        dialog.addEventListener('close', cancel);
        dialog.setAttribute('aria-busy', 'true');
        dialog.append(frame);
        dialog.showModal();
    });
}
