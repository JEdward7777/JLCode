/**
 * X-69c: the pane's status line while a read_file wait lasts — the text as a
 * pure function over the wait (web/src/wait-status.ts), and the slice reducer
 * showing and clearing it (web/src/session-state.ts).
 */
import { describe, it, expect } from "vitest";
import {
  activeWait,
  shortTarget,
  showElapsed,
  showLimit,
  showPattern,
  waitStatusText,
  waitStatusTitle,
  MAX_PATTERN,
  MAX_TARGET,
  type ActiveWait,
} from "../web/src/wait-status";
import { applyState, composerBusy, hungFor, HUNG_AFTER_MS, newSlice, reduceEvent, sliceFromDescriptor, turnActive } from "../web/src/session-state";
import type { WaitView, WireEvent } from "../web/src/api";

const w = (over: Partial<ActiveWait> = {}): ActiveWait => ({
  kind: "process",
  target: "task_0123456789ab",
  patterns: [],
  since: 0,
  limitMs: 60_000,
  ...over,
});

describe("the status text (X-69c)", () => {
  it("the design's three examples", () => {
    expect(waitStatusText(w({ target: "p3", patterns: [{ source: "listening on", caseless: true }] }), 120_000)).toBe(
      "waiting on p3 for /listening on/i · 2m",
    );
    expect(waitStatusText(w({ kind: "file", target: "logs/app.log" }), 40_000)).toBe("waiting on logs/app.log for new lines · 40s");
    expect(waitStatusText(w({ kind: "appear", target: "report.json" }), 12_000)).toBe("waiting for report.json to appear · 12s");
  });

  it("until vs iuntil, and both at once", () => {
    expect(waitStatusText(w({ patterns: [{ source: "ready", caseless: false }] }), 0)).toBe("waiting on task_0123456789ab for /ready/ · 0s");
    expect(waitStatusText(w({ patterns: [{ source: "ready", caseless: true }] }), 0)).toBe("waiting on task_0123456789ab for /ready/i · 0s");
    expect(
      waitStatusText(
        w({
          patterns: [
            { source: "ready", caseless: false },
            { source: "error|failed", caseless: true },
          ],
        }),
        5_000,
      ),
    ).toBe("waiting on task_0123456789ab for /ready/ or /error|failed/i · 5s");
  });

  it("a process stream other than the interleaved one is named", () => {
    expect(waitStatusText(w({ stream: "stderr" }), 3_000)).toBe("waiting on task_0123456789ab (stderr) for new lines · 3s");
  });

  it("a file to appear, with a pattern to look for once it does", () => {
    expect(waitStatusText(w({ kind: "appear", target: "out/report.json", patterns: [{ source: "done", caseless: false }] }), 1_000)).toBe(
      "waiting for out/report.json to appear, then for /done/ · 1s",
    );
  });

  it("elapsed: seconds, then whole minutes, then hours", () => {
    expect(showElapsed(0)).toBe("0s");
    expect(showElapsed(999)).toBe("0s");
    expect(showElapsed(59_999)).toBe("59s");
    expect(showElapsed(60_000)).toBe("1m");
    expect(showElapsed(119_000)).toBe("1m");
    expect(showElapsed(59 * 60_000 + 59_000)).toBe("59m");
    expect(showElapsed(3_600_000)).toBe("1h 00m");
    expect(showElapsed(3_600_000 + 5 * 60_000)).toBe("1h 05m");
    expect(showElapsed(-50)).toBe("0s"); // a clock that ran backwards
  });

  it("truncation: a long path keeps its end, a long pattern its start", () => {
    const long = "very/deep/folder/structure/that/goes/on/and/on/logs/app.log";
    const short = shortTarget(long);
    expect(short.length).toBeLessThanOrEqual(MAX_TARGET);
    expect(short.startsWith("…/")).toBe(true);
    expect(short.endsWith("logs/app.log")).toBe(true);
    // No folder boundary to cut at: still the tail.
    const flat = "x".repeat(100) + ".log";
    expect(shortTarget(flat)).toBe(`…${flat.slice(flat.length - (MAX_TARGET - 1))}`);
    expect(shortTarget("short.log")).toBe("short.log");

    const pattern = "a".repeat(80);
    const shown = showPattern({ source: pattern, caseless: true });
    expect(shown).toBe(`/${"a".repeat(MAX_PATTERN - 1)}…/i`);
    expect(showPattern({ source: "ok", caseless: false })).toBe("/ok/");

    const line = waitStatusText(w({ kind: "file", target: long, patterns: [{ source: pattern, caseless: false }] }), 4_000);
    expect(line).toBe(`waiting on ${short} for /${"a".repeat(MAX_PATTERN - 1)}…/ · 4s`);
  });

  it("a cut never splits an emoji (a surrogate pair)", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // Every alignment of the cut against the pairs, both ends.
    for (let pad = 0; pad < 4; pad++) {
      const pattern = "x".repeat(pad) + "🚀".repeat(40);
      const shown = showPattern({ source: pattern, caseless: false });
      expect(lone.test(shown), `pattern pad ${pad}`).toBe(false);
      expect(shown.length).toBeLessThanOrEqual(MAX_PATTERN + 2);
      const target = "🚀".repeat(40) + "x".repeat(pad) + ".log";
      const short = shortTarget(target);
      expect(lone.test(short), `target pad ${pad}`).toBe(false);
      expect(short.length).toBeLessThanOrEqual(MAX_TARGET);
      expect(short.endsWith(`${"x".repeat(pad)}.log`)).toBe(true);
    }
  });

  it("the hover text: nothing cut, and the deadline or forever", () => {
    const long = "very/deep/folder/structure/that/goes/on/and/on/logs/app.log";
    const pattern = "b".repeat(80);
    expect(waitStatusTitle(w({ kind: "file", target: long, patterns: [{ source: pattern, caseless: false }], limitMs: 90_000 }))).toBe(
      `waiting on ${long} for /${pattern}/ — gives up after 1m 30s`,
    );
    expect(waitStatusTitle(w({ limitMs: null }))).toBe("waiting on task_0123456789ab for new lines — no time limit (forever)");
    expect(showLimit(500)).toBe("0.5s");
    expect(showLimit(60_000)).toBe("1m");
    expect(showLimit(7_200_000)).toBe("2h");
    expect(showLimit(3_660_000)).toBe("1h 1m");
  });

  it("activeWait counts from the browser's clock, not the server's", () => {
    // The server's clock is an hour ahead; only elapsedMs matters.
    const v: WaitView = {
      kind: "process",
      target: "t",
      patterns: [],
      startedAt: 10_000_000 + 3_600_000,
      deadline: 10_000_000 + 3_600_000 + 60_000,
      elapsedMs: 7_000,
    };
    const a = activeWait(v, 50_000);
    expect(a.since).toBe(43_000);
    expect(a.limitMs).toBe(60_000);
    expect(activeWait({ ...v, deadline: null }, 50_000).limitMs).toBeNull();
    expect("stream" in a).toBe(false);
  });
});

