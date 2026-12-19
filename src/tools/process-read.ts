/**
 * `read_file(process: id, stream?)` — reading a command's output like a file
 * (D-104). The log is on disk (`TaskRegistry`), so `offset`/`limit` mean what
 * they mean for a file and stay stable while the process keeps writing.
 *
 * Rules that differ from an ordinary file, and why:
 *
 *   - **No `classifyFile`** (R1 G5): ANSI colour codes are not binary, and a
 *     log is ours, not a file of unknown kind.
 *   - **Streamed, never read whole** (G5): a log has no size cap (D-104), so the
 *     window is found by scanning in chunks; memory stays flat on a multi-GB log.
 *   - **Complete lines only, while running** (R2 must-fix 3, R3 nit): N counts
 *     the `\n`s written so far. A trailing partial line (a `read -p "Name: "`
 *     prompt, a progress bar) is shown only when the window reaches line N, does
 *     not count toward `limit`, and is marked as still being written. Since
 *     X-69 review R3 the continuation offset is the line *after* it, N+2, which
 *     starts with whatever finished that line after the part shown (the reply
 *     to a prompt) — see "the rest of a line shown in part" below. `offset: N+1`
 *     while running is legal and answers "no new lines yet", so a tail cursor
 *     can poll. Once the process has ended, the partial line counts as an
 *     ordinary last line, and offset N+1 answers "no new lines will come".
 *   - **The footer always states the process state** ("lines 1–200 of 1,412 so
 *     far · running"), because a log, unlike a file, is still changing.
 *
 * Waits (X-69, `waitProcess` below) build on the same rules: a wait counts
 * complete lines as new, tests the partial one against its pattern, and says in
 * its footer why it returned. A negative-offset read that jumps past lines no
 * read has shown says so (the skipped-lines note) — plain reads included.
 *
 * Waits on a file (X-69b, `file-follow.ts`) are the same wait over another
 * source: `waitOn` takes a {@link FollowSource}, and the scanning, matching,
 * windows, continuation and footers here serve both. A file's reads stop at
 * the end it has counted (`FollowLog.size`) and may start at a line it knows
 * (`near`), so a big log is neither misnumbered while it grows nor rescanned
 * from byte 0.
 */
import fs from "node:fs";
import type { RE2JS } from "re2js";
import ansiRegex from "ansi-regex";
import stripAnsi from "strip-ansi";
import type { ToolInterrupts, ToolResult } from "./types.js";
import type { LineMemory } from "./line-memory.js";
import {
  describeState,
  formatDuration,
  type ProcessLog,
  type ProcessStream,
  type TaskRegistry,
  type TaskView,
} from "./task-registry.js";

const CHUNK = 64 * 1024;

/**
 * A growing log as one check sees it (X-69): a process stream's (the
 * registry's {@link ProcessLog}), or a watched file's (X-69b). `size`, when
 * set, is how far the log has been counted: every read stops there, so the
 * lines a read finds and the count it reports never disagree while a file
 * grows between a check and the read that follows it. A process log is
 * counted as it is written, so it needs no limit.
 */
export interface FollowLog {
  file: string;
  /** Complete lines — every `\n` up to the counted end. */
  lines: number;
  /** Bytes after the last `\n`: a line still being written (or, once ended,
   *  a last line with no newline, which then counts normally). */
  partial: boolean;
  /** No more output will come. Never true for a file: a file never ends. */
  ended: boolean;
  size?: number;
}

/** Where a read of `fd` stops: its end, or the counted end when there is one. */
function endOf(fd: number, limit: number | undefined): number {
  const size = fs.fstatSync(fd).size;
  return limit === undefined ? size : Math.min(size, limit);
}

export interface ProcessReadRequest {
  id: string;
  stream: ProcessStream;
  /** 1-based; negative counts from the end (D-104). Never 0 — checked upstream. */
  offset?: number;
  limit?: number;
  /** The output char budget — `read_file`'s, shared. */
  maxChars: number;
}

/** "1,412" — the footer's number style (D-104's example). */
function n(x: number): string {
  return x.toLocaleString("en-US");
}

/** "line 5" / "lines 3–5" — never "lines 5–5" (review R4). */
function lineRange(a: number, b: number): string {
  return a === b ? `line ${n(a)}` : `lines ${n(a)}–${n(b)}`;
}

/** "1 line" / "12 lines" (review R4). */
function lineCount(k: number, word = "line"): string {
  return `${n(k)} ${word}${k === 1 ? "" : "s"}`;
}

/** The first `k` UTF-16 units of `text`, never ending on half a surrogate
 *  pair (review R5). */
function sliceChars(text: string, k: number): string {
  let t = text.slice(0, Math.max(0, k));
  const last = t.charCodeAt(t.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1);
  return t;
}

/** The part of a line beyond the head a scan keeps (review R5): its last
 *  `byteCap` bytes — starting on a character — so
 *  the newest text of an over-cap line (where a `\r` progress line puts its
 *  prompt or error) is searched too. A line over twice the cap keeps an
 *  unsearched middle; `middle` says so. */
interface LineTail {
  raw: Buffer;
  text: string;
  /** Its byte offset in the log. */
  start: number;
  middle: boolean;
}

function readLineTail(fd: number, headEnd: number, lineEnd: number, byteCap: number): LineTail | undefined {
  // The last `byteCap` bytes, overlapping the head when the line is shorter
  // than twice the cap — so a match straddling the head's end is still found.
  let start = Math.max(headEnd - byteCap, lineEnd - byteCap);
  if (start >= lineEnd) return undefined;
  const buf = Buffer.alloc(lineEnd - start);
  const got = fs.readSync(fd, buf, 0, buf.length, start);
  let raw = buf.subarray(0, got);
  // Start on a character, not inside one.
  let skip = 0;
  while (skip < 3 && skip < raw.length && (raw[skip]! & 0xc0) === 0x80) skip++;
  // Nor inside a colour code (review R6): its last bytes would show as a
  // stray `[30m` and throw the excerpt's position off. The line's own bytes
  // before the start (from `headEnd − byteCap`, where the line starts) say.
  const lo = Math.max(headEnd - byteCap, start + skip - ESC_LOOKBACK);
  if (lo < start + skip) {
    const back = Buffer.alloc(start + skip - lo);
    const had = fs.readSync(fd, back, 0, back.length, lo);
    const e = escapeAt(Buffer.concat([back.subarray(0, had), raw.subarray(skip)]), had, true);
    if (e?.end !== undefined) skip = Math.min(raw.length, e.end - had + skip);
  }
  raw = raw.subarray(skip);
  start += skip;
  return { raw, text: raw.toString("utf8"), start, middle: start > headEnd };
}

/**
 * How many bytes of `raw` it takes to show `k` characters of its
 * colour-stripped text (review R5): the stripped excerpt's end mapped back to
 * the log, by the same tokenising `strip-ansi` uses. Never more than the
 * truth — a lag repeats text, an overshoot loses it.
 */
function rawBytesForStripped(raw: Buffer, k: number, final: boolean): number {
  const text = raw.toString("utf8");
  const re = ansiRegex();
  let idx = 0; // in `text`
  let count = 0; // stripped characters passed
  for (const m of text.matchAll(re)) {
    const gap = m.index! - idx;
    if (count + gap >= k) {
      idx += k - count;
      count = k;
      break;
    }
    count += gap;
    idx = m.index! + m[0].length;
  }
  if (count < k) idx = Math.min(text.length, idx + (k - count));
  return wholePrefix(raw, idx, final).bytes;
}

function err(content: string): ToolResult {
  return { content, isError: true };
}

/** Every id this conversation can read, for the unknown-id error (D-104, G14). */
function readableList(tasks: TaskRegistry | undefined): string {
  const all = tasks?.all() ?? [];
  if (all.length === 0) return "This conversation has no processes to read.";
  const rows = all.map((v) => `  ${v.id} · ${describeState(v)} · ${v.command.slice(0, 80)}`);
  return `Readable processes in this conversation:\n${rows.join("\n")}`;
}

interface ScanResult {
  lines: string[];
  /** The bytes after the last `\n`, decoded — clipped to what is left of the
   *  budget, with a marker (an ended process's last line). */
  tail: string;
  clipped: boolean;
  /** The same bytes raw, as kept (at most the byte cap), where they start in
   *  the log, and whether there were more — so a caller showing a line still
   *  being written can record exactly how much of it was shown (review R4). */
  tailRaw: Buffer;
  tailStart: number;
  tailCut: boolean;
  /** The tail fits what is left of the budget whole. */
  tailFits: boolean;
}

/**
 * The longest prefix of `raw` that is whole UTF-8 characters and at most
 * `maxChars` characters (review R4): what a line still being written may show,
 * and how many bytes of it that is — the position a read records as seen. A
 * character split across two writes is left for the next read, not shown as
 * U+FFFD and counted as seen. `clipped`: the character budget cut it short.
 *
 * `final` (review R6): the bytes end where the line ends — its `\n` arrived,
 * or the process ended — so an incomplete sequence at the end will never be
 * finished. It is then consumed as invalid, one U+FFFD, as the decoder shows
 * it; left unconsumed, the rest of the line would stay open forever and
 * nothing after it would ever be shown.
 */
function wholePrefix(raw: Buffer, maxChars: number, final = false): { text: string; bytes: number; clipped: boolean } {
  // Walk the bytes a decoded character at a time, exactly as the WHATWG UTF-8
  // decoder (Buffer's) splits them — so an invalid sequence becomes as many
  // U+FFFD here as in the text shown (an overlong E0 80 80 is three, an F5
  // lead one per byte), and the byte count never runs past what was shown.
  let p = 0;
  let units = 0;
  let clipped = false;
  while (p < raw.length) {
    const len = utf8Step(raw, p);
    let take = len;
    let u = 1;
    if (len === 0) {
      // Valid so far, but the bytes run out.
      if (!final) break; // the rest of this character is not written yet
      take = raw.length - p;
    } else if (len === 4 && raw[p]! >= 0xf0) u = 2; // outside the BMP: a surrogate pair
    if (units + u > maxChars) {
      clipped = true;
      break;
    }
    units += u;
    p += take;
  }
  return { text: raw.subarray(0, p).toString("utf8"), bytes: p, clipped };
}

