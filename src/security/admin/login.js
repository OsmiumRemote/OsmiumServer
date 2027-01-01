import { mount } from "./workspace.js";

async function request(path, init = {}) {
  const response = await OsmiumUI.request(path, {
    ...init, mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: { ...init.headers, "X-Osmium-Admin": "1" }
  });
  if (!response.ok) throw new Error(`AP-${response.status}`);
  return response;
}

function exit() {
  document.body.replaceChildren();
  location.replace("about:blank");
}

window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

await OsmiumUI.ready;

try {
  const state = await (await request("/api/session")).json();
  if (state.authentication !== "mtls") throw new Error("AP-401");
  mount({ root: document.getElementById("admin-workspace"), state, request, exit });
} catch {
  document.body.textContent = OsmiumUI.text('login1');
}
