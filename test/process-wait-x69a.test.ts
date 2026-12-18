/**
 * X-69a: `read_file(process:)` waits — `wait`, `until`, `iuntil` (DECISIONS
 * "X-69 — waiting on output"). Every end cause, the start-point defaults, the
 * matching rules (ANSI stripped, the partial line, the window ending at the
 * match), the burst settle, the skipped-lines note, the refusals, and the
 * Session plumbing that lets Stop and an arriving message cut a wait short —
 * the waited-on process's own end replacing its completion notice.
 *
 * Children here are stand-ins (an EventEmitter with PassThrough streams): the
 * registry only listens to their events and streams, so output arrives exactly
 * when a test writes it. Timing-sensitive cases use short real timers with wide
 * margins, and assert on what came back, never on how long it took to the ms.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RE2JS } from "re2js";
import { spawn } from "node:child_process";
import { shellSpawnOptions, killTree } from "../src/tools/kill-tree";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { Sandbox } from "../src/tools/sandbox";
import { TaskRegistry } from "../src/tools/task-registry";
import { ProcessStore } from "../src/tools/process-store";
import { fileTools } from "../src/tools/file-tools";
import { readProcess, waitProcess, type ProcessWaitRequest, type WaitPattern } from "../src/tools/process-read";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import { ToolRegistry } from "../src/tools/registry";
import { Session } from "../src/session/session";
import type { Tool, ToolContext, ToolInterrupts } from "../src/tools/types";
import type { ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";
import type { SessionEvent } from "../src/session/types";

let root: string;
let data: string;
let store: ProcessStore;
let tasks: TaskRegistry;
let ctx: ToolContext;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69a-ws-"));
  data = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69a-data-"));
  store = new ProcessStore(path.join(data, "processes"));
  tasks = new TaskRegistry({ dir: () => store.lease("cv_test"), graceMs: 50 });
  ctx = { sandbox: new Sandbox([root]), tasks };
});
const opened: Session[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.disposeProcesses();
  tasks.dispose();
  store.stop();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
});

const read = (args: Record<string, unknown>, c: ToolContext = ctx) => fileTools()[0]!.execute(args, c);
const write = (args: Record<string, unknown>) => fileTools()[1]!.execute(args, ctx);
const tick = () => new Promise((r) => setImmediate(r));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeChild(): ChildProcess {
  return Object.assign(new EventEmitter(), {
    pid: 4747,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => true,
  }) as unknown as ChildProcess;
}

/** A stand-in process on `reg`: write to it, end it. */
function fake(reg: TaskRegistry = tasks, background = true) {
  const child = fakeChild();
  const { id } = reg.start("fake job", child, () => {}, { background });
  return {
    id,
    child,
    /** Write to stdout and let the registry take it. */
    async out(s: string) {
      child.stdout!.write(s);
      await tick();
    },
    async err(s: string) {
      child.stderr!.write(s);
      await tick();
    },
    end(code = 0) {
      child.emit("exit", code, null);
      child.emit("close", code, null);
    },
  };
}
const lines = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `${a + i}\n`).join("");

/** Interrupts a test drives by hand. */
function handInterrupts(waiting?: string) {
  const stop = new AbortController();
  const listeners = new Set<(from: string) => void>();
  const api: ToolInterrupts = {
    stop: stop.signal,
    inboundWaiting: () => waiting,
    onInbound: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { api, stop, listeners, send: (from: string) => [...listeners].forEach((l) => l(from)) };
}

/** No listener, hold or timer of a wait may outlive it. */
function released(reg: TaskRegistry, id: string) {
  const internal = reg as unknown as { outputListeners: Map<string, Set<unknown>> };
  expect(internal.outputListeners.has(id)).toBe(false);
  expect(reg.noticeHeld(id)).toBe(false);
}

describe("read results without the new parameters are unchanged", () => {
  it("a plain process read, and one with wait/until/iuntil set to null, read the same", async () => {
    const p = fake();
    await p.out("a\nb\npart");
    const plain = await read({ process: p.id });
    // (Since X-69 review R3 a line shown in part continues at the line after it.)
    expect(plain.content).toBe(
      "a\nb\npart\n[lines 1–2 of 2 so far, then line 3 (still being written) · running — continue with offset 4 (it picks up the rest of line 3)]",
    );
    expect((await read({ process: p.id, wait: null, until: null, iuntil: null })).content).toBe(plain.content);
    p.end();
    expect((await read({ process: p.id, offset: 2 })).content).toBe("b\npart\n[lines 2–3 of 3 · exited 0]");
  });

  it("an ordinary file read is untouched (waits on a path are X-69b: test/file-wait-x69b.test.ts)", async () => {
    fs.writeFileSync(path.join(root, "f.txt"), "one\ntwo\n");
    expect((await read({ path: "f.txt" })).content).toBe("one\ntwo\n");
    expect((await read({ path: "f.txt", wait: null })).content).toBe("one\ntwo\n");
  });
});

describe("a carried line closed by an empty rest (X-69b review R3)", () => {
  it("a match or a miss after it says the line ended, as a bare wait does", async () => {
    const p = fake();
    await p.out("a\npart");
    await read({ process: p.id });
    await p.out("\nERROR x\n");
    expect((await read({ process: p.id, offset: 3, until: "ERROR" })).content).toBe(
      "ERROR x\n[line 2 ended, then line 3 of 3 so far · running · matched /ERROR/ (until) at line 3 — continue with offset 4]",
    );
    await p.out("more");
    await read({ process: p.id, offset: 4 });
    await p.out("\nfine\n");
    expect((await read({ process: p.id, offset: 5, until: "ERROR" })).content).toBe(
      "[checked once — no match for /ERROR/ (until) in line 5; line 4 ended · 5 lines so far · running — continue with offset 6]",
    );
  });
});

describe("refusals, each naming what was odd (X-69 refusal table)", () => {
  it("wait must be seconds (0 or more) or \"forever\"", async () => {
    const p = fake();
    for (const wait of [-1, "-2", "soon", true, {}, "Infinity", Number.NaN]) {
      const r = await read({ process: p.id, wait });
      expect(r.isError, String(wait)).toBe(true);
      expect(r.content).toBe(`read_file 'wait' is seconds (0 or more; fractions are fine) or "forever"`);
    }
    // Accepted forms: a number, a numeric string, a fraction, "forever" (ended at once below).
    p.end();
    for (const wait of [0, "0", 0.25, "1.5", "forever", "FOREVER", " Forever "]) expect((await read({ process: p.id, wait })).isError).toBeFalsy();
  });

  it("until/iuntil: empty, matching the empty string, a newline, invalid, not a string — each names the parameter", async () => {
    const p = fake();
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ until: "" }, /^read_file 'until' is empty/],
      [{ iuntil: "" }, /^read_file 'iuntil' is empty/],
      [{ until: "x*" }, /^read_file 'until' \(\/x\*\/\) matches an empty string, so it would match every line/],
      [{ iuntil: "^" }, /^read_file 'iuntil' \(\/\^\/\) matches an empty string/],
      [{ until: "a\nb" }, /^read_file 'until' contains a newline/],
      [{ until: "(" }, /^read_file 'until' is not a regular expression this matcher accepts: .*missing closing \)/],
      [{ iuntil: "[z-a]" }, /^read_file 'iuntil' is not a regular expression this matcher accepts: /],
      // RE2: no lookaround, no backreferences — named, so the agent can rephrase.
      [{ until: "(?=ready)" }, /^read_file 'until' is not a regular expression this matcher accepts: .*Lookaround and backreferences are not supported/],
      [{ iuntil: "(a)\\1" }, /^read_file 'iuntil' is not a regular expression this matcher accepts: /],
      [{ until: 5 }, /^read_file 'until' must be a string/],
    ];
    for (const [args, want] of cases) {
      const r = await read({ process: p.id, ...args });
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.content).toMatch(want);
    }
    // Only a literal newline is refused: an escaped \n is legal (it just never
    // matches), `[^\n]*` is an ordinary per-line pattern, and `^$` finds empty
    // lines rather than every line.
    for (const until of ["a\\nb", "[^\\n]*x", "^$", "a\\\\nb"]) {
      expect((await read({ process: p.id, until })).isError, until).toBeFalsy();
    }
  });

  it("an offset past the next line to come is refused for a wait; N+1 is the tail cursor", async () => {
    const p = fake();
    await p.out(lines(1, 3));
    const past = await read({ process: p.id, wait: 0, offset: 5 });
    expect(past.isError).toBe(true);
    expect(past.content).toMatch(/^offset 5 is past the end of process .+ \(3 complete lines so far · running\) — a wait starts at an existing line or the next one to come \(offset 4\)/);
    expect((await read({ process: p.id, wait: 0, offset: 4 })).isError).toBeFalsy();
    // Ended: the line after the last is still a legal start (nothing will come).
    p.end();
    expect((await read({ process: p.id, wait: 0, offset: 4 })).content).toBe("[process has ended (exited 0); no new lines will come · 3 lines in all]");
    expect((await read({ process: p.id, wait: 0, offset: 5 })).isError).toBe(true);
  });

  it("offset 0 and limit 0 keep their existing refusals; an unknown id names what is readable", async () => {
    expect((await read({ process: "task_nope", wait: 1 })).content).toMatch(/^No process "task_nope"/);
    const p = fake();
    expect((await read({ process: p.id, wait: 1, offset: 0 })).isError).toBe(true);
    expect((await read({ process: p.id, until: "x", limit: 0 })).isError).toBe(true);
  });
});

