export function mount({ root, state, request, exit }) {
  const item = id => root.querySelector(`#${id}`);
  const status = item("admin-status");
  const accounts = item("accounts");
  const access = item("access");
  const bandwidth = item("bandwidth");
  const accountLink = item("accounts-link");
  const certificateLink = item("certificate-link");
  const bandwidthLink = item("bandwidth-link");
  const runtimeLink = item("runtime-link");
  let refreshTimer;
  const configLink = item("config-link");
  const configForm = item("config-form");
  let configInputs = [];
  const bandwidthForm = item("bandwidth-form");
  const nodePicker = bandwidthForm.elements.id;
  const combo = item("node-combo");
  const trigger = item("node-trigger");
  const options = item("node-options");
  let nodes = [];
  item("fingerprint").textContent = state.fingerprint;

  function notify(text, error = false) {
    status.textContent = text;
    status.hidden = !text;
    status.toggleAttribute("data-error", error);
  }

  function choose(selected) {
    clearTimeout(refreshTimer);
    if (selected !== "runtime") item("runtime-key").value = "";
    if (selected !== "config") item("config-key").value = "";
    if (selected !== "bandwidth") closeOptions();
    for (const [panel, link] of [[accounts, accountLink], [access, certificateLink], [bandwidth, bandwidthLink],
      [item("config"), configLink], [item("runtime"), runtimeLink]]) {
      panel.hidden = panel.id !== selected;
      link.hidden = false;
      if (panel.hidden) link.removeAttribute("aria-current");
      else link.setAttribute("aria-current", "location");
    }
    item("workspace-title").textContent =
      { accounts: OsmiumUI.text('markupworkspace3'), bandwidth: OsmiumUI.text('markupworkspace4'), config: OsmiumUI.text('markupworkspace5'), runtime: OsmiumUI.text('markupworkspace6'), access: OsmiumUI.text('markupworkspace7') }[selected];
  }

  function showBandwidth() {
    const node = nodes.find(item => item.id === nodePicker.value);
    bandwidthForm.hidden = !node;
    item("bandwidth-empty").hidden = Boolean(node);
    if (!node) return;
    item("node-value").textContent = node.name;
    for (const option of options.children) option.setAttribute("aria-selected", String(option.dataset.id === node.id));
    bandwidthForm.elements.uploadLimitMbps.value = node.uploadLimitMbps;
    bandwidthForm.elements.downloadLimitMbps.value = node.downloadLimitMbps;
    const rate = (node.outBps / 1_000_000).toLocaleString(OsmiumUI.locale, { maximumFractionDigits: 2 });
    const live = node.applied ? OsmiumUI.text('workspace1') : node.online ? OsmiumUI.text('workspace2') : OsmiumUI.text('workspace3');
    item("bandwidth-usage").textContent = OsmiumUI.text('workspace4', rate, live);
  }

  function closeOptions(restore = false) {
    options.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus();
  }

  function openOptions(last = false) {
    if (!options.children.length) return;
    options.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    const chosen = options.querySelector('[aria-selected="true"]');
    (chosen ?? (last ? options.lastElementChild : options.firstElementChild)).focus();
  }

  trigger.onclick = () => options.hidden ? openOptions() : closeOptions();
  trigger.onkeydown = event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    openOptions(event.key === "ArrowUp");
  };
  options.onkeydown = event => {
    const from = event.target;
    const destinations = { ArrowDown: from.nextElementSibling ?? options.firstElementChild,
      ArrowUp: from.previousElementSibling ?? options.lastElementChild,
      Home: options.firstElementChild, End: options.lastElementChild };
    if (event.key === "Escape") {
      event.preventDefault();
      closeOptions(true);
    } else if (event.key === "Tab") {
      closeOptions(true);
    } else if (destinations[event.key]) {
      event.preventDefault();
      destinations[event.key].focus();
    }
  };
  root.addEventListener("pointerdown", event => {
    if (!options.hidden && !combo.contains(event.target)) closeOptions();
  });

  async function loadBandwidth() {
    const response = await request("/api/bandwidth");
    const result = await response.json();
    nodes = result.nodes;
    const previous = nodePicker.value;
    closeOptions();
    nodePicker.replaceChildren(...nodes.map(node => new Option(node.name, node.id)));
    options.replaceChildren(...nodes.map(node => {
      const option = document.createElement("button");
      option.className = "combo-option";
      option.type = "button";
      option.tabIndex = -1;
      option.dataset.id = node.id;
      option.setAttribute("role", "option");
      option.textContent = node.name;
      option.onclick = () => {
        nodePicker.value = node.id;
        showBandwidth();
        closeOptions(true);
      };
      return option;
    }));
    if (nodes.some(node => node.id === previous)) nodePicker.value = previous;
    item("queue-count").textContent = OsmiumUI.text('workspace5', result.queueCount);
    showBandwidth();
  }

  async function loadConfig() {
    const { fields } = await (await request("/api/config")).json();
    const container = item("config-fields");
    configInputs = fields.map(field => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      label.textContent = OsmiumUI.text(field.key) || field.label;
      const boolean = field.kind === "boolean";
      const numeric = field.kind === "integer" || field.kind === "port";
      input.type = boolean ? "checkbox" : numeric ? "number" : field.kind === "secret" ? "password" : "text";
      if (boolean) {
        input.checked = field.value;
        label.className = "config-toggle";
      } else if (numeric) {
        input.value = field.value;
        input.min = field.kind === "port" ? 1 : 0;
        input.max = field.kind === "port" ? 65535 : 1000000;
        input.required = true;
      } else {
        input.value = field.value ?? "";
        input.maxLength = 512;
        input.autocomplete = "off";
      }
      label.append(input);
      if (field.kind === "secret" && field.configured) {
        input.placeholder = OsmiumUI.text('workspace6');
        const clear = document.createElement("input");
        clear.type = "checkbox";
        const clearLabel = document.createElement("label");
        clearLabel.className = "config-toggle";
        clearLabel.textContent = OsmiumUI.text('workspace7');
        clearLabel.append(clear);
        const wrapper = document.createElement("div");
        wrapper.append(label, clearLabel);
        return { field, input, label: wrapper, clear };
      }
      return { field, input, label };
    });
    container.replaceChildren(...configInputs.map(entry => entry.label));
    configForm.hidden = false;
  }

  async function post(path, input = {}) {
    const response = await request("/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input)
    });
    return response.json();
  }

  async function perform(button, operation) {
    button.disabled = true;
    notify("");
    try {
      await operation();
    } catch (error) {
      if (error.message === "AP-401") exit();
      else notify(OsmiumUI.text('workspace8', /^AP-\d{3}$/.test(error?.message) ? error.message : "AP-000"), true);
    } finally {
      button.disabled = false;
      if (button.form?.id === "runtime-form") updateRuntimeActions();
    }
  }

  accountLink.onclick = event => { event.preventDefault(); choose("accounts"); };
  certificateLink.onclick = event => { event.preventDefault(); choose("access"); };
  bandwidthLink.onclick = event => {
    event.preventDefault();
    choose("bandwidth");
    const refresh = item("bandwidth-refresh");
    if (!refresh.disabled) void perform(refresh, loadBandwidth);
  };
  item("bandwidth-refresh").onclick = event => void perform(event.currentTarget, loadBandwidth);
  bandwidthForm.onsubmit = event => {
    event.preventDefault();
    const id = nodePicker.value;
    const uploadLimitMbps = bandwidthForm.elements.uploadLimitMbps.valueAsNumber;
    const downloadLimitMbps = bandwidthForm.elements.downloadLimitMbps.valueAsNumber;
    void perform(event.submitter, async () => {
      await post("bandwidth", { id, uploadLimitMbps, downloadLimitMbps });
      await loadBandwidth();
      notify(OsmiumUI.text('workspace9'));
    });
  };
  configLink.onclick = event => {
    event.preventDefault();
    choose("config");
    if (!configForm.hidden) return;
    void perform(configLink, loadConfig);
  };
  const runtimeForm = item("runtime-form");
  let runState;
  function updateRuntimeActions() {
    runtimeForm.querySelector('[value="apply"]').disabled = !runState?.signatureReady || runState.phase !== "idle";
    runtimeForm.querySelector('[value="rollback"]').disabled = !runState?.previous || !["idle", "probation"].includes(runState.phase);
  }
  const events = {
    baseline: OsmiumUI.text('workspace10'), checking: OsmiumUI.text('workspace11'), canary: OsmiumUI.text('workspace12'), switched: OsmiumUI.text('workspace13'),
    committed: OsmiumUI.text('workspace14'), rejected: OsmiumUI.text('workspace15'), automatic_rollback: OsmiumUI.text('workspace16'), manual_rollback: OsmiumUI.text('workspace17'),
    restored: OsmiumUI.text('workspace18'), recovered: OsmiumUI.text('workspace19'), uncommitted: OsmiumUI.text('workspace20'),
    settings: OsmiumUI.text('workspace21'), settings_rejected: OsmiumUI.text('workspace22'), reloaded: OsmiumUI.text('workspace23'), tls_reloaded: OsmiumUI.text('workspace24'),
    tls_rejected: OsmiumUI.text('workspace25'), reload_failed: OsmiumUI.text('workspace26'), rollback_failed: OsmiumUI.text('workspace27'), started: OsmiumUI.text('workspace28'),
    persistence_failed: OsmiumUI.text('workspace29'), health_failed: OsmiumUI.text('workspace30')
  };
  async function loadRuntime() {
    clearTimeout(refreshTimer);
    const info = await (await request("/api/runtime")).json();
    if (!root.isConnected || item("runtime").hidden) return;
    const { metrics, config, phase } = info;
    item("runtime-version").textContent = OsmiumUI.text('workspace32', info.current.slice(0, 12), info.previous ? ' ' + OsmiumUI.text('workspace31', info.previous.slice(0, 12)) : "");
    item("runtime-phase").textContent = (info.signatureReady ? "" : OsmiumUI.text('workspace33') + ' ') +
      (phase === "probation" ? OsmiumUI.text('workspace34', info.remaining) :
        phase === "rolling_back" ? OsmiumUI.text('workspace35') : events[info.lastEvent] ?? info.lastEvent);
    item("runtime-metrics").textContent = OsmiumUI.text('workspace36', metrics.devices, metrics.sessions, metrics.nodes, metrics.failures, metrics.requests);
    item("runtime-config").textContent = (config.rejected ? OsmiumUI.text('workspace37') : OsmiumUI.text('workspace38', config.version)) +
      (config.pendingRestart.length ? ' ' + OsmiumUI.text('workspace39', config.pendingRestart.join(", ")) : "");
    runState = info;
    updateRuntimeActions();
    item("runtime-events").replaceChildren(...info.events.map(row => {
      const line = document.createElement("p");
      line.textContent = new Date(row.at).toLocaleString(OsmiumUI.locale) + " - " + (events[row.kind] ?? row.kind) +
        " - " + row.revision.slice(0, 12) + (row.details ? " - " + row.details : "");
      return line;
    }));
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (root.isConnected && !item("runtime").hidden) void perform(item("runtime-refresh"), loadRuntime);
    }, phase === "idle" ? 5000 : 1200);
  }
  runtimeLink.onclick = event => {
    event.preventDefault();
    choose("runtime");
    void perform(item("runtime-refresh"), loadRuntime);
  };
  item("runtime-refresh").onclick = event => void perform(event.currentTarget, loadRuntime);
  runtimeForm.onsubmit = event => {
    event.preventDefault();
    const action = event.submitter.value;
    const file = item("runtime-file").files[0];
    if (action === "apply" && (!file || file.size > 8 * 1024 * 1024)) return notify(OsmiumUI.text('workspace40'), true);
    if (action === "rollback" && !confirm(OsmiumUI.text('workspace41'))) return;
    const verification = item("runtime-key").value;
    item("runtime-key").value = "";
    void perform(event.submitter, async () => {
      await request("/api/runtime/" + action, { method: "POST", headers: {
        "Content-Type": "application/octet-stream", "X-Osmium-Verification": verification
      }, body: action === "apply" ? file : null });
      item("runtime-file").value = "";
      notify(OsmiumUI.text('workspace42'));
      await loadRuntime();
    });
  };
  configForm.onsubmit = event => {
    event.preventDefault();
    const key = item("config-key");
    const verificationKey = key.value;
    key.value = "";
    const values = {};
    for (const { field, input, clear } of configInputs) {
      if (field.kind === "secret" && !input.value && !clear?.checked) continue;
      const value = field.kind === "boolean" ? input.checked :
        input.type === "number" ? input.valueAsNumber : clear?.checked ? "" : input.value;
      if (String(value) !== String(field.value)) values[field.key] = value;
    }
    void perform(event.submitter, async () => {
      await post("config", { values, verificationKey });
      await loadConfig();
      notify(OsmiumUI.text('workspace43'));
    });
  };
  item("create-form").onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form));
    void perform(event.submitter, async () => {
      form.elements.password.value = "";
      const { email } = await post("contributors", input);
      form.reset();
      notify(OsmiumUI.text('workspace44', email));
    });
  };
  item("leave").onclick = () => {
    clearTimeout(refreshTimer);
    exit();
  };
  choose("accounts");
}
