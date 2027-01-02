import { api, button, byId, element, errorCode, field, notice, verifyHuman, verifyPublication } from "./common.js";
import { check, details, displayDate, form, section, select } from "./forms.js";
import { kinds, limitsPage, messagePage, routePage, versionPage } from "./publishing.js";
import { artifactVersionLink, bindingPage, statuses, storagePage, watchProgress } from "./storage.js";

const content = byId("content");
const status = byId("status");
const navigation = byId("navigation");
let state;
let pageVersion = 0;

const show = (text, error) => notice(status, text, error);
const isAdmin = () => state.account.role === "admin";
const group = (title, icon, render, administrator = false) => ({ title, icon, render, administrator });
const pages = {
  versions: group(OsmiumUI.text('publishing3'), "M16.5 8a6.8 6.8 0 0 0-11.6-2.9L3 7m0-4v4h4m-3.5 5a6.8 6.8 0 0 0 11.6 2.9l1.9-1.9m0 4v-4h-4", async params => {
    const id = params.get("artifact");
    const artifact = id ? await api("r2/artifact?id=" + encodeURIComponent(id)) : undefined;
    return versionPage(state, action, submit, artifact);
  }),
  limits: group(OsmiumUI.text('publishing4'), "M10 2.5 16 5v4.5c0 3.6-2.5 6-6 8-3.5-2-6-4.4-6-8V5zm-2.5 7h5",
    () => limitsPage(state, action, submit)),
  routes: group(OsmiumUI.text('publishing5'), "M3 10h4m0 0c3 0 3-5 6-5h4m-10 5c3 0 3 5 6 5h4m-2-12 2 2-2 2m0 6 2 2-2 2",
    () => routePage(state, action, submit)),
  messages: group(OsmiumUI.text('publishing6'), "M3 4h14v10H9l-4 3v-3H3zM6 8h8m-8 3h5",
    () => messagePage(api, action, submit)),
  approvals: group(OsmiumUI.text('workspace1'), "M7 4H5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-2M7 3h6v3H7zm0 8 2 2 4-4",
    requestPage),
  storage: group(OsmiumUI.text('workspace2'), "M3 15V5a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z",
    () => storagePage(state, action, show, isAdmin())),
  collaborators: group(OsmiumUI.text('workspace3'), "M8.5 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-5 6v-1a5 5 0 0 1 10 0v1m.5-11a2.5 2.5 0 0 1 0 5m1 2a4 4 0 0 1 2 3.5",
    accountsPage, true),
  policy: group(OsmiumUI.text('workspace4'), "M4 5h12M4 10h12M4 15h12M7 3v4m6 1v4m-6 1v4", policyPage, true),
  bucket: group(OsmiumUI.text('workspace5'), "M4 5c0-1.4 2.7-2.5 6-2.5s6 1.1 6 2.5-2.7 2.5-6 2.5S4 6.4 4 5Zm0 0v10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5",
    () => bindingPage(state, action, refresh), true),
  audit: group(OsmiumUI.text('workspace6'), "M5 3h10a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm2 4h6m-6 3h6m-6 3h4",
    auditPage, true),
  account: group(OsmiumUI.text('workspace7'), "M10 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM4 17v-1a6 6 0 0 1 12 0v1", accountPage)
};

function sidebarIcon(path) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true"
  })) icon.setAttribute(name, value);
  const shape = document.createElementNS(namespace, "path");
  shape.setAttribute("d", path);
  icon.append(shape);
  return icon;
}

async function action(control, run) {
  if (control.disabled) return;
  control.disabled = true;
  show("");
  try { await run(); }
  catch (error) { show(OsmiumUI.text('login3', errorCode(error)), true); }
  finally { control.disabled = false; }
}

async function refresh(message = "") {
  const snapshot = await api("workspace");
  state = snapshot;
  byId("account").textContent = snapshot.account.email;
  await render();
  if (message) show(message);
}