const view = (over: Partial<WaitView> = {}): WaitView => ({
  kind: "file",
  target: "logs/app.log",
  patterns: [{ source: "ready", caseless: true }],
  startedAt: 1,
  deadline: null,
  elapsedMs: 2_000,
  ...over,
});

describe("the slice shows and clears a wait (X-69c)", () => {
  it("a wait event shows it, a null one clears it", () => {
    let s = reduceEvent(newSlice("s1"), { type: "wait", wait: view() } as WireEvent);
    expect(s.wait?.target).toBe("logs/app.log");
    expect(s.wait?.patterns).toEqual([{ source: "ready", caseless: true }]);
    expect(Date.now() - s.wait!.since).toBeGreaterThanOrEqual(2_000);
    // A file that appeared: the phase changes, the line stays.
    s = reduceEvent(s, { type: "wait", wait: view({ kind: "file" }) } as WireEvent);
    expect(s.wait?.kind).toBe("file");
    s = reduceEvent(s, { type: "wait", wait: null } as WireEvent);
    expect(s.wait).toBeNull();
  });

  it("a reloaded page shows a wait already under way", () => {
    const s = sliceFromDescriptor({ id: "s1", model: "m", state: { status: "running", wait: view({ elapsedMs: 30_000 }) } });
    expect(s.wait?.kind).toBe("file");
    expect(Date.now() - s.wait!.since).toBeGreaterThanOrEqual(30_000);
    expect(applyState(s, { status: "running", wait: null }).wait).toBeNull();
    // An older server says nothing: the bus's word stands.
    expect(applyState(s, { status: "running" }).wait).not.toBeNull();
  });

  it("a session at rest has no wait, whatever end this tab missed", () => {
    for (const status of ["idle", "halted"]) {
      const s = reduceEvent(newSlice("s1"), { type: "wait", wait: view() } as WireEvent);
      expect(reduceEvent(s, { type: "status", status } as WireEvent).wait, status).toBeNull();
    }
    const s = reduceEvent(newSlice("s1"), { type: "wait", wait: view() } as WireEvent);
    expect(reduceEvent(s, { type: "status", status: "running" } as WireEvent).wait).not.toBeNull();
  });
});

