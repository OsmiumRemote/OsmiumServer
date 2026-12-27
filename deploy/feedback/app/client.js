'use strict';

const message = document.getElementById('status');
const manual = document.getElementById('manual');
const parts = [];
let submitted = false;
let size = 0;

function failed(text) {
    submitted = true;
    parts.length = 0;
    message.textContent = text;
    document.getElementById('progress').hidden = true;
    manual.hidden = false;
}

const deadline = setTimeout(() => failed('请从客户端重新打开反馈，或使用Osmium Web登录。'), 30000);

function destination(target) {
    if (target === 'suggest') return '/suggest';
    return target === 'mine' || target === true ? '/mine' : '/new';
}

window.osmiumFeedbackManual = target => {
    if (submitted) return;
    submitted = true;
    clearTimeout(deadline);
    try { sessionStorage.setItem('feedbackReturn', destination(target)); } catch {}
    location.replace(manual.href);
};

window.osmiumFeedbackChunk = value => {
    if (submitted) return;
    if (typeof value !== 'string' || value.length > 262144) return failed('日志传输失败，请重试。');
    const raw = atob(value);
    size += raw.length;
    if (size > 10000000) return failed('所选日志合计超过10MB，请减少选择后重试。');
    const buffer = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buffer[i] = raw.charCodeAt(i);
    parts.push(buffer);
};

window.osmiumFeedbackLogin = async (credential, target) => {
    if (submitted || !/^fb_[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(credential)) return;
    submitted = true;
    clearTimeout(deadline);
    const next = destination(target);
    if (next === '/suggest' && size) return failed('功能建议不附带日志，请从客户端重新进入。');
    manual.onclick = () => {
        try { sessionStorage.setItem('feedbackReturn', next); } catch {}
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 110000);
    try {
        if (size) message.textContent = '正在上传选中的日志';
        const [ticket, secret] = credential.split('.');
        const raw = atob(secret.replace(/-/g, '+').replace(/_/g, '/') + '=');
        const key = await crypto.subtle.importKey('raw', Uint8Array.from(raw, ch => ch.charCodeAt(0)),
            'AES-GCM', false, ['encrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const content = await new Blob(parts).arrayBuffer();
        parts.length = 0;
        const sealed = new Uint8Array(await crypto.subtle.encrypt({
            name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(ticket), tagLength: 128
        }, key, content));
        const proof = btoa(String.fromCharCode(...iv, ...sealed.subarray(size)));
        const response = await fetch('/feedback/client-session', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            headers: {
                'Content-Type': 'application/octet-stream', 'X-Feedback-Request': '1',
                'X-Feedback-Ticket': ticket, 'X-Feedback-Proof': proof
            },
            signal: controller.signal, body: sealed.subarray(0, size)
        });
        if (response.status === 413) return failed('所选日志合计超过10MB，请减少选择后重试。');
        const result = await response.json();
        if (!response.ok || result.ok !== true) {
            if (result.error === 'suspended') return failed('该账户已被限制登录反馈社区。');
            throw new Error();
        }
        location.replace(next);
    } catch {
        failed(size ? '日志上传未完成，请关闭窗口重试。也可手动登录并直接填写反馈。' : '快捷登录未完成，请重试或手动登录。');
    } finally {
        clearTimeout(timeout);
    }
};
