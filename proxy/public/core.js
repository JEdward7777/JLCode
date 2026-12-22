// @ts-check
/**
 * The fleet page's pure logic (X-05d; DECISIONS "X-05 — fleet proxy: settled
 * design" §3, §4, §6, §10). No DOM, no timers, no network: `app.js` owns those
 * and asks this module what to do, so every rule here is unit-tested in
 * `proxy/test/fleet-core.test.ts`. Plain ES module, no build step — the browser
 * loads it as it is.
 */

/** The roster socket's reconnect (§3): X-05a's backoff — 1 s doubling to a
 *  30 s cap, ±20 % jitter (after the cap), reset on open. */
export const RETRY = { firstMs: 1_000, capMs: 30_000, jitter: 0.2 };

/** @param {number} attempt 0 = the first retry after a failure. */
export function retryDelay(attempt, random = Math.random) {
  const base = Math.min(RETRY.capMs, RETRY.firstMs * 2 ** Math.max(0, attempt));
  return Math.round(base * (1 + RETRY.jitter * (2 * random() - 1)));
}

/** The browser sends nothing on the roster socket but this, every 30 s (§3);
 *  the proxy answers it without waking the DO. */
export const PING_MS = 30_000;
/** A hidden page unmounts its frame after this long (§10). */
export const HIDDEN_UNMOUNT_MS = 5 * 60_000;
/** The expiry bar shows this long before the pass's `exp` (§4). */
export const EXPIRY_WARN_MS = 10 * 60_000;
/** At `resetsAt` the page re-reads `/fleet/state` after 0–60 s of jitter (§4). */
export const RESET_JITTER_MS = 60_000;

const INSTANCE_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** JLCode's conversation id shape (`web/src/conversation-link.ts`), at most one
 *  `~agent` part; JLCode checks it again — this only keeps junk out of the URL. */
const CONVERSATION_ID = /^[A-Za-z0-9_-]+(~[A-Za-z0-9_-]+)?$/;

/**
 * `/?i=<instanceId>&c=<conversationId>` (§3): which instance to open, and the
 * conversation to open it at. One way — the frame's later `?c=` is not mirrored
 * back (it is cross-origin to this page).
 * @param {string} search `location.search`
 * @returns {{ instanceId: string | null, conversationId: string | null }}
 */
export function parseLink(search) {
  const q = new URLSearchParams(search);
  const i = q.get("i");
  const c = q.get("c");
  const instanceId = i && INSTANCE_ID.test(i) ? i : null;
  const conversationId = instanceId && c && c.length <= 256 && CONVERSATION_ID.test(c) ? c : null;
  return { instanceId, conversationId };
}

/** The address bar after a selection: `?i=` only — the link's `c` is spent on
 *  the first mount. */
/** @param {string | null} instanceId */
export function linkFor(instanceId) {
  return instanceId ? `/?i=${encodeURIComponent(instanceId)}` : "/";
}

/**
 * The frame's URL: the relay at a fresh pass, at the trailing slash JLCode's
 * relative URLs resolve against (§1), with `?c=` when opened at a conversation.
 * @param {string} instanceId @param {string} pass @param {string | null} conversationId
 */
export function frameUrl(instanceId, pass, conversationId) {
  const base = `/i/${encodeURIComponent(instanceId)}/${encodeURIComponent(pass)}/`;
  return conversationId ? `${base}?c=${encodeURIComponent(conversationId)}` : base;
}

/** Where "Sign in with GitHub" goes: back to this page after. */
/** @param {string} pathAndSearch */
export function signInUrl(pathAndSearch) {
  const next = pathAndSearch.startsWith("/") && !pathAndSearch.startsWith("//") && !pathAndSearch.startsWith("/\\") ? pathAndSearch : "/";
  return `/auth/github?next=${encodeURIComponent(next)}`;
}

// ── the roster socket's life (§3) ───────────────────────────────────────────

/**
 * What a `GET /fleet/state` answer means for the page: who the person is, and
 * whether to open the socket (`go`), try again later (`retry`) or give up until
 * a reload or a sign-in (`stop`).
 * @param {number | null} status `null`: the proxy did not answer
 * @returns {{ auth: "ok" | "signed-out" | "private" | "not-configured" | null, next: "go" | "retry" | "stop" }}
 *   `auth: null` keeps what the page knew (a blip does not unmount a working frame).
 */
