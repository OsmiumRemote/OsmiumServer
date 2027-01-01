import { button, element, field, notice } from "./common.js";
import { check, displayDate, form, section, select, textarea } from "./forms.js";

const platformNames = { windows: "Windows", android: "Android", macos: "macOS", ios: "iOS", linux: "Linux", harmonyos: "HarmonyOS" };
const packageFields = {
  windows: [["installer", OsmiumUI.text('publishing1')], ["portable", OsmiumUI.text('publishing2')]],
  android: [["apk", "APK"]],
  macos: [["dmg", "DMG"], ["pkg", "PKG"]],
  ios: [["ipa", "IPA"]],
  linux: [["deb", "DEB"]],
  harmonyos: [["hap", "HAP"], ["app", "APP"]]
};
export const kinds = { version: OsmiumUI.text('publishing3'), limits: OsmiumUI.text('publishing4'), routes: OsmiumUI.text('publishing5'), message: OsmiumUI.text('publishing6'), upload: OsmiumUI.text('publishing7') };
const versionPattern = "[0-9]+\\.[0-9]+\\.[0-9]+(?:\\.[0-9]+)?";
const limitedVersionPattern = "(?:0|[1-9][0-9]{0,8})(?:\\.(?:0|[1-9][0-9]{0,8})){2,3}";
const maxBlockedVersions = 64;

function platformOptions(state) {
  return Object.keys(state.manifests).filter(platform => platform in platformNames)
    .map(platform => [platform, platformNames[platform]]);
}

function hasArchitectureLinks(platform) {
  return platform === "windows" || platform === "linux";
}

function usesBuildNumber(platform) {
  return platform === "android" || platform === "ios" || platform === "harmonyos" || platform === "macos";
}

function installerChecksum(label, prefix, release) {
  const fieldRow = field(OsmiumUI.text('publishing8', label), prefix + "installerSha256", {
    maxlength: 64, pattern: "[a-fA-F0-9]{64}", value: release?.installerSha256 ?? "",
    placeholder: OsmiumUI.text('publishing9')
  });
  const digest = fieldRow.querySelector("input");
  const source = element("input", { type: "file", accept: ".exe", hidden: true });
  const choose = button(OsmiumUI.text('publishing10'), () => source.click());
  let generation = 0;
  function clear() {
    generation++;
    digest.value = "";
    digest.setCustomValidity("");
    choose.disabled = false;
  }
  digest.oninput = () => digest.setCustomValidity("");
  source.onchange = async () => {
    const file = source.files?.[0];
    if (!file) return;
    source.value = "";
    clear();
    const id = generation;
    choose.disabled = true;
    digest.setCustomValidity(OsmiumUI.text('publishing11'));
    try {
      if (!file.name.toLowerCase().endsWith(".exe") || !file.size || file.size > 400000000) throw new Error();
      const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      if (id !== generation) return;
      digest.value = [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, "0")).join("");
      digest.setCustomValidity("");
    } catch {
      if (id !== generation) return;
      digest.setCustomValidity(OsmiumUI.text('publishing12'));
      digest.reportValidity();
    } finally {
      if (id === generation) choose.disabled = false;
    }
  };
  return { control: element("div", {}, fieldRow, source, choose), clear };
}

