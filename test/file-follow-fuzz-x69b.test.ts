/**
 * X-69b: the seeded follower fuzz, on a file. The same awkward output as the
 * process follower (`helpers/follow-fuzz.ts`: characters split across writes,
 * colour codes, `\r`, prompts with no newline, over-cap lines, invalid UTF-8)
 * is appended to a file a chunk at a time, and a follower reads it with
 * one-check waits, plain reads (which, once a file has been waited on, follow
 * the same rules — review R1), bare waits and `until` waits, **following only
 * the offsets the footers offer**. At the end what it was shown must rebuild the file byte for
 * byte, past a text preamble that keeps the file from being judged binary
 * (waiting is for text; the generator's invalid bytes would otherwise get it
 * refused, as they should).
 *
 * The file-specific risks it adds to the process fuzz's: a count that lags the
 * file (every read stops at the counted end), a poll that misses output
 * arriving during a wait, a false "truncated or replaced" from the fingerprint
 * as the file grows, and a line start remembered at the wrong byte.
 * Deterministic: a seeded generator, appends between and during calls, a 1 ms
 * poll — or, for some waits, one slower than the wait, so the file runs ahead
 * of the count; a check that depends on what a wait saw is made only when
 * nothing was appended during it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { RE2JS } from "re2js";
import stripAnsi from "strip-ansi";
import ansiRegex from "ansi-regex";
import { Sandbox } from "../src/tools/sandbox";
import { FileFollowMemory, waitFile } from "../src/tools/file-follow";
import { fileTools } from "../src/tools/file-tools";
import type { WaitPattern } from "../src/tools/process-read";
import { generate, logLines, matchesFrom, parse, parseBudgets, parsePlain, rng, FUZZ_TIMEOUT_MS, PATTERNS, type Have } from "./helpers/follow-fuzz";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69b-fuzz-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const MAX_STEPS = 4000;
/** Lines of plain text first: more than the binary sniff's 8 KB sample. */
const PREAMBLE_LINES = 700;