describe("searching: until / iuntil", () => {
  it("a pattern without wait is one check from line 1; the window ends at the match; continue from match + 1", async () => {
    const p = fake();
    await p.out("boot\nlistening on 8080\nGET /\n");
    expect((await read({ process: p.id, until: "listening on" })).content).toBe(
      "boot\nlistening on 8080\n[lines 1–2 of 3 so far · running · matched /listening on/ (until) at line 2 — continue with offset 3]",
    );
    // No match: the footer alone, never the log it searched.
    const miss = await read({ process: p.id, until: "panic" });
    expect(miss.content).toBe(
      "[checked once — no match for /panic/ (until) in lines 1–3 · 3 lines so far · running — continue with offset 4]",
    );
    released(tasks, p.id);
  });

  it("iuntil ignores case; until does not; both given, either ends it and the result names which", async () => {
    const p = fake();
    await p.out("Server READY\nerror: disk\n");
    expect((await read({ process: p.id, until: "ready" })).content).toMatch(/^\[checked once — no match for \/ready\/ \(until\)/);
    expect((await read({ process: p.id, iuntil: "ready" })).content).toMatch(/matched \/ready\/i \(iuntil\) at line 1 —/);
    const both = await read({ process: p.id, until: "error", iuntil: "nomatch" });
    expect(both.content).toMatch(/matched \/error\/ \(until\) at line 2/);
    const both2 = await read({ process: p.id, until: "nomatch", iuntil: "ERROR" });
    expect(both2.content).toMatch(/matched \/ERROR\/i \(iuntil\) at line 2/);
    const none = await read({ process: p.id, until: "x1", iuntil: "x2" });
    expect(none.content).toContain("no match for /x1/ (until) or /x2/i (iuntil)");
    // A set of strings is one alternation.
    expect((await read({ process: p.id, until: "panic|error" })).content).toMatch(/matched \/panic\|error\/ \(until\) at line 2/);
  });

  it("matches the text with colour codes removed, and shows it unchanged", async () => {
    const p = fake();
    await p.out("ok\n\x1b[1;31mErr\x1b[0mor:\x1b[0m boom\n");
    const r = await read({ process: p.id, until: "^Error: boom$" });
    expect(r.content).toBe(
      "ok\n\x1b[1;31mErr\x1b[0mor:\x1b[0m boom\n[lines 1–2 of 2 so far · running · matched /^Error: boom$/ (until) at line 2 — continue with offset 3]",
    );
  });

  it("the partial last line is tested: a prompt matches 'still being written', and the wait can continue after it", async () => {
    const p = fake();
    await p.out("Welcome\nName: ");
    const r = await read({ process: p.id, until: "Name: $" });
    expect(r.content).toBe(
      "Welcome\nName: \n[line 1 of 1 so far, then line 2 (still being written) · running · " +
        "matched /Name: $/ (until) at line 2 (still being written) — continue with offset 3 (it picks up the rest of line 2)]",
    );
    // Offset 3 starts with the unseen rest of line 2 — the reply that
    // finishes the prompt — and only that part is searched (review R3).
    const next = read({ process: p.id, wait: 5, until: "Hello|Name", offset: 3 });
    await p.out("Hello Bob\nAge: ");
    expect((await next).content).toBe(
      "[line 2, continued] Hello Bob\n[the rest of line 2 · running · matched /Hello|Name/ (until) in the rest of line 2 — continue with offset 3]",
    );
    // Line 2 has now been shown whole: offset 3 is line 3 as usual.
    expect((await read({ process: p.id, offset: 3 })).content).toBe(
      "Age: \n[no new complete lines yet; line 3 (above) is still being written · running — continue with offset 4 (it picks up the rest of line 3)]",
    );
    expect((await read({ process: p.id, offset: 4 })).content).toBe(
      "[no new output yet; line 3 is still being written · running — poll again with offset 4]",
    );
    expect((await read({ process: p.id, wait: 0, offset: 4 })).content).toBe(
      "[checked once — no new output after the part of line 3 already shown · running — continue with offset 4]",
    );
    // Past that is past the end, for reads and waits alike.
    expect((await read({ process: p.id, wait: 0, offset: 5 })).isError).toBe(true);
    expect((await read({ process: p.id, offset: 5 })).isError).toBe(true);
  });

  it("an all-partial prompt (no complete line yet) matches as line 1", async () => {
    const p = fake();
    await p.out("Password: ");
    expect((await read({ process: p.id, iuntil: "password" })).content).toBe(
      "Password: \n[line 1 (still being written) · running · matched /password/i (iuntil) at line 1 (still being written) — " +
        "continue with offset 2 (it picks up the rest of line 1)]",
    );
  });

  it("limit means that many lines ending at the match", async () => {
    const p = fake();
    await p.out(lines(1, 50));
    expect((await read({ process: p.id, until: "^30$", limit: 5 })).content).toBe(
      "26\n27\n28\n29\n30\n[lines 26–30 of 50 so far · running · matched /^30$/ (until) at line 30 — continue with offset 31]",
    );
    // Waiting again from match + 1 finds the next match; the window never
    // reaches back before the offset.
    expect((await read({ process: p.id, until: "^3", offset: 31, limit: 2 })).content).toMatch(/^31\n\[line 31 .* at line 31 — continue with offset 32\]$/);
    expect((await read({ process: p.id, until: "^6$", offset: 5, limit: 10 })).content).toMatch(/^5\n6\n\[lines 5–6 of 50/);
  });

  it("without limit, over the char budget the head is dropped and the footer says which lines were not shown", async () => {
    const p = fake();
    await p.out(lines(1, 40));
    const r = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "^35$")], maxChars: 12 }));
    // Budget 12 chars: "32\n33\n34\n35\n" is exactly 12.
    expect(r.content).toBe(
      "32\n33\n34\n35\n[lines 32–35 of 40 so far · running · matched /^35$/ (until) at line 35 · lines 1–31 not shown — continue with offset 36]",
    );
  });

  it("a negative offset is resolved once, when the call begins", async () => {
    const p = fake();
    await p.out(lines(1, 10));
    const w = read({ process: p.id, offset: -2, wait: 5, until: "^(9|12)$" });
    expect((await w).content).toMatch(/^9\n\[line 9 of 10 so far · running · matched .* at line 9 — continue with offset 10\]$/);
    const later = read({ process: p.id, offset: -1, wait: 5, until: "^1[0-9]$" });
    await p.out(lines(11, 12));
    // -1 was line 10, which already matches; the start did not move to 12.
    expect((await later).content).toMatch(/at line 10 —/);
  });

  it("waits for a match that arrives later, from the existing lines on", async () => {
    const p = fake();
    await p.out("starting\n");
    const w = read({ process: p.id, wait: "forever", until: "ready" });
    await p.out("loading\n");
    await p.out("ready on :3000\nmore\n");
    expect((await w).content).toBe(
      "starting\nloading\nready on :3000\n[lines 1–3 of 4 so far · running · matched /ready/ (until) at line 3 — continue with offset 4]",
    );
    released(tasks, p.id);
  });

  it("per stream: stdout and stderr have their own line numbers", async () => {
    const p = fake();
    await p.out("o1\n");
    await p.err("e1\nfatal\n");
    expect((await read({ process: p.id, stream: "stderr", until: "fatal" })).content).toMatch(/^e1\nfatal\n\[lines 1–2 of 2 so far · running · matched/);
    expect((await read({ process: p.id, until: "fatal" })).content).toMatch(/at line 3 —/);
  });
});

