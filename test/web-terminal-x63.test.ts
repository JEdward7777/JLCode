/**
 * The pull-out terminal's browser logic (X-63, D-131) — `web/src/terminal.ts`:
 * keys, the input queue, the stream's re-opening; and how a slice learns that
 * a panel is open. Tier-0: no DOM, no xterm, no timers but injected ones.
 */
import { describe, it, expect, vi } from "vitest";
import { clipboardKey, InputQueue, isToggleKey, keyRowData, latestOnly, openTerminal, perId, type KeyPress, type TerminalFrame } from "../web/src/terminal";
import { applyDescriptor, applyState, newSlice, sliceFromDescriptor } from "../web/src/session-state";
import { terminalUrl, type BusSource } from "../web/src/api";

const press = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("keys", () => {
  it("F4 alone toggles; with any modifier it is the browser's", () => {
    expect(isToggleKey(press("F4"))).toBe(true);
    for (const mod of ["ctrlKey", "shiftKey", "altKey", "metaKey"]) expect(isToggleKey(press("F4", { [mod]: true })), mod).toBe(false);
    expect(isToggleKey(press("F5"))).toBe(false);
  });

  it("Ctrl+Shift+C/V and Cmd+C/V are the clipboard's; plain Ctrl+C/V are the shell's", () => {
    const cs = { ctrlKey: true, shiftKey: true };
    expect(clipboardKey(press("C", cs))).toBe("copy");
    expect(clipboardKey(press("V", cs))).toBe("paste");
    expect(clipboardKey(press("c", { metaKey: true }))).toBe("copy");
    expect(clipboardKey(press("v", { metaKey: true }))).toBe("paste");
    expect(clipboardKey(press("c", { ctrlKey: true }))).toBeNull();
    expect(clipboardKey(press("v", { ctrlKey: true }))).toBeNull();
    expect(clipboardKey(press("C", { ...cs, altKey: true }))).toBeNull();
    expect(clipboardKey(press("c"))).toBeNull();
    expect(clipboardKey(press("X", cs))).toBeNull();
  });

  it("goes by the letter on a Latin layout and by the key's place on any other", () => {
    const cs = { ctrlKey: true, shiftKey: true };
    expect(clipboardKey(press("С", { ...cs, code: "KeyC" }))).toBe("copy"); // Cyrillic
    expect(clipboardKey(press("J", { ...cs, code: "KeyC" }))).toBeNull(); // Dvorak
  });

  it("the key row's arrows follow the program's cursor-key mode", () => {
    expect(keyRowData("↑", false)).toBe("\x1b[A");
    expect(keyRowData("↓", true)).toBe("\x1bOB");
    expect([keyRowData("Esc", true), keyRowData("Tab", true), keyRowData("Ctrl-C", true)]).toEqual(["\x1b", "\t", "\x03"]);
  });
});

describe("InputQueue", () => {
  /** A server whose answers the test gives one at a time. */
  function wire() {
    const sent: string[] = [];
    const answers: { ok: () => void; fail: () => void }[] = [];
    const q = new InputQueue((data) => {
      sent.push(data);
      return new Promise((ok, fail) => answers.push({ ok, fail: () => fail(new Error("lost")) }));
    });
    return { q, sent, answers };
  }

  it("one request at a time, in order, with what was typed meanwhile in the next", async () => {
    const { q, sent, answers } = wire();
    for (const c of "hello") q.push(c);
    expect(sent).toEqual(["h"]);
    answers[0]!.ok();
    await settle();
    expect(sent).toEqual(["h", "ello"]);
    answers[1]!.ok();
    await settle();
    q.push("!");
    expect(sent).toEqual(["h", "ello", "!"]);
  });

  it("a failure sends nothing again and nothing after it, says how much is in doubt, and waits to be resumed", async () => {
    const { q, sent, answers } = wire();
    const changed = vi.fn();
    q.onChange = changed;
    q.push("rm -r ");
    q.push("dir/é");
    answers[0]!.fail();
    await settle();
    expect(sent).toEqual(["rm -r "]);
    expect(q.lost).toBe(11);
    expect(changed).toHaveBeenCalledTimes(1);
    q.push("x\r"); // not taken while in doubt
    await settle();
    expect(sent).toHaveLength(1);
    q.resume();
    expect(q.lost).toBe(0);
    q.push("ls\r");
    await settle();
    expect(sent).toEqual(["rm -r ", "ls\r"]);
  });
});