/**
 * How many bytes from `p` the WHATWG UTF-8 decoder turns into one character:
 * a valid sequence's length, or the bytes of an invalid one up to the first
 * that doesn't fit (it becomes one U+FFFD and that byte starts afresh). 0: a
 * valid start that `raw` ends before finishing. A 4 from a lead below F0
 * cannot happen, so `len === 4 && lead >= F0` means a supplementary character.
 */
function utf8Step(raw: Buffer, p: number): number {
  const b = raw[p]!;
  let need: number;
  let lo = 0x80;
  let hi = 0xbf;
  if (b < 0x80) return 1;
  if (b >= 0xc2 && b <= 0xdf) need = 1;
  else if (b >= 0xe0 && b <= 0xef) {
    need = 2;
    if (b === 0xe0) lo = 0xa0; // no overlongs
    if (b === 0xed) hi = 0x9f; // no encoded surrogates
  } else if (b >= 0xf0 && b <= 0xf4) {
    need = 3;
    if (b === 0xf0) lo = 0x90;
    if (b === 0xf4) hi = 0x8f; // nothing past U+10FFFF
  } else return 1; // 80–C1, F5–FF: never a lead
  for (let k = 1; k <= need; k++) {
    if (p + k >= raw.length) return 0;
    const c = raw[p + k]!;
    if (c < lo || c > hi) return k; // the bytes so far are one U+FFFD
    lo = 0x80;
    hi = 0xbf;
  }
  return need + 1;
}

// ---- colour codes and the positions a read records (review R6) ------------
//
// A read records how far into a line it showed. A position inside a colour
// code would make the next read start with a stray `[0m`, and an unfinished
// code at the end of a line still being written would be shown as text, and
// counted as seen, before its last bytes arrive. So a recorded position is
// moved back to the start of any code it falls inside.

/** A colour code that starts at a string's first character. */
const ANSI_AT = new RegExp(ansiRegex().source, "y");
/** What an unfinished CSI code looks like so far: ESC, `[`, parameters. */
const ANSI_OPEN = /^(?:\u001b|\u009b)[[\]()#;?0-9]*$/;
/** How far back a code that a cut falls inside may start. */
const ESC_LOOKBACK = 256;

/** The colour code byte `p` of `raw` falls strictly inside, if any: its start
 *  and, when it is finished within `raw`, its end. `final`: `raw` runs to the
 *  line's end, so a fragment there is literal text, not a code still coming. */
function escapeAt(raw: Buffer, p: number, final: boolean): { start: number; end?: number } | undefined {
  if (p <= 0 || p > raw.length) return undefined;
  const lo = Math.max(0, p - ESC_LOOKBACK);
  const back = raw.subarray(lo, p);
  // ESC, or the one-byte CSI (U+009B, encoded C2 9B).
  const esc = back.lastIndexOf(0x1b);
  const csi = back.lastIndexOf(Buffer.from([0xc2, 0x9b]));
  const at = Math.max(esc, csi);
  if (at === -1) return undefined;
  const s = lo + at;
  const text = raw.subarray(s, Math.min(raw.length, s + 4 * ESC_LOOKBACK)).toString("utf8");
  ANSI_AT.lastIndex = 0;
  const m = ANSI_AT.exec(text);
  if (m) {
    const end = s + Buffer.byteLength(m[0]);
    // A code that runs to the end of a line still being written may not be
    // finished: `\e[3` is itself a whole code to the pattern, and the `1m`
    // that makes it `\e[31m` would then show as text.
    if (!final && end === raw.length) return { start: s };
    return end > p ? { start: s, end } : undefined;
  }
  // Not a code yet: one still being written, if what follows looks like the
  // start of one and nothing else has come after it.
  return !final && ANSI_OPEN.test(raw.subarray(s).toString("utf8")) ? { start: s } : undefined;
}

/** `p`, moved back off any colour code it falls inside. */
function offEscape(raw: Buffer, p: number, final: boolean): number {
  return escapeAt(raw, p, final)?.start ?? p;
}

/** The part of `raw` that can be shown now (review R6): whole characters —
 *  an unfinished one at the end is not shown as U+FFFD — and no colour code
 *  still being written at the end. */
function settled(raw: Buffer, final: boolean): Buffer {
  const whole = wholePrefix(raw, Infinity, final).bytes;
  return raw.subarray(0, offEscape(raw, whole, final));
}

/**
 * Scan `file` and return lines `from`..`from+count-1` (1-based, complete lines
 * only — those ending in `\n`) plus, if asked, the bytes after the last `\n`.
 * Lines are decoded whole, so a multi-byte character split across chunks is
 * never mangled. Stops once `maxChars` is spent (`clipped`). A line is never
 * buffered past `maxChars * 4` bytes — enough for `maxChars` characters of any
 * width — so one endless progress-bar line can't exhaust memory either.
 */
function scan(
  file: string,
  from: number,
  count: number,
  maxChars: number,
  wantTail: boolean,
  /** May the first line be clipped to fit? Only when nothing else is in the
   *  window: a line after other text that doesn't fit waits for the next
   *  read, whole (review R5). */
  clipFirst = true,
  /** The counted end (see {@link FollowLog}). */
  limit?: number,
  /** A known line start at or before `from` (X-69b): a watched file's deep
   *  offset is not scanned from byte 0. */
  near?: Cursor,
): ScanResult {
  const lines: string[] = [];
  const byteCap = maxChars * 4;
  let chars = 0;
  let line = near && near.line <= from ? near.line : 1;
  let pending: Buffer[] = []; // the current line's bytes, kept only when they matter
  let pendingBytes = 0;
  let lineStart = near && near.line <= from ? near.pos : 0; // byte offset where the current line starts
  let cut = false; // the current line had more bytes than were kept
  const none = { tailRaw: Buffer.alloc(0), tailStart: 0, tailCut: false, tailFits: false };
  const keep = (b: Buffer): void => {
    if (b.length > byteCap - pendingBytes) cut = true;
    if (pendingBytes >= byteCap) return;
    const room = byteCap - pendingBytes;
    const part = b.length > room ? b.subarray(0, room) : b;
    pending.push(Buffer.from(part));
    pendingBytes += part.length;
  };
  const clip = (text: string): string => {
    // The marker is inside the budget (review R5), and the cut is on a code point.
    const marker = `… [line clipped at ${n(maxChars)} chars]`;
    return `${sliceChars(text, Math.max(1, maxChars - marker.length))}${marker}`;
  };
  const last = from + count - 1;
  const fd = fs.openSync(file, "r");
  try {
    const size = endOf(fd, limit);
    const buf = Buffer.alloc(CHUNK);
    let pos = lineStart;
    while (pos < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos);
      if (got <= 0) break;
      pos += got;
      const chunk = buf.subarray(0, got);
      let start = 0;
      for (let i = chunk.indexOf(0x0a); i !== -1; i = chunk.indexOf(0x0a, start)) {
        if (line >= from && line <= last) {
          keep(chunk.subarray(start, i));
          const text = Buffer.concat(pending).toString("utf8");
          if (chars + text.length + 1 > maxChars) {
            // One line longer than the whole budget still shows its head —
            // better a clipped line than an empty answer.
            if (lines.length === 0 && clipFirst) lines.push(clip(text));
            return { lines, tail: "", clipped: true, ...none };
          }
          lines.push(text);
          chars += text.length + 1;
        }
        pending = [];
        pendingBytes = 0;
        cut = false;
        line++;
        start = i + 1;
        lineStart = pos - got + i + 1;
        if (line > last && !wantTail) return { lines, tail: "", clipped: false, ...none };
      }
      if (start < got && ((line >= from && line <= last) || (wantTail && line > last))) {
        keep(chunk.subarray(start));
      }
    }
    if (!wantTail) return { lines, tail: "", clipped: false, ...none };
    const tailRaw = Buffer.concat(pending);
    let tail = tailRaw.toString("utf8");
    const room = Math.max(0, maxChars - chars);
    const tailFits = tail.length <= room && !cut;
    if (tail.length > room) {
      const marker = `… [line clipped at ${n(maxChars)} chars]`;
      tail = `${sliceChars(tail, Math.max(1, room - marker.length))}${marker}`;
    }
    return { lines, tail, clipped: false, tailRaw, tailStart: lineStart, tailCut: cut, tailFits };
  } finally {
    fs.closeSync(fd);
  }
}

// ---- the rest of a line shown in part (X-69 review R3) ---------------------
//
// A read that shows a line still being written (a prompt) leaves the agent
// having seen part of it. Whatever finishes that line — the reply — must reach
// the agent, whether it arrives before the next call or during it. So the
// registry remembers how far into the line the agent saw, and offset `L + 1`
// means "line L+1 onward, plus the unseen rest of line L": one continuation
// offset, never a choice between re-reading the prompt and skipping the reply.

/** The rest of line `line` after the part a read already showed. */
interface Rest {
  line: number;
  /** The bytes after what was shown, up to the line's end (or the log's end
   *  while it is still being written) — at most `byteCap` of them. */
  text: string;
  cut: boolean;
  /** Its `\n` has arrived — or the process ended, which ends it too. */
  complete: boolean;
  /** Where line `line + 1` starts, once that `\n` has arrived. */
  nextPos?: number;
  /** The byte offset just past `text`. */
  endPos: number;
  /** Where the rest starts (the old "seen up to"), and its bytes as kept —
   *  so a window records exactly what it showed of them (review R4). */
  start: number;
  raw: Buffer;
  /** An over-cap rest's newest bytes (review R5). */
  tail?: LineTail;
}