async function followOne(seed: number, maxChars: number): Promise<string[]> {
  const r = rng(seed);
  const byteCap = maxChars * 4;
  const chunks = generate(r, byteCap);
  const name = `f${seed}.log`;
  const file = path.join(root, name);
  fs.writeFileSync(file, Array.from({ length: PREAMBLE_LINES }, (_, i) => `preamble ${i + 1}`).join("\n") + "\n");
  const real = fs.realpathSync(file);
  const sandbox = new Sandbox([root]);
  const files = new FileFollowMemory();
  const fast = { settleMs: 2, settleCapMs: 10, pollMs: 1 };
  // A poll slower than the wait: output appended during it is never counted,
  // so the file runs ahead of the count while the result is read — every read
  // must stop at the counted end.
  const blind = { ...fast, pollMs: 50 };
  let fed = 0;
  let closed = false;
  const feed = (k: number): void => {
    for (let i = 0; i < k && fed < chunks.length; i++) fs.appendFileSync(file, chunks[fed++]!);
    // A file never ends: the last line is finished so the follower can
    // catch up with it (mid-run, lines still being written are everywhere).
    if (fed >= chunks.length && !closed) {
      closed = true;
      fs.appendFileSync(file, "\n");
    }
  };
  const call = (offset: number, waitMs: number, patterns: WaitPattern[], timing = fast) =>
    waitFile(files, { path: name, resolve: () => sandbox.resolve(name, "read"), offset, maxChars, waitMs, patterns }, undefined, timing);
  const mem = () => files.get(real)?.memory;
  // A plain read through the tool: once the file has been waited on, a
  // windowed one follows the wait rules (X-69b review R1), so it may follow
  // the offered offsets too.
  const plain = (offset: number) => fileTools()[0]!.execute({ path: name, offset }, { sandbox, files });
  const fileLines = (): { lines: number; partial: boolean } => {
    const b = fs.readFileSync(file);
    let n = 0;
    for (let i = b.indexOf(0x0a); i !== -1; i = b.indexOf(0x0a, i + 1)) n++;
    return { lines: n, partial: b.length > 0 && b[b.length - 1] !== 0x0a };
  };

  const have: Have[] = [];
  const errors: string[] = [];
  let off = PREAMBLE_LINES + 1;
  let finished = false;
  let headHint: number | undefined;
  const recorded = new Set<number>();

  for (let step = 0; step < MAX_STEPS && errors.length === 0; step++) {
    feed(r.int(4) + Math.floor(step / 200));
    const op = r.next();
    const seen = mem()?.partialSeen();
    const lastShown = mem()?.lastShown() ?? 0;
    let pattern: WaitPattern | undefined;
    let rewind: number | undefined;
    let during = false;
    let viaTool = false; // the tool's own budget, not `maxChars`
    let res;
    if (op < 0.08 && (headHint !== undefined || off > PREAMBLE_LINES + 1)) {
      rewind = headHint ?? PREAMBLE_LINES + 1 + r.int(off - PREAMBLE_LINES - 1);
      headHint = undefined;
      viaTool = mem() !== undefined && r.next() < 0.5;
      res = viaTool ? await plain(rewind) : await call(rewind, 0, []);
    } else if (op < 0.4) {
      viaTool = mem() !== undefined && r.next() < 0.5;
      res = viaTool ? await plain(off) : await call(off, 0, []);
    } else {
      if (op >= 0.6) {
        const src = r.pick(PATTERNS);
        const param = r.next() < 0.5 ? "until" : "iuntil";
        pattern = { param, source: src, re: RE2JS.compile(src, param === "iuntil" ? RE2JS.CASE_INSENSITIVE : 0) };
      }
      during = r.next() < 0.3;
      const w = call(off, during ? 6 : 0, pattern ? [pattern] : [], during && r.next() < 0.5 ? blind : fast);
      if (during) {
        await new Promise((res2) => setTimeout(res2, 1));
        feed(1 + r.int(3));
      }
      res = await w;
    }
    if (process.env.FUZZ_TRACE === String(seed)) {
      const what = rewind !== undefined ? `re-read @${rewind}` : op < 0.4 ? `read @${off}` : pattern ? `until ${pattern.source} @${off}` : `wait @${off}`;
      console.log(`>> ${what} (fed ${fed}/${chunks.length})\n${res.content}`);
    }
    if (/truncated or replaced|was deleted/.test(res.content)) {
      errors.push(`a growing file was taken for a changed one at offset ${rewind ?? off}: ${res.content}`);
      break;
    }
    const pos = mem()?.partialSeen()?.pos;
    if (pos !== undefined) recorded.add(pos);
    if (res.isError && viaTool && /is past the end of/.test(res.content)) {
      // A plain read at the line after a finished last one is past the end,
      // as for any file — right only when the follower is exactly there.
      const now = fileLines();
      if (now.partial || (rewind ?? off) !== now.lines + 1) {
        errors.push(`plain read refused at offset ${rewind ?? off} (${now.lines} complete lines): ${res.content}`);
        break;
      }
      if (closed) {
        finished = true;
        break;
      }
      continue;
    }
    if (res.isError) {
      errors.push(`error at offset ${rewind ?? off}: ${res.content}`);
      break;
    }
    let p: ReturnType<typeof parse>;
    try {
      p = viaTool ? parsePlain(res.content) : parse(res.content);
    } catch (e) {
      errors.push(String(e));
      break;
    }
    if (pattern && /around the match; colour codes removed/.test(res.content) && /picks up the rest of line/.test(p.footer)) {
      const ex = /(?:^|\n)(?:\[line [\d,]+, continued\] )?…?([^\n]*?)…? \[(?:near the end of )?line [\d,]+[: ][^\n]*around the match/.exec(res.content);
      const after = mem()?.partialSeen();
      const kept = seen && after && seen.line === after.line && seen.pos === after.pos;
      if (ex && after && !kept) {
        const upTo = stripAnsi(fs.readFileSync(file).subarray(0, after.pos).toString("utf8"));
        if (!upTo.endsWith(ex[1]!)) errors.push(`excerpt recorded at the wrong byte: file up to it ends ${JSON.stringify(upTo.slice(-40))}, excerpt ends ${JSON.stringify(ex[1]!.slice(-40))}`);
      }
    }
    const hh = /not shown \(offset (\d+) shows (?:them|it)\)/.exec(p.footer);
    if (hh && r.next() < 0.5 && Number(hh[1]) > PREAMBLE_LINES) headHint = Number(hh[1]);
    const bodyLen = p.body.join("\n").length;
    if (bodyLen > (viaTool ? 100_000 : maxChars)) errors.push(`over budget: ${bodyLen} > ${maxChars}: ${res.content.slice(0, 200)}`);

    if (pattern && /no match for/.test(p.footer)) {
      const middles = new Set<number>();
      const mid = /\((?:line|lines) ([\d, ]+?)(?: and maybe more)? (?:was|were) searched only/.exec(p.footer);
      if (mid) for (const x of mid[1]!.split(", ")) middles.add(Number(x.replace(/,/g, "")));
      const restSearched = seen && seen.line === off - 1 && lastShown < seen.line && /in the rest of line/.test(p.footer);
      // What a line still being written held when the wait looked at it is
      // known only if nothing was appended meanwhile.
      if (!during && restSearched && !middles.has(off - 1) && matchesFrom(file, seen.pos, pattern.re)) {
        errors.push(`until missed a match in the rest of line ${off - 1}`);
      }
      const lines = logLines(file);
      const now = fileLines();
      for (let L = off; L < (p.next ?? now.lines + 1); L++) {
        if (middles.has(L) || L > now.lines) continue;
        if (pattern.re.test(stripAnsi(lines[L - 1]!).replace(/\r$/, ""))) errors.push(`until missed line ${L}: ${JSON.stringify(lines[L - 1]!.slice(-80))}`);
      }
      const N1 = now.lines + 1;
      if (!during && now.partial && N1 >= off && N1 === p.next && !middles.has(N1) && pattern.re.test(stripAnsi(lines[N1 - 1] ?? "").replace(/\r$/, ""))) {
        errors.push(`until missed line ${N1} (still being written): ${JSON.stringify((lines[N1 - 1] ?? "").slice(-80))}`);
      }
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
    if (p.next === undefined) {
      // A plain read that reached a finished last line offers no offset, as
      // for any file: the next line to come is the one after it.
      const lastItem = p.items[p.items.length - 1];
      if (!viaTool || !lastItem) {
        errors.push(`no continuation offset: ${p.footer}`);
        break;
      }
      off = lastItem.line + 1;
      continue;
    }
    // Caught up with a file that will not grow again — and with the count:
    // after a blind wait the counted end can lag the file, the rest of the
    // last line unread (review R3), so never on such a step, and only once
    // everything on disk has been counted.
    const counted = files.get(real)?.count.size;
    if (closed && !during && counted === fs.statSync(file).size && p.items.length === 0 && p.next === off && off === fileLines().lines + 1) {
      finished = true;
      break;
    }
    off = p.next;
  }
  if (errors.length > 0) return errors.map((e) => `seed ${seed}: ${e}`);
  if (!finished) return [`seed ${seed}: did not finish in ${MAX_STEPS} steps (offset ${off}, fed ${fed}/${chunks.length})`];
  const bytes = fs.readFileSync(file);
  for (const m of bytes.toString("latin1").matchAll(ansiRegex())) {
    for (const q of recorded) {
      if (q > m.index! && q < m.index! + m[0].length) return [`seed ${seed}: recorded byte ${q} is inside the colour code ${JSON.stringify(m[0])} at ${m.index}`];
    }
  }
  const want = fs.readFileSync(file, "utf8").split("\n");
  want.pop(); // it ends with "\n"
  for (let L = PREAMBLE_LINES + 1; L <= want.length; L++) {
    const h = have[L];
    if (!h) {
      errors.push(`seed ${seed}: line ${L} never shown (${JSON.stringify(want[L - 1]!.slice(0, 60))})`);
      break;
    }
    if (h.lossy) continue;
    if (h.text !== want[L - 1]) {
      errors.push(`seed ${seed}: line ${L} rebuilt as ${JSON.stringify(h.text.slice(-60))}, file has ${JSON.stringify(want[L - 1]!.slice(-60))}`);
      break;
    }
  }
  return errors;
}

/** Budgets as in the process fuzz: `JLCODE_FILE_FUZZ_BUDGETS="120:60,400:20"`,
 *  else `JLCODE_FUZZ_BUDGETS` (see helpers/follow-fuzz.ts). */
const BUDGETS = parseBudgets(process.env.JLCODE_FILE_FUZZ_BUDGETS || process.env.JLCODE_FUZZ_BUDGETS || "120:60,400:20", 60);

describe("file follower fuzz: the offered offsets rebuild a file being appended to (X-69b)", () => {
  for (const { chars, seeds } of BUDGETS) {
    it(`${seeds} seeds at a ${chars}-char budget (byte cap ${chars * 4}): one-check reads, re-reads, bare waits, until waits`, { timeout: FUZZ_TIMEOUT_MS }, async () => {
      const failures: string[] = [];
      const stopAt = Date.now() + FUZZ_TIMEOUT_MS - 5000;
      for (let seed = 1; seed <= seeds; seed++) {
        // A run that would outlive its test stops here, rather than run on
        // into the next test (review R3).
        if (Date.now() > stopAt) {
          failures.push(`ran out of time after seed ${seed - 1} of ${seeds} (FUZZ_TIMEOUT_MS)`);
          break;
        }
        failures.push(...(await followOne(seed, chars)));
      }
      expect(failures.slice(0, 10)).toEqual([]);
    });
  }
});