describe("waiting for new output (no pattern)", () => {
  it("a bare wait waits for lines after the end as it stood when the call began, and says so", async () => {
    const p = fake();
    await p.out(lines(1, 3));
    const w = waitProcess(tasks, req(p.id, { waitMs: 5000 }), undefined, { settleMs: 30, settleCapMs: 1000 });
    await p.out("4\n5\n");
    expect((await w).content).toBe(
      "4\n5\n[lines 4–5 of 5 so far · running · new output — waited for lines after 3, the end when the wait began — continue with offset 6]",
    );
    released(tasks, p.id);
  });

  it("with an offset whose lines already exist, returns them at once as new output", async () => {
    const p = fake();
    await p.out(lines(1, 3));
    expect((await read({ process: p.id, wait: 30, offset: 2 })).content).toBe(
      "2\n3\n[lines 2–3 of 3 so far · running · new output — continue with offset 4]",
    );
  });

  it("wait: 0 is an ordinary read with the wait footer", async () => {
    const p = fake();
    await p.out(lines(1, 3));
    expect((await read({ process: p.id, wait: 0 })).content).toBe(
      "[checked once — no new lines after line 3 (the end when the wait began) · running — continue with offset 4]",
    );
    expect((await read({ process: p.id, wait: 0, offset: 3 })).content).toBe("3\n[line 3 of 3 so far · running · new output — continue with offset 4]");
  });

  it("timing out shows the line still being written, as a plain read would", async () => {
    const p = fake();
    await p.out("a\nName: ");
    expect((await read({ process: p.id, wait: 0.05 })).content).toBe(
      "Name: \n[timed out after 0.05s — no new lines after line 1 (the end when the wait began); line 2 (above) is still being written · running — continue with offset 3 (it picks up the rest of line 2)]",
    );
  });

  it("collects a burst: lines printed close together come back together", async () => {
    const p = fake();
    const w = waitProcess(tasks, req(p.id, { waitMs: 5000 }), undefined, { settleMs: 150, settleCapMs: 3000 });
    await p.out("1\n");
    await pause(20);
    await p.out("2\n3\n");
    await pause(20);
    await p.out("4\n");
    const r = await w;
    expect(r.content).toMatch(/^1\n2\n3\n4\n\[lines 1–4 of 4 so far · running · new output/);
  });

  it("a stream that never pauses still returns, at the settle cap", async () => {
    const p = fake();
    let i = 0;
    const feeder = setInterval(() => p.child.stdout!.write(`${++i}\n`), 10);
    try {
      const w = waitProcess(tasks, req(p.id, { waitMs: 20_000 }), undefined, { settleMs: 200, settleCapMs: 300 });
      const r = await Promise.race([w, pause(5000).then(() => undefined)]);
      expect(r, "the wait never returned").toBeDefined();
      expect(r!.content).toMatch(/· running · new output — waited for lines after 0/);
      expect(r!.content.split("\n").length).toBeGreaterThan(3);
    } finally {
      clearInterval(feeder);
    }
  });

  it("a very long wait does not fire at once (setTimeout's 24.8-day ceiling)", async () => {
    const p = fake();
    const w = read({ process: p.id, wait: 1e9 });
    await pause(30);
    await p.out("x\n");
    expect((await w).content).toMatch(/^x\n\[line 1 of 1 so far · running · new output/);
  });
});

describe("an ended process, and one that ends during the wait", () => {
  it("ended: a bare wait returns at once; a pattern searches what exists, its last unterminated line included", async () => {
    const p = fake();
    await p.out("a\nb\ntail without newline");
    p.end(2);
    expect((await read({ process: p.id, wait: "forever" })).content).toBe(
      "[process has ended (exited 2); no new lines will come · 3 lines in all]",
    );
    expect((await read({ process: p.id, wait: "forever", offset: 2 })).content).toBe(
      "b\ntail without newline\n[lines 2–3 of 3 · exited 2 · process has ended (exited 2); no new lines will come]",
    );
    expect((await read({ process: p.id, until: "newline$" })).content).toBe(
      "a\nb\ntail without newline\n[lines 1–3 of 3 · exited 2 · matched /newline$/ (until) at line 3]",
    );
    expect((await read({ process: p.id, until: "^a$" })).content).toBe(
      "a\n[line 1 of 3 · exited 2 · matched /^a$/ (until) at line 1 — continue with offset 2]",
    );
    expect((await read({ process: p.id, wait: 10, until: "zzz" })).content).toBe(
      "[process has ended (exited 2) — no match for /zzz/ (until) in lines 1–3]",
    );
  });

  it("ends during a pattern wait with no match: the footer reports the end and the lines searched", async () => {
    const p = fake();
    await p.out(lines(1, 40));
    const w = read({ process: p.id, wait: "forever", until: "listening", offset: 41 });
    await p.out(lines(41, 60));
    p.end(1);
    expect((await w).content).toBe("[process ended (exited 1) while waiting — no match for /listening/ (until) in lines 41–60]");
    released(tasks, p.id);
  });

  it("a last line with no newline matches while still being written, before the process ends", async () => {
    const p = fake();
    const w = read({ process: p.id, wait: "forever", until: "done" });
    await p.out("work\nall done");
    p.end(0);
    expect((await w).content).toBe(
      "work\nall done\n[line 1 of 1 so far, then line 2 (still being written) · running · matched /done/ (until) at line 2 (still being written) — " +
        "continue with offset 3 (it picks up the rest of line 2)]",
    );
    // Once ended it is an ordinary last line.
    expect((await read({ process: p.id, until: "done" })).content).toBe("work\nall done\n[lines 1–2 of 2 · exited 0 · matched /done/ (until) at line 2]");
  });

  it("ends during a bare wait: the new lines, and the end", async () => {
    const p = fake();
    await p.out("1\n");
    const w = read({ process: p.id, wait: "forever" });
    await pause(10);
    p.end(0);
    expect((await w).content).toBe("[process ended (exited 0) while waiting — no new lines after line 1 (the end when the wait began)]");
    const q = fake();
    const w2 = waitProcess(tasks, req(q.id, { waitMs: "forever" }), undefined, { settleMs: 5000, settleCapMs: 10_000 });
    await q.out("bye\n");
    q.end(3);
    expect((await w2).content).toBe("bye\n[line 1 of 1 · exited 3 · process ended (exited 3) while waiting]");
  });
});

describe("interrupts: an arriving message and Stop", () => {
  it("a message ends the wait and the result names the sender, with any new output", async () => {
    const p = fake();
    await p.out("1\n");
    const ints = handInterrupts();
    const w = waitProcess(tasks, req(p.id, { waitMs: "forever" }), ints.api, { settleMs: 5000, settleCapMs: 10_000 });
    await p.out("2\n");
    ints.send("agent-2");
    expect((await w).content).toBe(
      "2\n[line 2 of 2 so far · running · interrupted: a message arrived from agent-2 — waited for lines after 1, the end when the wait began — continue with offset 3]",
    );
    expect(ints.listeners.size).toBe(0);
    released(tasks, p.id);
  });

  it("a pattern wait interrupted by a message: the footer alone", async () => {
    const p = fake();
    await p.out(lines(1, 5));
    const ints = handInterrupts();
    const w = waitProcess(tasks, req(p.id, { waitMs: 60_000, patterns: [pat("until", "ready")] }), ints.api);
    ints.send("the user");
    expect((await w).content).toBe(
      "[interrupted: a message arrived from the user — no match for /ready/ (until) in lines 1–5 · 5 lines so far · running — continue with offset 6]",
    );
  });

  it("a message already waiting when the wait begins ends it at once", async () => {
    const p = fake();
    const ints = handInterrupts("process task_x, which ended");
    expect((await waitProcess(tasks, req(p.id, { waitMs: "forever" }), ints.api)).content).toBe(
      "[interrupted: a message arrived from process task_x, which ended — no lines yet · running — continue with offset 1]",
    );
  });

  it("Stop ends the wait", async () => {
    const p = fake();
    const ints = handInterrupts();
    const w = waitProcess(tasks, req(p.id, { waitMs: "forever", patterns: [pat("iuntil", "x")] }), ints.api);
    await pause(10);
    ints.stop.abort();
    expect((await w).content).toBe(
      "[stopped: Stop was pressed while waiting — no match for /x/i (iuntil) — no lines yet · 0 lines so far · running — continue with offset 1]",
    );
    released(tasks, p.id);
  });
});

describe("review R1 fixes", () => {
  it.skipIf(process.platform === "win32")("a real prompt, then stdin, then the reply: the offered offset carries the reply", async () => {
    const child = spawn(`printf 'Name: '; read x; echo "Hello $x"; sleep 30`, shellSpawnOptions(root));
    const { id } = tasks.start("prompt", child, () => killTree(child), { background: true });
    const first = await read({ process: id, wait: 10, until: "^Name: " });
    expect(first.content).toMatch(/matched \/\^Name: \/ \(until\) at line 1 \(still being written\) — continue with offset 2 \(it picks up the rest of line 1\)\]$/);
    const wrote = await write({ process: id, content: "Bob\n" });
    expect(wrote.content).toContain(`read_file(process: "${id}", offset: 2, wait: 30, until: "<what you expect>")`);
    const reply = await read({ process: id, wait: 10, until: "Hello", offset: 2 });
    expect(reply.content).toBe(
      "[line 1, continued] Hello Bob\n[the rest of line 1 · running · matched /Hello/ (until) in the rest of line 1 — continue with offset 2]",
    );
    tasks.kill(id, "user");
  });

  it("a miss over a line searched only in part says so; a clipped match says 'at least'", async () => {
    const p = fake();
    await p.out(`${"q".repeat(500)}\nshort\n${"m".repeat(900)}\n`);
    // maxChars 100 → over-cap lines are searched in their first and last 400
    // bytes: line 1 (500) whole, line 3 (900) all but its middle.
    const miss = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "NEEDLE")], maxChars: 100 }));
    expect(miss.content).toBe(
      "[checked once — no match for /NEEDLE/ (until) in lines 1–3 (line 3 was searched only in its first and last 400 bytes) · 3 lines so far · running — continue with offset 4]",
    );
    // A budget with room for the full marker (review R6: a smaller one takes
    // the short one): byte cap 800, the line cut there.
    await p.out(`${"r".repeat(700)}HIT${"s".repeat(400)}\n`);
    const hit = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "HIT")], maxChars: 200, offset: 4 }));
    expect(hit.content).toMatch(/\[line 4 clipped to characters [\d,]+–[\d,]+ of at least 800, around the match/);
    await p.out(`${"r".repeat(200)}HIT${"s".repeat(400)}\n`);
    const small = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "HIT")], maxChars: 100, offset: 5 }));
    expect(small.content).toMatch(/HIT[s…]* \[line 5: around the match; colour codes removed\]\n/);
    expect(small.content.split("\n")[0]!.length).toBeLessThanOrEqual(100);
  });

  it("a throwing task-event listener does not keep a wait from hearing its process end", async () => {
    const p = fake();
    tasks.onEvent((e) => {
      if (e.type === "task-end") throw new Error("ui blew up");
    });
    const w = read({ process: p.id, wait: "forever" });
    await pause(10);
    expect(() => p.end(0)).toThrow("ui blew up"); // still surfaced to the caller, as before
    expect((await w).content).toMatch(/^\[process ended \(exited 0\) while waiting/);
  });

  it("CRLF: a trailing \\r is not in the way of $, and is still shown", async () => {
    const p = fake();
    await p.out("booting\r\nready\r\n");
    expect((await read({ process: p.id, until: "ready$" })).content).toBe(
      "booting\r\nready\r\n[lines 1–2 of 2 so far · running · matched /ready$/ (until) at line 2 — continue with offset 3]",
    );
  });

  it("a matching line over the budget shows the stretch around the match, marked; the lines before are dropped", async () => {
    const p = fake();
    await p.out(`before\n${"a".repeat(500)}\x1b[31mNEEDLE\x1b[0m${"b".repeat(500)}\n`);
    const r = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "NEEDLE")], maxChars: 200 }));
    expect(r.content).toContain("NEEDLE");
    expect(r.content).not.toContain("\x1b[31m");
    expect(r.content).toMatch(/^…a+NEEDLEb+… \[line 2 clipped to characters \d+–\d+ of at least [\d,]+, around the match; colour codes removed\]\n/);
    // What the excerpt left out is named in the footer, as the dropped line is (review R6).
    expect(r.content).toMatch(/\[line 2 of 2 so far · running · matched \/NEEDLE\/ \(until\) at line 2 · line 1 not shown · characters 1–[\d,]+ of line 2 not shown \(offset 2 shows them\) — continue with offset 3\]$/);
    expect(r.content.split("\n")[0]!.length).toBeLessThanOrEqual(200);
  });

  it("an ended process's unterminated last line is held to the budget too", async () => {
    const p = fake();
    await p.out(`x\n${"z".repeat(1000)}END`);
    p.end(0);
    const r = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "END$")], maxChars: 300 }));
    const [first, second] = r.content.split("\n");
    expect(first).toBe("x"); // it still fits beside the clipped match
    expect(second!.length + first!.length + 1).toBeLessThanOrEqual(300);
    expect(r.content).toMatch(/END \[line 2 clipped .*\]\n\[lines 1–2 of 2 · exited 0 · matched \/END\$\/ \(until\) at line 2 · characters 1–[\d,]+ of line 2 not shown \(offset 2 shows them\)\]$/);
  });

  it("a pattern that backtracks badly in a JS engine runs in linear time", async () => {
    const p = fake();
    await p.out("a".repeat(200_000));
    const started = Date.now();
    const r = await read({ process: p.id, until: ".*error.*timeout" });
    expect(r.content).toMatch(/^\[checked once — no match/);
    expect(Date.now() - started).toBeLessThan(5000); // a backtracking engine took ~65 s here
  });

  it("if the log can't be read when the process ends, the failure still says how it ended", async () => {
    const p = fake();
    await p.out("1\nprompt> ");
    const w = read({ process: p.id, wait: "forever", until: "never" });
    await pause(10);
    // Gone from under the wait: at the end the last line (the old prompt) must
    // be re-read to test it as a finished line, and can't be.
    fs.rmSync(tasks.log(p.id)!.file);
    p.end(3);
    const r = await w;
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(new RegExp(`^process ${p.id} ended \\(exited 3\\) while waiting, but read failed: `));
  });
});

