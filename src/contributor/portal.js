const get = id => document.getElementById(id);
const make = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
};
const number = new Intl.NumberFormat(OsmiumUI.locale);
const time = new Intl.DateTimeFormat(OsmiumUI.locale, { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai" });
let connectionLabel, routeLabel, forwardingLabel, relayRevisionLabel, tiers, auditKinds;
const page = document.body.dataset.page;
const pendingPause = new Set();
let config = {}, selectedNode, currentCredential, updatedNodeConfig, loaded, geetestScript, verifyingHuman = false, refreshing = false;
let codeCooldownTimer, codeCooldownUntil = 0;
const widgets = new Map();
const displayError = err => /\bCP-\d{3}\b/.test(err?.message) ? err.message : OsmiumUI.text('nodeMap7');

async function api(path, data) {
  let response, result;
  try {
    response = await OsmiumUI.request(`/api/${path}`, data === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
    });
    result = await response.json();
  } catch {
    throw new Error(OsmiumUI.text('portal33', response?.status ?? "000"));
  }
  if (response.status === 401) location.replace("/");
  if (!response.ok) throw new Error(OsmiumUI.text('portal34', /^CP-\d{3}$/.test(result?.code) ? result.code : `CP-${response.status}`));
  return result;
}

function size(value, unit) {
  const scale = unit === "B" ? 1024 : 1000;
  const prefix = unit === "B" ? ["", "Ki", "Mi", "Gi", "Ti"] : ["", "k", "M", "G", "T"];
  let i = 0;
  while (value >= scale && i < prefix.length - 1) { value /= scale; i++; }
  return `${value.toLocaleString(OsmiumUI.locale, { maximumFractionDigits: 1 })} ${prefix[i]}${unit}`;
}

function table(target, headers, rows) {
  if (!rows.length) return target.replaceChildren(make("p", OsmiumUI.text('portal35'), "empty"));
  const el = make("table"), head = el.createTHead().insertRow(), body = el.createTBody();
  for (const header of headers) {
    const th = make("th", header);
    th.scope = "col";
    head.append(th);
  }
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) {
      const cell = make("td");
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
      tr.append(cell);
    }
  }
  target.replaceChildren(el);
}

function drawMetrics(target, metrics) {
  target.replaceChildren(...metrics.map(([name, value, detail]) => {
    const cell = make("div");
    cell.append(make("dt", name), make("dd", value));
    if (detail) cell.append(make("dd", detail, "metric-detail"));
    return cell;
  }));
}

const counterTime = new Intl.DateTimeFormat(OsmiumUI.locale, { timeStyle: "medium", timeZone: "Asia/Shanghai", hourCycle: "h23" });

function counterWindow(startedAt) {
  if (!startedAt) return OsmiumUI.text('portal36');
  return OsmiumUI.text('portal37', counterTime.format(startedAt));
}

function drawSessions(t) {
  const s = t.sessions;
  if (!s) return;
  get("session-window").textContent = counterWindow(s.startedAt);
  drawMetrics(get("session-totals"), [
    [OsmiumUI.text('portal38'), number.format(s.total), OsmiumUI.text('portal39')],
    [OsmiumUI.text('portal40'), number.format(s.connected), OsmiumUI.text('portal41')],
    [OsmiumUI.text('portal3'), number.format(s.pending), OsmiumUI.text('portal42')],
    [OsmiumUI.text('portal43'), number.format(s.unavailable), OsmiumUI.text('portal44')],
    [OsmiumUI.text('portal45'), number.format(s.ended), OsmiumUI.text('portal46')],
    [OsmiumUI.text('portal47'), number.format(s.interrupted), OsmiumUI.text('portal48', number.format(s.recovered))]
  ]);
}

function networkLabel(value) {
  return !value || value === "未知" ? OsmiumUI.text('unknownNetwork') : value;
}

