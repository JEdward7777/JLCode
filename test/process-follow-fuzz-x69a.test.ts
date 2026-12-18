/**
 * X-69a review R5: a seeded follower fuzz. A stand-in process writes random
 * output — multi-byte characters and emoji split across writes, colour codes,
 * `\r`, `\r\n`, prompts with no newline, lines over the scan's byte cap — and a
 * follower reads it with plain reads, bare waits and `until` waits at a small
 * char budget, **following only the offsets the footers offer**. At the end the
 * text it was shown must rebuild the log byte for byte.
 *
 * The rules it guards (DECISIONS X-69, reviews R2–R5): nothing is lost between
 * the offered offsets, nothing is shown twice, a line seen in part continues
 * with its rest, only shown bytes count as seen, and a body stays within the
 * budget. What a window may legitimately drop is marked and skipped, not
 * compared: a complete line longer than the whole budget ("[line clipped at"),
 * a match shown as an excerpt ("around the match"), and lines a match result
 * says it did not show. An `until` that finds nothing is checked against the
 * log: no line it claimed to search may contain the pattern.
 *
 * Deterministic: a seeded generator, in-process writes, no real timers beyond
 * a few milliseconds. The seed count is chosen so the R4/R5 bugs (clipped tail
 * recorded as seen, a line after a rest clipped and counted, over-cap lines
 * searched only at their head) each fail it — see the R5 report.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { RE2JS } from "re2js";
import stripAnsi from "strip-ansi";
import ansiRegex from "ansi-regex";
import { TaskRegistry } from "../src/tools/task-registry";
import { ProcessStore } from "../src/tools/process-store";
import { readProcess, waitProcess, type WaitPattern } from "../src/tools/process-read";
import { generate, logLines, matchesFrom, parse, parseBudgets, rng, FUZZ_TIMEOUT_MS, PATTERNS, type Have } from "./helpers/follow-fuzz";

let data: string;
let store: ProcessStore;
let tasks: TaskRegistry;
beforeEach(() => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69a-fuzz-"));
  store = new ProcessStore(path.join(data, "processes"));
  tasks = new TaskRegistry({ dir: () => store.lease("cv_fuzz"), graceMs: 20 });
});
afterEach(() => {
  tasks.dispose();
  store.stop();
  fs.rmSync(data, { recursive: true, force: true });
});

const tick = () => new Promise((r) => setImmediate(r));

function fakeChild(): ChildProcess {
  return Object.assign(new EventEmitter(), {
    pid: 4848,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => true,
  }) as unknown as ChildProcess;
}

/** The most steps a run may take; one that has not finished by then fails —
 *  a follower stuck on an offset that never moves on is the bug (review R6). */
const MAX_STEPS = 4000;