function versionInputs(platform, release = {}, showPolicy = false) {
  const architectureLinks = hasArchitectureLinks(platform);
  const downloadFields = [];
  for (const [name, title] of packageFields[platform]) {
    const separator = platform === "linux" ? " " : "";
    const label = OsmiumUI.text('publishing13', title);
    downloadFields.push(field(architectureLinks ? `x64${separator}${label}` : label, name,
      { type: "url", maxlength: 4096, value: release.downloads?.[name] ?? "" }));
    if (architectureLinks) {
      downloadFields.push(field(`ARM64${separator}${label}`, "arm_" + name,
        { type: "url", maxlength: 4096, value: release.arm64?.downloads?.[name] ?? "" }));
    }
  }
  const numberFields = [field(OsmiumUI.text('publishing14'), "version", { required: true, pattern: versionPattern, value: release.version ?? "" })];
  if (usesBuildNumber(platform)) numberFields.push(field(
    platform === "macos" ? OsmiumUI.text('publishing15') : OsmiumUI.text('publishing16', platformNames[platform]), "versionCode",
    { type: "number", min: 1, max: 2147483647, step: 1, value: release.versionCode ?? "", required: platform !== "macos" }));
  const installerControls = [];
  if (platform === "windows") {
    if (showPolicy) installerControls.push(check(OsmiumUI.text('publishing17'), "chunkUpdates", release.chunkUpdates === true));
    const hashes = [["x64", "", release], ["ARM64", "arm_", release.arm64]].map(([label, prefix, data]) => {
      const hash = installerChecksum(label, prefix, data);
      const link = downloadFields.find(row => row.querySelector("input").name === prefix + "installer");
      link.querySelector("input").addEventListener("input", hash.clear);
      return hash.control;
    });
    installerControls.push(element("p", { className: "muted" },
      OsmiumUI.text('publishing18')),
      element("div", { className: "field-grid" }, hashes));
  }
  return [element("div", { className: "field-grid" }, numberFields), element("div", { className: "field-grid" }, downloadFields),
    ...installerControls,
    ...noteFields(release.notes)];
}

function noteFields(notes = {}) {
  const primary = new Set([OsmiumUI.locale, "zh-CN", "en-US"]);
  const order = new Set([...primary, ...Object.keys(OsmiumUI.languages)]);
  return Array.from(order, tag => {
    const alias = tag === "zh-CN" ? "zh" : tag === "en-US" ? "en" : tag;
    const value = notes?.[tag] ?? notes?.[alias] ?? "";
    const label = OsmiumUI.text("notes") + " - " + OsmiumUI.languages[tag];
    const options = { name: "notes_" + tag, maxlength: 12000, lang: tag };
    if (primary.has(tag)) return textarea(label, options.name, value, options);
    const input = element("textarea", { ...options, rows: 4, "aria-label": label, value });
    return element("details", { open: Boolean(value) }, element("summary", {}, label), input);
  });
}

function releaseFrom(platform, values) {
  const notes = {};
  for (const tag of Object.keys(OsmiumUI.languages)) {
    const value = values.get("notes_" + tag);
    if (value || tag === "zh-CN" || tag === "en-US") notes[tag] = value ?? "";
  }
  const output = { version: values.get("version"), notes, downloads: {} };
  for (const [name] of packageFields[platform]) {
    if (values.get(name)?.trim()) output.downloads[name] = values.get(name).trim();
  }
  if (usesBuildNumber(platform) && values.get("versionCode")) output.versionCode = Number(values.get("versionCode"));
  if (hasArchitectureLinks(platform)) {
    output.arm64 = { downloads: {} };
    for (const [name] of packageFields[platform]) {
      if (values.get("arm_" + name)?.trim()) output.arm64.downloads[name] = values.get("arm_" + name).trim();
    }
  }
  if (platform === "windows") {
    for (const [prefix, source] of [["", output], ["arm_", output.arm64]]) {
      const digest = values.get(prefix + "installerSha256")?.trim();
      if (digest && source.downloads.installer) source.installerSha256 = digest.toLowerCase();
    }
  }
  return output;
}

export function versionPage(state, action, submit, artifact) {
  const platformField = select(OsmiumUI.text('publishing21'), "platform", platformOptions(state), artifact?.platform);
  const picker = platformField.querySelector("select");
  platformField.classList.add("narrow");
  const editor = element("div");
  function edit() {
    const platform = picker.value;
    const record = state.manifests[platform];
    let release = record.value ?? {};
    const uploaded = artifact?.platform === platform ? artifact : null;
    if (uploaded) {
      const current = release.version === uploaded.version ? release : {};
      // A matching short version does not prove that a second Mac package is the same build.
      const downloads = platform === "macos" ? {} : { ...current.downloads };
      downloads[uploaded.kind] = uploaded.urls[0];
      release = { ...current, version: uploaded.version, downloads };
      if (platform === "macos") delete release.versionCode;
    }
    const controls = versionInputs(platform, release, true);
    const editorForm = form(controls, OsmiumUI.text('publishing22'), (_, values) => {
      const value = releaseFrom(platform, values);
      if (platform === "windows") value.chunkUpdates = values.has("chunkUpdates");
      return submit({ kind: "version", platform, revision: record.revision, value });
    }, action);
    if (uploaded?.urls.length > 1) {
      const source = select(OsmiumUI.text('publishing23'), "publishedUrl", uploaded.urls.map(url => [url, url]));
      source.querySelector("select").onchange = event => { editorForm.elements.namedItem(uploaded.kind).value = event.target.value; };
      editorForm.prepend(source);
    }
    editor.replaceChildren(editorForm);
  }
  picker.onchange = edit;
  edit();
  return section(OsmiumUI.text('publishing24'), platformField, editor);
}

