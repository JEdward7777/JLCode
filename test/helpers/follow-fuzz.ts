/**
 * The seeded follower fuzz's shared parts (X-69a review R5; X-69b): the
 * generator of awkward output — split characters, colour codes, `\r`, prompts,
 * over-cap lines, invalid UTF-8 — and the parser that turns one read's result
 * back into the lines it showed. Used by the process follower
 * (`process-follow-fuzz-x69a.test.ts`) and the file follower
 * (`file-follow-fuzz-x69b.test.ts`), so both are held to the same alphabet and
 * the same reading of a footer.
 *
 * Environment: `JLCODE_FUZZ_BUDGETS="120:150,400:50"` sets the process fuzz's
 * budgets (chars:seeds; a bare `120` takes `JLCODE_FUZZ_SEEDS`, default 150);
 * `JLCODE_FILE_FUZZ_BUDGETS` sets the file fuzz's, which falls back to
 * `JLCODE_FUZZ_BUDGETS` when unset or empty (an empty value is unset in
 * both). No budget below {@link MIN_FUZZ_BUDGET}.
 * Each budget is one test with {@link FUZZ_TIMEOUT_MS}; a run that reaches it
 * stops between seeds and fails, saying how far it got.
 */
import fs from "node:fs";
import { RE2JS } from "re2js";
import stripAnsi from "strip-ansi";