export function stateOutcome(status) {
  if (status === 200) return { auth: "ok", next: "go" };
  if (status === 401) return { auth: "signed-out", next: "stop" };
  if (status === 403) return { auth: "private", next: "stop" };
  if (status === 503) return { auth: "not-configured", next: "retry" };
  return { auth: null, next: "retry" };
}

/**
 * @typedef {{ setTimeout: (fn: () => void, ms: number) => unknown, clearTimeout: (h: any) => void,
 *   setInterval: (fn: () => void, ms: number) => unknown, clearInterval: (h: any) => void }} Timers
 * @typedef {{ send: (data: string) => void, close: () => void,
 *   onopen: (() => void) | null, onmessage: ((ev: { data: unknown }) => void) | null, onclose: (() => void) | null }} SocketLike
 */

/**
 * The roster socket's loop (§3): **before every attempt** `readState()` (a
 * browser `WebSocket` cannot see the upgrade's status — a 401 arrives as
 * 1006); `go` opens the socket, `retry` waits, `stop` ends the loop. Closed →
 * wait {@link retryDelay} (reset on open) → again. While open it sends nothing
 * but `"ping"` every 30 s.
 * @param {{ readState: () => Promise<"go" | "retry" | "stop">, open: () => SocketLike,
 *   onFrame: (data: string) => void, onSocket: (up: boolean) => void, timers: Timers, random?: () => number }} deps
 */
export function rosterLink(deps) {
  const t = deps.timers;
  /** @type {SocketLike | null} */
  let sock = null;
  let attempt = 0;
  /** @type {unknown} */
  let retry = null;
  /** @type {unknown} */
  let ping = null;
  let stopped = false;
  let running = false;

  const schedule = () => {
    if (stopped) return;
    retry = t.setTimeout(attemptOnce, retryDelay(attempt++, deps.random));
  };
  async function attemptOnce() {
    retry = null;
    if (stopped || running) return;
    running = true;
    let next;
    try {
      next = await deps.readState();
    } finally {
      running = false;
    }
    if (stopped) return;
    if (next === "stop") return stop();
    if (next === "retry") return schedule();
    const s = deps.open();
    sock = s;
    s.onopen = () => {
      if (sock !== s) return;
      attempt = 0;
      t.clearInterval(ping);
      ping = t.setInterval(() => {
        try {
          s.send("ping");
        } catch {
          // closing; onclose reconnects
        }
      }, PING_MS);
      deps.onSocket(true);
    };
    s.onmessage = (ev) => {
      if (sock === s && typeof ev.data === "string" && ev.data !== "pong") deps.onFrame(ev.data);
    };
    s.onclose = () => {
      if (sock !== s) return;
      sock = null;
      t.clearInterval(ping);
      ping = null;
      deps.onSocket(false);
      schedule();
    };
  }
  function stop() {
    stopped = true;
    t.clearTimeout(retry);
    t.clearInterval(ping);
    retry = ping = null;
    const s = sock;
    sock = null;
    if (s) {
      try {
        s.close();
      } catch {
        // already closed
      }
      deps.onSocket(false);
    }
  }
  return {
    start: () => void attemptOnce(),
    stop,
    get stopped() {
      return stopped;
    },
  };
}

/**
 * The 5-minute hidden unmount (§10): `onChange(true)` once the page has been
 * hidden that long, `onChange(false)` as soon as it is seen again. The roster
 * socket is not this watch's business — it stays (it hibernates; costs nothing).
 * @param {{ timers: Timers, onChange: (hiddenLong: boolean) => void }} deps
 */
export function hiddenWatch(deps) {
  /** @type {unknown} */
  let timer = null;
  let long = false;
  return {
    /** @param {boolean} hidden */
    visibility(hidden) {
      deps.timers.clearTimeout(timer);
      timer = null;
      if (hidden) {
        timer = deps.timers.setTimeout(() => {
          timer = null;
          long = true;
          deps.onChange(true);
        }, HIDDEN_UNMOUNT_MS);
      } else if (long) {
        long = false;
        deps.onChange(false);
      }
    },
  };
}