function readRest(file: string, pos: number, line: number, ended: boolean, byteCap: number, limit?: number): Rest {
  const fd = fs.openSync(file, "r");
  try {
    const size = endOf(fd, limit);
    const buf = Buffer.alloc(CHUNK);
    const kept: Buffer[] = [];
    let keptBytes = 0;
    let cut = false;
    let p = pos;
    while (p < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - p), p);
      if (got <= 0) break;
      const chunk = buf.subarray(0, got);
      const nl = chunk.indexOf(0x0a);
      const part = nl === -1 ? chunk : chunk.subarray(0, nl);
      const room = byteCap - keptBytes;
      if (part.length > room) cut = true;
      if (room > 0) {
        const k = part.subarray(0, Math.min(room, part.length));
        kept.push(Buffer.from(k));
        keptBytes += k.length;
      }
      if (nl !== -1) {
        const raw = Buffer.concat(kept);
        const tail = cut ? readLineTail(fd, pos + byteCap, p + nl, byteCap) : undefined;
        return {
          line,
          text: raw.toString("utf8"),
          cut,
          complete: true,
          nextPos: p + nl + 1,
          endPos: p + nl,
          start: pos,
          raw,
          ...(tail ? { tail } : {}),
        };
      }
      p += got;
    }
    const raw = Buffer.concat(kept);
    const tail = cut ? readLineTail(fd, pos + byteCap, size, byteCap) : undefined;
    return { line, text: raw.toString("utf8"), cut, complete: ended, endPos: size, start: pos, raw, ...(tail ? { tail } : {}) };
  } finally {
    fs.closeSync(fd);
  }
}

/** The line a read showed only in part — the anchor of offset `line + 1`'s
 *  continuation — or undefined. */
function seenPartly(mem: LineMemory): { line: number; pos: number } | undefined {
  const seen = mem.partialSeen();
  return seen && mem.lastShown() < seen.line ? seen : undefined;
}

/** What offset `from` carries before line `from`: the unseen rest of line
 *  `from − 1`, when a read showed that line only in part. */
function restBefore(mem: LineMemory, log: FollowLog, from: number, byteCap: number): Rest | undefined {
  const seen = seenPartly(mem);
  if (!seen || seen.line !== from - 1) return undefined;
  return readRest(log.file, seen.pos, from - 1, log.ended, byteCap, log.size);
}

/** The rest of a line as a window shows it: labelled, so it is never read as
 *  a line of its own. */
function restLine(line: number, text: string): string {
  return `[line ${n(line)}, continued] ${text}`;
}

/** How a footer says the continuation offset carries a line's rest. */
const PICKS_UP = "it picks up";

/** What one read shows (plain reads and waits for new output alike). */
interface Win {
  body: string[];
  /** The range, in pieces: "the rest of line 3", "lines 4–9 of 9 so far", … */
  parts: string[];
  /** The furthest line shown whole (0: none). */
  lastComplete: number;
  /** Complete lines shown from `from` on. */
  linesShown: number;
  restShown: boolean;
  /** A line still being written that was shown, and the byte offset shown up to. */
  partial?: number;
  partialPos?: number;
  /** The partial line was shown from its first byte: what it showed replaces
   *  whatever an excerpt recorded further in (review R6). */
  partialFromStart?: boolean;
}

/**
 * The window from `from`: the unseen rest of line `from − 1` first (if any),
 * then complete lines within `limit` and `maxChars`, then — when it reaches
 * the end while running — the line still being written.
 */
function windowOf(
  log: FollowLog,
  from: number,
  limit: number | undefined,
  maxChars: number,
  rest?: Rest,
  near?: Cursor,
  /** The line still being written counts toward `limit`, as a plain file
   *  read counts it (X-69b review R2). */
  partialInLimit = false,
): Win {
  const running = !log.ended;
  const N = log.lines;
  const total = running ? N : N + (log.partial ? 1 : 0);
  const soFar = running ? " so far" : "";
  const win: Win = { body: [], parts: [], lastComplete: 0, linesShown: 0, restShown: false };
  let budget = maxChars;
  /** Show at most `room` chars of `raw`; with a clip marker (counted in the
   *  room, review R5) when the budget or the byte cap cuts it short. */
  const fit = (raw: Buffer, room: number, cut: boolean, line: number, final: boolean): { text: string; bytes: number; clipped: boolean } => {
    const w = wholePrefix(raw, Math.max(0, room), final);
    if (!w.clipped && !cut) return w;
    const marker = `… [line ${n(line)} clipped here; the rest follows at offset ${line + 1}]`;
    // Alone in the window, at least one character goes out, or a budget
    // smaller than the marker would never move forward. Two UTF-16 units, so
    // that one character is a whole one even outside the BMP (review R7).
    const alone = win.body.length === 0;
    let bytes = wholePrefix(raw, Math.max(alone ? 2 : 0, room - marker.length)).bytes;
    // Never cut inside a colour code (review R6) — unless the code is all
    // there is room for, which then goes out whole, a few chars over.
    const e = escapeAt(raw, bytes, false);
    if (e) bytes = e.start === 0 && alone && e.end !== undefined ? e.end : e.start;
    return { text: bytes > 0 ? raw.subarray(0, bytes).toString("utf8") + marker : "", bytes, clipped: true };
  };
  let restOpen = false; // the rest was not shown to its end: nothing may follow it
  if (rest && rest.raw.length > 0) {
    const label = restLine(rest.line, "");
    // Only what is shown counts as seen (review R4): a rest clipped by the
    // budget or the byte cap — or ending inside a character or a colour code
    // still being written — is shown up to there, and carries on at the same
    // offset, like an unfinished line. A finished one shows its last bytes
    // even when they are not valid UTF-8 (R6), or it would never close.
    const final = rest.complete && !rest.cut;
    const w = fit(settled(rest.raw, final), budget - label.length, rest.cut, rest.line, final);
    if (w.bytes > 0) {
      const shown = restLine(rest.line, w.text);
      win.body.push(shown);
      budget -= shown.length + 1;
      win.restShown = true;
    }
    if (rest.complete && !w.clipped && w.bytes === rest.raw.length) {
      if (w.bytes > 0) win.parts.push(`the rest of line ${n(rest.line)}`);
      win.lastComplete = rest.line;
    } else {
      restOpen = true;
      if (w.bytes > 0) {
        win.parts.push(`the rest of line ${n(rest.line)} (${w.clipped ? "in part" : "still being written"})`);
        win.partial = rest.line;
        win.partialPos = rest.start + w.bytes;
      }
    }
  } else if (rest && rest.complete) {
    // The line's `\n` came right after the part shown: say so (review R5).
    win.parts.push(`line ${n(rest.line)} ended`);
    win.lastComplete = rest.line;
    win.restShown = true;
  }
  // Nothing comes after a line that is still being written, or not yet
  // shown to its end.
  if ((rest && !rest.complete) || restOpen || budget <= 0) return win;
  const count = limit === undefined ? Math.max(0, total - from + 1) : Math.min(limit, Math.max(0, total - from + 1));
  // The window ends at line N — or, when the partial line takes a place in
  // `limit`, only when the limit has room for it.
  const reaches = partialInLimit && limit !== undefined ? from + limit - 1 > N : from + count - 1 >= total;
  // The bytes after the last `\n` are line N+1: wanted when the window reaches
  // it — marked while running, an ordinary last line once ended.
  const wantTail = log.partial && reaches && from <= N + 1;
  const alone = win.body.length === 0;
  const r = scan(log.file, from, Math.max(0, Math.min(count, N - from + 1)), budget, wantTail, alone, log.size, near);
  // An ended process's last line is a whole line: shown whole, or — when
  // other lines are already in the window — left for the next read.
  const endTail = !running && wantTail && !r.clipped && (r.tailFits || (alone && r.lines.length === 0)) ? [r.tail] : [];
  const shown = r.lines.length + endTail.length;
  if (shown > 0) {
    win.body.push(...r.lines, ...endTail);
    win.parts.push(`${lineRange(from, from + shown - 1)} of ${n(total)}${soFar}`);
    win.lastComplete = from + shown - 1;
    win.linesShown = shown;
  }
  if (running && wantTail && !r.clipped) {
    // Recorded as seen up to exactly what is shown (review R4): a tail clipped
    // by what is left of the budget or by the byte cap is shown up to there,
    // and its rest comes with offset N+2.
    const room = budget - r.lines.reduce((c, l) => c + l.length + 1, 0);
    const w = fit(settled(r.tailRaw, false), room, r.tailCut, N + 1, false);
    if (w.bytes > 0) {
      win.body.push(w.text);
      win.parts.push(`line ${n(N + 1)} (still being written${w.clipped ? "; shown in part" : ""})`);
      win.partial = N + 1;
      win.partialPos = r.tailStart + w.bytes;
      win.partialFromStart = true;
    }
  }
  return win;
}

/** Where to continue after `win`: past a line shown in part, the line after
 *  it (which picks up its rest); else after the last line shown. */
function nextOf(win: Win, from: number): number {
  if (win.partial !== undefined) return win.partial + 1;
  return win.linesShown > 0 ? from + win.linesShown : from;
}

/** " — continue with offset 7 (it picks up the rest of line 6)" / "".
 *  `picksUp`: who picks it up — on a file, only a wait does (X-69b). */
function moreOf(win: Win, next: number, running: boolean, total: number, picksUp = PICKS_UP): string {
  if (win.partial !== undefined) return ` — continue with offset ${next} (${picksUp} the rest of line ${n(win.partial)})`;
  return running || next <= total ? ` — continue with offset ${next}` : "";
}

/** Remember what `win` showed: whole lines, and how far into a partial one. */
function recordWin(mem: LineMemory, win: Win): void {
  if (win.lastComplete > 0) mem.noteShown(win.lastComplete);
  if (win.partial !== undefined && win.partialPos !== undefined) {
    mem.notePartialSeen(win.partial, win.partialPos, win.partialFromStart === true);
  }
}