function compareVersionNumbers(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 4; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function blockedVersionLabel(rule) {
  function separator(key) {
    const word = OsmiumUI.text(key).trim();
    if (/^(zh|ja)-/.test(OsmiumUI.locale)) return word;
    return (/^[,،]/.test(word) ? "" : " ") + word + " ";
  }
  return rule.split(/\s*\|\|\s*/).map(branch => {
    const text = branch.trim();
    const bounds = /^>=\s*([vV]?[0-9.]+)\s+<=\s*([vV]?[0-9.]+)$/.exec(text)
      ?? /^([vV]?[0-9.]+)\s+-\s+([vV]?[0-9.]+)$/.exec(text);
    if (bounds) return OsmiumUI.text('publishing25', bounds[1], bounds[2]);
    return text.replace(/(>=|<=|!=|==|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).map(term => {
      if (/^[x*]$/i.test(term)) return OsmiumUI.text('publishing26');
      const family = /^([vV]?\d+(?:\.\d+){0,2})(?:\.[x*])+$/i.exec(term);
      if (family) return OsmiumUI.text('publishing27', family[1]);
      const comparison = /^(>=|<=|!=|==|>|<|=)([vV]?\d+(?:\.\d+){0,3})$/.exec(term);
      if (!comparison) return term;
      const [, operator, version] = comparison;
      return {
        ">=": OsmiumUI.text('publishing28', version), "<=": OsmiumUI.text('publishing29', version), "!=": OsmiumUI.text('publishing30', version),
        ">": OsmiumUI.text('publishing31', version), "<": OsmiumUI.text('publishing32', version), "=": version, "==": version
      }[operator];
    }).join(separator('publishing33'));
  }).join(separator('publishing34'));
}

export function limitsPage(state, action, submit) {
  const { value, revision } = state.limits;
  const blocked = [...value.blocked];
  const fieldOptions = { pattern: limitedVersionPattern, maxlength: 39, autocomplete: "off" };
  const type = select(OsmiumUI.text('publishing35'), "type", [["single", OsmiumUI.text('publishing36')], ["range", OsmiumUI.text('publishing37')]]);
  const picker = type.querySelector("select");
  const exact = field(OsmiumUI.text('publishing14'), "exact", { ...fieldOptions, required: true, placeholder: OsmiumUI.text('publishing38') });
  const from = field(OsmiumUI.text('publishing39'), "from", fieldOptions);
  const through = field(OsmiumUI.text('publishing40'), "through", fieldOptions);
  const inputs = [exact, from, through].map(node => node.querySelector("input"));
  const [exactInput, fromInput, throughInput] = inputs;
  const hint = element("p", { className: "muted" }, OsmiumUI.text('publishing41'));
  const feedback = element("p", { className: "message", role: "status" });
  const rules = element("ul", { className: "version-limit-list", "aria-label": OsmiumUI.text('publishing42') });
  const empty = element("p", { className: "muted" }, OsmiumUI.text('publishing43'));

  function draw() {
    empty.hidden = blocked.length > 0;
    rules.replaceChildren(...blocked.map((rule, index) => element("li", { className: "row row-title" },
      element("strong", {}, blockedVersionLabel(rule)), button(OsmiumUI.text('publishing44'), () => {
        blocked.splice(index, 1);
        notice(feedback);
        draw();
      }, { className: "danger" }))));
  }

  const add = form([element("div", { className: "field-grid" }, type, exact, from, through), hint, feedback],
    OsmiumUI.text('publishing45'), (_, values) => {
      const start = String(values.get("from") ?? "");
      const end = String(values.get("through") ?? "");
      let rule = String(values.get("exact") ?? "");
      if (picker.value === "range") {
        if (!start && !end) return notice(feedback, OsmiumUI.text('publishing46'), true);
        const order = start && end ? compareVersionNumbers(start, end) : null;
        if (order > 0) return notice(feedback, OsmiumUI.text('publishing47'), true);
        rule = order === 0 ? start : [start && `>=${start}`, end && `<=${end}`].filter(Boolean).join(" ");
      }
      if (blocked.includes(rule)) return notice(feedback, OsmiumUI.text('publishing48'), true);
      if (blocked.length >= maxBlockedVersions) return notice(feedback, OsmiumUI.text('publishing49'), true);
      blocked.push(rule);
      for (const input of inputs) input.value = "";
      notice(feedback);
      draw();
    }, action);
  add.querySelector("button").classList.remove("primary");

  function updateFields() {
    const range = picker.value === "range";
    exact.hidden = range;
    from.hidden = through.hidden = hint.hidden = !range;
    exactInput.disabled = range;
    fromInput.disabled = throughInput.disabled = !range;
    notice(feedback);
  }

  const save = form([], OsmiumUI.text('publishing50'), (_, values) => {
    const unfinished = inputs.find(input => !input.disabled && input.value);
    if (unfinished) {
      notice(feedback, OsmiumUI.text('publishing51'), true);
      unfinished.focus();
      return;
    }
    return submit({ kind: "limits", revision, value: { minimum: values.get("minimum"), blocked: [...blocked] } });
  }, action);
  save.id = "version-limits-save";
  const minimum = field(OsmiumUI.text('publishing52'), "minimum", { ...fieldOptions, value: value.minimum,
    required: true, form: save.id });
  minimum.classList.add("narrow");
  picker.onchange = updateFields;
  updateFields();
  draw();
  return section(OsmiumUI.text('publishing53'), minimum, element("h3", {}, OsmiumUI.text('publishing42')), add, empty, rules, save);
}

export function routePage(state, action, submit) {
  const routes = structuredClone(state.routes.value);
  const rows = element("div", { className: "rows" });
  const editor = element("div");
  const save = button(OsmiumUI.text('publishing54'), event => void action(event.currentTarget, () =>
    submit({ kind: "routes", revision: state.routes.revision, value: routes })), { className: "primary" });
  function edit(index = -1, platform = routes[index]?.platform || "windows") {
    const selected = routes[index];
    const matching = selected?.platform === platform ? selected : null;
    const platformField = select(OsmiumUI.text('publishing21'), "platform", platformOptions(state), platform);
    platformField.querySelector("select").onchange = event => edit(index, event.target.value);
    const arches = hasArchitectureLinks(platform) ? [["any", OsmiumUI.text('publishing55')], ["x64", "x64"], ["arm64", "ARM64"]] : [["any", OsmiumUI.text('publishing55')]];
    editor.replaceChildren(element("h3", {}, index < 0 ? OsmiumUI.text('publishing56') : OsmiumUI.text('publishing57')), form([
      element("div", { className: "field-grid" }, platformField, select(OsmiumUI.text('publishing58'), "arch", arches, matching?.arch),
        field(OsmiumUI.text('publishing39'), "from", { pattern: versionPattern, value: matching?.from ?? "" }),
        field(OsmiumUI.text('publishing40'), "through", { pattern: versionPattern, value: matching?.through ?? "" })),
      platform === "windows" ? check(OsmiumUI.text('publishing59'), "fullPackageOnly", matching?.release.fullPackageOnly) : null,
      ...versionInputs(platform, matching?.release ?? state.manifests[platform].value ?? {})
    ], OsmiumUI.text('publishing60'), (_, values) => {
      const next = { platform, arch: values.get("arch"), from: values.get("from"), through: values.get("through"), release: releaseFrom(platform, values) };
      if (values.has("fullPackageOnly")) next.release.fullPackageOnly = true;
      if (index < 0) routes.push(next);
      else routes[index] = next;
      editor.replaceChildren();
      draw();
    }, action), button(OsmiumUI.text('publishing61'), () => editor.replaceChildren()));
  }
  function draw() {
    rows.replaceChildren(...routes.map((rule, index) => element("div", { className: "row" },
      element("div", { className: "row-title" }, element("strong", {}, `${platformNames[rule.platform]} / ${rule.arch}`),
        element("span", {}, OsmiumUI.text('publishing64', rule.from || OsmiumUI.text('publishing62'), rule.through || OsmiumUI.text('publishing62'), rule.release.version, rule.release.fullPackageOnly ? OsmiumUI.text('publishing63') : ""))),
      element("div", { className: "actions" }, button(OsmiumUI.text('publishing65'), () => edit(index)),
        button(OsmiumUI.text('publishing66'), () => {
          [routes[index - 1], routes[index]] = [routes[index], routes[index - 1]];
          editor.replaceChildren();
          draw();
        }, { disabled: index === 0 }), button(OsmiumUI.text('publishing44'), () => {
          routes.splice(index, 1);
          editor.replaceChildren();
          draw();
        }, { className: "danger" })))));
    if (!routes.length) rows.append(element("p", { className: "muted" }, OsmiumUI.text('publishing67')));
    add.disabled = routes.length >= 16;
  }
  const add = button(OsmiumUI.text('publishing56'), () => edit());
  draw();
  return section(OsmiumUI.text('publishing68'), element("p", { className: "muted" }, OsmiumUI.text('publishing69')),
    rows, element("div", { className: "actions" }, add, save), editor);
}

export async function messagePage(api, action, submit) {
  const editor = element("div");
  const rows = element("div", { className: "rows" });

  function edit(item) {
    const fields = [
      field(OsmiumUI.text('publishing70'), "title", { required: true, maxlength: 120, value: item?.title ?? "" }),
      textarea(OsmiumUI.text('publishing71'), "markdown", item?.markdown ?? "", { required: true, maxlength: 12000 })
    ];
    if (item) fields.push(button(OsmiumUI.text('publishing61'), () => edit()));
    editor.replaceChildren(section(item ? OsmiumUI.text('publishing72') : OsmiumUI.text('publishing73'), form(fields, item ? OsmiumUI.text('publishing74') : OsmiumUI.text('publishing75'),
      (_, values) => submit({ kind: "message", value: {
        ...(item && { id: item.id, revision: item.revision }),
        action: item ? "edit" : "create",
        title: values.get("title"), markdown: values.get("markdown")
      } }), action)));
  }

  async function load(before) {
    const page = await api(before ? `messages?before=${before}` : "messages");
    const cards = page.items.map(item => element("div", { className: "row" },
      element("div", { className: "row-title" }, element("strong", {}, item.title),
        element("span", {}, displayDate(item.publishedAt)), element("span", {}, item.enabled ? OsmiumUI.text('publishing76') : OsmiumUI.text('publishing77'))),
      element("p", {}, item.preview),
      element("div", { className: "actions" }, button(OsmiumUI.text('publishing65'), event => void action(event.currentTarget, async () => {
        edit(await api(`messages/detail?id=${item.id}`));
        editor.querySelector("input").focus();
      })), button(item.enabled ? OsmiumUI.text('publishing78') : OsmiumUI.text('publishing79'), event => void action(event.currentTarget, () =>
        submit({ kind: "message", value: {
          action: "visibility", id: item.id, revision: item.revision, enabled: !item.enabled
        } }))))));
    if (!cards.length) cards.push(element("p", { className: "muted" }, OsmiumUI.text('publishing80')));
    const pagination = element("div", { className: "actions" });
    if (before) pagination.append(button(OsmiumUI.text('publishing81'), event => void action(event.currentTarget, () => load())));
    if (page.nextBefore) pagination.append(button(OsmiumUI.text('publishing82'), event => void action(event.currentTarget, () => load(page.nextBefore))));
    rows.replaceChildren(...cards, pagination);
  }

  edit();
  await load();
  return [editor, section(OsmiumUI.text('publishing83'), rows)];
}