// ── the roster (§6) ─────────────────────────────────────────────────────────

/**
 * @typedef {{ kind: string, busy: boolean, awaiting: string[], title: string | null, lastActivity: number }} Status
 * @typedef {{ id: string, name: string, defaultName: string, kind: string, machineId: string, online: boolean, lastSeen: number | null, status: Status | null }} Instance
 * @typedef {{ id: string, label: string, pairedAt: number, pairedFrom: string | null, lastSeen: number | null, online: boolean }} Machine
 * @typedef {{ capped: boolean, resetsAt: number | null }} Guard
 * @typedef {{ login: string | null, avatar: string | null, guard: Guard, instances: Instance[], machines: Machine[] }} Roster
 */

/** @type {Roster} */
export const EMPTY_ROSTER = { login: null, avatar: null, guard: { capped: false, resetsAt: null }, instances: [], machines: [] };

/**
 * Fold one roster frame in: `{t:"fleet"}` replaces everything (also the shape
 * `/fleet/state` answers); `{t:"instance"}` replaces one known instance (a
 * status delta). Anything else — an unknown `t` (§2: additive within v1), a
 * malformed frame — leaves the roster as it was.
 * @param {Roster} roster @param {unknown} frame @returns {Roster}
 */
export function applyFrame(roster, frame) {
  if (!frame || typeof frame !== "object") return roster;
  const f = /** @type {Record<string, unknown>} */ (frame);
  if (f.t === "fleet") {
    if (!Array.isArray(f.instances) || !Array.isArray(f.machines)) return roster;
    const g = /** @type {Partial<Guard> | undefined} */ (f.guard);
    return {
      login: typeof f.login === "string" ? f.login : null,
      avatar: typeof f.avatar === "string" ? f.avatar : null,
      guard: { capped: g?.capped === true, resetsAt: typeof g?.resetsAt === "number" ? g.resetsAt : null },
      instances: /** @type {Instance[]} */ (f.instances),
      machines: /** @type {Machine[]} */ (f.machines),
    };
  }
  if (f.t === "instance" && typeof f.id === "string") {
    const at = roster.instances.findIndex((i) => i.id === f.id);
    if (at < 0) return roster; // a full snapshot introduces instances, never a delta
    const { t: _t, ...inst } = f;
    const instances = roster.instances.slice();
    instances[at] = /** @type {Instance} */ (/** @type {unknown} */ (inst));
    return { ...roster, instances };
  }
  return roster;
}

/**
 * A tab's badge, from the agent-neutral status core only (§6, §13 (b)): one per
 * human-facing demand. Never reads `status.jlcode`. An offline instance keeps
 * its last count (its sessions survive a restart, X-66) but is never "busy".
 * @param {Instance} inst
 */
export function badgeOf(inst) {
  const awaiting = inst.status && Array.isArray(inst.status.awaiting) ? inst.status.awaiting : [];
  // "working" is about now: an offline instance's last status cannot say it.
  return { count: awaiting.length, kinds: [...new Set(awaiting)], busy: inst.online && inst.status?.busy === true };
}

/** What a dropdown option or a tab's accessible name says. */
/** @param {Instance} inst */
export function tabLabel(inst) {
  const b = badgeOf(inst);
  return `${inst.name}${b.count ? ` (${b.count} waiting)` : ""}${inst.online ? "" : " — offline"}`;
}

// ── what each row displays (drawn in place, keyed by id) ───────────────────

/**
 * The displayed values of the strip's tabs, the phone's dropdown and the Fleet
 * panel's rows — and nothing else. `app.js` keeps one element per `key` and
 * patches it only when its view changed, so a status delta that alters nothing
 * shown (`lastActivity`, `status.jlcode`) touches no element, and one that does
 * never replaces the button under a press or the focus.
 * @param {Instance} inst @param {string | null} selected @param {number} now
 */