describe("continuing past a line shown in part (review R3)", () => {
  it("password retry, following only the offsets offered: the rejection and the welcome both reach the agent", async () => {
    const p = fake();
    await p.out("Password: ");
    expect((await read({ process: p.id, wait: 5, until: "Password: $" })).content).toBe(
      "Password: \n[line 1 (still being written) · running · matched /Password: $/ (until) at line 1 (still being written) — " +
        "continue with offset 2 (it picks up the rest of line 1)]",
    );
    const w1 = await write({ process: p.id, content: "bad\n" });
    expect(w1.content).toContain(
      `offset: 2, wait: 30, until: "<what you expect>") — or without until for any new output (line numbers in the combined output). ` +
        "Offset 2 starts with the rest of line 1, after the prompt you were shown.",
    );
    // The reply arrives before the next call.
    await p.out("Wrong password\nPassword: ");
    expect((await read({ process: p.id, offset: 2, wait: 5, until: "Password: $" })).content).toBe(
      "[line 1, continued] Wrong password\nPassword: \n[the rest of line 1, then line 2 (still being written) · running · " +
        "matched /Password: $/ (until) at line 2 (still being written) — continue with offset 3 (it picks up the rest of line 2)]",
    );
    const w2 = await write({ process: p.id, content: "ok\n" });
    expect(w2.content).toContain("offset: 3, wait: 30");
    // This reply arrives during the wait, and the process ends.
    const c = read({ process: p.id, offset: 3, wait: 5 });
    await pause(20);
    await p.out("welcome\n");
    p.end(3);
    expect((await c).content).toBe("[line 2, continued] welcome\n[the rest of line 2 · exited 3 · process ended (exited 3) while waiting]");
  });

  it("the already-seen prompt is never tested again: a wait from the offered offset blocks until new text", async () => {
    const p = fake();
    await p.out(">>> ");
    await read({ process: p.id, until: ">>> $" });
    let settled = false;
    const w = read({ process: p.id, offset: 2, wait: 5, until: ">>> $" }).then((r) => {
      settled = true;
      return r;
    });
    await pause(50);
    expect(settled).toBe(false);
    await p.out("got one\n>>> ");
    expect((await w).content).toBe(
      "[line 1, continued] got one\n>>> \n[the rest of line 1, then line 2 (still being written) · running · " +
        "matched />>> $/ (until) at line 2 (still being written) — continue with offset 3 (it picks up the rest of line 2)]",
    );
  });

  it("a bare wait: the reply that finishes the prompt is new output, shown with the next prompt", async () => {
    const p = fake();
    await p.out("Q1: ");
    await read({ process: p.id, until: "Q1" });
    const w = waitProcess(tasks, req(p.id, { waitMs: 5000, offset: 2 }), undefined, { settleMs: 30, settleCapMs: 1000 });
    await p.out("ans foo\nQ2: ");
    expect((await w).content).toBe(
      "[line 1, continued] ans foo\nQ2: \n[the rest of line 1, then line 2 (still being written) · running · new output — " +
        "continue with offset 3 (it picks up the rest of line 2)]",
    );
    // Without an offset, a bare wait starts after what was seen of the prompt too.
    const q = waitProcess(tasks, req(p.id, { waitMs: 5000 }), undefined, { settleMs: 30, settleCapMs: 1000 });
    await p.out("bar\n");
    expect((await q).content).toBe(
      "[line 2, continued] bar\n[the rest of line 2 · running · new output — waited for output after the part of line 2 already shown — continue with offset 3]",
    );
  });

  it("a plain read at L+1 shows the continuation; once shown whole, L+1 is ordinary again", async () => {
    const p = fake();
    await p.out("Name: ");
    await read({ process: p.id });
    expect((await read({ process: p.id, offset: 2 })).content).toBe(
      "[no new output yet; line 1 is still being written · running — poll again with offset 2]",
    );
    await p.out("Bo");
    expect((await read({ process: p.id, offset: 2 })).content).toBe(
      "[line 1, continued] Bo\n[the rest of line 1 (still being written) · running — continue with offset 2 (it picks up the rest of line 1)]",
    );
    await p.out("b\n");
    // Only what was not yet shown.
    expect((await read({ process: p.id, offset: 2 })).content).toBe("[line 1, continued] b\n[the rest of line 1 · running — continue with offset 2]");
    expect((await read({ process: p.id, offset: 2 })).content).toBe("[no new lines yet · 1 line so far · running — poll again with offset 2]");
  });

  it("ended: the unseen rest of the last line still comes, and the line after the last is never an error", async () => {
    const p = fake();
    await p.out("Name: ");
    await read({ process: p.id });
    await p.out("Bob");
    p.end(0);
    expect((await read({ process: p.id, offset: 2 })).content).toBe("[line 1, continued] Bob\n[the rest of line 1 · exited 0]");
    expect((await read({ process: p.id, offset: 2 })).content).toBe("[process has ended (exited 0); no new lines will come · 1 line in all]");
    expect((await read({ process: p.id, offset: 3 })).isError).toBe(true);
    // A wait at the same offset after the end, for a second process.
    const q = fake();
    await q.out("Name: ");
    await read({ process: q.id });
    await q.out("Ann\n");
    q.end(0);
    expect((await read({ process: q.id, offset: 2, wait: 5 })).content).toBe(
      "[line 1, continued] Ann\n[the rest of line 1 · exited 0 · process has ended (exited 0); no new lines will come]",
    );
  });

  it("the skipped-lines note: a line seen only in part is not counted as seen", async () => {
    const p = fake();
    await p.out(lines(1, 5));
    await p.out("x");
    await read({ process: p.id, offset: 1 }); // 1–5, then line 6 in part
    await p.out("-done\n7\n8\n");
    expect((await read({ process: p.id, offset: -1 })).content).toMatch(/^\[lines 6–7 since your last read were not shown\]\n8\n/);
    // A match on a prompt shown alone records only the prompt, in part — not
    // the lines before it, nor the prompt's line as whole.
    const q = fake();
    await q.out("a\nb\nprompt> ");
    expect((await read({ process: q.id, until: "prompt", limit: 1 })).content).toMatch(/^prompt> \n\[line 3 \(still being written\)/);
    expect(tasks.lastShown(q.id, "combined")).toBe(0);
    expect(tasks.partialSeen(q.id, "combined")?.line).toBe(3);
  });

  it.skipIf(process.platform === "win32")("a real password loop, following only the offsets offered", async () => {
    const child = spawn(
      `while true; do printf 'Password: '; read x || exit; if [ "$x" = ok ]; then echo welcome; exit 3; fi; echo "Wrong password"; done`,
      shellSpawnOptions(root),
    );
    const { id } = tasks.start("login", child, () => killTree(child), { background: true });
    const a = await read({ process: id, wait: 10, until: "Password: $" });
    const off1 = Number(/continue with offset (\d+)/.exec(a.content)![1]);
    await write({ process: id, content: "bad\n" });
    const b = await read({ process: id, offset: off1, wait: 10, until: "Password: $" });
    expect(b.content).toContain("[line 1, continued] Wrong password");
    expect(b.content).toMatch(/matched \/Password: \$\/ \(until\) at line 2 \(still being written\)/);
    const off2 = Number(/continue with offset (\d+)/.exec(b.content)![1]);
    await write({ process: id, content: "ok\n" });
    const c = await read({ process: id, offset: off2, wait: 10 });
    expect(c.content).toContain("[line 2, continued] welcome");
    expect(c.content).toContain("exited 3");
  });
});

describe("only what was shown counts as seen (review R4)", () => {
  /** The text a result showed of line `line`, markers and labels removed. */
  const shownOf = (content: string, line: number): string => {
    const body = content.split("\n").slice(0, -1);
    const label = `[line ${line.toLocaleString("en-US")}, continued] `;
    const t = body.find((b) => b.startsWith(label)) ?? body[body.length - 1]!;
    return t.replace(label, "").replace(/… \[line [\d,]+ clipped here; the rest follows at offset \d+\]$/, "");
  };

  it("a prompt clipped by the char budget: the offered offset shows the rest, and until from it matches", async () => {
    const p = fake();
    await p.out(`${"x".repeat(99)}\n`.repeat(999) + `${"y".repeat(85)}\nDelete everything? [y/N] `);
    // The 14 chars left can't hold the prompt and its clip marker: it is
    // left out, not shown in part and lost; it comes whole at the offset given.
    const r = await read({ process: p.id });
    expect(r.content).toMatch(/\n\[lines 1–1,000 of 1,000 so far · running — continue with offset 1001\]$/);
    expect((await read({ process: p.id, offset: 1001, wait: 5, until: "\\[y/N\\]" })).content).toBe(
      "Delete everything? [y/N] \n[line 1,001 (still being written) · running · " +
        "matched /\\[y/N\\]/ (until) at line 1,001 (still being written) — continue with offset 1002 (it picks up the rest of line 1,001)]",
    );
    // Clipped with room for part of it: the rest, and the match, come at the offset given.
    const q = fake();
    const prompt = "Delete everything in /var/lib/app/data and all of its backups? [y/N] ";
    await q.out(`${"x".repeat(99)}\n`.repeat(999) + `${"y".repeat(33)}\n${prompt}`);
    const r2 = await read({ process: q.id });
    const head = /\n(Delete[^\n]*)… \[line 1,001 clipped here; the rest follows at offset 1002\]\n\[lines 1–1,000 of 1,000 so far, then line 1,001 \(still being written; shown in part\)/.exec(r2.content);
    expect(head, r2.content.slice(-300)).not.toBeNull();
    const rest = await read({ process: q.id, offset: 1002, wait: 5, until: "\\[y/N\\]" });
    expect(rest.content).toBe(
      `[line 1,001, continued] ${prompt.slice(head![1]!.length)}\n[the rest of line 1,001 (still being written) · running · ` +
        "matched /\\[y/N\\]/ (until) in the rest of line 1,001 — continue with offset 1002 (it picks up the rest of line 1,001)]",
    );
  });

  it("a very long line still being written: following the offered offsets rebuilds it, prompt included", async () => {
    const p = fake();
    const line = `${"#".repeat(500)}\rDone. Overwrite? [y/N] `;
    await p.out(line);
    let seen = "";
    let offset: number | undefined;
    for (let i = 0; i < 40 && !seen.endsWith("[y/N] "); i++) {
      const r = readProcess(tasks, { id: p.id, stream: "combined", maxChars: 120, ...(offset ? { offset } : {}) });
      seen += shownOf(r.content, 1);
      offset = Number(/continue with offset (\d+)/.exec(r.content)![1]);
      expect(offset).toBe(2);
    }
    expect(seen).toBe(line);
    // And a wait from the offered offset finds the prompt in the rest.
    const q = fake();
    await q.out(`${"#".repeat(120)}Overwrite? [y/N] `);
    readProcess(tasks, { id: q.id, stream: "combined", maxChars: 120 });
    const w = await waitProcess(tasks, req(q.id, { offset: 2, maxChars: 200, patterns: [pat("until", "Overwrite")] }));
    expect(w.content).toMatch(/matched \/Overwrite\/ \(until\) in the rest of line 1/);
    expect(w.content).toContain("Overwrite? [y/N] ");
  });

  it("a character split across two writes is left for the next read, not shown broken", async () => {
    const p = fake();
    const euro = Buffer.from("€"); // E2 82 AC
    p.child.stdout!.write(Buffer.concat([Buffer.from("Price: "), euro.subarray(0, 2)]));
    await tick();
    expect((await read({ process: p.id })).content).toBe(
      "Price: \n[no new complete lines yet; line 1 (above) is still being written · running — continue with offset 2 (it picks up the rest of line 1)]",
    );
    p.child.stdout!.write(Buffer.concat([euro.subarray(2), Buffer.from("5\n")]));
    await tick();
    expect((await read({ process: p.id, offset: 2 })).content).toBe("[line 1, continued] €5\n[the rest of line 1 · running — continue with offset 2]");
  });

  it("singular footers: one line reads as a line", async () => {
    const p = fake();
    await p.out("only\n");
    expect((await read({ process: p.id, offset: 1 })).content).toBe("only\n[line 1 of 1 so far · running — continue with offset 2]");
    expect((await read({ process: p.id, offset: 2 })).content).toBe("[no new lines yet · 1 line so far · running — poll again with offset 2]");
  });
});

describe("review R5: long lines, lines after a rest, colour codes", () => {
  it("an over-cap line is searched at its newest bytes too: a prompt at the end of a progress line, an error after it", async () => {
    // maxChars 200 → byte cap 800: these lines are 1,000+ bytes; 100 → 400.
    const p = fake();
    await p.out(`${"#".repeat(2000)}\rDone. Overwrite? [y/N] `);
    const w = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "Overwrite\\?")], maxChars: 200 }));
    expect(w.content).toMatch(/near the end of line 1: characters [\d,]+–[\d,]+ of its last [\d,]+, around the match/);
    expect(w.content).toMatch(/matched \/Overwrite\\\?\/ \(until\) at line 1 \(still being written\)/);
    // Recorded at the excerpt's true end: the same pattern from the offered offset waits for new text.
    expect((await waitProcess(tasks, req(p.id, { offset: 2, patterns: [pat("until", "Overwrite\\?")], maxChars: 200 }))).content).toMatch(/^\[checked once — no match/);
    const q = fake();
    await q.out(`${"#".repeat(1000)}\rError: disk full\ncleanup\n`);
    const e = await waitProcess(tasks, req(q.id, { patterns: [pat("until", "Error")], maxChars: 200 }));
    expect(e.content).toMatch(/Error: disk full \[near the end of line 1/);
    expect(e.content).toMatch(/matched \/Error\/ \(until\) at line 1 · line 1 before the excerpt not shown \(offset 1 shows it\) — continue with offset 2\]$/);
  });

  it("a line over twice the cap: a miss says its middle was not searched", async () => {
    const p = fake();
    await p.out(`${"#".repeat(500)}NEEDLE${"#".repeat(500)}\n`);
    expect((await waitProcess(tasks, req(p.id, { patterns: [pat("until", "NEEDLE")], maxChars: 100 }))).content).toBe(
      "[checked once — no match for /NEEDLE/ (until) in line 1 (line 1 was searched only in its first and last 400 bytes) · 1 line so far · running — continue with offset 2]",
    );
  });

  it("after a rest, a line that does not fit waits for the next read, whole", async () => {
    const p = fake();
    await p.out("Continue? ");
    readProcess(tasks, { id: p.id, stream: "combined", maxChars: 100 });
    await p.out(`y${"p".repeat(60)}\nERROR: checksum mismatch in layer 7 of the image\nbye\n`);
    const r = readProcess(tasks, { id: p.id, stream: "combined", maxChars: 100, offset: 2 });
    expect(r.content).toBe(`[line 1, continued] y${"p".repeat(60)}\n[the rest of line 1 · running — continue with offset 2]`);
    expect(readProcess(tasks, { id: p.id, stream: "combined", maxChars: 100, offset: 2 }).content).toBe(
      "ERROR: checksum mismatch in layer 7 of the image\nbye\n[lines 2–3 of 3 so far · running — continue with offset 4]",
    );
  });

  it("colour codes: an excerpt of a coloured prompt records its true end, so the prompt is not matched again", async () => {
    const p = fake();
    let line = "";
    for (let i = 0; i < 60; i++) line += `\x1b[3${i % 8}mw${i % 10}\x1b[0m `;
    await p.out(`${line}Proceed? `);
    const first = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "Proceed\\?")], maxChars: 300 }));
    expect(first.content).toMatch(/around the match; colour codes removed; the rest follows at offset 2\]/);
    expect(first.content).toMatch(/ · characters 1–[\d,]+ of line 1 not shown \(offset 1 shows them\) — continue with offset 2 \(it picks up the rest of line 1\)\]$/);
    expect((await waitProcess(tasks, req(p.id, { offset: 2, patterns: [pat("until", "Proceed\\?")], maxChars: 300 }))).content).toMatch(/^\[checked once — no match/);
    await p.out("ANS yes\n");
    expect(readProcess(tasks, { id: p.id, stream: "combined", maxChars: 300, offset: 2 }).content).toBe(
      "[line 1, continued] ANS yes\n[the rest of line 1 · running — continue with offset 2]",
    );
  });

  it("a rest that is only the line's end says the line ended", async () => {
    const p = fake();
    await p.out("Name: ");
    await read({ process: p.id });
    await p.out("\nnext\n");
    expect((await read({ process: p.id, offset: 2 })).content).toBe("next\n[line 1 ended, then line 2 of 2 so far · running — continue with offset 3]");
  });
});

