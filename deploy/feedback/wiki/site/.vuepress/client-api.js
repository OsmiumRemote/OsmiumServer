export const repository = 'https://github.com/OsmiumRemote/OsmiumDocs';

const messages = {
    login: '请先登录Osmium账户。', invalid: '请检查文档内容和修改说明。', csrf: '登录状态已变化，请刷新页面。',
    suspended: '此账户无法使用反馈社区。', slow: '请求过于频繁，请稍后再试。', denied: '没有操作权限。',
    secret: '文档可能包含凭据，请移除。', captcha: '人机验证未完成，请重试。',
    missing: '文档或修改申请不存在。', slug: '文档标识只能包含小写字母、数字和分隔用的单连字符，最长64位。',
    pending: '已有修改等待审核或同步，请先查看提交记录。',
    conflict: '文档版本已变化。你的内容仍保留在编辑框中，请先在新标签页核对最新版本。',
    document: '请用一级标题开头，移除特殊分隔符并检查文件大小。',
    unchanged: '内容未发生变化。', limit: '提交内容过长，请缩短后再试。',
    selection: '无法将这段文字与原文对应，请在同一段落内重新选择。',
    noteStale: '文档已更新或移除，请回到最新版本重新选择文字。',
    noteConflict: '意见已被处理或状态已变化，请刷新后查看。',
    sectionTitle: '请用文字或数字开头，分区名称最多24个字符。',
    sectionIcon: '请选择一个预设图标。',
    sectionRole: '暂时无法确认贡献者身份，请稍后重试。',
    sectionExists: '已存在同名分区，请使用已有分区或更换名称。',
    sectionPending: '已有同名分区正在审核，请等待审核结果。',
    sectionMissing: '分区不存在，请刷新目录后重新选择。',
    sectionConflict: '申请或文档已更新，请刷新后再操作。'
};

export async function api(path, body, csrf) {
    const headers = { Accept: 'application/json' };
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', 'X-Feedback-Request': '1', 'X-CSRF-Token': csrf });
    const request = body ? JSON.stringify(body) : undefined;
    if (request && new TextEncoder().encode(request).length > 49152) throw new Error(messages.limit);
    const response = await fetch('/feedback/' + path, {
        headers, method: body ? 'POST' : 'GET', body: request, credentials: 'same-origin',
        signal: AbortSignal.timeout(25000), redirect: 'error', cache: 'no-store'
    });
    const data = await response.json();
    if (path === 'logout' && response.status === 401 && data.error === 'login') return [];
    if (!response.ok) throw new Error(messages[data.error] || '服务暂时不可用，请稍后重试。');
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
        frame.title = '安全验证';
        frame.src = '/challenge#' + encodeURIComponent(captcha);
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
            else reject(new Error(messages.captcha));
        };
        window.addEventListener('message', receive);
        dialog.addEventListener('close', cancel);
        dialog.setAttribute('aria-busy', 'true');
        dialog.append(frame);
        dialog.showModal();
    });
}