describe("latestOnly / perId", () => {
  it("skips values overtaken while one was on its way, and ends on the last, failures or not", async () => {
    const sent: number[] = [];
    let release: (() => void)[] = [];
    const push = latestOnly((n: number) => {
      sent.push(n);
      return new Promise((ok, fail) => release.push(n === 1 ? () => fail(new Error()) : () => ok(0)));
    });
    for (const n of [1, 2, 3, 4]) push(n);
    release.shift()!();
    await settle();
    expect(sent).toEqual([1, 4]);
    release.shift()!();
    await settle();
    push(5);
    expect(sent).toEqual([1, 4, 5]);
  });

  it("perId hands back the same thing for the same id", () => {
    const of = perId((id) => ({ id }));
    expect(of("a")).toBe(of("a"));
    expect(of("a")).not.toBe(of("b"));
  });
});

describe("openTerminal", () => {
  class Source implements BusSource {
    readyState = 1;
    closed = false;
    onopen: BusSource["onopen"] = null;
    onmessage: BusSource["onmessage"] = null;
    onerror: BusSource["onerror"] = null;
    constructor(readonly url: string) {}
    close(): void {
      this.closed = true;
    }
    say(f: TerminalFrame): void {
      this.onmessage?.({ data: JSON.stringify(f) });
    }
  }
  function rig() {
    const sources: Source[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const frames: TerminalFrame[] = [];
    const down = vi.fn();
    let size = { cols: 80, rows: 24 };
    const stream = openTerminal(() => terminalUrl("s", size), { frame: (f) => frames.push(f), down }, {
      open: (url) => (sources.push(new Source(url)), sources.at(-1)!),
      setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.at(-1)!),
      clearTimeout: (h) => void timers.splice(timers.indexOf(h), 1),
      random: () => 0.5,
    });
    return { sources, timers, frames, down, stream, resize: (s: typeof size) => (size = s) };
  }

  it("re-opens after any break — never the browser's own retry — with the size as it is by then", () => {
    const r = rig();
    expect(r.sources[0]!.url).toBe("session/s/terminal?cols=80&rows=24");
    r.sources[0]!.say({ type: "data", data: "x" });
    r.resize({ cols: 100, rows: 30 });
    r.sources[0]!.readyState = 0; // the browser would retry this one itself
    r.sources[0]!.onerror!({});
    expect(r.sources[0]!.closed).toBe(true);
    expect(r.down).toHaveBeenCalledTimes(1);
    r.timers.shift()!.fn();
    expect(r.sources[1]!.url).toBe("session/s/terminal?cols=100&rows=30");
    r.sources[0]!.say({ type: "data", data: "late" }); // the old one is not listened to
    expect(r.frames).toHaveLength(1);
  });

  it("backs off while nothing arrives, and starts over once something has", () => {
    const r = rig();
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      r.sources.at(-1)!.onopen?.({}); // opening alone proves nothing: a stopping server opens and ends
      r.sources.at(-1)!.onerror!({});
      const t = r.timers.shift()!;
      waits.push(t.ms);
      t.fn();
    }
    r.sources.at(-1)!.say({ type: "data", data: "" });
    r.sources.at(-1)!.onerror!({});
    expect([...waits, r.timers[0]!.ms]).toEqual([1000, 2000, 4000, 1000]);
  });

  it("an error frame ends it; so does close, a waiting re-open included", () => {
    const r = rig();
    r.sources[0]!.say({ type: "error", message: "no" });
    expect(r.frames).toEqual([{ type: "error", message: "no" }]);
    r.sources[0]!.onerror!({});
    expect(r.timers).toHaveLength(0);
    const s = rig();
    s.sources[0]!.onerror!({});
    s.stream.close();
    expect(s.timers).toHaveLength(0);
  });
});

describe("whether a thread's panel is open", () => {
  const d = (terminalOpen?: boolean) => ({ id: "s", model: "m", state: { status: "idle", ...(terminalOpen === undefined ? {} : { terminalOpen }) } });
  it("comes with the roster, so a reload has it; null where the server has no terminals", () => {
    expect(newSlice("s").terminalOpen).toBeNull();
    expect(sliceFromDescriptor(d(true)).terminalOpen).toBe(true);
    expect(sliceFromDescriptor(d(false)).terminalOpen).toBe(false);
    expect(sliceFromDescriptor(d()).terminalOpen).toBeNull();
  });
  it("is not changed by an action's answer, only by the roster", () => {
    const open = sliceFromDescriptor(d(true));
    expect(applyState(open, { status: "idle", terminalOpen: false }).terminalOpen).toBe(true);
    expect(applyDescriptor(open, d(false)).terminalOpen).toBe(false);
  });
});
