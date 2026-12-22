// The fleet page (X-05d; DECISIONS "X-05 — fleet proxy: settled design" §3, §4,
// §6, §9, §10, §13). Instance tabs with awaiting-input badges over the selected
// instance's own JLCode page, framed **sandboxed** at a freshly minted pass —
// one live frame at a time. The rules (what the tab shows, backoff, the expiry
// bar, `?i=&c=`) are pure functions in core.js; this file is the DOM, the
// timers and the network around them.
//
// Machine-supplied text — instance names, machine labels, places — reaches the
// page only through textContent / element properties, never as markup (§9).
import {
  EMPTY_ROSTER,
  EXPIRY_TEXT,
  ago,
  applyFrame,
  badgeOf,
  clock,
  decide,
  expiryState,
  frameUrl,
  hiddenWatch,
  linkFor,
  localExpiry,
  pairedLine,
  parseLink,
  pickSelected,
  resetDelay,
  rosterLink,
  signInUrl,
  stateOutcome,
  tabLabel,
  tabView,
  instanceRowView,
  machineRowView,
  keyedPlan,
} from "./core.js";

/** The iframe's sandbox — exactly the relay's CSP sandbox (§9): no
 *  `allow-same-origin`, no `allow-top-navigation`. */
const SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";

const $ = (id) => document.getElementById(id);

/** A tiny element builder: strings become text nodes — never markup. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

// ── state ───────────────────────────────────────────────────────────────────

/** "unknown" | "ok" | "signed-out" | "private" | "not-configured" | "unreachable" */
let auth = "unknown";
let privateText = "";
let roster = EMPTY_ROSTER;
let selected = null;
/** The link's instance, honoured once the roster has loaded; its `c` goes to
 *  that instance's first mount only (one way, §3). */
const link = parseLink(location.search);
let linkedId = link.instanceId;
let pendingC = link.instanceId && link.conversationId ? { instanceId: link.instanceId, c: link.conversationId } : null;

/** The one live frame: `{instanceId, el, expAt, openedC}`. */
let frame = null;
/** Bumped whenever a mount is started or cancelled, so a late pass is dropped. */
let mountGen = 0;
let mountingId = null;
/** A failed mint for the selected instance: `{instanceId, message}`. */
let failed = null;
let hiddenLong = false;
let expiryTimer = null;
let resetTimer = null;
let manageOpen = false;
const phoneQuery = window.matchMedia("(max-width: 700px)");

// ── the roster socket (§3) ──────────────────────────────────────────────────

let socketUp = false;
const browserTimers = {
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h),
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (h) => window.clearInterval(h),
};

/** `GET /fleet/state`, folded into the page's state; says what the roster
 *  loop does next (core.js `stateOutcome`). */
async function readState() {
  let res = null;
  let body = {};
  try {
    res = await fetch("/fleet/state", { headers: { accept: "application/json" }, cache: "no-store" });
    body = await res.json().catch(() => ({}));
  } catch {
    res = null;
  }
  const out = stateOutcome(res ? res.status : null);
  if (out.auth === "signed-out") signedOut();
  else if (out.auth === "private") privateText = typeof body.message === "string" ? body.message : "";
  if (out.auth !== null && out.auth !== "signed-out") auth = out.auth;
  if (out.auth === null && auth !== "ok") auth = "unreachable";
  if (out.auth === "ok") {
    roster = applyFrame(roster, { ...body, t: "fleet" });
    // The proxy answers again: a mint that failed in the blip may be retried.
    failed = null;
  }
  update();
  return out.next;
}