async function followOne(seed: number, maxChars: number): Promise<string[]> {
  const r = rng(seed);
  const byteCap = maxChars * 4;
  const chunks = generate(r, byteCap);
  const child = fakeChild();
  const { id } = tasks.start("fuzz", child, () => {}, { background: true });
  let fed = 0;
  let ended = false;
  const end = (): void => {
    ended = true;
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
  };
  const feed = async (k: number): Promise<void> => {
    for (let i = 0; i < k && fed < chunks.length; i++) child.stdout!.write(chunks[fed++]!);
    await tick();
    if (fed >= chunks.length && !ended && r.next() < 0.3) end();
  };
  const have: Have[] = [];
  const errors: string[] = [];
  let off = 1;
  let finished = false;
  /** The line an excerpt left the head of, with the offset that shows it. */
  let headHint: number | undefined;
  /** Every position recorded as seen inside a line (review R6: never inside
   *  a colour code, checked against the finished log at the end). */
  const recorded = new Set<number>();
  const timing = { settleMs: 2, settleCapMs: 10 };

  for (let step = 0; step < MAX_STEPS && errors.length === 0; step++) {
    // Feed faster as the run goes on, so a long log still ends within the cap.
    await feed(r.int(4) + Math.floor(step / 200));
    const op = r.next();
    const seen = tasks.partialSeen(id, "combined");
    const lastShown = tasks.lastShown(id, "combined");
    let res;
    let pattern: WaitPattern | undefined;
    // A re-read from an earlier line (review R6): the follower starts over
    // from there — after an excerpt, at the line whose head it left out.
    let rewind: number | undefined;
    if (op < 0.08 && (headHint !== undefined || off > 1)) {
      rewind = headHint ?? 1 + r.int(off - 1);
      headHint = undefined;
      res = readProcess(tasks, { id, stream: "combined", offset: rewind, maxChars });
    } else if (op < 0.4) {
      res = readProcess(tasks, { id, stream: "combined", offset: off, maxChars });
    } else {
      if (op >= 0.6) {
        const src = r.pick(PATTERNS);
        const param = r.next() < 0.5 ? "until" : "iuntil";
        pattern = { param, source: src, re: RE2JS.compile(src, param === "iuntil" ? RE2JS.CASE_INSENSITIVE : 0) };
      }
      // Sometimes output arrives during the wait.
      const during = r.next() < 0.3;
      const w = waitProcess(tasks, { id, stream: "combined", offset: off, maxChars, waitMs: during ? 4 : 0, patterns: pattern ? [pattern] : [] }, undefined, timing);
      if (during) await feed(1 + r.int(3));
      res = await w;
    }
    if (process.env.FUZZ_TRACE === String(seed)) {
      const what = rewind !== undefined ? `re-read @${rewind}` : op < 0.4 ? `read @${off}` : pattern ? `until ${pattern.source} @${off}` : `wait @${off}`;
      console.log(`>> ${what} (fed ${fed}/${chunks.length}, ended ${ended})\n${res.content}`);
    }
    const pos = tasks.partialSeen(id, "combined")?.pos;
    if (pos !== undefined) recorded.add(pos);
    if (res.isError) {
      errors.push(`error at offset ${rewind ?? off}: ${res.content}`);
      break;
    }
    let p: ReturnType<typeof parse>;
    try {
      p = parse(res.content);
    } catch (e) {
      errors.push(String(e));
      break;
    }
    // An excerpt of a line still being written records exactly where it
    // ends: the log up to the recorded byte, colour codes removed, ends with
    // the excerpt's text (review R5 item 3 — a lag would repeat it).
    if (pattern && /around the match; colour codes removed/.test(res.content) && /it picks up the rest of line/.test(p.footer)) {
      const ex = /(?:^|\n)(?:\[line [\d,]+, continued\] )?…?([^\n]*?)…? \[(?:near the end of )?line [\d,]+[: ][^\n]*around the match/.exec(res.content);
      const after = tasks.partialSeen(id, "combined");
      // Unless an earlier read had already shown the line further: the
      // memory only moves forward, so the excerpt leaves it where it was.
      const kept = seen && after && seen.line === after.line && seen.pos === after.pos;
      if (ex && after && !kept) {
        const upTo = stripAnsi(fs.readFileSync(tasks.log(id, "combined")!.file).subarray(0, after.pos).toString("utf8"));
        if (!upTo.endsWith(ex[1]!)) errors.push(`excerpt recorded at the wrong byte: log up to it ends ${JSON.stringify(upTo.slice(-40))}, excerpt ends ${JSON.stringify(ex[1]!.slice(-40))}`);
      }
    }
    // An excerpt that left out its line's head names the offset that shows it.
    const hh = /not shown \(offset (\d+) shows (?:them|it)\)/.exec(p.footer);
    if (hh && r.next() < 0.5) headHint = Number(hh[1]);
    // Within the budget — match results included.
    const bodyLen = p.body.join("\n").length;
    if (bodyLen > maxChars) errors.push(`over budget: ${bodyLen} > ${maxChars}: ${res.content.slice(0, 200)}`);

    // An `until` that found nothing: no line it claims to have searched may
    // hold the pattern (the review-R5 head-only search would fail here).
    if (pattern && /no match for/.test(p.footer)) {
      const log = tasks.log(id, "combined")!;
      const middles = new Set<number>();
      const mid = /\((?:line|lines) ([\d, ]+?)(?: and maybe more)? (?:was|were) searched only/.exec(p.footer);
      if (mid) for (const x of mid[1]!.split(", ")) middles.add(Number(x.replace(/,/g, "")));
      const restSearched = seen && seen.line === off - 1 && lastShown < seen.line && /in the rest of line/.test(p.footer);
      if (restSearched && !middles.has(off - 1)) {
        if (matchesFrom(log.file, seen.pos, pattern.re)) {
          const buf = fs.readFileSync(log.file);
          const nl = buf.indexOf(0x0a, seen.pos);
          const rest = buf.subarray(seen.pos, nl === -1 ? buf.length : nl);
          errors.push(`until missed a match in the rest of line ${off - 1} (${rest.length} bytes from ${seen.pos}): ${JSON.stringify(rest.toString("utf8").slice(0, 120))}`);
        }
      }
      const lines = logLines(log.file);
      for (let L = off; L < (p.next ?? log.lines + 1); L++) {
        if (middles.has(L) || L > log.lines) continue;
        if (pattern.re.test(stripAnsi(lines[L - 1]!).replace(/\r$/, ""))) errors.push(`until missed line ${L}: ${JSON.stringify(lines[L - 1]!.slice(-80))}`);
      }
      // The line still being written was tested too, while it ran.
      const N1 = log.lines + 1;
      if (!log.ended && log.partial && N1 >= off && !middles.has(N1) && pattern.re.test(stripAnsi(lines[N1 - 1] ?? "").replace(/\r$/, ""))) {
        errors.push(`until missed line ${N1} (still being written): ${JSON.stringify((lines[N1 - 1] ?? "").slice(-80))}`);
      }
      // A miss shows nothing. Mostly the follower keeps its offset and reads
      // on; sometimes it takes the offset the miss offered (review R6), giving
      // up on what it skipped — which must cost nothing after it.
      if (p.next !== undefined && p.next > off && r.next() < 0.3) {
        if (restSearched) have[off - 1] = { text: "", done: true, lossy: true };
        for (let L = off; L < p.next; L++) have[L] = { text: "", done: true, lossy: true };
        off = p.next;
      }
      continue;
    }

    if (rewind !== undefined) have.length = Math.min(have.length, rewind);
    for (const L of p.notShown) have[L] = { text: "", done: true, lossy: true };
    for (const it of p.items) {
      const cur = have[it.line];
      if (it.kind === "line") {
        if (cur && !cur.lossy) errors.push(`line ${it.line} shown again (had ${JSON.stringify(cur.text)})`);
        have[it.line] = { text: it.text, done: true, lossy: it.lossy || cur?.lossy };
      } else if (it.kind === "partial") {
        if (cur && !cur.lossy) errors.push(`line ${it.line} shown from its start again`);
        // From its start: whatever an excerpt showed of it before is replaced.
        have[it.line] = { text: it.text, done: false, lossy: it.lossy };
      } else if (it.kind === "rest") {
        if (!cur) errors.push(`rest of line ${it.line} without its start`);
        else if (cur.done && !cur.lossy) errors.push(`rest of finished line ${it.line}`);
        have[it.line] = { text: (cur?.text ?? "") + it.text, done: !it.partial, lossy: it.lossy || cur?.lossy };
      } else {
        if (!cur) errors.push(`line ${it.line} ended without its start`);
        else cur.done = true;
      }
    }
    const over = tasks.log(id, "combined")!.ended;
    if (p.next === undefined) {
      if (over) {
        finished = true;
        break;
      }
      continue;
    }
    if (over && p.items.length === 0 && p.next === off) {
      finished = true;
      break;
    }
    off = p.next;
    if (fed >= chunks.length && !ended) end();
  }
  if (errors.length > 0) return errors.map((e) => `seed ${seed}: ${e}`);
  if (!finished) return [`seed ${seed}: did not finish in ${MAX_STEPS} steps (offset ${off}, fed ${fed}/${chunks.length}, ended ${ended})`];
  // No recorded position falls inside a colour code (review R6): the next
  // read would start with a stray `[0m`.
  const bytes = fs.readFileSync(tasks.log(id, "combined")!.file);
  for (const m of bytes.toString("latin1").matchAll(ansiRegex())) {
    // Latin-1 keeps byte offsets; the codes are ASCII (U+009B aside, rare).
    for (const p of recorded) {
      if (p > m.index! && p < m.index! + m[0].length) {
        return [`seed ${seed}: recorded byte ${p} is inside the colour code ${JSON.stringify(m[0])} at ${m.index}`];
      }
    }
  }
  // Rebuild and compare, line by line.
  const actual = fs.readFileSync(tasks.log(id, "combined")!.file, "utf8");
  const want = actual.split("\n");
  const terminated = actual.endsWith("\n");
  if (terminated) want.pop();
  for (let L = 1; L <= want.length; L++) {
    const h = have[L];
    if (!h) {
      errors.push(`seed ${seed}: line ${L} never shown (${JSON.stringify(want[L - 1]!.slice(0, 60))})`);
      break;
    }
    if (h.lossy) continue;
    if (h.text !== want[L - 1]) {
      errors.push(`seed ${seed}: line ${L} rebuilt as ${JSON.stringify(h.text.slice(-60))}, log has ${JSON.stringify(want[L - 1]!.slice(-60))}`);
      break;
    }
  }
  return errors;
}

/** Budgets, each with its seed count: `JLCODE_FUZZ_BUDGETS="120:150,400:50"`
 *  (a bare `120` takes `JLCODE_FUZZ_SEEDS`, default 150). The defaults are
 *  enough that each of the R4–R6 bugs, put back, fails it — see the R5 and
 *  R6 reports — in about the time the single R5 budget took. The bigger
 *  budget is slower per seed: its long lines are longer. No budget below
 *  `MIN_FUZZ_BUDGET` (helpers/follow-fuzz.ts): a clip marker alone overruns it. */
const BUDGETS = parseBudgets(process.env.JLCODE_FUZZ_BUDGETS || "120:150,400:50", Number(process.env.JLCODE_FUZZ_SEEDS || 150));

describe("follower fuzz: the offered offsets rebuild the log (X-69a review R5, R6)", () => {
  for (const { chars, seeds } of BUDGETS) {
    it(`${seeds} seeds at a ${chars}-char budget (byte cap ${chars * 4}): plain reads, re-reads, bare waits, until waits`, { timeout: FUZZ_TIMEOUT_MS }, async () => {
      const failures: string[] = [];
      const stopAt = Date.now() + FUZZ_TIMEOUT_MS - 5000;
      for (let seed = 1; seed <= seeds; seed++) {
        // A run that would outlive its test stops here, rather than run on
        // into the next test (X-69b review R3).
        if (Date.now() > stopAt) {
          failures.push(`ran out of time after seed ${seed - 1} of ${seeds} (FUZZ_TIMEOUT_MS)`);
          break;
        }
        const errs = await followOne(seed, chars);
        failures.push(...errs);
        tasks.dispose();
        tasks = new TaskRegistry({ dir: () => store.lease("cv_fuzz"), graceMs: 20 });
      }
      expect(failures.slice(0, 10)).toEqual([]);
    });
  }
});