function drawOverview(stats) {
  const t = stats.totals;
  drawMetrics(get("totals"), [
    [OsmiumUI.text('portal49'), number.format(t.activeUsers)],
    [OsmiumUI.text('portal50'), `${number.format(t.online)} / ${number.format(t.available + t.unavailable)}`,
      OsmiumUI.text('portal51')],
    [OsmiumUI.text('portal52'), size(t.ingress + t.egress, "B")],
    [OsmiumUI.text('portal53'), size(t.inBps, "bit/s")], [OsmiumUI.text('portal54'), size(t.outBps, "bit/s")],
    [OsmiumUI.text('portal55'), number.format(t.available)]
  ]);
  drawSessions(t);
  table(get("public-nodes"), [OsmiumUI.text('portal56'), OsmiumUI.text('portal57'), OsmiumUI.text('portal58'), OsmiumUI.text('portal59'), OsmiumUI.text('portal60'), OsmiumUI.text('observations7'), OsmiumUI.text('observations8'), OsmiumUI.text('observations9'), OsmiumUI.text('portal61'), OsmiumUI.text('observations11'), OsmiumUI.text('observations13')],
    stats.publicNodes.map(n => [make("span", n.name ?? n.label, "global-node-name"), networkLabel(n.region), networkLabel(n.isp), tiers[n.tier] ?? "—", relayRevisionLabel(n),
      make("span", connectionLabel[n.connection], n.connection === "online" ? "mark online" : "mark"),
      routeLabel(n), forwardingLabel(n), n.activeUsers, size(n.inBps, "bit/s"), size(n.outBps, "bit/s")]));
}

function drawConnections(stats) {
  const t = stats.totals;
  const stages = t.attemptFailures;
  get("attempt-window").textContent = counterWindow(t.sessions?.channelStartedAt);
  drawMetrics(get("attempt-totals"), [
    [OsmiumUI.text('portal62'), number.format(t.succeeded), OsmiumUI.text('portal63')],
    [OsmiumUI.text('portal64'), number.format(stages.prepare + stages.connect),
      OsmiumUI.text('portal65', number.format(stages.prepare), number.format(stages.connect))],
    [OsmiumUI.text('portal66'), number.format(stages.interrupted), OsmiumUI.text('portal67')],
    [OsmiumUI.text('portal68'), number.format(t.unassigned), OsmiumUI.text('portal69')]
  ]);
  for (const type of ["regions", "networks"]) {
    table(get(type), [type === "regions" ? OsmiumUI.text('portal57') : OsmiumUI.text('portal58'), OsmiumUI.text('portal70'), OsmiumUI.text('portal71'), OsmiumUI.text('portal68')],
      stats[type].map(n => [networkLabel(n.name), number.format(n.succeeded), number.format(n.failed), number.format(n.unassigned)]));
  }
}

const percent = value => Number.isFinite(value) ? `${number.format(value)}%` : "—";

