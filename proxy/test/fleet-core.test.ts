/**
 * The fleet page's pure logic (`public/core.js`, X-05d; settled design §3, §4,
 * §6, §10, §11): what the selected tab shows and in which precedence, the
 * roster socket's loop (`/fleet/state` before every attempt, backoff, 401 →
 * stop), the 5-minute hidden unmount, the pass's expiry bar, the paused
 * placeholder's re-read, and `?i=&c=`. Timers are an injected fake clock, so
 * nothing here waits on real time. The last block folds frames the real DO
 * pushes through `applyFrame`, so the page and the proxy agree on the shapes.
 */
import { describe, it, expect } from "vitest";
import {
  EMPTY_ROSTER,
  EXPIRY_WARN_MS,
  HIDDEN_UNMOUNT_MS,
  PING_MS,
  RETRY,
  applyFrame,
  badgeOf,
  decide,
  expiryState,
  frameUrl,
  hiddenWatch,
  instanceRowView,
  keyedPlan,
  machineRowView,
  tabView,
  linkFor,
  localExpiry,
  pairedLine,
  parseLink,
  pickSelected,
  resetDelay,
  retryDelay,
  rosterLink,
  signInUrl,
  stateOutcome,
  tabLabel,
  type Instance,
  type Roster as PageRoster,
} from "../public/core.js";
import { connect, openRoster, pair, signIn, type Roster } from "./helpers";

// ── a fake clock for the injected timers ────────────────────────────────────

class Clock {
  now = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  readonly timersApi = {
    setTimeout: (fn: () => void, ms: number) => this.add(fn, ms),
    clearTimeout: (h: unknown) => void this.timers.delete(h as number),
    setInterval: (fn: () => void, ms: number) => this.add(fn, ms, ms),
    clearInterval: (h: unknown) => void this.timers.delete(h as number),
  };
  private add(fn: () => void, ms: number, every?: number): number {
    const id = ++this.seq;
    this.timers.set(id, { at: this.now + ms, fn, every });
    return id;
  }
  /** Delays of the pending one-shot timers. */
  pending(): number[] {
    return [...this.timers.values()].filter((t) => t.every === undefined).map((t) => t.at - this.now);
  }
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, t] = next;
      this.now = t.at;
      if (t.every !== undefined) t.at += t.every;
      else this.timers.delete(id);
      t.fn();
      await flush();
    }
    this.now = end;
    await flush();
  }
}
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