export function tabView(inst, selected, now) {
  const b = badgeOf(inst);
  return {
    key: inst.id,
    name: inst.name,
    offline: !inst.online,
    current: inst.id === selected,
    label: tabLabel(inst),
    title: inst.online
      ? b.count
        ? `${inst.name} — waiting for ${awaitingWords(b.kinds)}`
        : inst.name
      : `${inst.name} — offline · last seen ${ago(inst.lastSeen, now)}`,
    seen: inst.online ? null : ago(inst.lastSeen, now),
    badge: b.count ? String(b.count) : null,
    busy: b.busy,
  };
}

/** A Fleet-panel instance row. @param {Instance} inst @param {number} now */
export function instanceRowView(inst, now) {
  const b = badgeOf(inst);
  const sub = inst.online
    ? `${b.busy ? "working" : "online"}${b.count ? ` · waiting for ${awaitingWords(b.kinds)}` : ""}`
    : `offline · last seen ${ago(inst.lastSeen, now)}`;
  return {
    key: inst.id,
    name: inst.name,
    offline: !inst.online,
    busy: b.busy,
    badge: b.count ? String(b.count) : null,
    sub: inst.name === inst.defaultName ? sub : `${inst.defaultName} · ${sub}`,
    canForget: !inst.online,
  };
}

/** A Fleet-panel machine row. @param {Machine} m @param {number} now */
export function machineRowView(m, now) {
  return { key: m.id, label: m.label, offline: !m.online, sub: `${pairedLine(m)} · ${m.online ? "online" : `last seen ${ago(m.lastSeen, now)}`}` };
}

/**
 * The keyed reconcile's plan: which keys are new (create), which are gone
 * (remove) — everything else is kept, element and all, and only moved if the
 * order changed.
 * @param {string[]} have @param {string[]} want
 */
export function keyedPlan(have, want) {
  const h = new Set(have);
  const w = new Set(want);
  return { create: want.filter((k) => !h.has(k)), remove: have.filter((k) => !w.has(k)), keep: want.filter((k) => h.has(k)) };
}

/**
 * Which instance to show. A link's instance wins (if the roster has it), then
 * the current one (while it still exists); with `autoPick` (desktop) the first
 * online instance, else the first. On a phone nothing is picked for you — the
 * list is the home screen.
 * @param {Roster} roster @param {string | null} current @param {string | null} linked @param {boolean} autoPick
 * @returns {string | null}
 */
export function pickSelected(roster, current, linked, autoPick) {
  const has = (/** @type {string | null} */ id) => id !== null && roster.instances.some((i) => i.id === id);
  if (has(linked)) return linked;
  if (has(current)) return current;
  if (!autoPick || roster.instances.length === 0) return null;
  return (roster.instances.find((i) => i.online) ?? roster.instances[0])?.id ?? null;
}

// ── what the selected tab shows (§4) ────────────────────────────────────────

/**
 * @typedef {"signed-out" | "private" | "not-configured" | "unreachable" | "loading" | "empty" | "list" | "paused" | "offline" | "unsupported" | "error" | "hidden" | "frame"} Show
 */

/**
 * The frame area's decision, in the design's precedence: **signed out → capped
 * (paused) → offline → the mounted frame** (§4). Plus the rules around it:
 * - an offline instance gets no frame (no pass is minted);
 * - a frame mounted while online is **kept** when its instance drops and
 *   returns — JLCode's own bus re-open recovers it (X-05a); only the tab greys;
 * - a hidden page past 5 min has no frame and remounts on return only if the
 *   instance is online and the guard not capped;
 * - the renderer is chosen by `kind` — only `jlcode` (the iframe) exists now (§13 (d)).
 *
 * `mount` says a frame should be minted and mounted now; `unmount` that one
 * must go.
 * @param {{
 *   auth: "unknown" | "ok" | "signed-out" | "private" | "not-configured" | "unreachable",
 *   roster: Roster,
 *   selected: string | null,
 *   mounted: boolean,
 *   hiddenLong: boolean,
 *   failed: boolean,
 * }} s
 * @returns {{ show: Show, mount: boolean, unmount: boolean }}
 */
