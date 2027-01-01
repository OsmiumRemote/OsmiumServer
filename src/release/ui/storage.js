import { api, button, element, field, verifyPublication } from "./common.js";
import { displayDate, form, lines, section, select, textarea } from "./forms.js";

export const statuses = { pending: OsmiumUI.text('storage1'), queued: OsmiumUI.text('storage2'), uploading: OsmiumUI.text('storage3'), applied: OsmiumUI.text('storage4'), rejected: OsmiumUI.text('storage5'),
  evicted: OsmiumUI.text('storage6'), expired: OsmiumUI.text('storage7'), interrupted: OsmiumUI.text('storage8'), failed: OsmiumUI.text('storage9') };

const sizeText = size => `${(size / 1_000_000).toLocaleString(OsmiumUI.locale, { maximumFractionDigits: 2 })} MB`;
const updatesRoot = "osmium-updates/";
const mobileUploads = [
  { platform: "android", title: OsmiumUI.text('storage10'), file: OsmiumUI.text('storage11'), accept: ".apk" },
  { platform: "macos", title: OsmiumUI.text('storage12'), file: OsmiumUI.text('storage13'), accept: ".dmg,.pkg" }
];

export function artifactVersionLink(id) {
  return element("a", { href: "#versions?artifact=" + encodeURIComponent(id) }, OsmiumUI.text('storage14'));
}