/** `read_file(process:)`. */
export function readProcess(tasks: TaskRegistry | undefined, req: ProcessReadRequest): ToolResult {
  const view: TaskView | undefined = tasks?.get(req.id);
  if (!tasks || !view) {
    // An id from before a restart lands here too (G14): the new registry is
    // empty, so it reads as unknown; its files stay readable by path until swept.
    return err(`No process "${req.id}" in this conversation. ${readableList(tasks)}`);
  }
  const log = tasks.log(req.id, req.stream);
  if (!log) {
    return err(`Process ${req.id} has no output to read: ${describeState(view)}.`);
  }
  const state = describeState(log.view);
  const running = !log.ended;
  // While running, N is complete lines; once ended, a last unterminated line
  // counts like any other (R2 must-fix 3).
  const total = running ? log.lines : log.lines + (log.partial ? 1 : 0);
  const soFar = running ? " so far" : "";
  const label = req.stream === "combined" ? `process ${req.id}` : `process ${req.id} (${req.stream})`;

  let from = req.offset ?? 1;
  if (from < 0) from = Math.max(1, total + from + 1); // past the start clamps to line 1
  const partialLine = running && log.partial;

  try {
    const mem = tasks.memory(req.id, req.stream)!;
    const rest = restBefore(mem, log, from, req.maxChars * 4);
    // Only a negative offset can jump past unread lines (X-69); a positive one
    // names its line, so whatever it skips was skipped on purpose.
    const skipped =
      req.offset !== undefined && req.offset < 0 ? skippedNote(mem, from, rest !== undefined) : "";
    if (total === 0 && !partialLine) {
      return { content: running ? `[no output yet · running]` : `[no output · ${state}]` };
    }
    // The furthest start is the next line to come — and, past a line still
    // being written that a read showed in part, the line after it, which
    // carries its rest (X-69 review R3). Once ended, the line after the last
    // is legal too: an offset a footer offered is never an error.
    const furthest = total + 1 + (rest && !rest.complete ? 1 : 0);
    if (from > furthest) {
      return err(
        `offset ${req.offset} is past the end of ${label} (${lineCount(total, running ? "complete line" : "line")}${soFar} · ${state})`,
      );
    }
    const win = windowOf(log, from, req.limit, req.maxChars, rest);
    let footer: string;
    if (win.parts.length === 0) {
      if (!running) {
        footer = `[process has ended (${state}); no new lines will come · ${lineCount(total)} in all]`;
      } else if (rest && !rest.complete) {
        footer = `[no new output yet; line ${n(rest.line)} is still being written · running — poll again with offset ${from}]`;
      } else {
        footer = `[no new lines yet · ${lineCount(total)} so far · running — poll again with offset ${from}]`;
      }
      return { content: skipped + footer };
    }
    const next = nextOf(win, from);
    if (win.linesShown === 0 && !win.restShown && win.partial !== undefined) {
      footer =
        `[no new complete lines yet; line ${n(win.partial)} (above) is still being written · running — ` +
        `continue with offset ${next} (it picks up the rest of line ${n(win.partial)})]`;
    } else {
      footer = `[${win.parts.join(", then ")} · ${state}${moreOf(win, next, running, total)}]`;
    }
    recordWin(mem, win);
    const body = win.body.join("\n");
    return { content: skipped + (body === "" ? footer : `${body}\n${footer}`) };
  } catch (e) {
    return err(`read failed: ${(e as Error).message}`);
  }
}

/**
 * A plain read (no `wait`/`until`/`iuntil`) with `offset` or `limit` of a file
 * this conversation has waited on (X-69b review R1/R2). It reads like any
 * plain file read — "[lines 3-9 of 12 — continue with offset 10]", the last
 * line counted even with no newline yet — with what the wait rules add so an
 * offset a wait offered keeps its meaning: the unseen rest of a line shown in
 * part leads, marked "[line K, continued]"; the offer after a line still being
 * written says it picks up that line's rest; a negative offset that jumps past
 * unread lines says so. What it shows is remembered as a wait's window is.
 */
export function readFollowedPlain(
  log: FollowLog,
  mem: LineMemory,
  near: (line: number) => Cursor | undefined,
  req: { offset?: number; limit?: number; maxChars: number },
  label: string,
): ToolResult {
  const N = log.lines;
  // A plain read counts the last line whether or not its newline has come.
  const T = N + (log.partial ? 1 : 0);
  let from = req.offset ?? 1;
  if (from < 0) from = Math.max(1, T + from + 1);
  const rest = restBefore(mem, log, from, req.maxChars * 4);
  const skipped = req.offset !== undefined && req.offset < 0 ? skippedNote(mem, from, rest !== undefined) : "";
  if (T === 0) return { content: `[${label} is empty — 0 lines]` };
  // The line after the last is an offset a wait offers: "nothing yet", not
  // an error — the plain refusal is for an offset further on. Past a line
  // shown in part, its rest comes first (below).
  if (from === T + 1 && !rest) return { content: `${skipped}[nothing after line ${T} yet — continue with offset ${from}]` };
  if (from > T + 1) return err(`offset ${req.offset} is past the end of ${label} (${T} lines)`);
  const win = windowOf(log, from, req.limit, req.maxChars, rest, near(from), true);
  const body = [...win.body];
  // A rest that is empty — the newline came right after the part shown —
  // still leads, so the line's end is never left unsaid.
  if (rest && rest.complete && rest.raw.length === 0 && win.restShown) body.unshift(restLine(rest.line, ""));
  if (body.length === 0) {
    const L = rest?.line ?? from;
    return {
      content: `${skipped}[nothing new on line ${L} since your last read — continue with offset ${from}${rest ? ` (${PICKS_UP} the rest of line ${L})` : ""}]`,
    };
  }
  const A = win.restShown ? from - 1 : from;
  const B = win.partial ?? win.lastComplete;
  const more =
    win.partial !== undefined
      ? ` — continue with offset ${win.partial + 1} (${PICKS_UP} the rest of line ${win.partial})`
      : B < T
        ? ` — continue with offset ${B + 1}`
        : "";
  recordWin(mem, win);
  return { content: `${skipped}${body.join("\n")}\n[lines ${A}-${B} of ${T}${more}]` };
}

/**
 * "[lines a–b since your last read were not shown]" (X-69): a negative-offset
 * read whose window starts past the furthest line any read of this stream has
 * shown. Empty when nothing was skipped, or nothing was ever read. A line seen
 * in part whose rest this read carries counts as seen. The footer's offset
 * stays the cursor; this only says when a tail read jumped over output.
 */
function skippedNote(mem: LineMemory, from: number, carriesRest: boolean): string {
  const seen = Math.max(mem.lastShown(), carriesRest ? from - 1 : 0);
  if (seen === 0 || from <= seen + 1) return "";
  const range = lineRange(seen + 1, from - 1);
  return `[${range} since your last read ${from - 1 === seen + 1 ? "was" : "were"} not shown]\n`;
}

// ---------------------------------------------------------------------------
// Waits (X-69): `read_file(process:, wait?, until?, iuntil?)`.
//
// A wait watches the log through the registry's output hook rather than polling
// it, and remembers the byte position of the next untested line, so each piece
// of output is read once however long the log grows. Everything it arms — the
// output and end listeners, the deadline, the settle timers, the Stop and
// message listeners, the notice hold — is undone in one place when it ends.
// ---------------------------------------------------------------------------

/** One `until`/`iuntil`, already validated (non-empty, compiles, doesn't
 *  match every line, no newline) by the tool. An RE2 pattern (re2js): linear
 *  time, so testing it can never stall the server. */
export interface WaitPattern {
  param: "until" | "iuntil";
  source: string;
  re: RE2JS;
}

/** The text a pattern is tested against (X-69 *Matching*): colour codes
 *  removed, and a CRLF line's `\r`, so `ready$` matches `ready\r\n`. What is
 *  shown is never changed. */
function matchable(text: string): string {
  // Most lines have no colour code: skip the strip's regex pass over them (R6).
  const plain = text.includes("\u001b") || text.includes("\u009b") ? stripAnsi(text) : text;
  return plain.replace(/\r$/, "");
}

/**
 * The matching line as the window shows it: whole when it fits `budget`;
 * otherwise the stretch around the match, colour codes removed (positions are
 * found in the stripped text), marked as clipped — never a head that cuts the
 * match off. For an excerpt, also where the shown stretch starts and ends (in
 * characters of the colour-stripped text); `follow` adds where the rest of a
 * line still being written will come.
 */
function fitMatchAt(
  text: string,
  p: WaitPattern,
  line: number,
  budget: number,
  cut: boolean,
  follow = "",
  /** `text` is the newest bytes of an over-cap line, not its head (R5). */
  nearEnd = false,
): { text: string; start?: number; end?: number } {
  if (!nearEnd && text.length <= budget) return { text };
  const plain = matchable(text);
  const m = p.re.matcher(plain);
  const at = m.find() ? m.start() : 0;
  // A line cut at the scan's byte cap is longer than what was decoded.
  const of = cut ? "at least " : "";
  const full = (a: number, b: number): string =>
    nearEnd
      ? ` [near the end of line ${n(line)}: characters ${n(a)}–${n(b)} of its last ${n(plain.length)}, around the match; colour codes removed${follow}]`
      : ` [line ${n(line)} clipped to characters ${n(a)}–${n(b)} of ${of}${n(plain.length)}, around the match; colour codes removed${follow}]`;
  // A small budget takes the short marker (review R6), so the excerpt keeps
  // room for the match and the whole stays within the budget; the footer
  // still says where to continue and what was left out.
  const short = (): string => ` [${nearEnd ? "near the end of " : ""}line ${n(line)}: around the match; colour codes removed]`;
  // Room for the marker at its longest, and the two ellipses.
  const roomFull = budget - full(plain.length, plain.length).length - 2;
  const marker = roomFull >= 40 ? full : short;
  const width = Math.max(1, budget - marker(plain.length, plain.length).length - 2);
  // Decided on the stripped length (review R5).
  const start = Math.max(0, Math.min(at - Math.floor(width / 4), plain.length - width));
  const end = Math.min(plain.length, start + width);
  const head = start > 0 || nearEnd ? "…" : "";
  return { text: `${head}${sliceChars(plain.slice(start), end - start)}${end < plain.length ? "…" : ""}${marker(start + 1, end)}`, start, end };
}