export function decide(s) {
  const none = (/** @type {Show} */ show) => ({ show, mount: false, unmount: s.mounted });
  if (s.auth === "signed-out" || s.auth === "private" || s.auth === "not-configured") return none(s.auth);
  if (s.auth === "unknown") return none("loading");
  // "unreachable" (the proxy did not answer): keep what is mounted — the frame
  // talks to the relay on its own and recovers on its own.
  if (s.roster.guard.capped) return none("paused");
  const inst = s.selected === null ? undefined : s.roster.instances.find((i) => i.id === s.selected);
  if (!inst) {
    if (s.auth === "unreachable") return none("unreachable");
    return none(s.roster.instances.length ? "list" : "empty");
  }
  if (inst.kind !== "jlcode") return none("unsupported");
  // Hidden past 5 min: the frame goes (§10) and nothing remounts until the page is seen.
  if (s.hiddenLong) return none("hidden");
  if (s.mounted) return { show: "frame", mount: false, unmount: false };
  if (!inst.online) return none("offline");
  if (s.auth === "unreachable") return none("unreachable");
  if (s.failed) return none("error");
  return { show: "frame", mount: true, unmount: false };
}

// ── the pass's expiry bar (§4) ──────────────────────────────────────────────

/**
 * The pass's `exp` on this browser's clock: the proxy's `Date` header gives
 * the skew, so a phone whose clock is off does not warn at the wrong time.
 * @param {number} expSeconds @param {string | null} dateHeader @param {number} localNow
 */
export function localExpiry(expSeconds, dateHeader, localNow) {
  const server = dateHeader ? Date.parse(dateHeader) : NaN;
  const skew = Number.isFinite(server) ? server - localNow : 0;
  // A Date header is whole seconds; ignore skew below that resolution.
  return expSeconds * 1000 - (Math.abs(skew) < 2_000 ? 0 : skew);
}

/**
 * The bar's state at `now`, and how long until it next changes (`null`: never).
 * Never reloads by itself — a reload could drop half-typed text.
 * @param {number} expAt local ms @param {number} now
 * @returns {{ bar: null | "soon" | "expired", nextInMs: number | null }}
 */
export function expiryState(expAt, now) {
  if (now >= expAt) return { bar: "expired", nextInMs: null };
  if (now >= expAt - EXPIRY_WARN_MS) return { bar: "soon", nextInMs: expAt - now };
  return { bar: null, nextInMs: expAt - EXPIRY_WARN_MS - now };
}

export const EXPIRY_TEXT = {
  soon: "This view's pass expires soon —",
  expired: "This view's pass expired —",
};

// ── the paused placeholder (§4, §10) ────────────────────────────────────────

/**
 * When to re-read `/fleet/state` after the guard capped: at `resetsAt` plus
 * 0–60 s of jitter (the DO pushes nothing at midnight). A `resetsAt` already
 * past — a skewed clock, a still-capped answer — waits at least 30 s.
 * @param {number | null} resetsAt @param {number} now
 */
export function resetDelay(resetsAt, now, random = Math.random) {
  const at = resetsAt ?? now + 60 * 60_000;
  return Math.max(30_000, at - now + Math.floor(random() * RESET_JITTER_MS));
}

/** `HH:MM` in this browser's time zone. @param {number} ms */
export function clock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ── words ───────────────────────────────────────────────────────────────────

/** "just now", "5 min ago", "3 h ago", "2 days ago". @param {number | null} then @param {number} now */
export function ago(then, now) {
  if (then === null || !Number.isFinite(then)) return "never";
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** "paired 2026-12-22 from Seattle, US" — information, not a gate (§9). @param {Machine} m */
export function pairedLine(m) {
  const d = new Date(m.pairedAt);
  const date = Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "?";
  return `paired ${date} from ${m.pairedFrom || "an unknown place"}`;
}

/** What each awaiting kind is called in a badge's tooltip. */
const AWAITING_WORDS = /** @type {Record<string, string>} */ ({
  fault: "a fault",
  approval: "an approval",
  input: "an answer",
  compaction: "a compaction choice",
  continue: "a continue",
  cap: "a spend cap",
});

/** @param {string[]} kinds */
export function awaitingWords(kinds) {
  return kinds.map((k) => AWAITING_WORDS[k] ?? k).join(", ");
}