function links(urls) {
  return element("ul", { className: "links" }, (urls ?? []).map(url => element("li", {},
    element("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, url))));
}

async function digest(blob) {
  const checksum = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(checksum), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sendChunk(ticket, file, offset, progress) {
  const part = file.slice(offset, offset + ticket.chunkSize);
  const checksum = ticket.uploadUrl ? await digest(part) : null;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", ticket.uploadUrl ?? "/release/api/upload/chunk");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Release-Upload", ticket.id);
    xhr.setRequestHeader("X-Release-Offset", String(offset));
    if (checksum) {
      xhr.setRequestHeader("Authorization", "Bearer " + ticket.capability);
      xhr.setRequestHeader("X-Release-SHA256", checksum);
    }
    xhr.responseType = "json";
    xhr.timeout = 90_000;
    xhr.upload.onprogress = event => progress(offset + event.loaded);
    xhr.onload = () => {
      if (xhr.status === 200 && xhr.response?.ok) resolve(xhr.response.data);
      else reject(new Error(xhr.response?.code || "RP-" + xhr.status));
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = () => reject(new Error("RP-000"));
    xhr.send(part);
  });
}

export function watchProgress(id, draw, active) {
  async function poll() {
    if (!active()) return;
    try {
      const value = await api("requests/progress?id=" + encodeURIComponent(id));
      if (!active()) return;
      draw(value);
      if (["pending", "queued", "uploading"].includes(value.status)) {
        setTimeout(poll, value.status === "pending" ? 6000 : 1000);
      }
    } catch (error) { draw({ status: "failed", result: { code: error.message } }); }
  }
  void poll();
}

export function storagePage(state, action, showMessage, isAdmin) {
  const browseFields = element("div", { className: "section-body" });
  const writeGrants = state.grants.filter(grant => grant.mode === "write");
  const generalGrants = writeGrants.filter(grant => !grant.prefix.startsWith(updatesRoot));
  const mayUpload = directory => {
    const path = updatesRoot + directory;
    return isAdmin || writeGrants.some(grant => path.startsWith(grant.prefix) || grant.prefix.startsWith(path));
  };
  const uploadSections = isAdmin || generalGrants.length ? [makeUpload()] : [];
  const packageSections = state.windowsUpdates ? ["x64", "arm64"].filter(arch => mayUpload(`windows/${arch}/`))
    .map(arch => makeUpload({ arch })) : [];
  const mobileSections = state.mobileArtifacts ? mobileUploads.filter(item => mayUpload(item.platform + "/"))
    .map(artifact => makeUpload({ artifact })) : [];
  const browsing = isAdmin || state.grants.length ? section(OsmiumUI.text('storage15'), makeBrowser(), browseFields) :
    section(OsmiumUI.text('storage15'), element("p", { className: "muted" }, OsmiumUI.text('storage16')));
  return [...packageSections, ...mobileSections, ...uploadSections, browsing];

  function makeUpload({ arch, artifact } = {}) {
    const versioned = arch || artifact;
    const fileField = field(arch ? OsmiumUI.text('storage17') : artifact?.file ?? OsmiumUI.text('storage18'), "file", { type: "file", required: true,
      accept: arch ? ".zip,application/zip" : artifact?.accept });
    const fileInput = fileField.querySelector("input");
    const objectField = versioned ? field(OsmiumUI.text('publishing14'), "version", { maxlength: 39, required: true,
      pattern: arch ? "[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+" : "[0-9]+\\.[0-9]+\\.[0-9]+(?:\\.[0-9]+)?",
      placeholder: arch ? "1.3.1.0" : "1.3.1" }) :
      field(OsmiumUI.text('storage19'), "key", { maxlength: 512, required: true, placeholder: "releases/filename.zip" });
    const objectInput = objectField.querySelector("input");
    const preview = element("div", { className: "section-body" });
    const receivingLabel = state.uploadOrigin ? OsmiumUI.text('storage20') : OsmiumUI.text('storage21');
    const mainBar = element("progress", { "aria-label": OsmiumUI.text('storage22', receivingLabel), max: 100, value: 0 });
    const mainLabel = element("p", { className: "muted" });
    const r2Bar = element("progress", { "aria-label": OsmiumUI.text('storage23'), max: 100, value: 0 });
    const r2Label = element("p", { className: "muted" });
    const versionAction = element("div", { className: "actions" });
    const mainStage = element("div", { className: "section-body", hidden: true }, mainLabel, mainBar);
    const r2Stage = element("div", { className: "section-body", hidden: true }, r2Label, r2Bar, versionAction);
    let tracked;
    let suggestedPath;
    fileInput.onchange = () => {
      const file = fileInput.files[0];
      if (file && versioned) {
        const version = arch ? file.name.match(/(?:^|[-_])v(\d+\.\d+\.\d+\.\d+)(?:-|\.zip$)/i)?.[1] :
          file.name.match(/(?:^|[-_])v?(\d+\.\d+\.\d+(?:\.\d+)?)(?=[+-]|\.(?:apk|dmg|pkg)$)/i)?.[1];
        if (version) objectInput.value = version;
      } else if (file && (!objectInput.value || objectInput.value === suggestedPath)) {
        suggestedPath = (generalGrants[0]?.prefix ?? "") + file.name;
        objectInput.value = suggestedPath;
      }
      preview.replaceChildren();
    };
    const showLinks = result => preview.replaceChildren(element("p", {}, OsmiumUI.text('storage24')), links(result.urls));
    const previewButton = button(OsmiumUI.text('storage25'), event => {
      if (!objectInput.reportValidity()) return;
      void action(event.currentTarget, async () => showLinks(await api("r2/preview?key=" + encodeURIComponent(objectInput.value))));
    });
    const uploader = form([fileField, objectField, element("p", { className: "muted" }, OsmiumUI.text('storage26')),
      versioned ? null : element("div", { className: "actions" }, previewButton), preview, mainStage, r2Stage], OsmiumUI.text('storage27'), async () => {
      const file = fileInput.files[0];
      const key = objectInput.value;
      if (!file || file.size <= 0 || file.size > state.storage.fileLimit) throw new Error("RP-2006");
      let ticket;
      fileInput.disabled = objectInput.disabled = previewButton.disabled = true;
      tracked = undefined;
      mainStage.hidden = r2Stage.hidden = true;
      versionAction.replaceChildren();
      try {
        const target = arch ? { package: { arch, version: key, name: file.name } } : artifact ?
          { artifact: { platform: artifact.platform, version: key, name: file.name } } : { key };
        mainStage.hidden = false;
        mainBar.value = 0;
        let sha256;
        if (state.uploadOrigin) {
          mainLabel.textContent = OsmiumUI.text('storage28');
          sha256 = await digest(file);
        }
        mainLabel.textContent = OsmiumUI.text('storage29');
        const captcha = await verifyPublication(state.captchaId);
        ticket = await api("upload/start", { ...target, size: file.size, sha256, captcha });
        if (state.uploadOrigin && (ticket.uploadUrl !== state.uploadOrigin + "/release-files/upload" ||
          !/^[A-Za-z0-9_-]{43}$/.test(ticket.capability))) throw new Error("RP-2121");
        if (!state.uploadOrigin && ticket.uploadUrl) throw new Error("RP-2121");
        showLinks(ticket);
        function mainProgress(loaded) {
          mainBar.value = loaded / file.size * 100;
          mainLabel.textContent = `${receivingLabel} ${Math.floor(mainBar.value)}%（${sizeText(loaded)} / ${sizeText(file.size)}）`;
        }
        mainProgress(0);
        let result;
        for (let offset = 0; offset < file.size; offset = result.received) {
          result = await sendChunk(ticket, file, offset, mainProgress);
          if (result.received <= offset || result.received > file.size) throw new Error("RP-000");
        }
        mainProgress(file.size);
        if (ticket.uploadUrl && result?.complete) result.request = await api("upload/finish", { id: ticket.id });
        if (!result?.request) throw new Error("RP-000");
        tracked = result.request.id;
        const id = tracked;
        r2Stage.hidden = false;
        r2Bar.value = 0;
        const draw = value => {
          if (value.phase === "processing") {
            r2Bar.removeAttribute("value");
            r2Label.textContent = OsmiumUI.text('storage30');
            return;
          }
          r2Bar.value = value.status === "applied" ? 100 : (value.progress || 0) / Math.max(1, value.size || file.size) * 100;
          const invalid = arch && ["RP-2101", "RP-2102", "RP-2103"].includes(value.result?.code);
          r2Label.textContent = invalid ? OsmiumUI.text('storage31', value.result.code) :
            `${statuses[value.status] ?? value.status}${value.status === "uploading" ? ` ${Math.floor(r2Bar.value)}%` : ""}${value.result?.code ? ` ${value.result.code}` : ""}`;
          if (artifact && value.status === "applied") versionAction.replaceChildren(artifactVersionLink(id));
        };
        draw(result.request);
        watchProgress(id, draw, () => tracked === id && r2Stage.isConnected);
        showMessage(OsmiumUI.text('storage32'));
      } catch (error) {
        if (ticket) await api("upload/cancel", { id: ticket.id }).catch(() => {});
        throw error;
      } finally { fileInput.disabled = objectInput.disabled = previewButton.disabled = false; }
    }, action);
    return section(arch ? OsmiumUI.text('storage33', arch === "arm64" ? "ARM64" : "x64") : artifact?.title ?? OsmiumUI.text('storage27'), uploader);
  }

  function makeBrowser() {
    const control = isAdmin ? field(OsmiumUI.text('storage34'), "prefix", { maxlength: 512, placeholder: OsmiumUI.text('storage35') }) :
      select(OsmiumUI.text('storage36'), "prefix", state.grants.map(grant => [grant.prefix, grant.prefix]));
    return form([control], OsmiumUI.text('storage37'), (_, values) => list(values.get("prefix")), action);
  }

  async function list(prefix, cursor) {
    const result = await api("r2/objects?" + new URLSearchParams({ prefix, ...(cursor ? { cursor } : {}) }));
    const listing = result.objects.map(file => element("div", { className: "row" }, element("div", { className: "row-title" },
      element("a", { href: "/release/api/r2/download?key=" + encodeURIComponent(file.key), download: true }, file.key),
      element("span", {}, `${sizeText(file.size)} / ${displayDate(file.time)}`))));
    if (!listing.length) listing.push(element("p", { className: "muted" }, OsmiumUI.text('storage38')));
    if (result.next) listing.push(button(OsmiumUI.text('publishing82'), event => void action(event.currentTarget, () => list(prefix, result.next))));
    browseFields.replaceChildren(...listing);
  }
}

export function bindingPage(state, action, refresh) {
  const current = state.r2;
  const editor = form([
    element("div", { className: "field-grid" }, field(OsmiumUI.text('storage39'), "account", { value: current?.account ?? "", required: true, maxlength: 32 }),
      field(OsmiumUI.text('storage40'), "bucket", { value: current?.bucket ?? "", required: true, maxlength: 63 })),
    element("div", { className: "field-grid" }, field(OsmiumUI.text('storage41'), "accessKeyId",
      { required: !current, type: "password", autocomplete: "off", maxlength: 128 }), field(OsmiumUI.text('storage42'), "secretAccessKey",
      { required: !current, type: "password", autocomplete: "new-password", maxlength: 256 })),
    textarea(OsmiumUI.text('storage43'), "bases", current?.bases?.join("\n") ?? "", { required: true, maxlength: 3606 })
  ], OsmiumUI.text('storage44'), async (_, values) => {
    await api("r2/binding", { ...Object.fromEntries(values), bases: lines(values.get("bases")) });
    await refresh(OsmiumUI.text('storage45'));
  }, action);
  return section(OsmiumUI.text('storage46'), current?.updatesDirectory ?
    element("p", { className: "muted" }, OsmiumUI.text('storage47'), " ", element("code", {}, current.updatesDirectory)) : null, editor);
}