async function render() {
  const sequence = ++pageVersion;
  const [requested, params] = location.hash.slice(1).split("?", 2);
  const choices = Object.entries(pages).filter(([, page]) => isAdmin() || !page.administrator);
  const [name, page] = choices.find(([id]) => id === requested) ?? choices[0];
  navigation.replaceChildren(...choices.map(([id, item]) => element("a", {
    href: "#" + id, "aria-current": id === name ? "page" : undefined
  }, sidebarIcon(item.icon), item.title)));
  byId("page-title").textContent = page.title;
  show("");
  content.replaceChildren();
  try {
    const view = await page.render(new URLSearchParams(params));
    if (sequence === pageVersion) content.replaceChildren(...[view].flat());
  } catch (error) {
    if (sequence === pageVersion) show(OsmiumUI.text('login3', errorCode(error)), true);
  }
}

async function submit(input) {
  const verify = input.kind === "version" || input.kind === "message" ? verifyPublication : verifyHuman;
  const result = await api("requests", { ...input, captcha: await verify(state.captchaId) });
  await refresh(result.status === "pending" ? OsmiumUI.text('workspace8') : OsmiumUI.text('workspace9'));
}

async function requestPage() {
  const rows = element("div", { className: "rows" });
  let pending = isAdmin();
  const switchList = button(pending ? OsmiumUI.text('workspace10') : OsmiumUI.text('workspace11'), event => void action(event.currentTarget, async () => {
    pending = !pending;
    event.currentTarget.textContent = pending ? OsmiumUI.text('workspace10') : OsmiumUI.text('workspace11');
    await list();
  }));
  await list();
  return section(OsmiumUI.text('workspace12'), element("div", { className: "actions" }, switchList), rows);

  async function list(before) {
    const query = new URLSearchParams({ pending: pending ? "1" : "0", ...(before ? { before: String(before) } : {}) });
    const result = await api("requests?" + query);
    const listing = result.items.map(requestRow);
    if (!listing.length) listing.push(element("p", { className: "muted" }, OsmiumUI.text('workspace13')));
    if (result.next) listing.push(button(OsmiumUI.text('publishing82'), event => void action(event.currentTarget, () => list(result.next))));
    rows.replaceChildren(...listing);
    for (const item of rows.querySelectorAll("[data-upload-id]")) {
      const draw = value => {
        const progress = value.status === "uploading" && value.size ? ` ${Math.floor((value.progress ?? 0) / value.size * 100)}%` : "";
        item.textContent = value.phase === "processing" ? OsmiumUI.text('workspace14') :
          `${statuses[value.status] ?? value.status}${progress}${value.result?.code ? ` ${value.result.code}` : ""}`;
        if (value.status === "applied" && item.hasAttribute("data-artifact-upload")) {
          item.closest(".row")?.append(artifactVersionLink(item.dataset.uploadId));
        }
      };
      setTimeout(() => watchProgress(item.dataset.uploadId, draw, () => item.isConnected), 1000);
    }
  }

  function requestRow(item) {
    const artifact = item.data.artifact;
    const track = item.kind === "upload" && (["queued", "uploading"].includes(item.status) || (artifact && item.status === "pending"));
    const state = element("span", { "data-upload-id": track ? item.id : undefined, "data-artifact-upload": Boolean(artifact) },
      `${statuses[item.status] ?? item.status}${item.result?.code ? ` ${item.result.code}` : ""}`);
    const row = element("div", { className: "row" },
      element("div", { className: "row-title" }, element("strong", {}, item.data.package ?
        OsmiumUI.text('storage33', item.data.package.arch) : artifact ? OsmiumUI.text('workspace15', artifact.platform === "android" ? "Android" : "macOS") : kinds[item.kind]), state),
      element("span", { className: "muted" }, `${item.author} / ${displayDate(item.created_at)}`),
      item.kind === "upload" ? element("p", {}, item.data.object) : null, details(OsmiumUI.text('workspace16'), item.data));
    if (artifact && item.status === "applied") row.append(artifactVersionLink(item.id));
    if (isAdmin() && item.status === "pending") {
      const decision = (label, value, style) => button(label, event => void action(event.currentTarget, async () => {
        if (!window.confirm(OsmiumUI.text('workspace17', label))) return;
        const result = await api("requests/review", { id: item.id, decision: value });
        await list();
        if (result.kind === "upload" && value === "approve" && pending) {
          pending = false;
          switchList.textContent = OsmiumUI.text('workspace11');
          await list();
        }
        show(value === "approve" ? OsmiumUI.text('workspace18') : OsmiumUI.text('workspace19'));
      }), { className: style });
      row.append(element("div", { className: "actions" }, decision(OsmiumUI.text('workspace20'), "approve", "primary"), decision(OsmiumUI.text('workspace21'), "reject", "danger")));
    }
    return row;
  }
}