function drawNodes(nodes, sessions) {
  get("node-window").textContent = counterWindow(sessions?.channelStartedAt);
  const nodeList = nodes.map(n => {
    const card = make("article", undefined, "node"), action = make("button", OsmiumUI.text('portal72'), "danger");
    const status = [connectionLabel[n.connection], routeLabel(n), tiers[n.tier]].filter(Boolean).join(" / ");
    card.append(make("h3", n.name), make("p", status, n.connection === "online" ? "good" : "muted"),
      make("p", OsmiumUI.text('portal73', n.hostname ?? n.ip, n.ddns ? " (DDNS)" : "", n.managementPort, n.userPort)),
      make("p", OsmiumUI.text('portal74', n.activeUsers, n.dailyUsers, n.monthlyUsers)),
      make("p", OsmiumUI.text('portal75', size(n.inBps, "bit/s"), size(n.outBps, "bit/s"))),
      make("p", OsmiumUI.text('portal76', percent(n.cpuPercent), percent(n.memoryPercent))),
      make("p", OsmiumUI.text('portal77', number.format(n.today.succeeded), number.format(Math.max(0, n.today.failed - n.today.interrupted)), number.format(n.today.interrupted))),
      make("p", OsmiumUI.text('portal78', size(n.today.ingress + n.today.egress, "B"))),
      make("p", OsmiumUI.text('observations2', relayRevisionLabel(n))),
      make("p", n.pingMs === null ? n.id : OsmiumUI.text('portal79', n.id, n.pingMs)));
    if (n.speed.length) {
      const samples = make("ul");
      for (const s of n.speed) samples.append(make("li",
        `${networkLabel(s.region)} / ${networkLabel(s.isp)} - ${Math.round(s.latencyMs)} ms - ${s.mbps.toFixed(1)} Mbit/s`));
      card.append(samples);
    }
    action.addEventListener("click", () => {
      selectedNode = n.id;
      get("remove-name").textContent = n.name;
      get("remove-form").reset();
      message(get("remove-form"), "");
      get("remove").showModal();
    });
    const edit = make("button", OsmiumUI.text('portal80'));
    edit.type = "button";
    edit.onclick = () => {
      selectedNode = n.id;
      const form = get("edit-node-form");
      form.hidden = false;
      updatedNodeConfig = undefined;
      get("updated-node-config").hidden = true;
      get("copy-node-settings").textContent = OsmiumUI.text('portal81');
      form.elements.name.value = n.name;
      form.elements.ip.value = n.hostname ?? n.ip;
      form.elements.ddns.checked = n.ddns;
      form.elements.managementPort.value = n.managementPort;
      form.elements.userPort.value = n.userPort;
      form.elements.uploadLimitMbps.value = n.uploadLimitMbps;
      form.elements.downloadLimitMbps.value = n.downloadLimitMbps;
      message(form, "");
      get("node-editor").showModal();
    };
    const pause = make("button", OsmiumUI.text('portal6'), "pause-switch");
    pause.type = "button";
    pause.setAttribute("role", "switch");
    pause.setAttribute("aria-checked", String(n.paused));
    pause.disabled = pendingPause.has(n.id);
    pause.onclick = () => void setPaused(n, pause);
    card.append(make("p", OsmiumUI.text('portal82', n.uploadLimitMbps, n.downloadLimitMbps)));
    if (n.unconnectedExpiresAt) {
      card.append(make("p", OsmiumUI.text('portal83', time.format(n.unconnectedExpiresAt)), "muted"));
    }
    const actions = make("div", undefined, "actions");
    actions.append(pause, edit, action);
    card.append(actions);
    return card;
  });
  get("own-nodes").replaceChildren(...(nodeList.length ? nodeList : [make("p", OsmiumUI.text('observations3'), "empty")]));
}

async function setPaused(node, button) {
  pendingPause.add(node.id);
  button.disabled = true;
  const status = get("node-action-status");
  status.hidden = true;
  try {
    await api("nodes/pause", { id: node.id, paused: !node.paused });
    button.setAttribute("aria-checked", String(!node.paused));
  } catch (err) {
    status.textContent = displayError(err);
    status.hidden = false;
  } finally {
    pendingPause.delete(node.id);
    button.disabled = false;
    void update();
  }
}

async function update() {
  if (refreshing) return;
  refreshing = true;
  try {
    let observedAt = Date.now();
    if (page === "activity") {
      const { records } = await api("audit");
      table(get("audit"), [OsmiumUI.text('portal84'), OsmiumUI.text('portal85'), OsmiumUI.text('portal86')], records.map(r => [time.format(r.at), auditKinds[r.kind] ?? OsmiumUI.text('portal87'), r.node ?? "—"]));
    } else {
      const stats = await api("stats");
      observedAt = stats.at;
      if (page === "observations") await drawObservations(stats);
      if (page === "overview") drawOverview(stats);
      if (page === "connections") drawConnections(stats);
      if (page === "nodes") drawNodes(stats.nodes, stats.totals.sessions);
      if (page === "map") {
        refreshNodeMap(stats.nodes, stats.mapGroups);
      }
    }
    const updated = get("updated");
    updated.dataset.at = String(observedAt);
    updated.textContent = OsmiumUI.text('portal88', time.format(observedAt));
  } catch (err) {
    const updated = get("updated");
    const last = Number(updated.dataset.at);
    updated.textContent = last ? OsmiumUI.text('portal89', displayError(err), time.format(last)) : displayError(err);
  } finally { refreshing = false; }
}