class FakeSocket {
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

const inst = (over: Partial<Instance> = {}): Instance => ({
  id: "inst-aaaaaaaa",
  name: "box · repo",
  defaultName: "box · repo",
  kind: "jlcode",
  machineId: "m".repeat(22),
  online: true,
  lastSeen: 1,
  status: null,
  ...over,
});
const roster = (instances: Instance[], capped = false): PageRoster => ({ ...EMPTY_ROSTER, guard: { capped, resetsAt: capped ? 86_400_000 : null }, instances });
const base = { auth: "ok" as const, selected: "inst-aaaaaaaa", mounted: false, hiddenLong: false, failed: false };

describe("what the selected tab shows (§4 precedence)", () => {
  it("signed out → capped → offline → the frame", () => {
    const offline = roster([inst({ online: false })], true);
    expect(decide({ ...base, auth: "signed-out", roster: offline, mounted: true })).toEqual({ show: "signed-out", mount: false, unmount: true });
    expect(decide({ ...base, roster: offline, mounted: true })).toEqual({ show: "paused", mount: false, unmount: true });
    expect(decide({ ...base, roster: roster([inst({ online: false })]) })).toEqual({ show: "offline", mount: false, unmount: false });
    expect(decide({ ...base, roster: roster([inst()]) })).toEqual({ show: "frame", mount: true, unmount: false });
  });

  it("an offline instance gets no frame; it mounts by itself once online", () => {
    const off = decide({ ...base, roster: roster([inst({ online: false })]) });
    expect(off.mount).toBe(false);
    const on = decide({ ...base, roster: roster([inst({ online: true })]) });
    expect(on).toMatchObject({ show: "frame", mount: true });
  });

  it("a frame mounted while online is kept when its instance drops (JLCode's bus recovers it)", () => {
    expect(decide({ ...base, roster: roster([inst({ online: false })]), mounted: true })).toEqual({ show: "frame", mount: false, unmount: false });
  });

  it("hidden past 5 min: unmounted, and remounted on return only if online and not capped", () => {
    expect(decide({ ...base, roster: roster([inst()]), mounted: true, hiddenLong: true })).toMatchObject({ show: "hidden", unmount: true, mount: false });
    expect(decide({ ...base, roster: roster([inst()]) })).toMatchObject({ mount: true });
    expect(decide({ ...base, roster: roster([inst({ online: false })]) })).toMatchObject({ mount: false, show: "offline" });
    expect(decide({ ...base, roster: roster([inst()], true) })).toMatchObject({ mount: false, show: "paused" });
  });

  it("private / not configured / loading never mount; an unreachable proxy keeps a mounted frame", () => {
    for (const auth of ["private", "not-configured", "unknown"] as const) {
      expect(decide({ ...base, auth, roster: roster([inst()]), mounted: true })).toMatchObject({ mount: false, unmount: true });
    }
    expect(decide({ ...base, auth: "unreachable", roster: roster([inst()]), mounted: true })).toEqual({ show: "frame", mount: false, unmount: false });
    expect(decide({ ...base, auth: "unreachable", roster: roster([inst()]) })).toMatchObject({ show: "unreachable", mount: false });
  });

  it("the renderer is chosen by kind: only jlcode has one (X-70 later)", () => {
    expect(decide({ ...base, roster: roster([inst({ kind: "adapter" })]) })).toMatchObject({ show: "unsupported", mount: false });
  });

  it("no instances, none selected, a failed mint", () => {
    expect(decide({ ...base, roster: roster([]), selected: null }).show).toBe("empty");
    expect(decide({ ...base, roster: roster([inst()]), selected: null }).show).toBe("list");
    expect(decide({ ...base, roster: roster([inst()]), failed: true })).toMatchObject({ show: "error", mount: false });
  });
});

describe("tabs and badges (§6, §13 (b))", () => {
  it("the badge counts awaiting from the agent-neutral core only", () => {
    const i = inst({ status: { kind: "jlcode", busy: true, awaiting: ["approval", "input", "input"], title: null, lastActivity: 1 } });
    expect(badgeOf(i)).toEqual({ count: 3, kinds: ["approval", "input"], busy: true });
    expect(badgeOf(inst())).toEqual({ count: 0, kinds: [], busy: false });
    expect(badgeOf({ ...i, online: false })).toEqual({ count: 3, kinds: ["approval", "input"], busy: false });
    expect(tabLabel(i)).toBe("box · repo (3 waiting)");
    expect(tabLabel(inst({ online: false }))).toBe("box · repo — offline");
  });

  it("selection: the link wins, then the current one, then (desktop) the first online", () => {
    const r = roster([inst({ id: "inst-offline1", online: false }), inst({ id: "inst-online01" })]);
    expect(pickSelected(r, null, "inst-offline1", true)).toBe("inst-offline1");
    expect(pickSelected(r, "inst-offline1", null, true)).toBe("inst-offline1");
    expect(pickSelected(r, null, "inst-notthere", true)).toBe("inst-online01");
    expect(pickSelected(r, "inst-gone0000", null, true)).toBe("inst-online01");
    expect(pickSelected(r, null, null, false)).toBeNull(); // a phone: the list is home
    expect(pickSelected(roster([]), null, null, true)).toBeNull();
  });

  it("applyFrame: a snapshot replaces, a delta replaces one known instance, junk is ignored", () => {
    let r = applyFrame(EMPTY_ROSTER, { t: "fleet", login: "j", avatar: null, guard: { capped: true, resetsAt: 5 }, instances: [inst()], machines: [] });
    expect(r).toMatchObject({ login: "j", guard: { capped: true, resetsAt: 5 }, instances: [{ id: "inst-aaaaaaaa" }] });
    r = applyFrame(r, { t: "instance", ...inst({ name: "renamed" }) });
    expect(r.instances[0]!.name).toBe("renamed");
    expect(r.instances[0]).not.toHaveProperty("t");
    expect(applyFrame(r, { t: "instance", ...inst({ id: "inst-unknown0" }) })).toBe(r);
    expect(applyFrame(r, { t: "later-kind" })).toBe(r);
    expect(applyFrame(r, null)).toBe(r);
    expect(applyFrame(r, { t: "fleet", instances: "nope" })).toBe(r);
  });
});

describe("rows are patched in place from displayed values only", () => {
  const st = (over: Partial<NonNullable<Instance["status"]>> = {}) => ({ kind: "jlcode", busy: false, awaiting: ["input"], title: null, lastActivity: 1, ...over });

  it("a status delta that changes nothing shown yields the same view (no element touched)", () => {
    const a = inst({ status: st() });
    const b = inst({ status: { ...st({ lastActivity: 999 }), jlcode: { sessions: 3, agents: 1, version: "9" } } as Instance["status"] });
    expect(JSON.stringify(tabView(b, "x", 0))).toBe(JSON.stringify(tabView(a, "x", 0)));
    expect(JSON.stringify(instanceRowView(b, 0))).toBe(JSON.stringify(instanceRowView(a, 0)));
  });

  it("what is shown changes the view: badge, busy, selection, offline + last seen", () => {
    const base0 = tabView(inst({ status: st() }), null, 0);
    expect(base0).toMatchObject({ key: "inst-aaaaaaaa", badge: "1", busy: false, current: false, seen: null, offline: false });
    expect(tabView(inst({ status: st({ busy: true }) }), null, 0).busy).toBe(true);
    expect(tabView(inst({ status: st() }), "inst-aaaaaaaa", 0).current).toBe(true);
    expect(tabView(inst({ online: false, lastSeen: 0 }), null, 5 * 60_000)).toMatchObject({ offline: true, seen: "5 min ago", badge: null });
    expect(instanceRowView(inst({ online: false }), 0).canForget).toBe(true);
    expect(instanceRowView(inst({ name: "mine" }), 0).sub).toBe("box · repo · online");
    expect(machineRowView({ id: "m1", label: "lab", pairedAt: new Date(2026, 11, 22).getTime(), pairedFrom: "Austin, US", lastSeen: 1, online: true }, 0)).toEqual({
      key: "m1",
      label: "lab",
      offline: false,
      sub: "paired 2026-12-22 from Austin, US · online",
    });
  });

  it("keyedPlan keeps every element whose id survives", () => {
    expect(keyedPlan(["a", "b", "c"], ["c", "a", "d"])).toEqual({ create: ["d"], remove: ["b"], keep: ["c", "a"] });
    expect(keyedPlan([], ["a"])).toEqual({ create: ["a"], remove: [], keep: [] });
  });
});

describe("the roster socket's loop (§3)", () => {
  function harness(answers: Array<"go" | "retry" | "stop">) {
    const clock = new Clock();
    const sockets: FakeSocket[] = [];
    const frames: string[] = [];
    let reads = 0;
    const link = rosterLink({
      readState: async () => {
        reads++;
        return answers.shift() ?? "retry";
      },
      open: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      onFrame: (d) => frames.push(d),
      onSocket: () => {},
      timers: clock.timersApi,
      random: () => 0.5, // no jitter
    });
    return { clock, sockets, frames, link, reads: () => reads };
  }

  it("reads /fleet/state before every attempt, backs off 1 s doubling to 30 s, resets on open", async () => {
    const t = harness(["go", "go", "go", "go", "go", "go", "go", "go"]);
    t.link.start();
    await flush();
    expect(t.reads()).toBe(1);
    t.sockets[0]!.onopen!();
    // Closed five times without opening: 1, 2, 4, 8, 16 s …
    const waits: number[] = [];
    let s = t.sockets[0]!;
    for (let i = 0; i < 6; i++) {
      s.onclose!();
      waits.push(t.clock.pending()[0]!);
      await t.clock.advance(waits.at(-1)!);
      s = t.sockets.at(-1)!;
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000]);
    expect(t.reads()).toBe(7);
    // … and an open resets it.
    s.onopen!();
    s.onclose!();
    expect(t.clock.pending()).toEqual([1000]);
  });

  it("401 (stop) ends the loop: no socket, no further attempt", async () => {
    const t = harness(["go", "stop"]);
    t.link.start();
    await flush();
    t.sockets[0]!.onopen!();
    t.sockets[0]!.onclose!(); // e.g. 1008 after sign-out-everywhere
    await t.clock.advance(1000);
    expect(t.reads()).toBe(2);
    expect(t.sockets).toHaveLength(1);
    expect(t.link.stopped).toBe(true);
    expect(t.clock.pending()).toEqual([]);
  });

  it("retry (proxy down, 503) waits without opening a socket", async () => {
    const t = harness(["retry", "retry", "go"]);
    t.link.start();
    await flush();
    expect(t.sockets).toHaveLength(0);
    await t.clock.advance(1000);
    await t.clock.advance(2000);
    expect(t.sockets).toHaveLength(1);
  });

  it("pings every 30 s while open, ignores pong, hands frames on", async () => {
    const t = harness(["go"]);
    t.link.start();
    await flush();
    const s = t.sockets[0]!;
    s.onopen!();
    await t.clock.advance(PING_MS * 2);
    expect(s.sent).toEqual(["ping", "ping"]);
    s.onmessage!({ data: "pong" });
    s.onmessage!({ data: '{"t":"fleet"}' });
    expect(t.frames).toEqual(['{"t":"fleet"}']);
    s.onclose!();
    await t.clock.advance(PING_MS);
    expect(s.sent).toHaveLength(2);
  });

  it("stop() closes the socket and cancels a pending retry", async () => {
    const t = harness(["go"]);
    t.link.start();
    await flush();
    t.link.stop();
    expect(t.sockets[0]!.closed).toBe(true);
    t.sockets[0]!.onclose!();
    expect(t.clock.pending()).toEqual([]);
  });

  it("stateOutcome: 401 stop, 403 private stop, 503 not configured retry, blip keeps what was known", () => {
    expect(stateOutcome(200)).toEqual({ auth: "ok", next: "go" });
    expect(stateOutcome(401)).toEqual({ auth: "signed-out", next: "stop" });
    expect(stateOutcome(403)).toEqual({ auth: "private", next: "stop" });
    expect(stateOutcome(503)).toEqual({ auth: "not-configured", next: "retry" });
    expect(stateOutcome(null)).toEqual({ auth: null, next: "retry" });
    expect(stateOutcome(500)).toEqual({ auth: null, next: "retry" });
  });

  it("retryDelay: ±20 % jitter after the cap", () => {
    expect(retryDelay(0, () => 0)).toBe(800);
    expect(retryDelay(0, () => 1)).toBe(1200);
    expect(retryDelay(20, () => 1)).toBe(RETRY.capMs * 1.2);
  });
});

