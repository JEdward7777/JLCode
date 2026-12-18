/**
 * X-69b: `read_file(path:)` waits — `wait`, `until`, `iuntil` on a file
 * (DECISIONS "X-69 — waiting on output", *Files*). The file permutations:
 * appending, a pattern over existing and future lines, a line still being
 * written and its continuation, truncation / rotation by rename / an in-place
 * rewrite / deletion, waiting for a file to appear (the fence re-run when it
 * does), binary refused at the start and on appearance, `stream` refused, the
 * skipped-lines note once a file has been waited on, Stop and an arriving
 * message, a big file streamed — and reads without the new parameters byte for
 * byte as before.
 *
 * Most cases call `waitFile` with a fast poll and settle; a few go through the
 * tool (refusals, ordinary errors) and one through a Session (the memory lives
 * across calls). Files change from timers a few tens of milliseconds into a
 * wait; assertions are on what came back, never on how long it took.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RE2JS } from "re2js";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { Sandbox } from "../src/tools/sandbox";
import { fileTools } from "../src/tools/file-tools";
import { FileFollowMemory, waitFile, type FileWaitRequest } from "../src/tools/file-follow";
import type { WaitPattern } from "../src/tools/process-read";
import { TaskRegistry } from "../src/tools/task-registry";
import { ProcessStore } from "../src/tools/process-store";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import { ToolRegistry } from "../src/tools/registry";
import { Session } from "../src/session/session";
import type { ToolContext, ToolInterrupts } from "../src/tools/types";
import type { ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";

let root: string;
let outside: string;
let data: string;
let files: FileFollowMemory;
let ctx: ToolContext;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69b-ws-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69b-out-"));
  data = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69b-data-"));
  files = new FileFollowMemory();
  ctx = { sandbox: new Sandbox([root]), files };
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of [root, outside, data]) fs.rmSync(d, { recursive: true, force: true });
});

const T = { settleMs: 20, settleCapMs: 200, pollMs: 5 };
const read = (args: Record<string, unknown>, c: ToolContext = ctx) => fileTools()[0]!.execute(args, c);
const at = (name: string) => path.join(root, name);
const later = (ms: number, f: () => void) => setTimeout(f, ms);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = (source: string): WaitPattern => ({ param: "until", source, re: RE2JS.compile(source) });
const iuntil = (source: string): WaitPattern => ({ param: "iuntil", source, re: RE2JS.compile(source, RE2JS.CASE_INSENSITIVE) });

/** A wait on `name` (workspace-relative), one check unless `waitMs` says otherwise. */
function wait(name: string, extra: Partial<FileWaitRequest> = {}, interrupts?: ToolInterrupts, mem: FileFollowMemory | null = files) {
  return waitFile(
    mem ?? undefined,
    { path: name, resolve: () => ctx.sandbox.resolve(name, "read"), maxChars: 100_000, waitMs: 0, patterns: [], ...extra },
    interrupts,
    T,
  );
}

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

