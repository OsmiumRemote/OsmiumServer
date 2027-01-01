import { api, button, byId, element, errorCode, field, notice, verifyHuman, watchDelivery } from "./common.js";

const panel = byId("auth-panel");
const status = byId("status");
const emailMode = byId("email-mode");
const passwordMode = byId("password-mode");
const redirectToApprovals = new URLSearchParams(location.search).get("next") === "approvals";
let mode = "email";
let state;
let email = "";
let challenge;
let busy = false;

const password = (name, current = false) => field(current ? OsmiumUI.text('login1') : OsmiumUI.text('login2'), name, {
  type: "password", minlength: 12, maxlength: 128, required: true,
  autocomplete: current || state.stage === "anonymous" ? "current-password" : "new-password"
});

const codeField = (text, describedBy) => field(text, "code", { inputmode: "numeric", pattern: "[0-9]{6}", maxlength: 6,
  autocomplete: "one-time-code", "aria-describedby": describedBy, required: true });

async function act(operation) {
  if (busy) return;
  busy = true;
  const controls = [...panel.querySelectorAll("button"), emailMode, passwordMode];
  for (const control of controls) control.disabled = true;
  notice(status);
  try { await operation(); }
  catch (error) { notice(status, OsmiumUI.text('login3', errorCode(error)), true); }
  finally {
    for (const control of controls) control.disabled = false;
    busy = false;
  }
}

function form(children, submit, onSubmit) {
  const node = element("form", { className: "form-stack", method: "post" }, children,
    button(submit, null, { type: "submit", className: "primary" }));
  node.onsubmit = event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(node));
    void act(() => onSubmit(data));
  };
  return node;
}

function setMode(next) {
  if (busy) return;
  email = panel.querySelector('input[name="email"]')?.value || email;
  mode = next;
  notice(status);
  render();
}

emailMode.onclick = () => setMode("email");
passwordMode.onclick = () => setMode("password");

function render() {
  byId("methods").hidden = state.stage !== "anonymous";
  if (state.stage === "ready") return location.replace(new URL("./workspace" + (redirectToApprovals ? "#approvals" : ""), import.meta.url));
  if (state.stage === "anonymous") {
    byId("title").textContent = OsmiumUI.text('markupindex3');
    emailMode.setAttribute("aria-pressed", String(mode === "email"));
    passwordMode.setAttribute("aria-pressed", String(mode === "password"));
    const emailField = field(OsmiumUI.text('login4'), "email", { type: "email", value: email, maxlength: 254, autocomplete: "username", required: true });
    const emailInput = emailField.querySelector("input");
    const fields = [emailField];
    if (mode === "email") {
      fields.push(button(OsmiumUI.text('login5'), () => {
        if (!emailInput.reportValidity()) return;
        void act(async () => {
          email = emailInput.value;
          const result = await api("auth/email", { email, captcha: await verifyHuman(state.captchaId) });
          challenge = { id: result.challenge, email: email.trim().toLowerCase() };
          notice(status, OsmiumUI.text('login6'));
          void watchDelivery(result.delivery, data => api("auth/email/delivery", data),
            () => emailInput.isConnected && challenge?.id === result.challenge &&
              emailInput.value.trim().toLowerCase() === challenge.email,
            text => notice(status, text, true));
          panel.querySelector('input[name="code"]').focus();
        });
      }, { id: "send-code" }), codeField(OsmiumUI.text('markupindex5'), "email-code-hint"),
      element("small", { id: "email-code-hint", className: "muted" }, OsmiumUI.text('login7')));
    } else fields.push(password("password"));
    panel.replaceChildren(form(fields, OsmiumUI.text('markupindex3'), async input => {
      email = input.email;
      if (mode === "email" && challenge?.email !== email.trim().toLowerCase()) throw new Error("RP-401");
      state = await api("auth/login", { ...input, method: mode, challenge: mode === "email" ? challenge.id : undefined,
        captcha: await verifyHuman(state.captchaId) });
      render();
    }));
    return;
  }
  const back = button(OsmiumUI.text('login8'), () => void act(async () => { await api("auth/logout", {}); location.reload(); }));
  if (state.stage === "password") {
    byId("title").textContent = OsmiumUI.text('login9');
    const fields = [];
    if (state.initialPassword) fields.push(password("initialPassword", true));
    fields.push(password("password"));
    panel.replaceChildren(form(fields, OsmiumUI.text('login10'), async data => {
      state = await api("auth/password", data);
      render();
    }), back);
    return;
  }
  const enrolling = state.stage === "enroll";
  byId("title").textContent = enrolling ? OsmiumUI.text('login11') : OsmiumUI.text('login12');
  if (enrolling) {
    panel.replaceChildren(button(OsmiumUI.text('login13'), () => void act(async () => {
      const result = await api("auth/totp/start", {});
      panel.replaceChildren(element("p", {}, OsmiumUI.text('login14')),
        element("p", {}, element("code", {}, result.secret)),
        element("p", {}, element("a", { href: result.uri }, OsmiumUI.text('login15'))),
        form([codeField(OsmiumUI.text('login16'))], OsmiumUI.text('login17'), verifySecondFactor), back);
    })), back);
  } else panel.replaceChildren(form([codeField(OsmiumUI.text('login16'))], OsmiumUI.text('markupindex3'), verifySecondFactor), back);

  async function verifySecondFactor(data) {
    state = await api(enrolling ? "auth/totp/enable" : "auth/totp/verify", data);
    render();
  }
}

api("auth/state").then(result => { state = result; render(); })
  .catch(error => notice(status, OsmiumUI.text('login3', errorCode(error)), true));
