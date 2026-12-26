'use strict';
const parentOrigin = 'https://feedback.osmium.org.cn';
const note = document.getElementById('note');
const captchaId = location.hash.slice(1);
function ready() {
    window.parent.postMessage({ type: 'feedback-captcha-ready' }, parentOrigin);
}
function failed() {
    note.textContent = '安全验证暂时无法加载，请关闭后重试。';
    ready();
}
if (window.parent !== window && /^[a-zA-Z0-9_-]{16,80}$/.test(captchaId)) {
    const loader = document.createElement('script');
    loader.src = 'https://static.geetest.com/v4/gt4.js';
    loader.onerror = failed;
    const timer = setTimeout(failed, 18000);
    loader.onload = () => {
        window.initGeetest4({ captchaId, product: 'float', language: 'zho' }, captcha => {
            captcha.appendTo('#mount');
            captcha.onReady(() => {
                clearTimeout(timer);
                note.textContent = '';
                ready();
            });
            captcha.onError(failed);
            captcha.onSuccess(() => {
                const result = captcha.getValidate();
                if (!result) return failed();
                const { lot_number, captcha_output, pass_token, gen_time } = result;
                window.parent.postMessage({
                    type: 'feedback-captcha',
                    validation: { lot_number, captcha_output, pass_token, gen_time: String(gen_time) }
                }, parentOrigin);
            });
        });
    };
    document.head.append(loader);
} else failed();