describe("review R6: invalid UTF-8, re-reads after an excerpt, colour codes, big logs", () => {
  const raw = (p: ReturnType<typeof fake>, b: number[] | string) => {
    p.child.stdout!.write(typeof b === "string" ? Buffer.from(b, "latin1") : Buffer.from(b));
    return tick();
  };
  const at = (id: string, offset: number, maxChars = 100_000) => readProcess(tasks, { id, stream: "combined", maxChars, offset });

  it("a finished line ending in an incomplete character closes, and the lines after it are shown", async () => {
    const p = fake();
    await p.out("Nom: ");
    at(p.id, 1);
    await raw(p, "caf\xE9\nzwei\ndrei\n");
    expect(at(p.id, 2).content).toBe(
      "[line 1, continued] caf�\nzwei\ndrei\n[the rest of line 1, then lines 2–3 of 3 so far · running — continue with offset 4]",
    );
    // A bare wait at the offered offset shows them too, rather than returning
    // empty at once, again and again.
    const q = fake();
    await q.out("Nom: ");
    at(q.id, 1);
    await raw(q, "caf\xE9\nzwei\n");
    const w = await waitProcess(tasks, req(q.id, { waitMs: 1000, offset: 2 }), undefined, { settleMs: 5, settleCapMs: 50 });
    expect(w.content).toMatch(/^\[line 1, continued\] caf�\nzwei\n\[the rest of line 1, then line 2 of 2 so far/);
  });

  it("a progress bar cut inside a character before its newline, and after the process ends", async () => {
    const p = fake();
    await p.out("Progress: ");
    at(p.id, 1);
    await raw(p, [0x35, 0x30, 0x25, 0x20, 0xe2, 0x96, 0x0a, 0x6f, 0x6b, 0x0a]);
    p.end(0);
    await pause(80);
    expect(at(p.id, 2).content).toMatch(/^\[line 1, continued\] 50% �\nok\n\[the rest of line 1, then line 2 of 2 · exited 0\]$/);
  });

  it("invalid sequences count as the decoder shows them: an excerpt's recorded end is exact", async () => {
    // E0 80 80 (overlong) and F5 are three and one U+FFFD each — counted as
    // one apiece, the recorded end would run past what the excerpt showed.
    const p = fake();
    await raw(p, [...Array(40).fill([0xe0, 0x80, 0x80, 0xf5]).flat(), ...Buffer.from(`M${"z".repeat(1000)}`)]);
    const w = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "M")], maxChars: 300 }));
    const shown = /…([^\n]*?)… \[line 1 clipped/.exec(w.content)![1]!;
    const pos = tasks.partialSeen(p.id, "combined")!.pos;
    expect(fs.readFileSync(tasks.log(p.id, "combined")!.file).subarray(0, pos).toString("utf8").endsWith(shown)).toBe(true);
  });

  it("re-reading a line from its start after an excerpt: the offered offsets reach all of it", async () => {
    // r5/s3 A2: a long progress line still being written, a prompt at its end.
    const p = fake();
    const bar = Array.from({ length: 300 }, (_, i) => `\r[${"#".repeat(i % 7)}] ${i}/300`).join("");
    await p.out(`${bar}\rDone. Overwrite? [y/N] `);
    const w = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "Overwrite")], maxChars: 100 }));
    expect(w.content).toMatch(/near the end of line 1: [\s\S]* · line 1 before the excerpt not shown \(offset 1 shows it\) — continue with offset 2/);
    let got = "";
    let r = at(p.id, 1, 100);
    expect(r.content).toMatch(/continue with offset 2 \(it picks up the rest of line 1\)\]$/);
    got += /^([\s\S]*?)… \[line 1 clipped here/.exec(r.content)![1]!;
    for (let i = 0; i < 200; i++) {
      r = at(p.id, 2, 100);
      const m = /^\[line 1, continued\] ([\s\S]*?)(?:… \[line 1 clipped here[^\n]*)?\n\[/.exec(r.content);
      if (!m) break;
      got += m[1]!;
    }
    expect(r.content).toMatch(/^\[no new output yet; line 1 is still being written/);
    expect(got).toBe(`${bar}\rDone. Overwrite? [y/N] `);
  });

  it("a read never records a position inside a colour code", async () => {
    const p = fake();
    await p.out("abc\x1b[3");
    expect(at(p.id, 1).content).toBe(
      "abc\n[no new complete lines yet; line 1 (above) is still being written · running — continue with offset 2 (it picks up the rest of line 1)]",
    );
    await p.out("1mred\x1b[0m\n");
    expect(at(p.id, 2).content).toBe("[line 1, continued] \x1b[31mred\x1b[0m\n[the rest of line 1 · running — continue with offset 2]");
    // An unfinished code alone is not shown at all.
    const q = fake();
    await q.out("\x1b[");
    expect(at(q.id, 1).content).toBe("[no new lines yet · 0 lines so far · running — poll again with offset 1]");
  });

  it("the newest bytes of an over-cap line never start inside a colour code", async () => {
    // Byte cap 400: the last 400 bytes start at byte 1,002 — inside `\e[31m`.
    const p = fake();
    await p.out(`${"#".repeat(1000)}\x1b[31mProceed? \x1b[0m${"#".repeat(384)}`);
    const w = await waitProcess(tasks, req(p.id, { patterns: [pat("until", "Proceed\\?")], maxChars: 100 }));
    expect(w.content).toMatch(/^…Proceed\? #+… \[near the end of line 1/);
  });

  it("a search over a big log lets the event loop run, and Stop cuts it short", async () => {
    const p = fake();
    const block = `${"x".repeat(99)}\n`.repeat(10_000); // 1 MB
    for (let i = 0; i < 24; i++) await p.out(block);
    const ints = handInterrupts();
    const w = waitProcess(tasks, req(p.id, { waitMs: "forever", patterns: [pat("until", "NEVER")] }), ints.api);
    let turned = false;
    setImmediate(() => {
      turned = true;
      ints.stop.abort();
    });
    const r = await w;
    expect(turned).toBe(true);
    // Stopped part way: the footer claims only the lines it searched.
    const m = /^\[stopped: Stop was pressed while waiting — no match for \/NEVER\/ \(until\) in lines 1–([\d,]+) · 240,000 lines so far/.exec(r.content);
    expect(m).not.toBeNull();
    expect(Number(m![1]!.replace(/,/g, ""))).toBeLessThan(240_000);
    released(tasks, p.id);
  });
});

describe("the skipped-lines note (per process and stream)", () => {
  it("a negative-offset read that starts past the last line shown says which lines were skipped", async () => {
    const p = fake();
    await p.out(lines(1, 10));
    await read({ process: p.id, offset: 1, limit: 3 }); // shows 1–3
    await p.out(lines(11, 20));
    expect((await read({ process: p.id, offset: -2 })).content).toBe(
      "[lines 4–18 since your last read were not shown]\n19\n20\n[lines 19–20 of 20 so far · running — continue with offset 21]",
    );
    // Contiguous now: no note.
    await p.out("21\n");
    expect((await read({ process: p.id, offset: -1 })).content).toBe("21\n[line 21 of 21 so far · running — continue with offset 22]");
    // One line skipped reads in the singular.
    await p.out("22\n23\n");
    expect((await read({ process: p.id, offset: -1 })).content).toMatch(/^\[line 22 since your last read was not shown\]\n23\n/);
    // A positive offset never gets the note.
    await p.out(lines(24, 30));
    expect((await read({ process: p.id, offset: 29 })).content).toMatch(/^29\n30\n/);
  });

  it("is kept per stream, and counts what waits showed", async () => {
    const p = fake();
    await p.out(lines(1, 5));
    await p.err("e1\ne2\ne3\n");
    await read({ process: p.id, stream: "stdout", until: "^2$" }); // a wait shows 1–2 of stdout
    expect((await read({ process: p.id, stream: "stdout", offset: -1 })).content).toMatch(/^\[lines 3–4 since your last read were not shown\]\n5\n/);
    // stderr has never been read: nothing to say.
    expect((await read({ process: p.id, stream: "stderr", offset: -1 })).content).toMatch(/^e3\n/);
    // A wait with a negative offset gets it too.
    await p.out(lines(6, 9));
    expect((await read({ process: p.id, stream: "stdout", offset: -1, until: "9" })).content).toMatch(/^\[lines 6–8 since your last read were not shown\]\n9\n/);
  });

  it("no read yet: no note", async () => {
    const p = fake();
    await p.out(lines(1, 9));
    expect((await read({ process: p.id, offset: -1 })).content).toBe("9\n[line 9 of 9 so far · running — continue with offset 10]");
  });
});

// ---------------------------------------------------------------------------
// The Session: Stop and an arriving message reach a running wait; the waited-on
// process's end replaces its completion notice.
// ---------------------------------------------------------------------------

const config = (): ModelConfig => ({
  id: "cfg_x",
  name: "cfg_x",
  openRouterKey: "sk",
  model: "m",
  defaultMode: "code",
  defaultApproval: "full-auto",
  environment: { turnTimestamps: false },
  createdAt: "",
  updatedAt: "",
});
const toolCall = (name: string, args: unknown): StreamEvent[] => [
  { type: "tool_call", index: 0, id: `c_${Math.random().toString(16).slice(2)}`, name, argsDelta: JSON.stringify(args) },
  { type: "finish", reason: "tool_calls" },
];
const text = (t: string): StreamEvent[] => [
  { type: "text", delta: t },
  { type: "finish", reason: "stop" },
];

function sessionWith(script: (n: number, req: ChatRequest) => StreamEvent[]) {
  const requests: ChatRequest[] = [];
  const driver: LlmDriver = {
    async *streamChat(req): AsyncGenerator<StreamEvent> {
      requests.push(req);
      yield* script(requests.length, req);
    },
  };
  const reg = new TaskRegistry({ graceMs: 50 });
  const session = new Session({
    config: config(),
    driver,
    tools: new ToolRegistry([...fileTools()]),
    sandbox: new Sandbox([root]),
    processes: store,
    tasks: reg,
    mode: "code",
    approval: "full-auto",
    buildGate: (m, a) => new ModeApprovalGate(m, a, []),
  });
  opened.push(session);
  const events: SessionEvent[] = [];
  session.onEvent((e) => events.push(e));
  return { session, reg, requests, events };
}
const toolStarted = (s: Session) =>
  new Promise<void>((resolve) => {
    const off = s.onEvent((e) => {
      if (e.type === "tool-start") {
        off();
        resolve();
      }
    });
  });
const toolResults = (s: Session) => s.conversation.entries.filter((e) => e.type === "tool").map((e) => (e as { content: string }).content);
const userEntries = (s: Session) => s.conversation.entries.filter((e) => e.type === "user").map((e) => (e as { text: string }).text);

describe("the Session's interrupts reach a running wait", () => {
  it("a person's queued message interrupts a forever wait, and lands at the next model call", async () => {
    let id = "";
    const { session, reg, requests } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: "forever" }) : text("ok")));
    id = fake(reg).id;
    const started = toolStarted(session);
    const turn = session.send("watch it");
    await started;
    await pause(20);
    await session.enqueue("actually, stop watching");
    await turn;
    expect(toolResults(session)[0]).toBe(
      "[interrupted: a message arrived from the user — no lines yet · running — continue with offset 1]",
    );
    expect(requests).toHaveLength(2);
    expect(userEntries(session)).toContain("actually, stop watching");
    released(reg, id);
  });

  it("another agent's message names that agent", async () => {
    let id = "";
    const { session, reg } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, until: "ready", wait: 600 }) : text("ok")));
    id = fake(reg).id;
    const started = toolStarted(session);
    const turn = session.send("go");
    await started;
    session.receive({ id: "msg_1", from: "agent-3", kind: "message", text: "[from agent-3] hi" });
    await turn;
    expect(toolResults(session)[0]).toMatch(/^\[interrupted: a message arrived from agent-3 — no match for \/ready\/ \(until\) — no lines yet/);
  });

  it("the todo nudge (machine-written) does not interrupt", async () => {
    let id = "";
    const { session, reg } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: 0.3 }) : text("ok")));
    id = fake(reg).id;
    const started = toolStarted(session);
    const turn = session.send("go");
    await started;
    await session.enqueue("[todo] nudge", { openTurn: false });
    await turn;
    expect(toolResults(session)[0]).toMatch(/^\[timed out after 0.3s/);
  });

  it("Stop (hard or soft) ends the wait and the turn", async () => {
    for (const scope of ["hard", "soft"] as const) {
      let id = "";
      const { session, reg, requests } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: "forever" }) : text("ok")));
      id = fake(reg).id;
      const started = toolStarted(session);
      const turn = session.send("go");
      await started;
      session.stop(scope);
      await turn;
      expect(toolResults(session)[0], scope).toMatch(/^\[stopped: Stop was pressed while waiting/);
      expect(requests, scope).toHaveLength(1); // no further model call
      expect(session.status).toBe("idle");
      released(reg, id);
    }
  });

  it("a soft Stop during an earlier call of the batch reaches a wait that starts later in it", async () => {
    let id = "";
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: Tool = {
      name: "slow",
      kind: "read",
      mutates: false,
      def: { type: "function", function: { name: "slow", description: "waits", parameters: { type: "object", properties: {} } } },
      async execute() {
        await gate;
        return { content: "slow done" };
      },
    };
    const requests: ChatRequest[] = [];
    const driver: LlmDriver = {
      async *streamChat(r): AsyncGenerator<StreamEvent> {
        requests.push(r);
        if (requests.length > 1) return yield* text("ok");
        yield { type: "tool_call", index: 0, id: "c_slow", name: "slow", argsDelta: "{}" };
        yield { type: "tool_call", index: 1, id: "c_wait", name: "read_file", argsDelta: JSON.stringify({ process: id, wait: "forever" }) };
        yield { type: "finish", reason: "tool_calls" };
      },
    };
    const reg = new TaskRegistry({ graceMs: 50 });
    const session = new Session({
      config: config(),
      driver,
      tools: new ToolRegistry([...fileTools(), slow]),
      sandbox: new Sandbox([root]),
      processes: store,
      tasks: reg,
      mode: "code",
      approval: "full-auto",
      buildGate: (m, a) => new ModeApprovalGate(m, a, []),
    });
    opened.push(session);
    id = fake(reg).id;
    const started = toolStarted(session);
    const turn = session.send("go");
    await started;
    session.stop("soft");
    release();
    const settled = await Promise.race([turn.then(() => true), pause(3000).then(() => false)]);
    expect(settled, "the turn stayed running past the soft Stop").toBe(true);
    expect(toolResults(session)).toEqual(["slow done", expect.stringMatching(/^\[stopped: Stop was pressed while waiting/)]);
    expect(requests).toHaveLength(1);
    released(reg, id);
  });

  it("the waited-on process ending is the result; its separate completion notice is dropped", async () => {
    let id = "";
    const { session, reg, requests } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: "forever", until: "never" }) : text("ok")));
    const p = fake(reg);
    id = p.id;
    const started = toolStarted(session);
    const turn = session.send("go");
    await started;
    await p.out("working\n");
    p.end(4);
    await turn;
    await pause(20);
    expect(toolResults(session)[0]).toBe("[process ended (exited 4) while waiting — no match for /never/ (until) in line 1]");
    expect(userEntries(session).filter((t) => t.startsWith("[Background process"))).toEqual([]);
    expect(session.queuedMessages).toEqual([]);
    expect(requests).toHaveLength(2);
    expect(session.status).toBe("idle");
  });

  it("another process's completion notice interrupts the wait, and is still delivered", async () => {
    let id = "";
    const { session, reg } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: "forever" }) : text("ok")));
    id = fake(reg).id;
    const other = fake(reg);
    const started = toolStarted(session);
    const turn = session.send("go");
    await started;
    other.end(0);
    await turn;
    expect(toolResults(session)[0]).toBe(
      `[interrupted: a message arrived from process ${other.id}, which ended — no lines yet · running — continue with offset 1]`,
    );
    expect(userEntries(session).some((t) => t.startsWith(`[Background process ${other.id} ended`))).toBe(true);
  });

  it("after a wait that ended another way, the process's end is announced as usual", async () => {
    let id = "";
    const { session, reg } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: 0.05 }) : text("ok")));
    const p = fake(reg);
    id = p.id;
    await session.send("go");
    expect(reg.noticeHeld(id)).toBe(false);
    const noticed = new Promise<void>((resolve) => {
      const off = session.onEvent((e) => {
        if (e.type === "settled" && userEntries(session).some((t) => t.startsWith(`[Background process ${id} ended`))) {
          off();
          resolve();
        }
      });
    });
    p.end(0);
    await noticed;
  });
});

// ---- helpers for calling waitProcess directly -------------------------------

function pat(param: "until" | "iuntil", source: string): WaitPattern {
  return { param, source, re: RE2JS.compile(source, param === "iuntil" ? RE2JS.CASE_INSENSITIVE : 0) };
}
function req(id: string, over: Partial<ProcessWaitRequest> = {}): ProcessWaitRequest {
  return { id, stream: "combined", maxChars: 100_000, waitMs: 0, patterns: [], ...over };
}
