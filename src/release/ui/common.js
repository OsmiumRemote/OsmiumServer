export const byId = id => document.getElementById(id);

export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "className" || key === "value" || key === "checked" || key === "disabled" || key === "hidden") node[key] = value;
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter(item => item !== null && item !== undefined));
  return node;
}

export function button(label, run, options = {}) {
  const item = element("button", { type: "button", ...options }, label);
  if (run) item.onclick = run;
  return item;
}

export function label(text, control) {
  return element("label", {}, text, control);
}

export function field(text, name, options = {}) {
  return label(text, element("input", { name, ...options }));
}

export function notice(node, message = "", error = false) {
  node.textContent = message;
  node.toggleAttribute("data-error", error);
}

export function errorCode(error) {
  return /^RP-\d{3,4}$/.test(error?.message || "") ? error.message : "RP-000";
}

export async function api(path, data) {
  const options = data === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
  const response = await fetch(new URL("./api/" + path, import.meta.url), { cache: "no-store", ...options });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(result?.code || "RP-" + response.status);
  return result.data;
}

export async function watchDelivery(delivery, query, current, rejected) {
  if (!/^[0-9a-f]{64}$/.test(delivery?.token)) return;
  const deadline = Date.now() + Math.min(600, delivery.expires_in) * 1000;
  for (let delay = 1000; current() && Date.now() < deadline; delay = Math.min(30000, delay * 2)) {
    await new Promise(resolve => setTimeout(resolve, delay));
    if (!current() || Date.now() >= deadline) return;
    let result;
    try { result = await query({ token: delivery.token }); }
    catch { continue; }
    if (!current() || Date.now() >= deadline) return;
    if (result?.state === "rejected") {
      rejected("邮件被收件服务器拒收，请核对邮箱地址或更换验证方式。");
      return;
    }
    if (result?.state !== "pending") return;
  }
}

let captchaScript;
let verifying = false;

function loadCaptcha() {
  if (typeof window.initGeetest4 === "function") return Promise.resolve();
  return captchaScript ??= new Promise((resolve, reject) => {
    const script = element("script", { src: "https://static.geetest.com/v4/gt4.js" });
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error("RP-503"));
    };
    const timeout = setTimeout(fail, 12_000);
    script.onload = () => {
      if (typeof window.initGeetest4 !== "function") return fail();
      clearTimeout(timeout);
      resolve();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch(error => { captchaScript = undefined; throw error; });
}

export async function verifyHuman(captchaId) {
  if (!captchaId || verifying) throw new Error(!captchaId ? "RP-503" : "RP-429");
  verifying = true;
  try {
    await loadCaptcha();
    return await new Promise((resolve, reject) => {
      let widget;
      let settled = false;
      function finish(proof, code = "RP-3004") {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try { widget?.destroy(); } catch {}
        if (proof?.lot_number) resolve(proof);
        else reject(new Error(code));
      }
      let timeout = setTimeout(() => finish(null, "RP-503"), 120_000);
      try {
        window.initGeetest4({ captchaId, product: "bind", language: "zho" }, instance => {
          if (settled) return instance.destroy();
          widget = instance;
          widget.onError(() => finish(null, "RP-503"));
          widget.onClose(() => finish(null));
          widget.onSuccess(() => finish(widget.getValidate()));
          widget.onReady(() => {
            if (settled) return;
            clearTimeout(timeout);
            timeout = setTimeout(() => finish(null, "RP-3001"), 180_000);
            try { widget.showCaptcha(); } catch { finish(null, "RP-503"); }
          });
        });
      } catch { finish(null, "RP-503"); }
    });
  } finally {
    verifying = false;
  }
}

export async function verifyPublication(captchaId) {
  const state = await api("publishing/captcha");
  if (state?.required !== false) return await verifyHuman(captchaId);
}