describe("a turn running its tools is still working (X-69c R1)", () => {
  const withEntry = (toolCalls?: { name: string; arguments: string }[]) =>
    reduceEvent(
      reduceEvent(newSlice("s1"), { type: "assistant-start", parent: null } as WireEvent),
      { type: "entry", entry: { id: "a1", parent: null, type: "assistant", text: "", toolCalls } } as WireEvent,
    );

  it("a reply that called tools keeps the turn working: Stop live, composer queues", () => {
    const s = reduceEvent(withEntry([{ name: "read_file", arguments: "{}" }]), {
      type: "assistant-end",
      entryId: "a1",
      finishReason: "tool_calls",
      truncated: false,
    } as WireEvent);
    expect(s.working).toBe(true);
    expect(s.toolRound).toBe(true);
    expect(turnActive(s)).toBe(true);
    expect(composerBusy(s)).toBe(true);
    // The next model call begins: no longer a tool round.
    const next = reduceEvent(s, { type: "assistant-start", parent: "a1" } as WireEvent);
    expect(next.working).toBe(true);
    expect(next.toolRound).toBe(false);
  });

  it("the entry decides even when the finish reason does not say tool_calls", () => {
    const s = reduceEvent(withEntry([{ name: "read_file", arguments: "{}" }]), {
      type: "assistant-end",
      entryId: "a1",
      finishReason: "stop",
      truncated: false,
    } as WireEvent);
    expect(s.working).toBe(true);
  });

  it("a reply with no tool calls ends the turn", () => {
    const s = reduceEvent(withEntry(), { type: "assistant-end", entryId: "a1", finishReason: "stop", truncated: false } as WireEvent);
    expect(s.working).toBe(false);
    expect(s.toolRound).toBe(false);
    expect(turnActive(s)).toBe(false);
    expect(composerBusy(s)).toBe(false);
  });

  it("a tool round that ends the turn with no event of its own is settled by the status", () => {
    const s = reduceEvent(withEntry([{ name: "x", arguments: "{}" }]), {
      type: "assistant-end",
      entryId: "a1",
      finishReason: "tool_calls",
      truncated: false,
    } as WireEvent);
    for (const status of ["idle", "halted"]) {
      const at = reduceEvent(s, { type: "status", status } as WireEvent);
      expect(at.working, status).toBe(false);
      expect(at.toolRound, status).toBe(false);
    }
    // A turn resumed after an approval runs its tools: running is working.
    const resumed = reduceEvent({ ...s, working: false }, { type: "status", status: "running" } as WireEvent);
    expect(resumed.working).toBe(true);
  });

  it("a slice with a wait up enables Stop and queue mode, whatever `working` says", () => {
    const s = { ...reduceEvent(newSlice("s1"), { type: "wait", wait: view() } as WireEvent), working: false };
    expect(turnActive(s)).toBe(true);
    expect(composerBusy(s)).toBe(true);
    expect(s.toolRound).toBe(true); // a wait is not a hung model request
  });

  it("a page loaded mid-wait knows it is a tool round; at rest it is not", () => {
    const s = sliceFromDescriptor({ id: "s1", model: "m", state: { status: "running", wait: view() } });
    expect(s.toolRound).toBe(true);
    expect(applyState(s, { status: "running" }).toolRound).toBe(true); // a snapshot without the field keeps it
    expect(applyState(s, { status: "idle", wait: null }).toolRound).toBe(false);
  });
});

describe("a quiet tool round is never \"it looks hung\" (X-69c R2)", () => {
  const ev = (s: ReturnType<typeof newSlice>, e: Record<string, unknown>, at: number) => ({ ...reduceEvent(s, e as WireEvent), lastEventAt: at });

  it("the render right after the next model call starts, following a long tool round, shows no banner", () => {
    const t0 = 1_000_000;
    let s = ev(newSlice("s1"), { type: "assistant-start", parent: null }, t0);
    s = ev(s, { type: "entry", entry: { id: "a1", parent: null, type: "assistant", text: "", toolCalls: [{ name: "run_command", arguments: "{}" }] } }, t0);
    s = ev(s, { type: "assistant-end", entryId: "a1", finishReason: "tool_calls", truncated: false }, t0);
    // A 26 s command, silent throughout: a tool round, not a hung request.
    expect(hungFor(s, t0 + 26_000)).toBeNull();
    // It ends, and the next model call starts: the clock starts again from that event.
    s = ev(s, { type: "assistant-start", parent: "a1" }, t0 + 26_000);
    expect(hungFor(s, t0 + 26_000)).toBeNull();
    expect(hungFor(s, t0 + 27_999)).toBeNull();
    // That request really is hung: after 20 s of silence the banner comes.
    expect(hungFor(s, t0 + 26_000 + HUNG_AFTER_MS - 1)).toBeNull();
    expect(hungFor(s, t0 + 26_000 + HUNG_AFTER_MS + 1)).toBe(HUNG_AFTER_MS + 1);
  });

  it("not at rest, not during a wait", () => {
    const s = { ...newSlice("s1"), lastEventAt: 0 };
    expect(hungFor(s, 60_000)).toBeNull();
    const waiting = { ...reduceEvent({ ...s, working: true }, { type: "wait", wait: view() } as WireEvent), lastEventAt: 0 };
    expect(hungFor(waiting, 60_000)).toBeNull();
  });
});