describe("the hidden unmount (§10)", () => {
  it("fires after 5 min hidden, not before; seen again → remount", async () => {
    const clock = new Clock();
    const changes: boolean[] = [];
    const w = hiddenWatch({ timers: clock.timersApi, onChange: (l) => changes.push(l) });
    w.visibility(true);
    await clock.advance(HIDDEN_UNMOUNT_MS - 1);
    w.visibility(false); // back just in time: nothing happened
    expect(changes).toEqual([]);
    w.visibility(true);
    await clock.advance(HIDDEN_UNMOUNT_MS);
    expect(changes).toEqual([true]);
    w.visibility(false);
    expect(changes).toEqual([true, false]);
  });
});

describe("the pass's expiry bar (§4)", () => {
  it("nothing until 10 min before exp, then 'soon', then 'expired' — and never an auto-reload", () => {
    const exp = 12 * 3_600_000;
    expect(expiryState(exp, 0)).toEqual({ bar: null, nextInMs: exp - EXPIRY_WARN_MS });
    expect(expiryState(exp, exp - EXPIRY_WARN_MS)).toEqual({ bar: "soon", nextInMs: EXPIRY_WARN_MS });
    expect(expiryState(exp, exp - 1)).toEqual({ bar: "soon", nextInMs: 1 });
    expect(expiryState(exp, exp)).toEqual({ bar: "expired", nextInMs: null });
  });

  it("exp on this browser's clock, corrected by the proxy's Date header", () => {
    const exp = 1_000_000; // seconds
    const local = 999_000_000;
    // The server is 5 min ahead: the pass expires 5 min earlier on our clock.
    expect(localExpiry(exp, new Date(local + 300_000).toUTCString(), local)).toBe(exp * 1000 - 300_000);
    expect(localExpiry(exp, null, local)).toBe(exp * 1000);
    expect(localExpiry(exp, "garbage", local)).toBe(exp * 1000);
    expect(localExpiry(exp, new Date(local + 900).toUTCString(), local)).toBe(exp * 1000); // within a second
  });
});