describe("reads without wait/until/iuntil are byte for byte as before (D-107c)", () => {
  it("whole, windowed, negative, unterminated, empty and over-cap reads — and, once waited on, unwindowed ones still", async () => {
    fs.writeFileSync(at("a.txt"), "one\ntwo\nthree");
    fs.writeFileSync(at("e.txt"), "");
    const big = Array.from({ length: 30_000 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    fs.writeFileSync(at("big.txt"), big);
    const cases: [Record<string, unknown>, string][] = [
      [{ path: "a.txt" }, "one\ntwo\nthree"],
      [{ path: "a.txt", offset: 2 }, "two\nthree\n[lines 2-3 of 3]"],
      [{ path: "a.txt", offset: -1 }, "three\n[lines 3-3 of 3]"],
      [{ path: "a.txt", offset: 1, limit: 1 }, "one\n[lines 1-1 of 3 — continue with offset 2]"],
      [{ path: "a.txt", wait: null, until: null, iuntil: null, stream: null }, "one\ntwo\nthree"],
      [{ path: "a.txt", stream: "" }, "one\ntwo\nthree"],
      [{ path: "e.txt" }, ""],
      [{ path: "e.txt", offset: 1 }, "[e.txt is empty — 0 lines]"],
    ];
    const bigReads = [{ path: "big.txt" }, { path: "big.txt", offset: -3 }, { path: "big.txt", offset: 20_000, limit: 2 }];
    const run = async () => {
      for (const [args, want] of cases) expect((await read(args)).content, JSON.stringify(args)).toBe(want);
      return Promise.all(bigReads.map(async (a) => (await read(a)).content));
    };
    const before = await run();
    expect(before[0]!.startsWith("line 1\nline 2\n")).toBe(true);
    expect(before[0]).toMatch(/\n\[lines 1-\d+ of 30000 — continue with offset \d+\]$/);
    expect(before[1]).toBe("line 29998\nline 29999\nline 30000\n[lines 29998-30000 of 30000]");
    // Waited on (memory now exists for each): unwindowed reads stay
    // verbatim; windowed ones follow the wait rules (X-69b review R1).
    for (const f of ["a.txt", "e.txt", "big.txt"]) expect((await read({ path: f, wait: 0 })).isError).toBeFalsy();
    expect((await read({ path: "a.txt" })).content).toBe("one\ntwo\nthree");
    expect((await read({ path: "e.txt" })).content).toBe("");
    expect((await read({ path: "big.txt" })).content).toBe(before[0]);
    expect((await read({ path: "a.txt", offset: 2 })).content).toBe(
      "two\nthree\n[lines 2-3 of 3 — continue with offset 4 (it picks up the rest of line 3)]",
    );
  });
});

describe("refusals and ordinary errors (X-69 refusal table, *Files*)", () => {
  it("stream with path is refused, with or without a wait", async () => {
    fs.writeFileSync(at("a.txt"), "x\n");
    for (const extra of [{}, { wait: 1 }, { until: "x" }]) {
      const r = await read({ path: "a.txt", stream: "stdout", ...extra });
      expect(r.isError).toBe(true);
      expect(r.content).toBe("read_file 'stream' only applies to 'process' output; a file has no streams — leave it out");
    }
  });

  it("the wait and pattern refusals are the process ones", async () => {
    fs.writeFileSync(at("a.txt"), "x\n");
    expect((await read({ path: "a.txt", wait: -1 })).content).toBe(`read_file 'wait' is seconds (0 or more; fractions are fine) or "forever"`);
    expect((await read({ path: "a.txt", until: "" })).content).toMatch(/'until' is empty/);
    expect((await read({ path: "a.txt", iuntil: "x*" })).content).toMatch(/'iuntil' \(\/x\*\/\) matches an empty string/);
    expect((await read({ path: "a.txt", until: "(?=x)" })).content).toMatch(/Lookaround and backreferences are not supported/);
    expect((await read({ path: "a.txt", until: "a\nb" })).content).toMatch(/contains a newline/);
  });

  it("a missing file without a wait (a pattern alone is one check) is the ordinary error", async () => {
    const plain = await read({ path: "nope.log" });
    expect(plain.isError).toBe(true);
    for (const extra of [{ wait: 0 }, { until: "x" }, { iuntil: "x", wait: "0" }]) {
      const r = await read({ path: "nope.log", ...extra });
      expect(r).toEqual(plain);
    }
  });

  it("a directory is the ordinary error", async () => {
    fs.mkdirSync(at("d"));
    const plain = await read({ path: "d" });
    expect(plain.content).toMatch(/^read failed: EISDIR/);
    expect(await read({ path: "d", wait: 1 })).toEqual(plain);
    expect(await read({ path: "d", until: "x" })).toEqual(plain);
  });

  it("a FIFO (or other non-regular file) is refused without being opened — opening one would block", async () => {
    if (process.platform === "win32") return;
    execFileSync("mkfifo", [at("pipe")]);
    const r = await read({ path: "pipe", wait: 1 });
    expect(r).toEqual({ content: `read failed: ${at("pipe")} is not a regular file`, isError: true });
  });

  it("a binary or image file is refused at the start", async () => {
    fs.writeFileSync(at("b.bin"), Buffer.from([0x00, 0x01, 0x02, 0x0a]));
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8cf00000301010018dd8db40000000049454e44ae426082", "hex");
    fs.writeFileSync(at("p.png"), png);
    const b = await read({ path: "b.bin", wait: 5 });
    expect(b.isError).toBe(true);
    expect(b.content).toBe("b.bin is not UTF-8 text, 4 B — read_file waits on and searches text only");
    const p = await read({ path: "p.png", until: "x" });
    expect(p.content).toMatch(/^p\.png is a PNG image \(image\/png, .*\) — read_file waits on and searches text only$/);
  });

  it("an offset past the end + 1 is the process refusal; a file not there yet starts at line 1", async () => {
    fs.writeFileSync(at("a.log"), "1\n2\n");
    const r = await wait("a.log", { offset: 5 });
    expect(r.content).toBe(
      "offset 5 is past the end of a.log (2 complete lines so far) — a wait starts at an existing line or the next one to come (offset 3); waiting for a line beyond that is not supported",
    );
    expect((await wait("a.log", { offset: 3 })).isError).toBeFalsy();
    const m = await wait("later.log", { offset: 2, waitMs: 1000 });
    expect(m.isError).toBe(true);
    expect(m.content).toMatch(/^offset 2 is past the end of later\.log, which does not exist yet/);
  });
});

describe("waiting on a file being appended to", () => {
  it("a bare wait returns the lines appended after the end when it began, with no state word", async () => {
    fs.writeFileSync(at("app.log"), "one\ntwo\n");
    expect((await wait("app.log")).content).toBe("[checked once — no new lines after line 2 (the end when the wait began) — continue with offset 3]");
    const w = wait("app.log", { waitMs: 5000 });
    later(30, () => fs.appendFileSync(at("app.log"), "three\nfour\n"));
    expect((await w).content).toBe(
      "three\nfour\n[lines 3–4 of 4 so far · new output — waited for lines after 2, the end when the wait began — continue with offset 5]",
    );
    // Following with the offered offset: a burst is collected (settle).
    const w2 = wait("app.log", { offset: 5, waitMs: 5000 });
    later(30, () => {
      fs.appendFileSync(at("app.log"), "five\n");
      setTimeout(() => fs.appendFileSync(at("app.log"), "six\n"), 5);
    });
    expect((await w2).content).toBe("five\nsix\n[lines 5–6 of 6 so far · new output — continue with offset 7]");
  });

  it("forever on a file ends on new lines (a file never ends on its own)", async () => {
    fs.writeFileSync(at("app.log"), "");
    const w = wait("app.log", { waitMs: "forever" });
    later(40, () => fs.appendFileSync(at("app.log"), "hello\n"));
    expect((await w).content).toBe("hello\n[line 1 of 1 so far · new output — waited for lines after 0, the end when the wait began — continue with offset 2]");
  });

  it("until finds an existing line from line 1, and a future one from the offered offset", async () => {
    fs.writeFileSync(at("app.log"), "boot\n\x1b[31mERROR\x1b[0m: disk\nok\n");
    const first = await wait("app.log", { patterns: [iuntil("^error:")] });
    expect(first.content).toBe("boot\n\x1b[31mERROR\x1b[0m: disk\n[lines 1–2 of 3 so far · matched /^error:/i (iuntil) at line 2 — continue with offset 3]");
    const w = wait("app.log", { offset: 3, waitMs: 5000, patterns: [until("listening on \\d+")] });
    later(30, () => fs.appendFileSync(at("app.log"), "starting\nlistening on 8080\nmore\n"));
    expect((await w).content).toBe(
      "ok\nstarting\nlistening on 8080\n[lines 3–5 of 6 so far · matched /listening on \\d+/ (until) at line 5 — continue with offset 6]",
    );
    const miss = await wait("app.log", { offset: 6, waitMs: 40, patterns: [until("never")] });
    expect(miss.content).toBe("[timed out after 0.04s — no match for /never/ (until) in line 6 · 6 lines so far — continue with offset 7]");
  });

  it("a last line with no newline is still being written; the offered offset picks up its rest in a wait", async () => {
    fs.writeFileSync(at("app.log"), "a\nName: ");
    const m = await wait("app.log", { patterns: [until("Name: $")] });
    expect(m.content).toBe(
      "a\nName: \n[line 1 of 1 so far, then line 2 (still being written) · matched /Name: $/ (until) at line 2 (still being written) — continue with offset 3 (it picks up the rest of line 2)]",
    );
    // A bare wait counts complete lines only: the prompt alone is not new.
    expect((await wait("app.log", { offset: 3 })).content).toBe(
      "[checked once — no new output after the part of line 2 already shown — continue with offset 3]",
    );
    const w = wait("app.log", { offset: 3, waitMs: 5000 });
    later(30, () => fs.appendFileSync(at("app.log"), "bob\nnext\n"));
    expect((await w).content).toBe("[line 2, continued] bob\nnext\n[the rest of line 2, then line 3 of 3 so far · new output — continue with offset 4]");
    // A file never waited on reads as it always has.
    fs.writeFileSync(at("plain.log"), "a\ntail");
    expect((await read({ path: "plain.log", offset: 2 })).content).toBe("tail\n[lines 2-2 of 2]");
  });
});

describe("every read stops at the counted end", () => {
  it("output appended after the last check is not mixed into the result (a poll slower than the wait)", async () => {
    fs.writeFileSync(at("app.log"), "a\npart");
    // Ended by a message — no last look, as a timeout takes — so the file has
    // run ahead of the count when the result is read.
    const h = handInterrupts();
    const w = waitFile(
      files,
      { path: "app.log", resolve: () => ctx.sandbox.resolve("app.log", "read"), maxChars: 100_000, waitMs: 5000, patterns: [] },
      h.api,
      { ...T, pollMs: 10_000 },
    );
    later(10, () => fs.appendFileSync(at("app.log"), "ial\nnext\nmore"));
    later(40, () => h.send("the user"));
    // Line 2 as it was counted, not "more" (the bytes after the file's last
    // newline now): numbering and text never disagree.
    expect((await w).content).toBe(
      "part\n[interrupted: a message arrived from the user — no new lines after line 1 (the end when the wait began); line 2 (above) is still being written — continue with offset 3 (it picks up the rest of line 2)]",
    );
    expect((await wait("app.log", { offset: 3 })).content).toBe(
      "[line 2, continued] ial\nnext\nmore\n[the rest of line 2, then line 3 of 3 so far, then line 4 (still being written) · new output — continue with offset 5 (it picks up the rest of line 4)]",
    );
  });
});

describe("a file changed under the wait ends it (X-69 *Files* 1)", () => {
  const real = (name: string) => fs.realpathSync(at(name));

  it("truncation", async () => {
    fs.writeFileSync(at("app.log"), "one\ntwo\n");
    await wait("app.log");
    const w = wait("app.log", { waitMs: 5000 });
    later(30, () => fs.truncateSync(at("app.log"), 2));
    expect((await w).content).toBe("[app.log was truncated or replaced — line numbers restarted; continue with offset 1]");
    expect(files.get(real("app.log"))).toBeUndefined();
  });

  it("truncation and regrowth past the old size (`> file` then a longer write)", async () => {
    fs.writeFileSync(at("app.log"), "one\ntwo\n");
    const w = wait("app.log", { waitMs: 5000 });
    later(30, () => fs.writeFileSync(at("app.log"), "completely different and longer\n"));
    expect((await w).content).toBe("[app.log was truncated or replaced — line numbers restarted; continue with offset 1]");
  });

  it("rotation by rename", async () => {
    fs.writeFileSync(at("app.log"), "one\n");
    const w = wait("app.log", { waitMs: 5000, patterns: [until("never")] });
    later(30, () => {
      fs.renameSync(at("app.log"), at("app.log.1"));
      fs.writeFileSync(at("app.log"), "one\ntwo\n");
    });
    expect((await w).content).toBe("[app.log was truncated or replaced — line numbers restarted; continue with offset 1]");
  });

  it("an in-place rewrite of the same size", async () => {
    fs.writeFileSync(at("app.log"), "aaaa\nbbbb\n");
    const w = wait("app.log", { waitMs: 5000 });
    later(30, () => {
      const fd = fs.openSync(at("app.log"), "r+");
      fs.writeSync(fd, "cccc\ndddd\n", 0);
      fs.closeSync(fd);
      // Make sure the clock moved, whatever the filesystem's resolution.
      const t = new Date(Date.now() + 5000);
      fs.utimesSync(at("app.log"), t, t);
    });
    expect((await w).content).toBe("[app.log was truncated or replaced — line numbers restarted; continue with offset 1]");
  });

  it("a link moved to point outside the workspace reads as replaced; nothing outside is read", async () => {
    fs.writeFileSync(at("real.log"), "in\n");
    fs.writeFileSync(path.join(outside, "secret.log"), "in\nsecret\n");
    fs.symlinkSync(at("real.log"), at("link.log"));
    const w = wait("link.log", { waitMs: 5000 });
    later(30, () => {
      fs.unlinkSync(at("link.log"));
      fs.symlinkSync(path.join(outside, "secret.log"), at("link.log"));
    });
    const r = await w;
    expect(r.content).toBe("[link.log was truncated or replaced — line numbers restarted; continue with offset 1]");
    // And the next call meets the fence.
    const again = await read({ path: "link.log", wait: 1 });
    expect(again).toEqual({ content: "path is outside the workspace: link.log", isError: true });
  });

  it("deletion", async () => {
    fs.writeFileSync(at("app.log"), "one\n");
    await wait("app.log");
    const w = wait("app.log", { waitMs: 5000 });
    later(30, () => fs.unlinkSync(at("app.log")));
    expect((await w).content).toBe("[app.log was deleted (or moved away) while waiting]");
    expect(files.get(path.join(fs.realpathSync(root), "app.log"))).toBeUndefined();
  });

  it("replaced between calls: an offset from the old numbering ends at once; without one the call goes on and says so", async () => {
    fs.writeFileSync(at("app.log"), "one\ntwo\nthree\n");
    await wait("app.log", { patterns: [until("three")] });
    fs.unlinkSync(at("app.log"));
    fs.writeFileSync(at("app.log"), "new one\n");
    expect((await wait("app.log", { offset: 4 })).content).toBe(
      "[app.log was truncated or replaced since your last read — line numbers restarted; continue with offset 1]",
    );
    // That call already forgot the old file: the next starts fresh.
    expect((await wait("app.log", { offset: 1 })).content).toBe("new one\n[line 1 of 1 so far · new output — continue with offset 2]");
    fs.truncateSync(at("app.log"), 0);
    fs.appendFileSync(at("app.log"), "x\n");
    expect((await wait("app.log", { patterns: [until("x")] })).content).toBe(
      "[app.log was truncated or replaced since your last read — line numbers restarted]\nx\n[line 1 of 1 so far · matched /x/ (until) at line 1 — continue with offset 2]",
    );
  });
});

describe("a file that does not exist yet (X-69 *Files*)", () => {
  it("a wait waits for it to appear, then applies the condition: all its lines are new", async () => {
    const w = wait("report.json", { waitMs: 5000 });
    later(40, () => fs.writeFileSync(at("report.json"), "{\n  \"ok\": true\n}\n"));
    const r = await w;
    expect(r.content).toMatch(/^\{\n {2}"ok": true\n\}\n\[lines 1–3 of 3 so far · new output; report\.json appeared after \d+\.\ds — continue with offset 4\]$/);
  });

  it("a pattern applies to the file that appeared, and keeps watching it", async () => {
    const w = wait("build/out.log", { waitMs: 5000, patterns: [until("done")] });
    later(30, () => {
      fs.mkdirSync(at("build"));
      fs.writeFileSync(at("build/out.log"), "compiling\n");
      setTimeout(() => fs.appendFileSync(at("build/out.log"), "done\n"), 30);
    });
    expect((await w).content).toMatch(
      /^compiling\ndone\n\[lines 1–2 of 2 so far · matched \/done\/ \(until\) at line 2; build\/out\.log appeared after \d+\.\ds — continue with offset 3\]$/,
    );
  });

  it("an empty file appears, then text: the bare wait goes on to the first line", async () => {
    const w = wait("x.log", { waitMs: 5000 });
    later(30, () => {
      fs.writeFileSync(at("x.log"), "");
      setTimeout(() => fs.appendFileSync(at("x.log"), "first\n"), 30);
    });
    expect((await w).content).toMatch(/^first\n\[line 1 of 1 so far · new output; x\.log appeared after/);
  });

  it("it times out, or is interrupted, saying the file does not exist yet", async () => {
    expect((await wait("nope.log", { waitMs: 40 })).content).toBe("[timed out after 0.04s — nope.log does not exist yet]");
    const h = handInterrupts();
    const w = wait("nope.log", { waitMs: "forever" }, h.api);
    later(20, () => h.send("agent-2"));
    expect((await w).content).toBe("[interrupted: a message arrived from agent-2 — nope.log does not exist yet]");
    const h2 = handInterrupts();
    const w2 = wait("nope.log", { waitMs: "forever" }, h2.api);
    later(20, () => h2.stop.abort());
    expect((await w2).content).toBe("[stopped: Stop was pressed while waiting — nope.log does not exist yet]");
    expect((await wait("nope.log", { waitMs: 5000 }, handInterrupts("the user").api)).content).toBe(
      "[interrupted: a message arrived from the user — nope.log does not exist yet]",
    );
  });

  it("the fence is checked again when it appears: a link made later that leads outside is refused", async () => {
    fs.writeFileSync(path.join(outside, "secret.txt"), "secret\n");
    const w = wait("link.log", { waitMs: 5000 });
    later(30, () => fs.symlinkSync(path.join(outside, "secret.txt"), at("link.log")));
    const r = await w;
    expect(r.isError).toBe(true);
    expect(r.content).toBe("path is outside the workspace: link.log — link.log appeared while waiting, and it leads outside the workspace");
    expect(r.content).not.toContain("secret\n");
  });

  it("a directory that appears is the ordinary error", async () => {
    const w = wait("out", { waitMs: 5000 });
    later(30, () => fs.mkdirSync(at("out")));
    expect((await w).content).toMatch(/^read failed: EISDIR/);
  });

  it("a link inside the workspace that appears is followed", async () => {
    fs.writeFileSync(at("real.log"), "in\n");
    const w = wait("alias.log", { waitMs: 5000 });
    later(30, () => fs.symlinkSync(at("real.log"), at("alias.log")));
    expect((await w).content).toMatch(/^in\n\[line 1 of 1 so far · new output; alias\.log appeared after/);
  });

  it("a binary file that appears ends the wait with the refusal — also one that appears empty first", async () => {
    const w = wait("b.bin", { waitMs: 5000 });
    later(30, () => fs.writeFileSync(at("b.bin"), Buffer.from([0x00, 0xff, 0x00, 0x0a])));
    expect((await w).content).toBe("b.bin is not UTF-8 text, 4 B — read_file waits on and searches text only");
    const w2 = wait("c.bin", { waitMs: 5000 });
    later(30, () => {
      fs.writeFileSync(at("c.bin"), "");
      setTimeout(() => fs.appendFileSync(at("c.bin"), Buffer.from([0x00, 0x00, 0x0a])), 30);
    });
    const r2 = await w2;
    expect(r2.isError).toBe(true);
    expect(r2.content).toBe("c.bin is not UTF-8 text, 3 B — read_file waits on and searches text only");
  });

  it("half a character written first is not taken for binary", async () => {
    const w = wait("u.log", { waitMs: 5000 });
    const emoji = Buffer.from("😀\n");
    later(30, () => {
      fs.writeFileSync(at("u.log"), emoji.subarray(0, 2));
      setTimeout(() => fs.appendFileSync(at("u.log"), emoji.subarray(2)), 30);
    });
    expect((await w).content).toMatch(/^😀\n\[line 1 of 1 so far · new output; u\.log appeared after/);
  });
});

describe("interrupts on a file wait", () => {
  it("an arriving message and Stop end it, naming the sender; a match already found wins", async () => {
    fs.writeFileSync(at("app.log"), "one\n");
    const h = handInterrupts();
    const w = wait("app.log", { waitMs: "forever" }, h.api);
    later(20, () => h.send("process task_9"));
    expect((await w).content).toBe("[interrupted: a message arrived from process task_9 — no new lines after line 1 (the end when the wait began) — continue with offset 2]");
    const h2 = handInterrupts();
    const w2 = wait("app.log", { waitMs: "forever", patterns: [until("x")] }, h2.api);
    later(20, () => h2.stop.abort());
    expect((await w2).content).toBe("[stopped: Stop was pressed while waiting — no match for /x/ (until) in line 1 · 1 line so far — continue with offset 2]");
    // Queued before the call: ends at once, after a first search.
    expect((await wait("app.log", { waitMs: 5000, patterns: [until("one")] }, handInterrupts("the user").api)).content).toBe(
      "one\n[line 1 of 1 so far · matched /one/ (until) at line 1 — continue with offset 2]",
    );
  });

  it("nothing outlives the wait: no poll keeps running after it returns", async () => {
    fs.writeFileSync(at("app.log"), "one\n");
    const spy = vi.spyOn(fs, "statSync");
    await wait("app.log", { waitMs: 30 });
    await pause(20);
    const n = spy.mock.calls.length;
    await pause(50);
    expect(spy.mock.calls.length).toBe(n);
  });
});

describe("the skipped-lines note, once a file has been waited on", () => {
  it("a negative-offset wait that jumps past unread lines says so; a file never waited on says nothing", async () => {
    fs.writeFileSync(at("app.log"), "1\n2\n3\n");
    expect((await wait("app.log", { offset: -1 })).content).toBe("3\n[line 3 of 3 so far · new output — continue with offset 4]");
    fs.appendFileSync(at("app.log"), "4\n5\n6\n7\n8\n");
    expect((await wait("app.log", { offset: -2 })).content).toBe(
      "[lines 4–6 since your last read were not shown]\n7\n8\n[lines 7–8 of 8 so far · new output — continue with offset 9]",
    );
    // A windowed plain read of a waited-on file reads as before, and counts.
    fs.appendFileSync(at("app.log"), "9\n10\n11\n12\n");
    expect((await read({ path: "app.log", offset: 9, limit: 2 })).content).toBe("9\n10\n[lines 9-10 of 12 — continue with offset 11]");
    expect((await wait("app.log", { offset: -1 })).content).toBe(
      "[line 11 since your last read was not shown]\n12\n[line 12 of 12 so far · new output — continue with offset 13]",
    );
    // Without memory (no conversation): nothing is remembered between calls.
    fs.writeFileSync(at("other.log"), "1\n2\n3\n4\n");
    await wait("other.log", { offset: 1, limit: 1 }, undefined, null);
    expect((await wait("other.log", { offset: -1 }, undefined, null)).content).toBe("4\n[line 4 of 4 so far · new output — continue with offset 5]");
  });
});

describe("plain reads of a file once waited on keep the offered offset's meaning (X-69b review R1)", () => {
  it("the rest of a prompt's line reaches a plain read at the offered offset (the q1 shape)", async () => {
    fs.writeFileSync(at("q.log"), "a\nb\nName: ");
    expect((await read({ path: "q.log", until: "Name" })).content).toMatch(/— continue with offset 4 \(it picks up the rest of line 3\)\]$/);
    // Still unfinished: no refusal, the plain read says the line is still being written.
    expect((await read({ path: "q.log", offset: 4 })).content).toBe(
      "[nothing new on line 3 since your last read — continue with offset 4 (it picks up the rest of line 3)]",
    );
    fs.appendFileSync(at("q.log"), "joe\nc\n");
    expect((await read({ path: "q.log", offset: 4 })).content).toBe(
      "[line 3, continued] joe\nc\n[lines 3-4 of 4]",
    );
  });

  it("a negative-offset plain read of a waited-on file gives the skipped-lines note; an unwindowed one records all as shown", async () => {
    fs.writeFileSync(at("n.log"), "1\n2\n");
    await read({ path: "n.log", wait: 0, offset: 1 });
    fs.appendFileSync(at("n.log"), "3\n4\n5\n6\n");
    expect((await read({ path: "n.log", offset: -1 })).content).toBe(
      "[lines 3–5 since your last read were not shown]\n6\n[lines 6-6 of 6]",
    );
    fs.appendFileSync(at("n.log"), "7\n8\n9\n");
    expect((await read({ path: "n.log" })).content).toBe("1\n2\n3\n4\n5\n6\n7\n8\n9\n");
    fs.appendFileSync(at("n.log"), "10\n");
    expect((await read({ path: "n.log", offset: -1 })).content).toBe("10\n[lines 10-10 of 10]");
  });

  it("a negative offset on a file not there yet is line 1 when it appears", async () => {
    const w = wait("late.log", { offset: -3, waitMs: 5000 });
    later(30, () => fs.writeFileSync(at("late.log"), "1\n2\n3\n4\n5\n"));
    expect((await w).content).toMatch(/^1\n2\n3\n4\n5\n\[lines 1–5 of 5 so far · new output; late\.log appeared after/);
  });

  it("a negative offset after a rotation between calls carries on with the new file", async () => {
    fs.writeFileSync(at("r.log"), "old 1\nold 2\n");
    await wait("r.log");
    fs.renameSync(at("r.log"), at("r.log.1"));
    fs.writeFileSync(at("r.log"), "new 1\nnew 2\nnew 3\n");
    expect((await wait("r.log", { offset: -1 })).content).toBe(
      "[r.log was truncated or replaced since your last read — line numbers restarted]\nnew 3\n[line 3 of 3 so far · new output — continue with offset 4]",
    );
  });

  it("a followed file deleted between calls: a wait at its offered offset says so, and its memory goes", async () => {
    fs.writeFileSync(at("d.log"), "1\n2\n");
    await wait("d.log");
    const real = fs.realpathSync(at("d.log"));
    fs.unlinkSync(at("d.log"));
    const r = await wait("d.log", { offset: 3, waitMs: 1000 });
    expect(r).toEqual({
      content: "d.log was deleted or moved since your last read — there is no such file now; a wait without 'offset' waits for it to appear again",
      isError: true,
    });
    expect(files.get(real)).toBeUndefined();
  });
});

describe("plain reads of a followed file read like plain reads, and never trust a changed count (X-69b review R2)", () => {
  const tool = (name: string) => fileTools().find((t) => t.name === name)!;
  const lines = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `line ${a + i}`).join("\n") + "\n";
  const real = (name: string) => fs.realpathSync(at(name));

  it("a limit-only read starts at line 1", async () => {
    fs.writeFileSync(at("l.log"), lines(1, 30));
    await read({ path: "l.log", until: "line 30" });
    expect((await read({ path: "l.log", limit: 2 })).content).toBe("line 1\nline 2\n[lines 1-2 of 30 — continue with offset 3]");
  });

  it("the agent's own edit after a search: an offset read shows the lines, and each writing tool forgets the file", async () => {
    fs.writeFileSync(at("src.ts"), lines(1, 30));
    await read({ path: "src.ts", until: "line 7" });
    expect(files.get(real("src.ts"))).toBeDefined();
    const e = await tool("apply_edits").execute({ files: [{ path: "src.ts", edits: [{ old_string: "line 3\n", new_string: "line 3\nextra\n" }] }] }, ctx);
    expect(e.isError).toBeFalsy();
    expect(files.get(real("src.ts"))).toBeUndefined();
    expect((await read({ path: "src.ts", offset: 20, limit: 5 })).content).toBe(
      "line 19\nline 20\nline 21\nline 22\nline 23\n[lines 20-24 of 31 — continue with offset 25]",
    );
    // And the next search starts afresh, not with "truncated or replaced".
    expect((await read({ path: "src.ts", until: "extra" })).content).toMatch(/· matched \/extra\/ \(until\) at line 4 — continue with offset 5\]$/);
    expect((await tool("write_file").execute({ path: "src.ts", content: lines(1, 5) }, ctx)).isError).toBeFalsy();
    expect(files.get(real("src.ts"))).toBeUndefined();
    await read({ path: "src.ts", wait: 0 });
    const gone = real("src.ts");
    expect((await tool("delete_file").execute({ path: "src.ts" }, ctx)).isError).toBeFalsy();
    expect(files.get(gone)).toBeUndefined();
  });

  it("a same-size change in place (the inode kept, a newline added) is read afresh, never through the stale count", async () => {
    // Big enough that the change lies before the fingerprinted last 4 KB.
    const body = Array.from({ length: 1000 }, (_, i) => `x${i} //c`).join("\n") + "\n";
    fs.writeFileSync(at("s.ts"), body);
    await read({ path: "s.ts", until: "x999" });
    const ino = fs.statSync(at("s.ts")).ino;
    // " //" becomes "\n//" twice: same size, two more lines, same inode.
    const changed = body.replace("x5 //c", "x5\n//c").replace("x9 //c", "x9\n//c");
    const fd = fs.openSync(at("s.ts"), "r+");
    fs.writeSync(fd, changed, 0);
    fs.closeSync(fd);
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(at("s.ts"), t, t);
    expect(fs.statSync(at("s.ts")).ino).toBe(ino);
    expect((await read({ path: "s.ts", offset: -2 })).content).toBe(
      "[s.ts changed since your last read — line numbers restarted]\nx998 //c\nx999 //c\n[lines 1001-1002 of 1002]",
    );
    expect(files.get(real("s.ts"))).toBeUndefined();
    // Read as any file now, until the next wait.
    expect((await read({ path: "s.ts", offset: -1 })).content).toBe("x999 //c\n[lines 1002-1002 of 1002]");
  });

  it("an appended-to followed file reads plainly, with the rest of a line shown in part and its end", async () => {
    fs.writeFileSync(at("p.log"), "a\nAsk: ");
    await read({ path: "p.log", until: "Ask" });
    fs.appendFileSync(at("p.log"), "\nb\nc");
    expect((await read({ path: "p.log", offset: 3 })).content).toBe(
      "[line 2, continued] \nb\nc\n[lines 2-4 of 4 — continue with offset 5 (it picks up the rest of line 4)]",
    );
    expect((await read({ path: "p.log", offset: 5 })).content).toBe("[nothing new on line 4 since your last read — continue with offset 5 (it picks up the rest of line 4)]");
    expect((await read({ path: "p.log", offset: 9 })).content).toBe("offset 9 is past the end of p.log (4 lines)");
    // The line after a finished last line — an offset a wait offers — is "nothing yet", not an error.
    fs.appendFileSync(at("p.log"), "d\n");
    expect((await read({ path: "p.log", offset: 5 })).content).toBe("[line 4, continued] d\n[lines 4-4 of 4]");
    const after = await read({ path: "p.log", offset: 5 });
    expect(after).toEqual({ content: "[nothing after line 4 yet — continue with offset 5]" });
  });

  it("a followed file turned binary gets the plain refusal; one deleted gets the plain error and is forgotten", async () => {
    fs.writeFileSync(at("b.log"), "text\n");
    await read({ path: "b.log", wait: 0 });
    fs.appendFileSync(at("b.log"), Buffer.from([0, 0, 0]));
    fs.writeFileSync(at("b2.log"), Buffer.from([0, 1, 2, 0x0a]));
    const plainRefusal = (await read({ path: "b2.log", offset: 1 })).content.replace("b2.log", "b.log");
    expect((await read({ path: "b.log", offset: 1 })).content).toBe(plainRefusal.replace("4 B", "8 B"));
    fs.writeFileSync(at("d.log"), "1\n");
    await read({ path: "d.log", wait: 0 });
    const key = real("d.log");
    fs.unlinkSync(at("d.log"));
    expect((await read({ path: "d.log", offset: 1 })).content).toMatch(/^read failed: ENOENT/);
    expect(files.get(key)).toBeUndefined();
  });
});

describe("review R3", () => {
  it("a CJK file whose 8 KB sample ends inside a character reads; a genuinely invalid byte in the sample is still refused", async () => {
    // 2,731 × '中' (3 bytes) = 8,193 bytes: byte 8,192 falls inside the last one.
    fs.writeFileSync(at("zh.txt"), "中".repeat(2731) + "\n");
    expect((await read({ path: "zh.txt" })).content).toBe("中".repeat(2731) + "\n");
    expect((await read({ path: "zh.txt", offset: 1 })).content).toBe("中".repeat(2731) + "\n[lines 1-1 of 1]");
    expect((await read({ path: "zh.txt", until: "中$" })).isError).toBeFalsy();
    fs.writeFileSync(at("bad.txt"), Buffer.concat([Buffer.from("中".repeat(100)), Buffer.from([0xff]), Buffer.from("中".repeat(3000))]));
    expect((await read({ path: "bad.txt" })).content).toMatch(/^bad\.txt is not UTF-8 text, .* — read_file only reads text\.$/);
  });

  it("a log whose writer has flushed half a character: the read says what it held back, and the next read shows it whole", async () => {
    const head = "x".repeat(9000) + "\n";
    const emoji = Buffer.from("😀");
    fs.writeFileSync(at("half.log"), Buffer.concat([Buffer.from(head + "smile "), emoji.subarray(0, 2)]));
    const note2 = "[the last 2 bytes are not shown: an incomplete UTF-8 character at the end — still being written, or the file is not UTF-8]\n";
    expect((await read({ path: "half.log" })).content).toBe(note2 + head + "smile ");
    expect((await read({ path: "half.log", offset: 2 })).content).toBe(note2 + "smile \n[lines 2-2 of 2]");
    fs.appendFileSync(at("half.log"), Buffer.concat([emoji.subarray(2), Buffer.from("\n")]));
    expect((await read({ path: "half.log" })).content).toBe(head + "smile 😀\n");
    // A small file cut the same way is judged as it stands: refused, as always.
    fs.writeFileSync(at("small.log"), Buffer.concat([Buffer.from("ok\n"), emoji.subarray(0, 2)]));
    expect((await read({ path: "small.log" })).content).toMatch(/^small\.log is not UTF-8 text/);
  });

  it("only a tail that could still become a character is held back; one that never can is reported as before", async () => {
    const big = "x".repeat(9000) + "\n";
    // Small files: overlong, surrogate and past-U+10FFFF tails are refused, as at HEAD; so is Latin-1 café.
    for (const [name, bytes] of [
      ["over.txt", [0x61, 0xe0, 0x80]],
      ["surr.txt", [0x61, 0xed, 0xa0]],
      ["f4.txt", [0x61, 0xf4, 0x90]],
      ["cafe.txt", [0x63, 0x61, 0x66, 0xe9]],
    ] as const) {
      fs.writeFileSync(at(name), Buffer.from(bytes));
      expect((await read({ path: name })).content, name).toMatch(/is not UTF-8 text, \d+ B — read_file only reads text\.$/);
    }
    // Past the 8 KB sample: a tail that can never be a character shows as U+FFFD, no note …
    fs.writeFileSync(at("bigover.txt"), Buffer.concat([Buffer.from(big + "a"), Buffer.from([0xe0, 0x80])]));
    expect((await read({ path: "bigover.txt" })).content).toBe(big + "a\uFFFD\uFFFD");
    // … one that could still be one is held back, with the note.
    fs.writeFileSync(at("bigcut.txt"), Buffer.concat([Buffer.from(big + "x"), Buffer.from([0xf0, 0x9f, 0x98])]));
    expect((await read({ path: "bigcut.txt" })).content).toBe(
      "[the last 3 bytes are not shown: an incomplete UTF-8 character at the end — still being written, or the file is not UTF-8]\n" + big + "x",
    );
    // The windowed past-the-end error says so too.
    fs.writeFileSync(at("pe.txt"), Buffer.concat([Buffer.from(big + "a\n"), Buffer.from([0xe4])]));
    expect((await read({ path: "pe.txt", offset: 3 })).content).toBe(
      "[the last 1 byte is not shown: an incomplete UTF-8 character at the end — still being written, or the file is not UTF-8]\noffset 3 is past the end of pe.txt (2 lines)",
    );
  });

  it("a wait or a followed read carries a cut character to the next read without the note", async () => {
    const emoji = Buffer.from("😀");
    fs.writeFileSync(at("w.log"), Buffer.concat([Buffer.from("a\nb "), emoji.subarray(0, 1)]));
    const w = await read({ path: "w.log", wait: 0, offset: 1 });
    expect(w.content).toBe("a\nb \n[line 1 of 1 so far, then line 2 (still being written) · new output — continue with offset 3 (it picks up the rest of line 2)]");
    expect((await read({ path: "w.log", offset: 2 })).content).not.toMatch(/not shown/);
    fs.appendFileSync(at("w.log"), Buffer.concat([emoji.subarray(1), Buffer.from("\n")]));
    expect((await read({ path: "w.log", offset: 3 })).content).toBe("[line 2, continued] 😀\n[lines 2-2 of 2]");
  });

  it("a wait shorter than the poll still sees output that arrived during it", async () => {
    fs.writeFileSync(at("s.log"), "a\n");
    const w = waitFile(
      files,
      { path: "s.log", resolve: () => ctx.sandbox.resolve("s.log", "read"), offset: 2, maxChars: 100_000, waitMs: 80, patterns: [] },
      undefined,
      { ...T, pollMs: 10_000 },
    );
    later(10, () => fs.appendFileSync(at("s.log"), "b\n"));
    expect((await w).content).toBe("b\n[line 2 of 2 so far · new output — continue with offset 3]");
    const w2 = waitFile(
      files,
      { path: "s.log", resolve: () => ctx.sandbox.resolve("s.log", "read"), offset: 3, maxChars: 100_000, waitMs: 80, patterns: [until("^c$")] },
      undefined,
      { ...T, pollMs: 10_000 },
    );
    later(10, () => fs.appendFileSync(at("s.log"), "c\n"));
    expect((await w2).content).toBe("c\n[line 3 of 3 so far · matched /^c$/ (until) at line 3 — continue with offset 4]");
  });

  it("a match or a miss that closes the carried line with an empty rest says the line ended", async () => {
    fs.writeFileSync(at("e.log"), "a\npart");
    await wait("e.log", { offset: 1 });
    fs.appendFileSync(at("e.log"), "\nERROR x\n");
    expect((await wait("e.log", { offset: 3, patterns: [until("ERROR")] })).content).toBe(
      "ERROR x\n[line 2 ended, then line 3 of 3 so far · matched /ERROR/ (until) at line 3 — continue with offset 4]",
    );
    fs.appendFileSync(at("e.log"), "more");
    await wait("e.log", { offset: 4 });
    fs.appendFileSync(at("e.log"), "\nfine\n");
    expect((await wait("e.log", { offset: 5, patterns: [until("ERROR")] })).content).toBe(
      "[checked once — no match for /ERROR/ (until) in line 5; line 4 ended · 5 lines so far — continue with offset 6]",
    );
  });
});

describe("large files are streamed (X-69 *Files*)", () => {
  it("a 24 MB log is never read whole; deep offsets, the tail and a search are right", async () => {
    const f = at("big.log");
    const fd = fs.openSync(f, "w");
    const N = 400_000;
    let chunk = "";
    for (let i = 1; i <= N; i++) {
      chunk += `${String(i).padStart(10, "0")} ${"x".repeat(48)}\n`;
      if (chunk.length > 1 << 20) {
        fs.writeSync(fd, chunk);
        chunk = "";
      }
    }
    fs.writeSync(fd, chunk + "THE END\n");
    fs.closeSync(fd);
    const spy = vi.spyOn(fs, "readFileSync");
    const tail = await wait("big.log", { offset: -2 });
    expect(tail.content).toBe(`0000400000 ${"x".repeat(48)}\nTHE END\n[lines 400,000–400,001 of 400,001 so far · new output — continue with offset 400002]`);
    const deep = await wait("big.log", { offset: 333_333, limit: 1 });
    expect(deep.content).toBe(`0000333333 ${"x".repeat(48)}\n[line 333,333 of 400,001 so far · new output — continue with offset 333334]`);
    const found = await wait("big.log", { offset: 200_000, limit: 2, patterns: [until("^0000250000 ")] });
    expect(found.content).toBe(
      `0000249999 ${"x".repeat(48)}\n0000250000 ${"x".repeat(48)}\n[lines 249,999–250,000 of 400,001 so far · matched /^0000250000 / (until) at line 250,000 — continue with offset 250001]`,
    );
    const w = wait("big.log", { waitMs: 5000 });
    later(30, () => fs.appendFileSync(f, "appended\n"));
    expect((await w).content).toBe("appended\n[line 400,002 of 400,002 so far · new output — waited for lines after 400,001, the end when the wait began — continue with offset 400003]");
    expect(spy.mock.calls.filter((c) => String(c[0]).includes("big.log"))).toEqual([]);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Through a Session: the file memory lives across calls of one conversation.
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

describe("the Session supplies the file memory and the interrupts", () => {
  it("a second wait in the conversation remembers the first; Stop ends a forever wait on a file", async () => {
    fs.writeFileSync(at("app.log"), "1\n2\n");
    const calls: Record<string, unknown>[] = [
      { path: "app.log", offset: -1, wait: 0 },
      { path: "app.log", offset: -1, wait: 0 },
      { path: "app.log", wait: "forever" },
    ];
    const requests: ChatRequest[] = [];
    const driver: LlmDriver = {
      async *streamChat(req): AsyncGenerator<StreamEvent> {
        requests.push(req);
        const k = requests.length;
        if (k === 2) fs.appendFileSync(at("app.log"), "3\n4\n5\n");
        const args = k <= 3 ? calls[k - 1] : undefined;
        if (args) {
          yield { type: "tool_call", index: 0, id: `c_${k}`, name: "read_file", argsDelta: JSON.stringify(args) };
          yield { type: "finish", reason: "tool_calls" };
        } else {
          yield { type: "text", delta: "ok" };
          yield { type: "finish", reason: "stop" };
        }
      },
    };
    const store = new ProcessStore(path.join(data, "processes"));
    const session = new Session({
      config: config(),
      driver,
      tools: new ToolRegistry([...fileTools()]),
      sandbox: new Sandbox([root]),
      processes: store,
      tasks: new TaskRegistry({ graceMs: 50 }),
      mode: "code",
      approval: "full-auto",
      buildGate: (m, a) => new ModeApprovalGate(m, a, []),
    });
    try {
      let starts = 0;
      const third = new Promise<void>((resolve) => {
        session.onEvent((e) => {
          if (e.type === "tool-start" && ++starts === 3) resolve();
        });
      });
      const turn = session.send("watch the log");
      await third;
      await pause(30);
      session.stop("hard");
      await turn;
      const results = session.conversation.entries.filter((e) => e.type === "tool").map((e) => (e as { content: string }).content);
      expect(results[0]).toBe("2\n[line 2 of 2 so far · new output — continue with offset 3]");
      expect(results[1]).toBe("[lines 3–4 since your last read were not shown]\n5\n[line 5 of 5 so far · new output — continue with offset 6]");
      expect(results[2]).toBe("[stopped: Stop was pressed while waiting — no new lines after line 5 (the end when the wait began) — continue with offset 6]");
    } finally {
      session.disposeProcesses();
      store.stop();
    }
  });
});