/** A small LCG: the same seed, the same run. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 1) / 0x7fffffff;
  };
  return { next, int: (k: number) => Math.floor(next() * k), pick: <T>(a: T[]): T => a[Math.floor(next() * a.length)]! };
}

export const ATOMS: (string | Buffer)[] = [
  "a", "bc", "é", "█", "😀", "\x1b[1m", "\x1b[0m", "\x1b[31m", "\r", " ", "xyz", "ok", "\r\n", "Password: ", "[y/N] ", "Error: disk full",
  // Invalid UTF-8 (review R6): a Latin-1 byte and a character cut after two
  // of its three bytes, each right before a newline; an overlong, an encoded
  // surrogate, and a byte that is never a lead — several U+FFFD each.
  Buffer.from([0xe9, 0x0a]), Buffer.from([0xe2, 0x96, 0x0a]), Buffer.from([0xe0, 0x80, 0x80]), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from([0xf5, 0x41]),
];
export const PATTERNS = ["Password: $", "y/N", "ok", "é", "😀", "xyz$", "Error", "disk full", "^a", "Proceed\\?"];

/** The output, as chunks split at arbitrary bytes (characters split too). */
export function generate(r: ReturnType<typeof rng>, byteCap: number): Buffer[] {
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
export interface Have {
  text: string;
  done: boolean;
  /** Shown only as an excerpt or clipped whole: not compared. */
  lossy?: boolean;
}

/** Turn one result into what it showed, line by line; throws on anything unparseable. */
export function parse(content: string): { items: { kind: "line" | "partial" | "rest" | "ended"; line: number; text: string; partial?: boolean; lossy?: boolean }[]; next?: number; footer: string; notShown: number[]; body: string[] } {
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
export function matchesFrom(file: string, pos: number, re: RE2JS): boolean {
  const buf = fs.readFileSync(file);
  const nl = buf.indexOf(0x0a, pos);
  const text = buf.subarray(pos, nl === -1 ? buf.length : nl).toString("utf8");
  return re.test(stripAnsi(text).replace(/\r$/, ""));
}

/** The log's lines as the decoder shows them (U+FFFD for invalid bytes). */
export function logLines(file: string): string[] {
  return fs.readFileSync(file, "utf8").split("\n");
}


/** One shown line, its clip marker taken off: a line clipped at a budget
 *  shows its head and carries on at the next offset; an excerpt around a
 *  match, or a line clipped whole, is lossy (marked and skipped, not compared). */
export function unmark(t: string): { text: string; lossy: boolean } {
  if (/around the match; colour codes removed/.test(t) || /\[line clipped at [\d,]+ chars\]$/.test(t)) return { text: t, lossy: true };
  const c = /^([\s\S]*)… \[line [\d,]+ clipped here; the rest follows at offset \d+\]$/.exec(t);
  return { text: c ? c[1]! : t, lossy: false };
}

/**
 * A plain read of a followed file (X-69b review R2), in plain read's words:
 * "[lines A-B of T — continue with offset X (it picks up the rest of line B)]",
 * the first body line maybe "[line A, continued] …"; or "[nothing new on line
 * L since your last read — …]" / "[nothing after line T yet — …]". Same shape
 * as `parse`.
 */
export function parsePlain(content: string): ReturnType<typeof parse> {
  let lines = content.split("\n");
  if (lines[0]?.startsWith("[line") && lines[0].includes("since your last read")) lines = lines.slice(1);
  const footer = lines[lines.length - 1]!;
  const body = lines.slice(0, -1);
  const nothing = /^\[nothing (?:new on line \d+ since your last read|after line \d+ yet) — continue with offset (\d+)/.exec(footer);
  if (nothing) return { items: [], next: Number(nothing[1]), footer, notShown: [], body };
  const m = /^\[lines (\d+)-(\d+) of (\d+)(?: — continue with offset (\d+)(?: \(it picks up the rest of line (\d+)\))?)?\]$/.exec(footer);
  if (!m) throw new Error(`no plain footer: ${content}`);
  const A = Number(m[1]);
  const B = Number(m[2]);
  const open = m[5] !== undefined ? Number(m[5]) : undefined;
  const items: ReturnType<typeof parse>["items"] = [];
  let bi = 0;
  let L = A;
  const pre = `[line ${A}, continued] `;
  if (body[0]?.startsWith(pre)) {
    const u = unmark(body[0].slice(pre.length));
    items.push({ kind: "rest", line: A, text: u.text, partial: open === A, lossy: u.lossy });
    bi = 1;
    L = A + 1;
  }
  for (; L <= B; L++) {
    const t = body[bi++];
    if (t === undefined) throw new Error(`body/footer mismatch: ${content}`);
    const u = unmark(t);
    items.push({ kind: open === L ? "partial" : "line", line: L, text: u.text, lossy: u.lossy });
  }
  if (bi !== body.length) throw new Error(`body/footer mismatch ${bi} vs ${body.length}: ${content}`);
  return { items, ...(m[4] !== undefined ? { next: Number(m[4]) } : {}), footer, notShown: [], body };
}

/**
 * The smallest char budget the fuzzers run at. Below it a window cannot stay
 * within its budget, by design: a line that does not fit still shows at least
 * one character followed by its clip marker ("… [line 12,345 clipped here;
 * the rest follows at offset 12346]", near 60 chars) or an excerpt's marker,
 * so a read never fails to move forward — and the over-budget check would
 * flag that overrun (X-69b review R2). The tool's own budget is 100,000.
 */
export const MIN_FUZZ_BUDGET = 100;

/** `"120:150,400:50"` → budgets with seed counts (a bare `120` takes
 *  `defaultSeeds`); a budget below {@link MIN_FUZZ_BUDGET} is refused. */
export function parseBudgets(spec: string, defaultSeeds: number): { chars: number; seeds: number }[] {
  return spec.split(",").map((b) => {
    const [chars, seeds] = b.split(":");
    const c = Number(chars);
    if (!Number.isFinite(c) || c < MIN_FUZZ_BUDGET) {
      throw new Error(`fuzz budget ${chars} is below the minimum of ${MIN_FUZZ_BUDGET} chars (see MIN_FUZZ_BUDGET in test/helpers/follow-fuzz.ts)`);
    }
    return { chars: c, seeds: Number(seeds ?? defaultSeeds) };
  });
}

/** One fuzz budget's time limit. Big budgets or seed counts that need more
 *  stop between seeds and fail saying how far they got, rather than run on
 *  past their test into the next. */
export const FUZZ_TIMEOUT_MS = 180_000;