describe("the paused placeholder's re-read (§4, §10)", () => {
  it("at resetsAt + 0–60 s jitter; a past resetsAt waits 30 s", () => {
    expect(resetDelay(100_000, 40_000, () => 0)).toBe(60_000);
    expect(resetDelay(100_000, 40_000, () => 0.999)).toBe(60_000 + 59_940);
    expect(resetDelay(10_000, 40_000, () => 0)).toBe(30_000);
  });
});

describe("links (§3)", () => {
  it("?i=&c= opens an instance at a conversation; junk is dropped", () => {
    expect(parseLink("?i=abcdefgh12&c=cv_0123abcd")).toEqual({ instanceId: "abcdefgh12", conversationId: "cv_0123abcd" });
    expect(parseLink("?i=abcdefgh12&c=cv_1~agent_2")).toEqual({ instanceId: "abcdefgh12", conversationId: "cv_1~agent_2" });
    expect(parseLink("?i=abcdefgh12")).toEqual({ instanceId: "abcdefgh12", conversationId: null });
    expect(parseLink("?c=cv_1")).toEqual({ instanceId: null, conversationId: null });
    expect(parseLink("?i=short&c=cv_1")).toEqual({ instanceId: null, conversationId: null });
    expect(parseLink("?i=abcdefgh12&c=../../x")).toEqual({ instanceId: "abcdefgh12", conversationId: null });
    expect(parseLink("?i=abcdefgh12&c=a~b~c")).toEqual({ instanceId: "abcdefgh12", conversationId: null });
    expect(parseLink("")).toEqual({ instanceId: null, conversationId: null });
  });

  it("frame URL at the trailing slash, ?c= kept; the address bar keeps ?i= only", () => {
    expect(frameUrl("abcdefgh12", "p1.gh-1.0.9.mac", null)).toBe("/i/abcdefgh12/p1.gh-1.0.9.mac/");
    expect(frameUrl("abcdefgh12", "p1.gh-1.0.9.mac", "cv_1~a")).toBe("/i/abcdefgh12/p1.gh-1.0.9.mac/?c=cv_1~a");
    expect(linkFor("abcdefgh12")).toBe("/?i=abcdefgh12");
    expect(linkFor(null)).toBe("/");
  });

  it("sign-in comes back to this page, same-origin paths only", () => {
    expect(signInUrl("/?i=abcdefgh12&c=cv_1")).toBe(`/auth/github?next=${encodeURIComponent("/?i=abcdefgh12&c=cv_1")}`);
    expect(signInUrl("//evil.example/")).toBe("/auth/github?next=%2F");
    expect(signInUrl("/\\evil.example/")).toBe("/auth/github?next=%2F");
  });

  it("paired <date> from <place>", () => {
    const at = new Date(2026, 11, 22, 10).getTime();
    expect(pairedLine({ id: "m", label: "box", pairedAt: at, pairedFrom: "Seattle, US", lastSeen: null, online: false })).toBe("paired 2026-12-22 from Seattle, US");
    expect(pairedLine({ id: "m", label: "box", pairedAt: at, pairedFrom: null, lastSeen: null, online: false })).toBe("paired 2026-12-22 from an unknown place");
  });
});