async function accountsPage() {
  const records = element("div", { className: "rows" });
  const create = form([field(OsmiumUI.text('login4'), "email", { type: "email", maxlength: 254, required: true }),
    field(OsmiumUI.text('workspace22'), "password", { type: "password", minlength: 12, maxlength: 128, autocomplete: "new-password" })],
  OsmiumUI.text('workspace23'), async (node, values) => {
    await api("accounts", Object.fromEntries(values));
    node.reset();
    await load();
    show(OsmiumUI.text('workspace24'));
  }, action);
  await load();
  return [section(OsmiumUI.text('workspace23'), create), section(OsmiumUI.text('workspace25'), records)];

  async function load(before) {
    const result = await api("accounts" + (before ? "?before=" + before : ""));
    const rows = result.items.map(row);
    if (result.next) rows.push(button(OsmiumUI.text('publishing82'), event => void action(event.currentTarget, () => load(result.next))));
    records.replaceChildren(...rows);
  }
  function row(account) {
    const output = element("div", { className: "row" }, element("div", { className: "row-title" },
      element("strong", {}, account.email), element("span", {}, account.role === "admin" ? OsmiumUI.text('workspace26') : OsmiumUI.text('workspace3'))),
      element("p", { className: "muted" }, `${account.disabled ? OsmiumUI.text('workspace27') : account.active ? OsmiumUI.text('workspace28') : OsmiumUI.text('workspace29')} / ${account.twoFactor ? OsmiumUI.text('workspace30') : OsmiumUI.text('workspace31')}`));
    if (account.role === "admin") return output;
    const toggle = button(account.disabled ? OsmiumUI.text('workspace32') : OsmiumUI.text('workspace33'), event => void action(event.currentTarget, async () => {
      if (!account.disabled && !window.confirm(OsmiumUI.text('workspace34', account.email))) return;
      await api("accounts/status", { id: account.id, disabled: !account.disabled });
      await load();
    }), { className: account.disabled ? "" : "danger" });
    output.append(element("div", { className: "actions" }, toggle));
    if (!state.r2) return output;
    const assigned = element("ul", { className: "links" }, account.grants.map(grant => element("li", {},
      `${grant.prefix} / ${grant.mode === "read" ? OsmiumUI.text('workspace35') : grant.auto ? OsmiumUI.text('workspace36') : OsmiumUI.text('workspace37')}`)));
    const grantForm = form([field(OsmiumUI.text('storage34'), "prefix", { required: true, maxlength: 512, placeholder: "releases/windows/" }),
      select(OsmiumUI.text('workspace38'), "mode", [["read", OsmiumUI.text('workspace35')], ["write", OsmiumUI.text('workspace39')], ["remove", OsmiumUI.text('workspace40')]]),
      check(OsmiumUI.text('workspace41'), "auto")], OsmiumUI.text('workspace42'), async (_, values) => {
      await api("r2/grants", { id: account.id, prefix: values.get("prefix"), mode: values.get("mode"), auto: values.has("auto") });
      await load();
      show(OsmiumUI.text('workspace43'));
    }, action);
    output.append(element("details", {}, element("summary", {}, OsmiumUI.text('workspace44', account.grants.length)), assigned, grantForm));
    return output;
  }
}