const link$ = rosterLink({
  readState,
  open: () => new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/fleet/ws`),
  onFrame: (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    roster = applyFrame(roster, msg);
    update();
  },
  onSocket: (up) => {
    socketUp = up;
    if (up) failed = null; // as in readState: a wake-up blip must not leave "did not answer" up
    update();
  },
  timers: browserTimers,
});

/** 401 anywhere: unmount the frame, drop its pass, offer the sign-in — and
 *  stop retrying (§3). */
function signedOut() {
  auth = "signed-out";
  link$.stop();
  clearTimeout(resetTimer);
  resetTimer = null;
  unmountFrame();
}

// ── the frame (§4, §13 (d)) ─────────────────────────────────────────────────

/** Renderers by instance `kind`. Only the iframe exists now; adapters (X-70)
 *  get a built-in chat view here, never their own HTML. */
const RENDERERS = {
  jlcode(inst, src) {
    return h("iframe", {
      src,
      sandbox: SANDBOX,
      allow: "clipboard-write; autoplay",
      referrerpolicy: "no-referrer",
      title: inst.name,
    });
  },
};

async function mountFrame(inst) {
  const gen = ++mountGen;
  mountingId = inst.id;
  const c = pendingC && pendingC.instanceId === inst.id ? pendingC.c : null;
  let res;
  let body = {};
  try {
    res = await fetch(`/fleet/instances/${encodeURIComponent(inst.id)}/pass`, { method: "POST", headers: { accept: "application/json" } });
    body = await res.json().catch(() => ({}));
  } catch {
    res = null;
  }
  if (gen !== mountGen) return; // superseded: a tab switch, a sign-out, an unmount
  mountingId = null;
  if (!res) {
    failed = { instanceId: inst.id, message: "The fleet proxy did not answer." };
  } else if (res.status === 401) {
    signedOut();
  } else if (res.status === 503 && body.error === "capped" && body.guard) {
    roster = { ...roster, guard: { capped: true, resetsAt: typeof body.guard.resetsAt === "number" ? body.guard.resetsAt : null } };
  } else if (res.status === 503) {
    auth = "not-configured";
  } else if (!res.ok || typeof body.pass !== "string" || typeof body.exp !== "number") {
    failed = { instanceId: inst.id, message: res.status === 404 ? "This instance is no longer in your fleet." : `The fleet proxy answered ${res.status}.` };
  } else {
    if (pendingC && pendingC.instanceId === inst.id) pendingC = null;
    const render = RENDERERS[inst.kind];
    const el = render(inst, frameUrl(inst.id, body.pass, c));
    $("frame-host").replaceChildren(el);
    frame = { instanceId: inst.id, el, expAt: localExpiry(body.exp, res.headers.get("date"), Date.now()), openedC: c };
  }
  update();
}

/** Drop the frame and its pass (the pass lives only in the frame's URL). */
function unmountFrame() {
  mountGen++;
  mountingId = null;
  if (frame) $("frame-host").replaceChildren();
  frame = null;
  clearTimeout(expiryTimer);
  expiryTimer = null;
}

/** "Reload" on the expiry bar: a fresh pass, at the `?c=` it was opened with. */
function reloadFrame() {
  if (!frame) return;
  const { instanceId, openedC } = frame;
  unmountFrame();
  pendingC = openedC ? { instanceId, c: openedC } : null;
  update();
}

function renderBar() {
  clearTimeout(expiryTimer);
  expiryTimer = null;
  if (!frame) {
    $("bar").hidden = true;
    return;
  }
  const st = expiryState(frame.expAt, Date.now());
  $("bar").hidden = st.bar === null;
  if (st.bar) $("bar-text").textContent = EXPIRY_TEXT[st.bar];
  // Never reloads by itself: a reload could drop half-typed text (§4).
  if (st.nextInMs !== null) expiryTimer = setTimeout(renderBar, Math.min(st.nextInMs + 50, 2 ** 31 - 1));
}

// ── selection ───────────────────────────────────────────────────────────────

function select(id) {
  if (id !== selected) failed = null;
  selected = id;
  manageOpen = false;
  try {
    history.replaceState(null, "", linkFor(id));
  } catch {
    // the address bar is a convenience
  }
  update();
}

function backToList() {
  selected = null;
  pendingC = null;
  failed = null;
  unmountFrame();
  try {
    history.replaceState(null, "", "/");
  } catch {
    // as above
  }
  update();
}

// ── the one update: decide, then draw ───────────────────────────────────────

function update() {
  const phone = phoneQuery.matches;
  if (auth === "ok") {
    // The link names an instance once; after that the person's clicks rule.
    selected = pickSelected(roster, selected, linkedId, !phone);
    if (linkedId !== null) {
      if (!roster.instances.some((i) => i.id === linkedId)) {
        pendingC = null;
        notify("That link's instance is not in this fleet.");
      }
      linkedId = null;
    }
  }
  if (frame && frame.instanceId !== selected) unmountFrame();
  if (mountingId !== null && mountingId !== selected) {
    mountGen++;
    mountingId = null;
  }
  const inst = roster.instances.find((i) => i.id === selected) ?? null;
  const d = decide({ auth, roster, selected, mounted: frame !== null, hiddenLong, failed: failed !== null && failed.instanceId === selected });
  if (d.unmount) unmountFrame();
  let show = d.show;
  if (d.mount && inst) {
    if (mountingId !== inst.id) void mountFrame(inst);
    show = "opening";
  }
  scheduleReset();
  draw(show, inst, phone);
}

/** Capped: re-read `/fleet/state` at `resetsAt` + jitter; the DO pushes
 *  nothing at midnight, so the way out is ours (§4). */
function scheduleReset() {
  if (auth !== "ok" || !roster.guard.capped) {
    clearTimeout(resetTimer);
    resetTimer = null;
    return;
  }
  if (resetTimer !== null) return;
  resetTimer = setTimeout(async () => {
    resetTimer = null;
    await readState();
    update();
  }, resetDelay(roster.guard.resetsAt, Date.now()));
}

// ── drawing ─────────────────────────────────────────────────────────────────

function draw(show, inst, phone) {
  const now = Date.now();
  const signedIn = auth === "ok" || auth === "unreachable";
  const listScreen = phone && signedIn && selected === null;
  const inInstance = phone && selected !== null;

  // The strip: tabs on a desktop; back + dropdown inside an instance on a phone.
  $("back").hidden = !inInstance;
  $("brand").hidden = inInstance;
  $("tabs").hidden = phone || !signedIn;
  $("picker").hidden = !inInstance;
  $("manage-toggle").hidden = phone || !signedIn;
  $("manage-toggle").setAttribute("aria-expanded", String(manageOpen));
  $("conn").hidden = !signedIn || socketUp || link$.stopped;
  if (!phone && signedIn) drawTabs(now);
  if (inInstance) drawPicker();

  // The fleet panel: the drawer, or a phone's home screen.
  const panel = signedIn && (listScreen || (!phone && manageOpen));
  $("manage").hidden = !panel;
  if (panel) drawPanel(now, listScreen);

  drawPlaceholder(show, inst, now);
  renderBar();
}

/** Rebuild `el` only when what it shows changed (`key` is built from displayed
 *  values only). Used for the placeholder, which has no list in it. */
function rebuild(el, key, build) {
  if (el.__key === key) return;
  el.__key = key;
  build();
}

// The strip, the dropdown and the panel's rows are **patched in place, keyed
// by id** (core.js `tabView` & co.): an element is kept for as long as its
// instance or machine exists, and only the text, classes and attributes that
// changed are touched — so a status delta never swaps a button out from under
// a press, and focus stays where it was.

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
function setAttr(el, name, value) {
  if (value === null || value === undefined || value === false) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, String(value));
}
function setHidden(el, hidden) {
  if (el.hidden !== hidden) el.hidden = hidden;
}

/** Keep one child of `container` per view `key`, in the views' order: create
 *  the new ones, remove the gone ones, patch a kept one only if its view
 *  changed, and move an element only when it is out of place. */
function syncKeyed(container, views, create, patch) {
  const have = new Map();
  for (const el of [...container.children]) if (el.__viewKey !== undefined) have.set(el.__viewKey, el);
  const plan = keyedPlan([...have.keys()], views.map((v) => v.key));
  // A focused row whose instance or machine went: focus moves to a neighbour
  // (the next, else the previous, else the list itself), never to <body>.
  let lostFocusAt = -1;
  for (const k of plan.remove) {
    const el = have.get(k);
    if (el.contains(document.activeElement)) lostFocusAt = [...container.children].indexOf(el);
  }
  const survivorsBefore = lostFocusAt < 0 ? [] : [...container.children].slice(0, lostFocusAt).filter((el) => !plan.remove.includes(el.__viewKey));
  for (const k of plan.remove) have.get(k).remove();
  views.forEach((view, i) => {
    let el = have.get(view.key);
    if (!el) {
      el = create(view.key);
      el.__viewKey = view.key;
    }
    const json = JSON.stringify(view);
    if (el.__view !== json) {
      el.__view = json;
      patch(el, view);
    }
    const here = container.children[i];
    if (here !== el) container.insertBefore(el, here ?? null);
  });
  // Anything not ours (e.g. stale nodes from another layout) goes.
  for (const el of [...container.children]) if (el.__viewKey === undefined) el.remove();
  if (lostFocusAt >= 0 && container.tagName !== "SELECT") {
    const kids = [...container.children];
    const at = survivorsBefore.length ? kids.indexOf(survivorsBefore.at(-1)) + 1 : 0;
    const next = kids[at] ?? kids[at - 1];
    const target = next ? (next.matches("button") ? next : next.querySelector("button")) : null;
    if (target) target.focus();
    else {
      container.tabIndex = -1;
      container.focus();
    }
  }
}

function drawTabs(now) {
  syncKeyed(
    $("tabs"),
    roster.instances.map((inst) => tabView(inst, selected, now)),
    (id) =>
      h(
        "button",
        { type: "button", class: "tab", onclick: () => instanceById(id) && select(id) },
        h("span", { class: "busy", "aria-hidden": "true", hidden: true }),
        h("span", { class: "name" }),
        h("span", { class: "seen", hidden: true }),
        h("span", { class: "badge", "aria-hidden": "true", hidden: true }),
      ),
    (el, v) => {
      el.classList.toggle("offline", v.offline);
      setAttr(el, "aria-current", v.current ? "page" : null);
      setAttr(el, "aria-label", v.label);
      setAttr(el, "title", v.title);
      const [busy, name, seen, badge] = el.children;
      setHidden(busy, !v.busy);
      setText(name, v.name);
      setHidden(seen, v.seen === null);
      setText(seen, v.seen ?? "");
      setHidden(badge, v.badge === null);
      setText(badge, v.badge ?? "");
    },
  );
}

function drawPicker() {
  const picker = $("picker");
  syncKeyed(
    picker,
    roster.instances.map((inst) => ({ key: inst.id, label: tabLabel(inst) })),
    (id) => h("option", { value: id }),
    (el, v) => setText(el, v.label),
  );
  if (picker.value !== (selected ?? "")) picker.value = selected ?? "";
}

/** The panel's fixed skeleton, made once; its lists are synced in place. */
let panelEls = null;
function panelSkeleton() {
  if (panelEls) return panelEls;
  panelEls = {
    instHead: h("h2", {}, "Instances"),
    instList: h("ul", {}),
    instEmpty: h("p", { class: "muted" }, "No instances yet. Pair a machine, then run ", h("code", {}, "jlcode serve --fleet"), " on it."),
    machList: h("ul", {}),
    machEmpty: h("p", { class: "muted" }, "No machines paired."),
    avatar: h("img", { class: "avatar", alt: "", hidden: true }),
    login: h("strong", {}),
  };
  $("manage").replaceChildren(
    panelEls.instHead,
    panelEls.instList,
    panelEls.instEmpty,
    h("h2", {}, "Machines"),
    panelEls.machList,
    panelEls.machEmpty,
    h("p", {}, h("a", { href: "/pair" }, "Pair a machine")),
    h("h2", {}, "Account"),
    h(
      "div",
      { class: "account" },
      panelEls.avatar,
      h("span", { class: "who" }, "Signed in as ", panelEls.login),
      h("button", { type: "button", onclick: () => signOut(false) }, "Sign out"),
      h("button", { type: "button", onclick: () => signOut(true) }, "Sign out everywhere"),
    ),
  );
  return panelEls;
}

const instanceById = (id) => roster.instances.find((i) => i.id === id);
const machineById = (id) => roster.machines.find((m) => m.id === id);

function drawPanel(now, phoneHome) {
  const p = panelSkeleton();
  const total = roster.instances.reduce((n, i) => n + badgeOf(i).count, 0);
  setText(p.instHead, phoneHome && total ? `Instances · ${total} waiting` : "Instances");
  setHidden(p.instList, roster.instances.length === 0);
  setHidden(p.instEmpty, roster.instances.length !== 0);
  syncKeyed(
    p.instList,
    roster.instances.map((inst) => instanceRowView(inst, now)),
    (id) =>
      h(
        "li",
        {},
        h(
          "button",
          { type: "button", class: "main", onclick: () => instanceById(id) && select(id) },
          h("span", { class: "title" }, h("span", {}), h("span", { class: "busy", "aria-hidden": "true", hidden: true }), h("span", { class: "badge", hidden: true })),
          h("span", { class: "sub" }),
        ),
        h(
          "span",
          { class: "act" },
          h("button", { type: "button", onclick: () => instanceById(id) && openRename(instanceById(id)) }, "Rename"),
          h("button", { type: "button", class: "danger", hidden: true, onclick: () => instanceById(id) && forget(instanceById(id)) }, "Forget"),
        ),
      ),
    (el, v) => {
      el.classList.toggle("offline", v.offline);
      const [main, act] = el.children;
      setAttr(main, "title", `Open ${v.name}`);
      const [title, sub] = main.children;
      const [name, busy, badge] = title.children;
      setText(name, v.name);
      setHidden(busy, !v.busy);
      setHidden(badge, v.badge === null);
      setText(badge, v.badge ?? "");
      setText(sub, v.sub);
      setHidden(act.children[1], !v.canForget);
    },
  );
  setHidden(p.machList, roster.machines.length === 0);
  setHidden(p.machEmpty, roster.machines.length !== 0);
  syncKeyed(
    p.machList,
    roster.machines.map((m) => machineRowView(m, now)),
    (id) =>
      h(
        "li",
        {},
        h("span", { class: "main" }, h("span", { class: "title" }, h("span", {})), h("span", { class: "sub" })),
        h("span", { class: "act" }, h("button", { type: "button", class: "danger", onclick: () => machineById(id) && revoke(machineById(id)) }, "Revoke")),
      ),
    (el, v) => {
      el.classList.toggle("offline", v.offline);
      const [title, sub] = el.children[0].children;
      setText(title.children[0], v.label);
      setText(sub, v.sub);
    },
  );
  const avatar = typeof roster.avatar === "string" && roster.avatar.startsWith("https://") ? roster.avatar : null;
  setHidden(p.avatar, avatar === null);
  if (avatar !== null && p.avatar.getAttribute("src") !== avatar) p.avatar.setAttribute("src", avatar);
  setText(p.login, roster.login ?? "?");
}

function drawPlaceholder(show, inst, now) {
  const key = JSON.stringify([show, inst && [inst.name, inst.kind, ago(inst.lastSeen, now)], failed, roster.guard.resetsAt, privateText, location.pathname + location.search, phoneQuery.matches]);
  rebuild($("placeholder"), key, () => buildPlaceholder(show, inst, now));
}

function buildPlaceholder(show, inst, now) {
  const p = $("placeholder");
  const name = inst ? inst.name : "";
  const parts = (() => {
    switch (show) {
      case "frame":
      case "hidden":
        return [];
      case "loading":
        return [h("p", { class: "muted" }, "Loading…")];
      case "opening":
        return [h("p", { class: "muted" }, "Opening ", h("strong", {}, name), "…")];
      case "signed-out":
        return [
          h("h2", {}, "JLCode fleet"),
          h("p", { class: "muted" }, "Sign in to see your instances."),
          h("a", { class: "signin", href: signInUrl(location.pathname + location.search) }, "Sign in with GitHub"),
        ];
      case "private":
        return [h("h2", {}, "This proxy is private"), h("p", {}, privateText || "Your GitHub account is not on this proxy's list.")];
      case "not-configured":
        return [h("h2", {}, "Proxy not configured"), h("p", { class: "muted" }, "This fleet proxy is not configured yet — its owner must set ALLOWED_GITHUB_IDS and its secrets.")];
      case "unreachable":
        return [h("p", { class: "muted" }, "The fleet proxy is not answering — retrying…")];
      case "empty":
        return [
          h("h2", {}, "No instances yet"),
          h("p", { class: "muted" }, "Run ", h("code", {}, "jlcode fleet pair " + location.origin), " on a machine, approve it here, then start ", h("code", {}, "jlcode serve --fleet"), "."),
          h("p", {}, h("a", { href: "/pair" }, "Pair a machine")),
        ];
      case "list":
        return phoneQuery.matches ? [] : [h("p", { class: "muted" }, "Pick an instance.")];
      case "paused":
        return [
          h("h2", {}, roster.guard.resetsAt ? `Fleet relay paused until ${clock(roster.guard.resetsAt)}` : "Fleet relay paused"),
          h("p", { class: "muted" }, "Daily free-plan budget. It resumes here by itself."),
        ];
      case "offline":
        return [
          h("h2", {}, name),
          h("p", { class: "muted" }, `Offline · last seen ${ago(inst ? inst.lastSeen : null, now)}`),
          h("p", { class: "muted" }, "It opens here by itself when its ", h("code", {}, "serve --fleet"), " is back."),
        ];
      case "unsupported":
        return [h("h2", {}, name), h("p", { class: "muted" }, `This kind of instance (“${inst ? inst.kind : "?"}”) cannot be shown here yet.`)];
      case "error":
        return [
          h("h2", {}, name),
          h("p", {}, failed ? failed.message : "Could not open this instance."),
          h("button", { type: "button", onclick: () => { failed = null; update(); } }, "Try again"),
        ];
      default:
        return [];
    }
  })();
  p.replaceChildren(...parts);
}

// ── actions ─────────────────────────────────────────────────────────────────

let noticeTimer = null;
function notify(text) {
  const n = $("notice");
  n.textContent = text;
  n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    n.hidden = true;
  }, 5000);
}

/** A proxy-route call from this page (the browser adds our `Origin`). */
async function call(method, path, body) {
  try {
    const res = await fetch(path, {
      method,
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) {
      signedOut();
      update();
      return null;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) notify(typeof json.message === "string" ? json.message : `The fleet proxy answered ${res.status}.`);
    return res.ok ? json : null;
  } catch {
    notify("The fleet proxy did not answer.");
    return null;
  }
}

let renaming = null;
function openRename(inst) {
  renaming = inst.id;
  $("rename-default").textContent = inst.defaultName;
  $("rename-input").value = inst.name;
  $("rename").showModal();
  $("rename-input").select();
}
async function saveName(name) {
  const id = renaming;
  $("rename").close();
  renaming = null;
  if (id) await call("POST", `/fleet/instances/${encodeURIComponent(id)}/name`, { name });
  // The roster socket brings the new name (a fresh snapshot).
}
$("rename-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("rename-input").value.trim();
  void saveName(v ? v : null);
});
$("rename-reset").addEventListener("click", () => void saveName(null));
$("rename-cancel").addEventListener("click", () => {
  renaming = null;
  $("rename").close();
});

async function forget(inst) {
  if (!confirm(`Forget “${inst.name}”? It comes back if its serve --fleet connects again.`)) return;
  await call("DELETE", `/fleet/instances/${encodeURIComponent(inst.id)}`);
}

async function revoke(m) {
  if (!confirm(`Revoke “${m.label}” (${pairedLine(m)})? Its instances leave the fleet and it must pair again.`)) return;
  await call("DELETE", `/fleet/machines/${encodeURIComponent(m.id)}`);
}

async function signOut(everywhere) {
  if (everywhere && !confirm("Sign out on every device? Every open fleet page and instance view is cut off.")) return;
  const r = await call("POST", "/auth/signout", everywhere ? { everywhere: true } : {});
  if (r === null && auth !== "signed-out") return;
  signedOut();
  update();
}

// ── wiring ──────────────────────────────────────────────────────────────────

$("bar-reload").addEventListener("click", reloadFrame);
$("back").addEventListener("click", backToList);
$("picker").addEventListener("change", (e) => select(e.target.value));
$("manage-toggle").addEventListener("click", () => {
  manageOpen = !manageOpen;
  update();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && manageOpen) {
    manageOpen = false;
    update();
  }
});
phoneQuery.addEventListener("change", () => update());

// Hidden for 5 minutes → the frame goes (its `/events` would keep the DO
// awake); back → remount if online and not paused (§10).
const hidden$ = hiddenWatch({
  timers: browserTimers,
  onChange: (long) => {
    hiddenLong = long;
    update();
  },
});
document.addEventListener("visibilitychange", () => hidden$.visibility(document.hidden));
if (document.hidden) hidden$.visibility(true); // opened in a background tab

// "last seen 5 min ago" moves on its own.
setInterval(() => {
  if (!document.hidden) update();
}, 30_000);

update();
link$.start();
