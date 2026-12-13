export function mount({ root, state, request, exit }) {
  const item = id => root.querySelector(`#${id}`);
  const status = item("admin-status");
  const token = item("generated");
  const accounts = item("accounts");
  const access = item("access");
  const bandwidth = item("bandwidth");
  const accountLink = item("accounts-link");
  const tokenLink = item("token-link");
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
  let needsRotation = state.needsRotation;

  function notify(text, error = false) {
    status.textContent = text;
    status.hidden = !text;
    status.toggleAttribute("data-error", error);
  }

  function clearToken() {
    token.value = "";
    item("new-token").hidden = true;
  }

  function choose(section) {
    clearTimeout(refreshTimer);
    const selected = needsRotation ? "access" : section;
    if (selected !== "runtime") item("runtime-key").value = "";
    if (selected !== "access") clearToken();
    if (selected !== "bandwidth") closeOptions();
    for (const [panel, link] of [[accounts, accountLink], [access, tokenLink], [bandwidth, bandwidthLink],
      [item("config"), configLink], [item("runtime"), runtimeLink]]) {
      panel.hidden = panel.id !== selected;
      if (panel.hidden) link.removeAttribute("aria-current");
      else link.setAttribute("aria-current", "location");
    }
    item("workspace-title").textContent =
      { accounts: "贡献者账户", bandwidth: "节点带宽", config: "主服务设置", runtime: "主服务热更新", access: "管理员令牌" }[selected];
    item("rotation-required").hidden = !needsRotation;
    accountLink.hidden = needsRotation;
    bandwidthLink.hidden = needsRotation;
    configLink.hidden = needsRotation;
    runtimeLink.hidden = needsRotation;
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
    const rate = (node.outBps / 1_000_000).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
    const live = node.applied ? "已应用" : node.online ? "待应用" : "节点离线";
    item("bandwidth-usage").textContent = `当前转发 ${rate} Mbit/s - ${live}`;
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
    item("queue-count").textContent = `当前排队连接 ${result.queueCount}`;
    showBandwidth();
  }

  async function loadConfig() {
    const { fields } = await (await request("/api/config")).json();
    const container = item("config-fields");
    configInputs = fields.map(field => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      label.textContent = field.label;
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
        input.placeholder = "已配置";
        const clear = document.createElement("input");
        clear.type = "checkbox";
        const clearLabel = document.createElement("label");
        clearLabel.className = "config-toggle";
        clearLabel.textContent = "清除已保存值";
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
      else notify(`错误码 ${/^AP-\d{3}$/.test(error?.message) ? error.message : "AP-000"}`, true);
    } finally {
      button.disabled = false;
      if (button.form?.id === "runtime-form") updateRuntimeActions();
    }
  }

  accountLink.onclick = event => { event.preventDefault(); choose("accounts"); };
  tokenLink.onclick = event => { event.preventDefault(); choose("access"); };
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
      notify("带宽设置已保存");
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
    baseline: "安装基础版本", checking: "正在验证签名包", canary: "正在小流量验证", switched: "已切换，正在观察",
    committed: "更新已生效", rejected: "更新未通过检查", automatic_rollback: "自动回退", manual_rollback: "手动回退",
    restored: "已恢复上次版本", recovered: "已恢复可用版本", uncommitted: "观察期内停机，保留原版本",
    settings: "配置已更新", settings_rejected: "配置未通过检查", reloaded: "配置已重载", tls_reloaded: "证书已更新",
    tls_rejected: "证书未通过检查", reload_failed: "重载失败", rollback_failed: "回退失败", started: "运行中",
    persistence_failed: "持久化失败", health_failed: "健康检查失败"
  };
  async function loadRuntime() {
    clearTimeout(refreshTimer);
    const info = await (await request("/api/runtime")).json();
    if (!root.isConnected || item("runtime").hidden) return;
    const { metrics, config, phase } = info;
    item("runtime-version").textContent = "当前版本 " + info.current.slice(0, 12) +
      (info.previous ? "  上一版 " + info.previous.slice(0, 12) : "");
    item("runtime-phase").textContent = (info.signatureReady ? "" : "未设置验签公钥 - ") +
      (phase === "probation" ? "正在观察，剩余" + info.remaining + "秒" :
        phase === "rolling_back" ? "正在回退" : events[info.lastEvent] ?? info.lastEvent);
    item("runtime-metrics").textContent = "在线设备 " + metrics.devices + " - 远控会话 " + metrics.sessions +
      " - 在线节点 " + metrics.nodes + " - 请求失败 " + metrics.failures + "/" + metrics.requests;
    item("runtime-config").textContent = (config.rejected ? "配置有误，沿用上次配置" : "配置修订 " + config.version) +
      (config.pendingRestart.length ? " - 需重启生效 " + config.pendingRestart.join(", ") : "");
    runState = info;
    updateRuntimeActions();
    item("runtime-events").replaceChildren(...info.events.map(row => {
      const line = document.createElement("p");
      line.textContent = new Date(row.at).toLocaleString() + " - " + (events[row.kind] ?? row.kind) +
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
    if (action === "apply" && (!file || file.size > 8 * 1024 * 1024)) return notify("请选择8MB以内的签名包", true);
    if (action === "rollback" && !confirm("确认回退主服务到上一版？")) return;
    const verification = item("runtime-key").value;
    item("runtime-key").value = "";
    void perform(event.submitter, async () => {
      await request("/api/runtime/" + action, { method: "POST", headers: {
        "Content-Type": "application/octet-stream", "X-Osmium-Verification": verification
      }, body: action === "apply" ? file : null });
      item("runtime-file").value = "";
      notify("已提交，请查看运行状态");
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
      notify("配置已保存并生效");
    });
  };
  item("rotate").onclick = event => void perform(event.currentTarget, async () => {
    clearToken();
    const data = await post("rotate");
    needsRotation = false;
    choose("access");
    token.value = data.token;
    item("new-token").hidden = false;
  });
  item("copy").onclick = event => void perform(event.currentTarget, async () => {
    await navigator.clipboard.writeText(token.value);
    notify("令牌已复制");
  });
  item("dismiss").onclick = clearToken;
  item("create-form").onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form));
    void perform(event.submitter, async () => {
      form.elements.password.value = "";
      const { email } = await post("contributors", input);
      form.reset();
      notify(`已创建 ${email}`);
    });
  };
  item("logout").onclick = event => void perform(event.currentTarget, async () => {
    await post("logout");
    clearToken();
    exit();
  });
  choose(needsRotation ? "access" : "accounts");
}