export interface ProcessWaitRequest extends ProcessReadRequest {
  /** Milliseconds, or no deadline. 0 is one check. */
  waitMs: number | "forever";
  /** Empty: wait for new lines. Either one matching ends the wait. */
  patterns: WaitPattern[];
  /** See {@link WaitRequest.onWatch}. */
  onWatch?: () => void;
}

/** A wait's terms, whatever it waits on (X-69). */
export interface WaitRequest {
  /** 1-based; negative counts from the end, settled once when the wait begins. */
  offset?: number;
  limit?: number;
  maxChars: number;
  /** Milliseconds, or no deadline. 0 is one check. */
  waitMs: number | "forever";
  /** The wait as asked for, when `waitMs` is what is left of it (X-69b: a
   *  file that appeared partway through) — the timeout footer names this. */
  askedMs?: number;
  /** Empty: wait for new lines. Either one matching ends the wait. */
  patterns: WaitPattern[];
  /** "logs/app.log appeared after 12s" (X-69b): said in the footer. */
  appeared?: string;
  /** Called once, when the wait starts watching — after the checks that can
   *  answer at once (X-69c: the pane's status line starts here). */
  onWatch?: () => void;
}

/** Why a file stopped being the one the wait began on (X-69b). */
export type GoneWhy = "replaced" | "deleted";

/** What a source reports while a wait watches it (X-69, X-69b). */
export interface SourceEvents {
  /** New bytes are in `log()`. */
  output(): void;
  /** No more output will come (a process). */
  ended(): void;
  /** The file was truncated, replaced or deleted: its lines are not the ones
   *  the wait was counting. The source has already reset its memory. */
  gone(why: GoneWhy): void;
  /** The wait cannot go on (a file that turned out to be binary): this result. */
  refuse(result: ToolResult): void;
}

/**
 * A growing log a wait can follow (X-69): a process stream, or a file
 * (X-69b). The scanning, matching, windows, continuation and footers are the
 * same for both; what differs — how a change is noticed, what ends it, the
 * state word in the footer — lives here.
 */
export interface FollowSource {
  /** "process p3", "process p3 (stderr)", "logs/app.log" — in footers. */
  label: string;
  /** The log as it stands now. */
  log(): FollowLog | undefined;
  /** The footer's state word ("running", "exited 1"); none for a file. */
  state(log: FollowLog): string | undefined;
  /** What reads have shown of it (the skipped-lines note, the rest of a line
   *  shown in part). */
  memory: LineMemory;
  /** A known line start at or before `line`, so a read need not begin at
   *  byte 0 — or undefined. */
  near(line: number): Cursor | undefined;
  /** The error when `log()` has nothing. */
  missing(): ToolResult;
  /** "it picks up" — see {@link moreOf}. */
  picksUp: string;
  /** Start listening; returns the undo. */
  watch(on: SourceEvents): () => void;
  /** A read that failed mid-wait, as the agent should hear it. */
  failure(e: unknown): ToolResult;
  /** One last look before a wait times out (X-69b review R3): a polled
   *  source brings `log()` up to date, without `output()`, so output that
   *  came after its last check is counted. A process is always up to date. */
  lastLook?(): Promise<void>;
}

/** A footer's " · running" — or nothing, for a source with no state word. */
function dot(state: string | undefined): string {
  return state ? ` · ${state}` : "";
}

/** The burst settle (X-69 *Bursts*): after the first new line, return once
 *  output pauses for `settleMs`, or `settleCapMs` after that first line for a
 *  stream that never pauses. Injectable so tests don't wait on real seconds. */
export interface WaitTiming {
  settleMs: number;
  settleCapMs: number;
  /** How often a watched file is checked for change (X-69b); default
   *  `FILE_POLL_MS` (file-follow.ts). A process needs none: the registry
   *  calls out. */
  pollMs?: number;
}
export const WAIT_TIMING: WaitTiming = { settleMs: 300, settleCapMs: 2000 };

/** setTimeout's ceiling: a longer delay fires at once (Node clamps it to 1 ms),
 *  so a long wait re-arms in steps of this. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Where the next untested line starts: byte `pos` is the start of line `line`. */
export interface Cursor {
  pos: number;
  line: number;
}

/** Bytes a walk reads between turns of the event loop (review R6): decoding
 *  and testing run near 20 ms a MB, so a search from line 1 of a big log
 *  would otherwise hold the server — Stop, the UI, other conversations — for
 *  seconds, and a wait could not be cut short. */
export const YIELD_BYTES = 1024 * 1024;
export const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r));

/**
 * Walk the complete lines of `file` from `cur` to its current end. Lines from
 * `from` on are decoded (the first `byteCap` bytes of each — enough for any
 * window, and the bound that keeps an endless progress-bar line from eating
 * memory) and passed to `each` with the byte where each starts; returning
 * true stops the walk after that line. `cur` is moved past each line as it is
 * walked — so it is right even while the walk is paused — and ends at the
 * first line not walked: the bytes after the last `\n` are never consumed, so
 * a partial line is tested again as it grows. Every few MB the walk lets the
 * event loop run, and gives up (returning false) once `alive()` says the wait
 * is over.
 */