function policyPage() {
  const choices = Object.entries(kinds).filter(([key]) => key !== "upload");
  return section(OsmiumUI.text('workspace45'), form(choices.map(([key, title]) => check(title, key, state.policy.value.includes(key))),
    OsmiumUI.text('workspace46'), async (_, values) => {
      await api("approval-policy", { revision: state.policy.revision, kinds: choices.map(([key]) => key).filter(key => values.has(key)) });
      await refresh(OsmiumUI.text('workspace47'));
    }, action));
}

async function auditPage() {
  const rows = element("div", { className: "rows" });
  await load();
  return section(OsmiumUI.text('workspace48'), rows);

  async function load(before) {
    const data = await api("audit" + (before ? "?before=" + before : ""));
    const entries = data.items.map(item => element("div", { className: "row" },
      element("div", { className: "row-title" }, element("strong", {}, item.event),
        element("span", {}, `${displayDate(item.at)} / ${item.status}`)),
      element("p", { className: "muted" }, [item.details.email ?? item.actor, item.details.ip].filter(Boolean).join(" / ")),
      details(OsmiumUI.text('workspace49'), item.details)));
    if (!entries.length) entries.push(element("p", { className: "muted" }, OsmiumUI.text('workspace13')));
    if (data.next) entries.push(button(OsmiumUI.text('publishing82'), event => void action(event.currentTarget, () => load(data.next))));
    rows.replaceChildren(...entries);
  }
}

function accountPage() {
  const twoFactor = state.account.twoFactor;
  const editor = element("div", { className: "section-body" });
  const codeInput = () => field(OsmiumUI.text('login16'), "code", { inputmode: "numeric", pattern: "[0-9]{6}", maxlength: 6, required: true, autocomplete: "one-time-code" });
  if (!isAdmin() && twoFactor) editor.append(form([codeInput()], OsmiumUI.text('workspace50'), async (_, values) => {
    await api("auth/totp/disable", { code: values.get("code") });
    await refresh(OsmiumUI.text('workspace51'));
  }, action));
  if (!twoFactor) editor.append(button(OsmiumUI.text('login11'), event => void action(event.currentTarget, async () => {
    const result = await api("auth/totp/start", {});
    editor.replaceChildren(element("p", {}, OsmiumUI.text('login14')),
      element("p", {}, element("code", {}, result.secret)), element("a", { href: result.uri }, OsmiumUI.text('login15')),
      form([codeInput()], OsmiumUI.text('workspace52'), async (_, values) => {
        await api("auth/totp/enable", { code: values.get("code") });
        await refresh(OsmiumUI.text('workspace53'));
      }, action));
  })));
  return section(OsmiumUI.text('workspace54'), element("p", {}, state.account.email),
    element("p", { className: "muted" }, twoFactor ? OsmiumUI.text('workspace30') : OsmiumUI.text('workspace31')), editor);
}

byId("logout").onclick = event => void action(event.currentTarget, async () => {
  await api("auth/logout", {});
  location.replace("/release/");
});

async function presence() {
  if (document.visibilityState !== "visible") return;
  try { await api("presence", {}); }
  catch (error) { if (errorCode(error) === "RP-401") location.replace("/release/"); }
}

addEventListener("hashchange", () => { if (state) void render(); });
document.addEventListener("visibilitychange", () => { if (state) void presence(); });
refresh().then(() => {
  void presence();
  setInterval(presence, 25000);
}).catch(error => {
  if (errorCode(error) === "RP-401") location.replace("/release/");
  else show(OsmiumUI.text('login3', errorCode(error)), true);
});
