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

/** A small LCG: the same seed, the same run. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 1) / 0x7fffffff;
  };
  return { next, int: (k: number) => Math.floor(next() * k), pick: <T>(a: T[]): T => a[Math.floor(next() * a.length)]! };
}

const ATOMS: (string | Buffer)[] = [
  "a", "bc", "é", "█", "😀", "\x1b[1m", "\x1b[0m", "\x1b[31m", "\r", " ", "xyz", "ok", "\r\n", "Password: ", "[y/N] ", "Error: disk full",
  // Invalid UTF-8 (review R6): a Latin-1 byte and a character cut after two
  // of its three bytes, each right before a newline; an overlong, an encoded
  // surrogate, and a byte that is never a lead — several U+FFFD each.
  Buffer.from([0xe9, 0x0a]), Buffer.from([0xe2, 0x96, 0x0a]), Buffer.from([0xe0, 0x80, 0x80]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xf5, 0x41]),
];
const PATTERNS = ["Password: $", "y/N", "ok", "é", "😀", "xyz$", "Error", "disk full", "^a", "Proceed\\?"];

/** The output, as chunks split at arbitrary bytes (characters split too). */
function generate(r: ReturnType<typeof rng>, byteCap: number): Buffer[] {
  const parts: Buffer[] = [];
  const n = 15 + r.int(25);
  for (let i = 0; i < n; i++) {
    let s = "";
    if (r.next() < 0.08) {
      // A long coloured line ending in a prompt: excerpts around a match go
      // through the colour codes (review R5 item 3).
      const words = 20 + r.int(Math.ceil(byteCap / 6));
      for (let w = 0; w < words; w++) s += `\x1b[3${w % 8}mw${w % 10}\x1b[0m `;
      s += "Proceed? ";
    } else if (r.next() < 0.12) {
      // An over-cap line: a progress bar, sometimes longer than twice the cap,
      // ending in a prompt or an error.
      const len = byteCap + r.int(byteCap * 2);
      s = `${"#".repeat(len)}\r${r.pick(["Done. Overwrite? [y/N] ", "Error: disk full", "ok"])}`;
    } else {
      const k = 1 + r.int(10);
      const bits: Buffer[] = [];
      for (let j = 0; j < k; j++) {
        const a = r.pick(ATOMS);
        bits.push(typeof a === "string" ? Buffer.from(a, "utf8") : a);
      }
      parts.push(Buffer.concat(bits));
    }
    if (s !== "") parts.push(Buffer.from(s, "utf8"));
    if (r.next() < 0.45) parts.push(Buffer.from("\n"));
  }
  const all = Buffer.concat(parts);
  const chunks: Buffer[] = [];
  for (let p = 0; p < all.length; ) {
    const l = 1 + r.int(r.next() < 0.1 ? 900 : 40);
    chunks.push(all.subarray(p, p + l));
    p += l;
  }
  return chunks;
}

/** What one line of the log is, as the follower has it. */
interface Have {
  text: string;
  done: boolean;
  /** Shown only as an excerpt or clipped whole: not compared. */
  lossy?: boolean;
}