async function walk(
  file: string,
  cur: Cursor,
  from: number,
  byteCap: number,
  each: (line: number, text: string, cut: boolean, tail: LineTail | undefined, start: number) => boolean,
  alive: () => boolean = () => true,
  limit?: number,
): Promise<boolean> {
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let cut = false; // this line had more than `byteCap` bytes
  const keep = (b: Buffer): void => {
    if (b.length > byteCap - pendingBytes) cut = true;
    if (pendingBytes >= byteCap) return;
    const part = b.length > byteCap - pendingBytes ? b.subarray(0, byteCap - pendingBytes) : b;
    pending.push(Buffer.from(part));
    pendingBytes += part.length;
  };
  const fd = fs.openSync(file, "r");
  try {
    const size = endOf(fd, limit);
    const buf = Buffer.alloc(CHUNK);
    let pos = cur.pos;
    let unyielded = 0;
    while (pos < size) {
      const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos);
      if (got <= 0) break;
      const chunk = buf.subarray(0, got);
      let start = 0;
      for (let i = chunk.indexOf(0x0a); i !== -1; i = chunk.indexOf(0x0a, start)) {
        const end = pos + i + 1;
        const line = cur.line;
        const lineStart = cur.pos;
        let stop = false;
        if (line >= from) {
          keep(chunk.subarray(start, i));
          const text = Buffer.concat(pending).toString("utf8");
          // An over-cap line: its newest bytes too (review R5).
          const tail = cut ? readLineTail(fd, lineStart + byteCap, pos + i, byteCap) : undefined;
          stop = each(line, text, cut, tail, lineStart);
        }
        cur.pos = end;
        cur.line = line + 1;
        if (stop) return true;
        pending = [];
        pendingBytes = 0;
        cut = false;
        start = i + 1;
      }
      if (cur.line >= from && start < got) keep(chunk.subarray(start));
      pos += got;
      unyielded += got;
      if (unyielded >= YIELD_BYTES) {
        unyielded = 0;
        await yieldNow();
        // The line in hand is dropped and walked again from its start.
        if (!alive()) return false;
      }
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

/** The bytes from `pos` to the end of `file` — the line still being written —
 *  at most `byteCap` of them; `cut` when there were more. */
function readTailCut(file: string, pos: number, byteCap: number, limit?: number): { text: string; cut: boolean; raw: Buffer; tail?: LineTail } {
  const fd = fs.openSync(file, "r");
  try {
    const size = endOf(fd, limit);
    const len = Math.max(0, Math.min(size - pos, byteCap));
    if (len === 0) return { text: "", cut: false, raw: Buffer.alloc(0) };
    const buf = Buffer.alloc(len);
    const got = fs.readSync(fd, buf, 0, len, pos);
    const raw = buf.subarray(0, got);
    const cut = size - pos > byteCap;
    const tail = cut ? readLineTail(fd, pos + byteCap, size, byteCap) : undefined;
    return { text: raw.toString("utf8"), cut, raw, ...(tail ? { tail } : {}) };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Lines `a`..`b` (complete), keeping the **last** whole ones that fit `budget`
 * chars: the lines before a match, whose head is dropped over budget (X-69).
 * `near`: a line start the search already knows (review R6), so the walk need
 * not begin at byte 0 of a log that may be gigabytes.
 */
async function tailWindow(file: string, a: number, b: number, budget: number, byteCap: number, near?: Cursor, limit?: number): Promise<string[]> {
  const kept: string[] = [];
  let chars = 0;
  if (b < a || budget <= 0) return kept;
  await walk(
    file,
    near && near.line <= a ? { ...near } : { pos: 0, line: 1 },
    a,
    byteCap,
    (line, text) => {
      kept.push(text);
      chars += text.length + 1;
      while (kept.length > 0 && chars > budget) chars -= kept.shift()!.length + 1;
      return line >= b;
    },
    undefined,
    limit,
  );
  return kept;
}

/** A pattern as the footer names it: `/ready/ (until)`, `/ready/i (iuntil)`. */
function showPattern(p: WaitPattern): string {
  return `/${p.source}/${p.param === "iuntil" ? "i" : ""} (${p.param})`;
}

/** A wait's length the way it was asked for: "0.5s", "60s", "2m 00s". */
export function showWait(ms: number): string {
  return ms < 60_000 ? `${Number((ms / 1000).toFixed(3))}s` : formatDuration(ms);
}

/** Why a wait returned (X-69's table). */
type WaitEnd =
  /** `text`: the matching line as read (capped at the scan's byte cap);
   *  `rest`: the match is in the unseen rest of line `line` (review R3). */
  | {
      kind: "match";
      line: number;
      partial: boolean;
      rest: boolean;
      pattern: WaitPattern;
      text: string;
      cut: boolean;
      /** For a match in a line still being written or in a carried rest: its
       *  bytes and where they start, so only what is shown is recorded (R4). */
      raw?: Buffer;
      start?: number;
      /** Found in the line's newest bytes, past the head a scan keeps (R5). */
      nearEnd?: boolean;
    }
  | { kind: "new" }
  | { kind: "ended" }
  | { kind: "timeout" }
  | { kind: "inbound"; from: string }
  | { kind: "stop" }
  /** A watched file changed under the wait (X-69b). */
  | { kind: "gone"; why: GoneWhy }
  | { kind: "refused"; result: ToolResult };

/**
 * `read_file(process:, wait | until | iuntil)` (X-69). Resolves when the wait
 * ends, for whichever reason comes first, with the window and a footer that
 * says why and where to continue. See DECISIONS "X-69 — waiting on output".
 */
export function waitProcess(
  tasks: TaskRegistry | undefined,
  req: ProcessWaitRequest,
  interrupts?: ToolInterrupts,
  timing: WaitTiming = WAIT_TIMING,
): Promise<ToolResult> {
  const view = tasks?.get(req.id);
  if (!tasks || !view) return Promise.resolve(err(`No process "${req.id}" in this conversation. ${readableList(tasks)}`));
  if (!tasks.log(req.id, req.stream)) return Promise.resolve(err(`Process ${req.id} has no output to read: ${describeState(view)}.`));
  const reg = tasks;
  const id = req.id;
  const source: FollowSource = {
    label: req.stream === "combined" ? `process ${id}` : `process ${id} (${req.stream})`,
    log: () => reg.log(id, req.stream),
    state: (log) => describeState((log as ProcessLog).view),
    memory: reg.memory(id, req.stream)!,
    near: () => undefined,
    missing: () => err(`Process ${id} has no output to read: ${describeState(reg.get(id) ?? view)}.`),
    picksUp: PICKS_UP,
    watch: (on) => {
      // This wait reports the process's end itself; its notice would repeat it.
      const undo = [
        reg.holdNotice(id),
        reg.onOutput(id, on.output),
        reg.onEvent((e) => {
          if (e.type === "task-end" && e.task.id === id) on.ended();
        }),
      ];
      return () => {
        for (const u of undo) {
          try {
            u();
          } catch {
            /* best effort: a failed unsubscribe must not cost the result */
          }
        }
      };
    },
    /** A read that failed still says how the process stands: if it ended
     *  while held, the Session dropped its notice, and this is the only word
     *  of the end the agent gets (review R1). */
    failure: (e) => {
      const v = reg.get(id);
      const ended = v && v.status !== "running" ? `process ${id} ended (${describeState(v)}) while waiting, but ` : "";
      return err(`${ended}read failed: ${(e as Error).message}`);
    },
  };
  return waitOn(source, req, interrupts, timing);
}

/**
 * A wait on any {@link FollowSource} (X-69): a process's output, or a file
 * being appended to (X-69b). Resolves when the wait ends, for whichever reason
 * comes first, with the window and a footer that says why and where to
 * continue.
 */
export function waitOn(
  src: FollowSource,
  req: WaitRequest,
  interrupts?: ToolInterrupts,
  timing: WaitTiming = WAIT_TIMING,
): Promise<ToolResult> {
  const log0 = src.log();
  if (!log0) return Promise.resolve(src.missing());
  const mem = src.memory;
  const label = src.label;
  const searching = req.patterns.length > 0;
  const total0 = log0.ended ? log0.lines + (log0.partial ? 1 : 0) : log0.lines;
  const byteCap = req.maxChars * 4;
  const seen0 = seenPartly(mem);

  // Where "new" starts (X-69 *Where "new" starts*), settled once, here: a
  // negative offset does not move as output grows. A bare wait starts after
  // the end as it stood — after what the agent has seen of a line still being
  // written, if a read showed part of it (review R3).
  const defaultStart = req.offset === undefined && !searching;
  let from: number;
  if (req.offset === undefined) {
    from = searching ? 1 : !log0.ended && log0.partial && seen0?.line === log0.lines + 1 ? log0.lines + 2 : total0 + 1;
  } else if (req.offset < 0) from = Math.max(1, total0 + req.offset + 1);
  else from = req.offset;
  let rest = restBefore(mem, log0, from, byteCap);
  const restFrom = rest ? seen0!.pos : 0;
  // The furthest a wait may start: the next line to come — past a line still
  // being written only when a read showed part of it (its rest comes first).
  const furthest = total0 + 1 + (rest && !rest.complete ? 1 : 0);
  if (from > furthest) {
    return Promise.resolve(
      err(
        `offset ${req.offset} is past the end of ${label} (${lineCount(total0, log0.ended ? "line" : "complete line")}` +
          `${log0.ended ? "" : " so far"}${dot(src.state(log0))}) — a wait starts at an existing line or ` +
          `the next one to come (offset ${furthest}); waiting for a line beyond that is not supported`,
      ),
    );
  }
  const skipped = req.offset !== undefined && req.offset < 0 ? skippedNote(mem, from, rest !== undefined) : "";

  return new Promise<ToolResult>((resolve) => {
    let done = false;
    const undo: (() => void)[] = [];
    // Pattern state: the next complete line to test — unknown until the rest
    // of line `from − 1`, if carried, has finished — and the lines searched
    // only in their first `byteCap` bytes (review R2: say so, never claim a
    // clean miss over text that was never looked at).
    let cur: Cursor | undefined = rest ? undefined : (src.near(from) ?? { pos: 0, line: 1 });
    let restTested = false;
    // Where some recent tested lines start (every 64th), so the window before
    // a match is read from near it rather than from byte 0 (review R6). Only
    // the last `maxChars + 1` lines can matter: each line in a window costs a
    // char at least.
    let starts: Cursor[] = [];
    // A search runs one at a time: output or the end arriving while one is
    // paused (a big log) asks for another pass once it is done.
    let busy = false;
    let again = false;
    let endSeen = false;
    // The time is up, and a last search pass decides between a match and
    // "timed out" (a polled source, X-69b review R3).
    let deadlinePassed = false;
    // A match a pass has found: it is the answer even if Stop or a message
    // lands before that pass hands it over, or the footer would claim a clean
    // miss over the very line that matched.
    let found: WaitEnd | undefined;
    const cutLines: number[] = [];
    let partialCut: number | undefined;
    // Settle state (no pattern).
    let settling = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let cap: ReturnType<typeof setTimeout> | undefined;

    /** Let go of everything armed — the notice hold included, so a process
     *  ending after this point is announced as usual. Synchronous. */
    const release = (): boolean => {
      if (done) return false;
      done = true;
      for (const u of undo.splice(0)) {
        try {
          u();
        } catch {
          /* best effort: a failed unsubscribe must not cost the result */
        }
      }
      for (const t of [quiet, deadline, cap]) if (t) clearTimeout(t);
      return true;
    };
    const failure = (e: unknown): ToolResult => src.failure(e);
    const finish = (end0: WaitEnd): void => {
      // A file that changed under the wait wins even over a match: the line
      // matched may no longer be there, and its numbering has restarted.
      const end = end0.kind === "gone" || end0.kind === "refused" ? end0 : (found ?? end0);
      if (!release()) return;
      render(end).then(resolve, (e: unknown) => resolve(failure(e)));
    };
    const fail = (e: unknown): void => {
      if (release()) resolve(failure(e));
    };

    /** Re-read the carried rest while its line is unfinished; once it is,
     *  the lines after it can be walked. */
    const refreshRest = (log: FollowLog): void => {
      if (!rest || (rest.complete && cur)) return;
      if (!rest.complete) rest = readRest(log.file, restFrom, from - 1, log.ended, byteCap, log.size);
      if (rest.complete && rest.nextPos !== undefined) cur = { pos: rest.nextPos, line: from };
    };

    /** Test lines as far as the log has got; the end it found, if any. Gives
     *  up early, finding nothing, once the wait has ended another way. */
    const search = async (): Promise<WaitEnd | undefined> => {
      const log = src.log();
      if (!log) return undefined;
      let hit: WaitEnd | undefined;
      const test = (
        line: number,
        text: string,
        partial: boolean,
        cut: boolean,
        isRest = false,
        raw?: Buffer,
        start?: number,
        nearEnd = false,
      ): boolean => {
        const plain = matchable(text);
        for (const p of req.patterns) {
          if (p.re.test(plain)) {
            hit = {
              kind: "match",
              line,
              partial,
              rest: isRest,
              pattern: p,
              text,
              cut,
              ...(raw ? { raw, start: start! } : {}),
              ...(nearEnd ? { nearEnd: true } : {}),
            };
            found = hit;
            return true;
          }
        }
        return false;
      };
      /** Test bytes of a line that a match result may show in part: only
       *  what can be shown now (`settled`, review R6) — so a match shown and
       *  recorded never ends in half a character or half a colour code. */
      const testRaw = (line: number, raw: Buffer, final: boolean, partial: boolean, cut: boolean, isRest: boolean, start: number, nearEnd = false): boolean => {
        const ok = settled(raw, final);
        return ok.length > 0 && test(line, ok.toString("utf8"), partial, cut, isRest, ok, start, nearEnd);
      };
      if (rest && !restTested) {
        refreshRest(log);
        // Only the unseen part is tested, so a prompt already shown can never
        // match again; re-tested as it grows, once more when it finishes.
        if (testRaw(rest.line, rest.raw, rest.complete && !rest.cut, !rest.complete, rest.cut, true, rest.start)) return hit;
        const rt = rest.tail;
        if (rt && testRaw(rest.line, rt.raw, rest.complete, !rest.complete, rest.cut, true, rt.start, true)) return hit;
        // A middle never searched: the miss says so.
        if (rt?.middle && !cutLines.includes(rest.line) && cutLines.length < 4) cutLines.push(rest.line);
        if (!rest.complete) return undefined; // nothing after an unfinished line
        restTested = true;
      }
      if (!cur) return undefined; // the process ended on the carried line
      if (cur.line <= log.lines) {
        const keep = Math.ceil((req.maxChars + 1) / 64) + 2;
        await walk(
          log.file,
          cur,
          from,
          byteCap,
          (line, text, cut, tail, start) => {
            if (line % 64 === 0 || starts.length === 0) {
              starts.push({ pos: start, line });
              if (starts.length > 2 * keep) starts = starts.slice(-keep);
            }
            if (test(line, text, false, cut)) return true;
            if (tail && test(line, tail.text, false, cut, false, undefined, undefined, true)) return true;
            if (tail?.middle && !cutLines.includes(line) && cutLines.length < 4) cutLines.push(line);
            return false;
          },
          () => !done && !interrupts?.stop.aborted,
          log.size,
        );
        if (done || interrupts?.stop.aborted) return undefined;
      }
      if (hit) return hit;
      // The bytes after the last `\n`: a prompt waiting for input, while
      // running; once ended, simply the last line. `log` may be stale after a
      // paused walk: read the counts again.
      const now = src.log() ?? log;
      if (now.partial && cur.line === now.lines + 1 && cur.line >= from) {
        const t = readTailCut(now.file, cur.pos, byteCap, now.size);
        partialCut = t.tail?.middle ? cur.line : undefined;
        if (!testRaw(cur.line, t.raw, now.ended && !t.cut, !now.ended, t.cut, false, cur.pos) && t.tail) {
          testRaw(cur.line, t.tail.raw, now.ended, !now.ended, t.cut, false, t.tail.start, true);
        }
      }
      return hit;
    };

    /** Search, one pass at a time; finish on a match — or, with none, on the
     *  process's end if that came. `first`: the checks after the first pass. */
    const pump = (first?: () => void): void => {
      if (done) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      void (async () => {
        try {
          do {
            again = false;
            const hit = await search();
            if (done) return;
            if (hit) return finish(hit);
          } while (again);
          if (endSeen) return finish({ kind: "ended" });
          if (deadlinePassed) return finish({ kind: "timeout" });
          first?.();
        } catch (e) {
          fail(e);
        } finally {
          busy = false;
        }
      })();
    };

    /** Has new output appeared (no pattern)? The carried rest growing counts:
     *  it is the reply the agent has not seen. */
    const hasNew = (): boolean => {
      const log = src.log();
      if (!log) return false;
      refreshRest(log);
      if (rest && settled(rest.raw, rest.complete && !rest.cut).length > 0) return true;
      if (rest && !rest.complete) return false;
      return (log.ended ? log.lines + (log.partial ? 1 : 0) : log.lines) >= from;
    };

    const render = async (end: WaitEnd): Promise<ToolResult> => {
      // A file that changed under the wait: nothing of it is shown (X-69b).
      if (end.kind === "gone") return { content: skipped + `[${cause(end, undefined, false)}]` };
      if (end.kind === "refused") return end.result;
      const log = src.log();
      if (!log) return src.missing();
      // The carried rest as it stands now.
      if (rest && !rest.complete) rest = readRest(log.file, restFrom, from - 1, log.ended, byteCap, log.size);
      const out = searching ? await renderSearch(end, log) : renderNew(end, log);
      return { ...out, content: skipped + out.content };
    };

    /** "process ended (exited 1)" / "timed out after 60s" / … — the cause. */
    const cause = (end: WaitEnd, state: string | undefined, endedAtStart: boolean): string => {
      // A file that appeared partway through says when (X-69b).
      const appeared = req.appeared ? `; ${req.appeared}` : "";
      switch (end.kind) {
        case "ended":
          return endedAtStart ? `process has ended (${state})` : `process ended (${state}) while waiting`;
        case "timeout": {
          const asked = req.askedMs ?? req.waitMs;
          return (asked === 0 ? "checked once" : `timed out after ${showWait(asked === "forever" ? 0 : asked)}`) + appeared;
        }
        case "inbound":
          return `interrupted: a message arrived from ${end.from}${appeared}`;
        case "stop":
          return `stopped: Stop was pressed while waiting${appeared}`;
        case "new":
          return `new output${appeared}`;
        case "match":
          return (
            (end.rest
              ? `matched ${showPattern(end.pattern)} in the rest of line ${n(end.line)}`
              : `matched ${showPattern(end.pattern)} at line ${n(end.line)}${end.partial ? " (still being written)" : ""}`) + appeared
          );
        case "gone":
          return end.why === "deleted"
            ? `${label} was deleted (or moved away) while waiting`
            : `${label} was truncated or replaced — line numbers restarted; continue with offset 1`;
        case "refused":
          return end.result.content;
      }
    };

    const renderSearch = async (end: WaitEnd, log: FollowLog): Promise<ToolResult> => {
      const state = src.state(log);
      const running = !log.ended;
      const total = running ? log.lines : log.lines + (log.partial ? 1 : 0);
      const soFar = running ? " so far" : "";
      if (end.kind === "match") {
        const L = end.line;
        const follow = `; the rest follows at offset ${L + 1}`;
        // The budget for the matching line; a carried rest's label counts too.
        const room = req.maxChars - (end.rest ? restLine(L, "").length : 0);
        // A match in a line still being written, or in a carried rest, records
        // how far into the line it was shown — exactly what was shown, never
        // more (review R4): a clipped one carries on at offset L+1.
        let shownMatch: string;
        let seenPos: number | undefined;
        let shownInPart = false;
        // Shown from the line's first byte: what it shows is all the agent has
        // seen of it, whatever an earlier excerpt recorded (review R6).
        let fromStart = false;
        // An excerpt that leaves out the line's head (R6): where it starts.
        let headLeft: { start: number; nearEnd: boolean } | undefined;
        // `end.raw` holds only what can be shown (`settled`); it reaches the
        // line's end when the line is finished and was not cut at the cap.
        const final = !end.partial && !end.cut;
        if (end.raw && end.start !== undefined && end.nearEnd) {
          // Found in the newest bytes of an over-cap line: an excerpt of
          // those, recorded to the true byte where it ends (review R5).
          const probe = fitMatchAt(end.text, end.pattern, L, room, false, "", true);
          const left = end.partial || (probe.end ?? 0) < matchable(end.text).length;
          const f = left ? fitMatchAt(end.text, end.pattern, L, room, false, follow, true) : probe;
          shownMatch = f.text;
          seenPos = end.start + rawBytesForStripped(end.raw, f.end ?? 0, !end.partial);
          shownInPart = left;
          headLeft = { start: f.start ?? 0, nearEnd: true };
        } else if (end.raw && end.start !== undefined) {
          const whole = wholePrefix(end.raw, room, final);
          if (!whole.clipped && !end.cut) {
            shownMatch = whole.text;
            seenPos = end.start + whole.bytes;
            fromStart = !end.rest;
          } else if (!whole.clipped) {
            const marker = `… [line ${n(L)} clipped here${follow}]`;
            const w = wholePrefix(end.raw, Math.max(0, room - marker.length));
            // Never cut inside a colour code (R6).
            const bytes = offEscape(end.raw, w.bytes, false);
            shownMatch = `${end.raw.subarray(0, bytes).toString("utf8")}${marker}`;
            seenPos = end.start + bytes;
            shownInPart = true;
            fromStart = !end.rest;
          } else {
            // Is anything left after the excerpt? Only then does the line stay
            // open; an excerpt reaching a finished line's end closes it.
            const probe = fitMatchAt(end.text, end.pattern, L, room, end.cut);
            const left = end.cut || end.partial || (probe.end ?? 0) < matchable(end.text).length;
            const f = left ? fitMatchAt(end.text, end.pattern, L, room, end.cut, follow) : probe;
            shownMatch = f.text;
            // The excerpt ends at a character of the stripped text: mapped
            // back through the colour codes to its byte in the log (R5).
            seenPos = end.start + rawBytesForStripped(end.raw, f.end ?? 0, final);
            shownInPart = left;
            fromStart = !end.rest && f.start === 0;
            if (f.start !== undefined) headLeft = { start: f.start, nearEnd: false };
          }
        } else {
          const f = fitMatchAt(end.text, end.pattern, L, room, end.cut, "", end.nearEnd === true);
          shownMatch = f.text;
          if (f.start !== undefined) headLeft = { start: f.start, nearEnd: end.nearEnd === true };
        }
        // What an excerpt left out before it is named, with the offset that
        // shows it (R6) — as the lines a window drops are: an excerpt never
        // passes for the whole line, and its continuation never hides a gap.
        const of = end.rest ? `the rest of line ${n(L)}` : `line ${n(L)}`;
        const headNote = !headLeft
          ? ""
          : headLeft.nearEnd
            ? ` · ${of} before the excerpt not shown (offset ${L} shows it)`
            : headLeft.start > 0
              ? ` · characters 1–${n(headLeft.start)} of ${of} not shown (offset ${L} shows them)`
              : "";
        // Still open for the agent: being written, or shown only in part.
        const open = end.partial || shownInPart;
        const openNote = end.partial ? (shownInPart ? "still being written; shown in part" : "still being written") : "in part";
        const moreOpen = ` — continue with offset ${L + 1} (${src.picksUp} the rest of line ${n(L)})`;
        if (end.rest) {
          // The match is in what finished (or is finishing) the line the agent
          // saw part of: show just that rest.
          const range = `the rest of line ${n(L)}${open ? ` (${openNote})` : ""}`;
          const more = open ? moreOpen : running || L < total ? ` — continue with offset ${L + 1}` : "";
          if (open && seenPos !== undefined) mem.notePartialSeen(L, seenPos);
          else mem.noteShown(L);
          return { content: `${restLine(L, shownMatch)}\n[${range}${dot(state)} · ${cause(end, state, false)}${headNote}${more}]` };
        }
        // `limit` is "this many lines ending at the match", never reaching back
        // before the start point; without it the window runs from the start
        // point, its head dropped over budget — the match line always stays.
        const start = req.limit !== undefined ? Math.max(from, L - req.limit + 1) : from;
        const budget = req.maxChars - shownMatch.length - 1;
        // Lines before L − budget can't fit (each costs a char at least):
        // walk from the nearest known line start to them, not from byte 0.
        const a = Math.max(start, L - 1 - Math.max(0, budget) + 1);
        let near: Cursor | undefined;
        for (let i = starts.length - 1; i >= 0; i--) {
          if (starts[i]!.line <= a) {
            near = starts[i];
            break;
          }
        }
        // Or a line start the source knows (a watched file's), if nearer.
        const known = src.near(a);
        if (known && (!near || known.line > near.line)) near = known;
        const before = await tailWindow(log.file, a, L - 1, budget, byteCap, near, log.size);
        const first = L - before.length;
        // The carried rest of line `from − 1` leads, when nothing between it
        // and the match was dropped and it fits whole.
        const restText = rest && rest.raw.length > 0 ? restLine(rest.line, rest.text) : undefined;
        const used = before.reduce((c, l) => c + l.length + 1, 0);
        const showRest =
          restText !== undefined && !rest!.cut && start === from && first === start && restText.length + 1 <= budget - used;
        const body = [...(showRest ? [restText!] : []), ...before, shownMatch].join("\n");
        const parts: string[] = [];
        // A carried line whose newline came right after the part shown says
        // so, as a bare wait's window does (review R3).
        const restEnded = rest !== undefined && rest.complete && rest.raw.length === 0;
        if (showRest) parts.push(`the rest of line ${n(from - 1)}`);
        else if (restEnded && start === from && first === start) parts.push(`line ${n(from - 1)} ended`);
        const lastWhole = open ? L - 1 : L;
        if (lastWhole >= first) parts.push(`${lineRange(first, lastWhole)} of ${n(total)}${soFar}`);
        if (open) parts.push(`line ${n(L)} (${openNote})`);
        const notShown = [
          ...(restText !== undefined && !showRest ? [`the rest of line ${n(from - 1)}`] : []),
          ...(first > start ? [lineRange(start, first - 1)] : []),
        ];
        const dropped = notShown.length > 0 ? ` · ${notShown.join(" and ")} not shown` : "";
        const more = open ? moreOpen : running || L < total ? ` — continue with offset ${L + 1}` : "";
        // Only what was shown is remembered (review R3/R4).
        if (lastWhole >= first) mem.noteShown(lastWhole);
        else if (showRest) mem.noteShown(from - 1);
        if (open && seenPos !== undefined) mem.notePartialSeen(L, seenPos, fromStart);
        return { content: `${body}\n[${parts.join(", then ")}${dot(state)} · ${cause(end, state, false)}${dropped}${headNote}${more}]` };
      }
      // No match: the footer alone — never the log it searched (X-69).
      const next = cur ? Math.max(cur.line, from) : from;
      const searched = cur ? Math.min(cur.line - 1 + (log.ended && log.partial && cur.line === log.lines + 1 ? 1 : 0), total) : from - 1;
      const what = req.patterns.map(showPattern).join(" or ");
      const yet = running ? " yet" : "";
      const restPart = rest && rest.raw.length > 0 ? `the rest of line ${n(from - 1)}` : "";
      // The carried line ended with nothing after the part shown (review R3).
      const endedNote = rest && rest.complete && rest.raw.length === 0 ? `; line ${n(from - 1)} ended` : "";
      const linesPart = searched >= from ? lineRange(from, searched) : "";
      const scope =
        restPart || linesPart
          ? `no match for ${what} in ${[restPart, linesPart].filter((x) => x).join(" and ")}`
          : from === 1
            ? `no match for ${what} — no lines${yet}`
            : `no match for ${what} — no lines after line ${n(from - 1)}${yet}`;
      const cuts = [...new Set([...cutLines, ...(partialCut !== undefined && partialCut >= from ? [partialCut] : [])])];
      const capNote =
        cuts.length === 0
          ? ""
          : cuts.length === 1
            ? ` (line ${n(cuts[0]!)} was searched only in its first and last ${n(byteCap)} bytes)`
            : ` (lines ${cuts.map(n).join(", ")}${cutLines.length >= 4 ? " and maybe more" : ""} were searched only in their first and last ${n(byteCap)} bytes)`;
      const endedAtStart = end.kind === "ended" && log0.ended;
      const head = cause(end, state, endedAtStart);
      if (!running) {
        // The state is in the cause when that is the end; else say it.
        const tailState = end.kind === "ended" ? "" : dot(state);
        return { content: `[${head} — ${scope}${capNote}${endedNote}${tailState}]` };
      }
      return { content: `[${head} — ${scope}${capNote}${endedNote} · ${lineCount(total)}${soFar}${dot(state)} — continue with offset ${next}]` };
    };

    const renderNew = (end: WaitEnd, log: FollowLog): ToolResult => {
      const state = src.state(log);
      const running = !log.ended;
      const total = running ? log.lines : log.lines + (log.partial ? 1 : 0);
      const endedAtStart = log0.ended;
      const head = end.kind === "ended" && endedAtStart ? `process has ended (${state}); no new lines will come` : cause(end, state, false);
      const began = !defaultStart || req.appeared
        ? ""
        : rest
          ? ` — waited for output after the part of line ${n(from - 1)} already shown`
          : ` — waited for lines after ${n(from - 1)}, the end when the wait began`;
      const win = windowOf(log, from, req.limit, req.maxChars, rest, src.near(from));
      const next = nextOf(win, from);
      recordWin(mem, win);
      const body = win.body.join("\n");
      if (win.restShown || win.linesShown > 0) {
        const what = end.kind === "ended" ? head : `${head}${began}`;
        const footer = `[${win.parts.join(", then ")}${dot(state)} · ${what}${moreOf(win, next, running, total, src.picksUp)}]`;
        return { content: body === "" ? footer : `${body}\n${footer}` };
      }
      // Nothing new. A line being written is shown, as a plain read shows it:
      // it may be the prompt the agent is waiting on.
      const after =
        from === 1
          ? "no lines yet"
          : rest
            ? `no new output after the part of line ${n(from - 1)} already shown`
            : `no new lines after line ${n(from - 1)}`;
      const where = defaultStart && from > 1 && !rest && !req.appeared ? `${after} (the end when the wait began)` : after;
      let footer: string;
      if (!running) {
        footer =
          end.kind === "ended" && endedAtStart
            ? `[${head} · ${lineCount(total)} in all]`
            : `[${head} — ${where}]`;
      } else {
        const partialNote = win.partial !== undefined ? `; line ${n(win.partial)} (above) is still being written` : "";
        footer = `[${head} — ${where}${partialNote}${dot(state)}${moreOf(win, next, true, total, src.picksUp)}]`;
      }
      return { content: body === "" ? footer : `${body}\n${footer}` };
    };

    // ---- the checks, then the watch ---------------------------------------

    /** The checks that need no search; true when one ended the wait. */
    const quick = (): boolean => {
      // An ended process returns at once: nothing new can come (X-69).
      if (log0.ended) finish({ kind: "ended" });
      // Lines already past the start point are new output; no settle.
      else if (!searching && hasNew()) finish({ kind: "new" });
      else if (req.waitMs === 0) finish({ kind: "timeout" });
      else if (interrupts?.stop.aborted) finish({ kind: "stop" });
      else {
        const waiting = interrupts?.inboundWaiting();
        if (waiting !== undefined) finish({ kind: "inbound", from: waiting });
      }
      return done;
    };

    const settle = (): void => {
      // A burst (X-69 *Bursts*): return once output pauses, or at the cap.
      if (!settling) {
        settling = true;
        cap = setTimeout(() => finish({ kind: "new" }), timing.settleCapMs);
      }
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(() => finish({ kind: "new" }), timing.settleMs);
    };
    /** The deadline: a polled source looks once more first, so output that
     *  arrived since its last check is not reported as "no new lines". */
    const timeUp = (): void => {
      if (!src.lastLook) return finish({ kind: "timeout" });
      src.lastLook().then(
        () => {
          if (done) return;
          if (!searching) return finish(hasNew() ? { kind: "new" } : { kind: "timeout" });
          deadlinePassed = true;
          pump();
        },
        (e: unknown) => fail(e),
      );
    };
    const watch = (): void => {
      // The wait is really waiting now (X-69c): the pane may say so. A
      // listener that throws must not cost the wait.
      try {
        req.onWatch?.();
      } catch {
        /* the status line is a courtesy */
      }
      undo.push(
        src.watch({
          output: () => {
            if (done) return;
            try {
              if (searching) pump();
              else if (hasNew()) settle();
            } catch (e) {
              fail(e);
            }
          },
          ended: () => {
            if (done) return;
            // The last unterminated line counts now: it may be the match.
            if (!searching) return finish({ kind: "ended" });
            endSeen = true;
            pump();
          },
          gone: (why) => finish({ kind: "gone", why }),
          refuse: (result) => finish({ kind: "refused", result }),
        }),
      );
      if (interrupts) {
        const onStop = (): void => finish({ kind: "stop" });
        interrupts.stop.addEventListener("abort", onStop, { once: true });
        undo.push(() => interrupts.stop.removeEventListener("abort", onStop));
        undo.push(interrupts.onInbound((sender) => finish({ kind: "inbound", from: sender })));
      }
      if (req.waitMs !== "forever" && req.waitMs > 0) {
        // Re-armed in steps: setTimeout fires at once past ~24.8 days.
        let left = req.waitMs;
        const arm = (): void => {
          const step = Math.min(left, MAX_TIMER_MS);
          left -= step;
          deadline = setTimeout(() => (left > 0 ? arm() : timeUp()), step);
        };
        arm();
      }
    };

    if (!searching) {
      try {
        if (quick()) return;
      } catch (e) {
        return fail(e);
      }
      watch();
      return;
    }
    // A search over a big log pauses to let the event loop run (review R6), so
    // everything is armed before the first pass: Stop, a message, the deadline
    // or the process's end can cut it short, and output arriving meanwhile is
    // searched next. A match found by the first pass still wins over the rest.
    endSeen = log0.ended;
    watch();
    pump(() => {
      try {
        quick();
      } catch (e) {
        fail(e);
      }
    });
  });
}
