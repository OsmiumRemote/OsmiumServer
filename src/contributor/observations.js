const observationClock = new Intl.DateTimeFormat(OsmiumUI.locale, { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" });
let shownHistory, historyNodeId;
const historyElements = ["observation-traffic", "observation-rtt", "observation-events"];

function observationChart(canvas, { now, windowMs, intervalMs, samples }, series, format) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d"), start = now - windowMs;
  ctx.scale(scale, scale);
  ctx.font = "12px Segoe UI, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillStyle = getComputedStyle(canvas).color;
  const online = samples.filter(s => s.connection === "online");
  const values = online.flatMap(sample => series.map(({ field }) => sample[field])).filter(Number.isFinite);
  if (!values.length) {
    ctx.textAlign = "center";
    ctx.fillText(OsmiumUI.text('observations1'), width / 2, height / 2);
    return;
  }
  const peak = Math.max(1, ...values), step = 10 ** Math.floor(Math.log10(peak));
  const max = Math.ceil(peak / step) * step;
  const left = ctx.measureText(format(max)).width + 12, right = width - 20, top = 18, bottom = height - 25;
  if (right <= left) return;
  const x = at => left + (at - start) / windowMs * (right - left);
  const y = value => bottom - value / max * (bottom - top);
  for (const value of [0, max / 2, max]) {
    ctx.fillText(format(value), 0, y(value));
    ctx.globalAlpha = 0.22;
    ctx.fillRect(left, y(value), right - left, 1);
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = "left";
  ctx.fillText(observationClock.format(start), left, height - 9);
  ctx.textAlign = "right";
  ctx.fillText(observationClock.format(now), right, height - 9);

  for (const { field, color, dashed } of series) {
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(dashed ? [5, 3] : []);
    let prior;
    for (const sample of samples) {
      const value = sample[field];
      if (sample.connection !== "online" || !Number.isFinite(value)) { prior = null; continue; }
      if (prior && sample.onlineSince === prior.onlineSince && sample.at - prior.at <= intervalMs * 1.8) {
        ctx.beginPath();
        ctx.moveTo(x(prior.at), y(prior[field]));
        ctx.lineTo(x(sample.at), y(value));
        ctx.stroke();
      } else {
        ctx.fillRect(x(sample.at) - 1, y(value) - 1, 2, 2);
      }
      prior = sample;
    }
  }
}

function renderObservationCharts() {
  if (!shownHistory) return;
  const ingress = getComputedStyle(document.querySelector(".chart-ingress"), "::before").color;
  const egress = getComputedStyle(document.querySelector(".chart-egress"), "::before").color;
  observationChart(get("observation-traffic"), shownHistory, [
    { field: "inBps", color: ingress }, { field: "outBps", color: egress, dashed: true }
  ], value => size(value, "bit/s"));
  observationChart(get("observation-rtt"), shownHistory, [{ field: "pingMs", color: ingress }], value => `${number.format(value)} ms`);
}

async function drawObservations(stats) {
  const select = get("observation-node"), detail = get("observation-detail"), status = get("observation-status");
  const nodes = stats.nodes;
  if (select.options.length !== nodes.length || nodes.some((node, i) =>
    select.options[i].value !== node.id || select.options[i].textContent !== node.name)) {
    const prior = select.value;
    select.replaceChildren(...nodes.map(node => Object.assign(make("option", node.name), { value: node.id })));
    select.value = nodes.some(node => node.id === prior) ? prior : nodes[0]?.id ?? "";
  }
  const node = nodes.find(node => node.id === select.value);
  select.disabled = !node;
  status.hidden = Boolean(node);
  detail.hidden = !node;
  const version = get("observation-version");
  version.hidden = !node;
  if (node) version.textContent = OsmiumUI.text('observations2', relayRevisionLabel(node));
  if (!node) { status.textContent = OsmiumUI.text('observations3'); shownHistory = null; historyNodeId = null; return; }
  if (historyNodeId !== node.id) {
    shownHistory = null;
    for (const id of historyElements) get(id).hidden = true;
  }
  const recent = node.heartbeatAt ? OsmiumUI.text('observations4', time.format(node.heartbeatAt)) : OsmiumUI.text('observations5');
  const rate = value => node.connection === "online" ? size(value, "bit/s") : "—";
  const at = node.onlineSince ? OsmiumUI.text('observations6', time.format(node.onlineSince)) : "";
  drawMetrics(get("observation-summary"), [
    [OsmiumUI.text('observations7'), connectionLabel[node.connection], recent], [OsmiumUI.text('observations8'), routeLabel(node), at],
    [OsmiumUI.text('observations9'), forwardingLabel(node), OsmiumUI.text('observations10', number.format(node.activeUsers))],
    [OsmiumUI.text('observations11'), rate(node.inBps), OsmiumUI.text('observations12', node.downloadLimitMbps)],
    [OsmiumUI.text('observations13'), rate(node.outBps), OsmiumUI.text('observations14', node.uploadLimitMbps)],
    [OsmiumUI.text('observations15'), node.pingMs === null ? "—" : `${number.format(node.pingMs)} ms`,
      OsmiumUI.text('observations16', percent(node.cpuPercent), percent(node.memoryPercent))]
  ]);
  const history = await api(`observations/${node.id}`);
  if (select.value !== node.id) return;
  shownHistory = history;
  historyNodeId = node.id;
  for (const id of historyElements) get(id).hidden = false;
  const events = history.samples.filter((sample, index, samples) => index > 0 &&
    (samples[index - 1].connection !== sample.connection || samples[index - 1].health !== sample.health));
  if (events.length) {
    table(get("observation-events"), [OsmiumUI.text('observations17'), OsmiumUI.text('observations7'), OsmiumUI.text('observations8')],
      events.slice(-10).reverse().map(sample => [time.format(sample.at), connectionLabel[sample.connection], routeLabel(sample)]));
  } else {
    get("observation-events").replaceChildren(make("p", history.samples.length ? OsmiumUI.text('observations18') : OsmiumUI.text('observations1'), "empty"));
  }
  renderObservationCharts();
}

window.addEventListener("resize", renderObservationCharts);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderObservationCharts);