/** Turn one result into what it showed, line by line; throws on anything unparseable. */
function parse(content: string): { items: { kind: "line" | "partial" | "rest" | "ended"; line: number; text: string; partial?: boolean; lossy?: boolean }[]; next?: number; footer: string; notShown: number[]; body: string[] } {
  let lines = content.split("\n");
  if (lines[0]?.startsWith("[line") && lines[0].includes("since your last read")) lines = lines.slice(1);
  const footer = lines[lines.length - 1]!;
  let body = lines.slice(0, -1);
  if (!footer.startsWith("[")) throw new Error(`no footer: ${content}`);
  const m = /(?:continue with|poll again with) offset (\d+)/.exec(footer);
  const next = m ? Number(m[1]) : undefined;
  const num = (x: string): number => Number(x.replace(/,/g, ""));
  const partsStr = footer.slice(1, -1).split(" · ")[0]!;
  const items: ReturnType<typeof parse>["items"] = [];
  const notShown: number[] = [];
  const ns = / · ((?:the rest of line [\d,]+|lines? [\d,]+(?:–[\d,]+)?)(?: and (?:the rest of line [\d,]+|lines? [\d,]+(?:–[\d,]+)?))*) not shown/.exec(footer);
  if (ns) {
    for (const piece of ns[1]!.split(" and ")) {
      const r = /([\d,]+)(?:–([\d,]+))?$/.exec(piece)!;
      const a = num(r[1]!);
      const b = r[2] ? num(r[2]) : a;
      for (let L = a; L <= b; L++) notShown.push(L);
    }
  }
  const unmark = (t: string): { text: string; lossy: boolean } => {
    if (/around the match; colour codes removed/.test(t) || /\[line clipped at [\d,]+ chars\]$/.test(t)) return { text: t, lossy: true };
    const c = /^([\s\S]*)… \[line [\d,]+ clipped here; the rest follows at offset \d+\]$/.exec(t);
    return { text: c ? c[1]! : t, lossy: false };
  };
  // A body that is one empty line prints as the footer alone.
  if (body.length === 0 && /^(lines? [\d,]+|the rest of line)/.test(partsStr) && !/ ended$/.test(partsStr)) body = [""];
  let bi = 0;
  const above = /line ([\d,]+) \(above\) is still being written/.exec(footer);
  const structured = /^(the rest of line|lines |line [\d,]+ (\(|of|ended))/.test(partsStr);
  if (structured) {
    for (const part of partsStr.split(", then ")) {
      let mm: RegExpExecArray | null;
      if ((mm = /^the rest of line ([\d,]+)(?: \(([^)]*)\))?$/.exec(part))) {
        const t = body[bi++]!;
        const pre = `[line ${mm[1]}, continued] `;
        if (!t.startsWith(pre)) throw new Error(`bad rest: ${JSON.stringify(t)}`);
        const u = unmark(t.slice(pre.length));
        items.push({ kind: "rest", line: num(mm[1]!), text: u.text, partial: mm[2] !== undefined, lossy: u.lossy });
      } else if ((mm = /^lines ([\d,]+)–([\d,]+) of/.exec(part))) {
        for (let L = num(mm[1]!); L <= num(mm[2]!); L++) {
          const u = unmark(body[bi++]!);
          items.push({ kind: "line", line: L, text: u.text, lossy: u.lossy });
        }
      } else if ((mm = /^line ([\d,]+) of/.exec(part))) {
        const u = unmark(body[bi++]!);
        items.push({ kind: "line", line: num(mm[1]!), text: u.text, lossy: u.lossy });
      } else if ((mm = /^line ([\d,]+) ended$/.exec(part))) {
        items.push({ kind: "ended", line: num(mm[1]!), text: "" });
      } else if ((mm = /^line ([\d,]+) \(([^)]*)\)$/.exec(part))) {
        const u = unmark(body[bi++]!);
        items.push({ kind: "partial", line: num(mm[1]!), text: u.text, lossy: u.lossy });
      } else throw new Error(`unknown part "${part}" in ${footer}`);
    }
  } else if (above && body.length === 1) {
    const u = unmark(body[bi++]!);
    items.push({ kind: "partial", line: num(above[1]!), text: u.text, lossy: u.lossy });
  }
  if (structured && bi !== body.length) throw new Error(`body/parts mismatch ${bi} vs ${body.length}: ${content}`);
  return { items, ...(next !== undefined ? { next } : {}), footer, notShown, body };
}

/** Does the log's text from byte `pos` to the end of its line contain `re`? */
function matchesFrom(file: string, pos: number, re: RE2JS): boolean {
  const buf = fs.readFileSync(file);
  const nl = buf.indexOf(0x0a, pos);
  const text = buf.subarray(pos, nl === -1 ? buf.length : nl).toString("utf8");
  return re.test(stripAnsi(text).replace(/\r$/, ""));
}

/** The log's lines as the decoder shows them (U+FFFD for invalid bytes). */
function logLines(file: string): string[] {
  return fs.readFileSync(file, "utf8").split("\n");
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
 *  budget is slower per seed: its long lines are longer. */
const BUDGETS = (process.env.JLCODE_FUZZ_BUDGETS ?? "120:150,400:50").split(",").map((b) => {
  const [chars, seeds] = b.split(":");
  return { chars: Number(chars), seeds: Number(seeds ?? process.env.JLCODE_FUZZ_SEEDS ?? 150) };
});

describe("follower fuzz: the offered offsets rebuild the log (X-69a review R5, R6)", () => {
  for (const { chars, seeds } of BUDGETS) {
    it(`${seeds} seeds at a ${chars}-char budget (byte cap ${chars * 4}): plain reads, re-reads, bare waits, until waits`, { timeout: 180_000 }, async () => {
      const failures: string[] = [];
      for (let seed = 1; seed <= seeds; seed++) {
        const errs = await followOne(seed, chars);
        failures.push(...errs);
        tasks.dispose();
        tasks = new TaskRegistry({ dir: () => store.lease("cv_fuzz"), graceMs: 20 });
      }
      expect(failures.slice(0, 10)).toEqual([]);
    });
  }
});