function message(form, text) {
  const status = form.querySelector(".message");
  status.textContent = text;
  status.toggleAttribute("data-error", /\bCP-\d{3}\b/.test(text));
}

function loadGeetestScript() {
  if (typeof window.initGeetest4 === "function") return Promise.resolve();
  return geetestScript ??= new Promise((resolve, reject) => {
    const script = make("script");
    script.src = "https://static.geetest.com/v4/gt4.js";
    const fail = () => {
      clearTimeout(deadline);
      script.remove();
      reject(new Error(OsmiumUI.text('portal91')));
    };
    const deadline = setTimeout(fail, 12000);
    script.onload = () => {
      if (typeof window.initGeetest4 !== "function") return fail();
      clearTimeout(deadline);
      resolve();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch(err => {
    geetestScript = undefined;
    throw err;
  });
}

async function verifyGeetest() {
  if (!config.captchaId) throw new Error(OsmiumUI.text('portal91'));
  if (verifyingHuman) throw new Error(OsmiumUI.text('portal92'));
  verifyingHuman = true;
  const dialog = get("create");
  const reopenDialog = Boolean(dialog?.open);
  if (reopenDialog) dialog.close();
  try {
    await loadGeetestScript();
    return await new Promise((resolve, reject) => {
      let widget;
      let settled = false;
      const finish = (proof, code = OsmiumUI.text('portal93')) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        try { widget?.destroy(); } catch {}
        if (proof?.lot_number) resolve(proof);
        else reject(new Error(code));
      };
      const deadline = setTimeout(() => finish(null, OsmiumUI.text('portal91')), 120000);
      try {
        window.initGeetest4({ captchaId: config.captchaId, product: "bind", language: OsmiumUI.captchaLanguage }, instance => {
          if (settled) return instance.destroy();
          widget = instance;
          instance.onSuccess(() => finish(instance.getValidate()));
          instance.onError(() => finish(null, OsmiumUI.text('portal91')));
          instance.onClose(() => finish(null));
          instance.onReady(() => { if (!settled) instance.showCaptcha(); });
        });
      } catch { finish(null, OsmiumUI.text('portal91')); }
    });
  } finally {
    verifyingHuman = false;
    if (reopenDialog && dialog && !dialog.open) dialog.showModal();
  }
}

async function captcha(target, action) {
  const container = get(target);
  if (config.captchaId || !config.siteKey) {
    if (container) container.hidden = true;
    return;
  }
  if (container) container.hidden = false;
  loaded ??= new Promise((resolve, reject) => {
    const script = make("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  try {
    await loaded;
    if (!widgets.has(target)) widgets.set(target, turnstile.render(container, { sitekey: config.siteKey, action, language: OsmiumUI.locale, theme: "auto", size: "flexible" }));
  } catch { loaded = undefined; }
}

function captchaValue(target) {
  const id = widgets.get(target);
  return id === undefined ? "" : turnstile.getResponse(id);
}
function resetCaptcha(target) {
  const id = widgets.get(target);
  if (id !== undefined) turnstile.reset(id);
}

async function resolveNodeCaptcha(target) {
  if (config.captchaId) return verifyGeetest();
  if (config.siteKey) {
    const token = captchaValue(target);
    if (!token) throw new Error(OsmiumUI.text('portal93'));
    return token;
  }
  throw new Error(OsmiumUI.text('portal91'));
}

function syncCodeCooldown() {
  const button = get("send-node-code");
  if (!button) return;
  const remaining = Math.ceil((codeCooldownUntil - Date.now()) / 1000);
  if (remaining > 0) {
    button.disabled = true;
    button.textContent = OsmiumUI.text('portal94', remaining);
  } else {
    clearInterval(codeCooldownTimer);
    codeCooldownTimer = undefined;
    button.disabled = false;
    button.textContent = OsmiumUI.text('portal95');
  }
}

function submit(id, operation) {
  const form = get(id);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    message(form, "");
    try { await operation(Object.fromEntries(new FormData(form)), form); }
    catch (err) { message(form, displayError(err)); }
    finally { button.disabled = false; }
  });
}

function nodeFormSettings(form) {
  const fields = form.elements;
  if (fields.managementPort.valueAsNumber === fields.userPort.valueAsNumber) {
    message(form, OsmiumUI.text('portal96'));
    fields.userPort.focus();
    return null;
  }
  return { name: fields.name.value, ip: fields.ip.value, ddns: fields.ddns.checked,
    managementPort: fields.managementPort.valueAsNumber, userPort: fields.userPort.valueAsNumber,
    uploadLimitMbps: fields.uploadLimitMbps.valueAsNumber, downloadLimitMbps: fields.downloadLimitMbps.valueAsNumber };
}

get("logout").onclick = async () => {
  try { await api("logout", {}); location.replace("/"); }
  catch (err) { get("updated").textContent = displayError(err); }
};
function bindNodeForms() {
  get("open-create").onclick = () => {
    get("copy-credentials").textContent = OsmiumUI.text('markupdeploy40');
    get("create-form").hidden = false;
    get("credentials").hidden = true;
    message(get("create-form"), "");
    resetCaptcha("create-captcha");
    syncCodeCooldown();
    get("create").showModal();
    void captcha("create-captcha", "create_node");
  };
  get("send-node-code").onclick = async () => {
    const form = get("create-form");
    const button = get("send-node-code");
    button.disabled = true;
    message(form, "");
    try {
      const proof = await resolveNodeCaptcha("create-captcha");
      const response = await api("nodes/send-code", { captcha: proof });
      codeCooldownUntil = Date.now() + 60_000;
      syncCodeCooldown();
      codeCooldownTimer ??= setInterval(syncCodeCooldown, 1000);
      message(form, OsmiumUI.text('portal97'));
      const attempt = codeCooldownUntil;
      if (response.delivery) void import("/mail-receipts.js").then(({ watchDelivery }) =>
        watchDelivery(response.delivery, data => api("email/delivery", data),
          () => codeCooldownUntil === attempt && get("create").open && !form.hidden, text => message(form, text))
      ).catch(() => {});
    } catch (err) {
      message(form, displayError(err));
      syncCodeCooldown();
    } finally {
      resetCaptcha("create-captcha");
    }
  };
  submit("create-form", async (data, form) => {
    const settings = nodeFormSettings(form);
    if (!settings) return;
    try {
      const proof = await resolveNodeCaptcha("create-captcha");
      currentCredential = await api("nodes", { ...settings, code: data.code, captcha: proof });
      get("credential-id").value = currentCredential.id;
      get("credential-secret").value = currentCredential.password;
      form.reset();
      form.hidden = true;
      get("credentials").hidden = false;
      void update();
    } finally { resetCaptcha("create-captcha"); }
  });
  get("create").onclose = () => {
    currentCredential = undefined;
    get("credential-id").value = "";
    get("credential-secret").value = "";
  };
  get("copy-credentials").onclick = async event => {
    const button = event.currentTarget, node = currentCredential;
    if (!node) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(node, null, 2));
      button.textContent = OsmiumUI.text('deploy1');
    } catch { button.textContent = OsmiumUI.text('nodeMap7'); }
  };
  submit("edit-node-form", async (_, form) => {
    const id = selectedNode;
    const settings = nodeFormSettings(form);
    if (!settings) return;
    const result = await api("nodes/edit", { id, ...settings });
    const dialog = get("node-editor");
    if (dialog.open && selectedNode === id) {
      if (result.endpointChanged) {
        updatedNodeConfig = result.configuration;
        form.hidden = true;
        get("updated-node-config").hidden = false;
      } else {
        dialog.close();
      }
    }
    void update();
  });
  get("copy-node-settings").onclick = async event => {
    const button = event.currentTarget;
    if (!updatedNodeConfig) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(updatedNodeConfig, null, 2));
      button.textContent = OsmiumUI.text('deploy1');
    } catch { button.textContent = OsmiumUI.text('nodeMap7'); }
  };
  submit("remove-form", async (data, form) => {
    await api("nodes/remove", { id: selectedNode, password: data.password });
    form.reset();
    get("remove").close();
    void update();
  });
}
OsmiumUI.ready.then(() => {
  connectionLabel = { online: OsmiumUI.text('portal1'), offline: OsmiumUI.text('portal2'), connecting: OsmiumUI.text('portal3'), pending: OsmiumUI.text('portal4') };
  routeLabel = node => ({ available: OsmiumUI.text('portal5'), paused: OsmiumUI.text('portal6'), degraded: OsmiumUI.text('portal7'),
    probing: OsmiumUI.text('portal8'), unavailable: OsmiumUI.text('portal9'), offline: OsmiumUI.text('portal10') })[node.health] ?? "—";
  forwardingLabel = node => ({ traffic: OsmiumUI.text('portal11'), idle: OsmiumUI.text('portal12'), empty: OsmiumUI.text('portal13') })[node.forwarding] ?? "—";
  relayRevisionLabel = node => node.relayRevision == null ? OsmiumUI.text('portal14') : String(node.relayRevision);
  tiers = { entry: OsmiumUI.text('portal15'), standard: OsmiumUI.text('portal16'), high: OsmiumUI.text('portal17') };
  auditKinds = { online: OsmiumUI.text('portal18'), offline: OsmiumUI.text('portal19'), login: OsmiumUI.text('portal20'), logout: OsmiumUI.text('portal21'),
    login_failed: OsmiumUI.text('portal22'), account_registered: OsmiumUI.text('portal23'), account_created_by_admin: OsmiumUI.text('portal24'),
    password_reset: OsmiumUI.text('portal25'), node_created: OsmiumUI.text('markupdeploy32'),
    node_removed: OsmiumUI.text('portal26'), node_expired: OsmiumUI.text('portal27'), node_offline_expired: OsmiumUI.text('portal28'), credential_rotated: OsmiumUI.text('portal29'),
    bandwidth_limit_changed: OsmiumUI.text('portal30'), node_settings_changed: OsmiumUI.text('portal31'),
    node_paused: OsmiumUI.text('portal6'), node_resumed: OsmiumUI.text('portal32') };

  const legacyPath = { "#nodes": "/workspace/nodes", "#node-map": "/workspace/map",
    "#connections": "/workspace/connections", "#activity": "/workspace/activity" }[location.hash];
  if (page === "overview" && legacyPath) location.replace(legacyPath);
  if (page === "nodes") bindNodeForms();
  if (page === "observations") get("observation-node").addEventListener("change", () => {
    get("observation-detail").hidden = true;
    get("observation-version").hidden = true;
    const status = get("observation-status");
    status.textContent = OsmiumUI.text('portal98');
    status.hidden = false;
    void update();
  });
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
  api("workspace").then(data => {
    config = data;
    get("account-email").textContent = data.email;
    void update();
  }).catch(err => { get("updated").textContent = displayError(err); });
  setInterval(() => { if (document.visibilityState === "visible" && config.email) void update(); }, 3000);
});
