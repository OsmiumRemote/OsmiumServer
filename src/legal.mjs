import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false });
const sha256 = value => createHash("sha256").update(value, "utf8").digest("hex");
const documents = new Map();
for (const id of ["terms", "privacy", "cross-border", "recipients"]) {
  const file = "./legal/" + id + ".md";
  const raw = import.meta.asset ? import.meta.asset(file, "utf8") : readFileSync(new URL(file, import.meta.url), "utf8");
  const source = raw.replace(/\r\n/g, "\n");
  const title = /^# (Osmium[\u4e00-\u9fff]+)$/m.exec(source)?.[1];
  const version = /^版本([\d.]+)\s/m.exec(source)?.[1];
  if (!title || !version) throw new Error("Invalid agreement: " + id);
  const hash = sha256(source);
  const path = "/api/legal/" + id;
  const content = markdown.render(source).replaceAll("&lt;br&gt;", "<br>");
  documents.set(id, { source, content, info: { id, title, version, hash, path, markdown: path + ".md" } });
}

export const legalManifest = Object.freeze({
  terms: documents.get("terms").info.hash,
  privacy: documents.get("privacy").info.hash,
  documents: [...documents.values()].map(entry => entry.info)
});
export const legalRevision = sha256(legalManifest.terms + legalManifest.privacy).slice(0, 24);
export const consentPaths = new Set([
  "/api/auth/login", "/api/auth/login/2fa/verify", "/api/auth/login/key",
  "/api/auth/login/2fa/email/send-code",
  "/api/auth/login/passkey/options", "/api/auth/login/passkey/verify",
  "/api/auth/login/2fa/phone/options", "/api/auth/login/2fa/phone/request",
  "/api/auth/login/2fa/phone/status", "/api/auth/login/2fa/phone/cancel",
  "/api/auth/qr/create", "/api/auth/oauth/start",
  "/api/auth/register/send-code", "/api/auth/register/confirm",
  "/api/auth/recovery-login/send-code", "/api/auth/recovery-login/confirm"
]);
export const consentActions = new Set(["login", "login_2fa_verify", "login_2fa_send_code", "login_key", "qr_create",
  "register_send_code", "register_confirm", "recovery_login_send_code"]);

export function acceptedAgreements(headers) {
  return headers.get("X-Osmium-Terms") === legalManifest.terms &&
    headers.get("X-Osmium-Privacy") === legalManifest.privacy;
}

function page({ info, content }) {
  const nav = legalManifest.documents.map(d =>
    `<a href="${d.path}"${info.id === d.id ? ' aria-current="page"' : ''}>${d.title.slice(6)}</a>`).join("");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="only light"><title>${info.title}</title><style>
:root{color-scheme:only light}
html,body{background:#fff;color:#000}
body{font:16px/1.85 system-ui,sans-serif;margin:auto;padding:22px clamp(16px,4vw,44px) 5em;max-width:54rem;overflow-wrap:anywhere}
nav{display:flex;flex-wrap:wrap;gap:6px 19px;border-bottom:1px solid;padding-bottom:14px;font-size:.9rem}
a{color:inherit;text-underline-offset:.22em}nav a[aria-current]{font-weight:bold;text-decoration:none}
h1{font-size:clamp(1.4rem,5vw,2rem);line-height:1.45;margin:1em 0 .6em}h2{font-size:1.2rem;margin-top:1.8em}h3{font-size:1.05rem}
h1+p,h1+p+p{font-size:.9rem;margin:.2em 0}table{border-collapse:collapse;width:100%;font-size:.93rem}
td,th{border:1px solid;padding:.45em .7em;text-align:left;vertical-align:top}td:first-child{font-weight:600;width:21%}
@media(max-width:570px){table,tbody,tr,td{display:block}thead{display:none}tr{margin:.8em 0;border:1px solid;overflow:hidden}td{border:0}td:first-child{width:auto}td+td{border-top:1px solid}}
</style></head><body><nav>${nav}</nav><main>${content}</main></body></html>`;
}

const headers = {
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store"
};

export function serveLegal(request, url) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
  let type = "application/json";
  let body;
  if (url.pathname === "/api/legal") {
    body = JSON.stringify({ ok: true, code: 0, data: legalManifest });
  } else {
    const match = /^\/api\/legal\/([a-z-]+)(\.md)?$/.exec(url.pathname);
    const doc = match && documents.get(match[1]);
    if (!doc) return new Response(null, { status: 404, headers });
    if (url.searchParams.has("v") && url.searchParams.get("v") !== doc.info.hash)
      return new Response("协议版本已更新，请返回客户端重新确认。", { status: 409, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
    type = match[2] ? "text/markdown" : "text/html";
    body = match[2] ? doc.source : page(doc);
  }
  return new Response(request.method === "HEAD" ? null : body, { headers: { ...headers, "Content-Type": type + "; charset=utf-8" } });
}