describe("the page reads what the real DO pushes (§6)", () => {
  it("snapshot → tab; status delta → badge; offline snapshot → greyed, frame kept if mounted", async () => {
    const who = await signIn("1001", "joshua");
    const paired = await pair(who, "laptop");
    const r = (await openRoster(who.cookie)) as Roster;
    let page = EMPTY_ROSTER;
    const fold = () => {
      for (const m of r.messages.splice(0)) page = applyFrame(page, m);
    };
    const m = await connect(paired.token, { name: "laptop · repo" });
    await r.waitFor((x) => x.t === "fleet" && (x.instances as Array<{ online: boolean }>)[0]?.online === true);
    fold();
    const id = pickSelected(page, null, null, true)!;
    expect(id).toBe(m.instanceId);
    expect(page.login).toBe("joshua");
    expect(decide({ ...base, roster: page, selected: id })).toMatchObject({ mount: true });

    m.status({ busy: true, awaiting: ["approval", "input"] });
    await r.waitFor((x) => x.t === "instance");
    fold();
    expect(badgeOf(page.instances[0]!)).toEqual({ count: 2, kinds: ["approval", "input"], busy: true });

    m.close();
    await r.waitFor((x) => x.t === "fleet" && (x.instances as Array<{ online: boolean }>)[0]?.online === false);
    fold();
    expect(page.instances[0]!.online).toBe(false);
    expect(page.instances[0]!.lastSeen).toBeGreaterThan(0);
    expect(decide({ ...base, roster: page, selected: id })).toMatchObject({ show: "offline", mount: false });
    expect(decide({ ...base, roster: page, selected: id, mounted: true })).toMatchObject({ show: "frame", unmount: false });
  });
});
