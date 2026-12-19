/**
 * `read_file(path:, wait | until | iuntil)` — waiting on a file (X-69b).
 *
 * A wait on a file is a wait on a process's output (`process-read.ts`,
 * `waitOn`) with a different {@link FollowSource}: the scanning, matching,
 * windows, the continuation rule and the footers are shared, not copied. What
 * is particular to a file lives here, one rule per way a file differs from a
 * process log (DECISIONS "X-69 — waiting on output", *Files*):
 *
 *   - **It can be rewritten, not just appended to.** The count of its lines is
 *     kept with the file's identity (device + inode), the size counted and a
 *     fingerprint of the last few KB before that end. A shrink, another inode
 *     (rotation by rename) or a changed fingerprint (a rewrite) ends a wait
 *     with "truncated or replaced — line numbers restarted", and the memory is
 *     dropped. Deletion ends it with "was deleted". A rewrite that leaves the
 *     fingerprinted bytes identical is not detected: the accepted limit.
 *   - **It never ends.** No "ended" cause: a wait ends on a match, new lines, a
 *     message, Stop, or the file changing under it.
 *   - **A writer can be mid-line.** Wait mode counts complete lines only, as for
 *     a process (the partial line is "still being written"). Reads without
 *     `wait`/`until`/`iuntil` are unchanged (D-107c) — except that once a
 *     file has been waited on, a read of it with `offset` or `limit` keeps
 *     the wait rules in plain read's words (`FileFollowMemory.readFollowed`,
 *     reviews R1/R2), so an offset a wait offered keeps its meaning however
 *     the next read is made. An unwindowed read stays verbatim (it shows
 *     everything). The native tools that write, edit or delete a file forget
 *     it first: the agent's own edit is not a rotation.
 *   - **It may not exist yet.** With a wait, the call waits for it to appear,
 *     re-running the fence through the same resolve when it does — a symlink
 *     made later must not lead outside the workspace.
 *
 * **How a change is noticed: a stat poll** ({@link FILE_POLL_MS}). `fs.watch`
 * is uneven across platforms (no events over network mounts, rename semantics
 * that differ, inotify limits), and a watcher library built on it — chokidar —
 * would still poll for the cases that matter here; one `stat` a tenth of a
 * second per active wait is cheap and behaves the same everywhere.
 *
 * **Where the memory lives: {@link FileFollowMemory}, one per conversation**,
 * on `ToolContext.files` beside the process registry — not on the registry,
 * which is about processes and whose life is a process's. Keyed by the file's
 * real path, created only when a file is first waited on or searched (an
 * ordinary source file read and edited must never grow a skipped-lines note),
 * and dropped when the file is truncated, replaced or deleted.
 */
import fs from "node:fs";
import { classifySample, humanBytes, SAMPLE_BYTES, withoutCutChar } from "./media.js";
import { LineMemory } from "./line-memory.js";
import {
  WAIT_TIMING,
  YIELD_BYTES,
  readFollowedPlain,
  showWait,
  waitOn,
  yieldNow,
  type Cursor,
  type FollowLog,
  type FollowSource,
  type SourceEvents,
  type WaitRequest,
  type WaitTiming,
} from "./process-read.js";
import { formatDuration } from "./task-registry.js";
import { realTarget, type Resolved } from "./sandbox.js";
import type { ToolInterrupts, ToolResult } from "./types.js";

/** A watched file's stat poll. One `stat` a tenth of a second is nothing,
 *  and a model call takes seconds: lower would buy no one anything. */
export const FILE_POLL_MS = 100;
const CHUNK = 64 * 1024;
/** The fingerprint: this many bytes before the counted end. */
const FP_BYTES = 4096;
/** A known line start is kept about this often, so a read at a deep offset
 *  of a big log starts near it rather than at byte 0. */
const CHECKPOINT_BYTES = 1024 * 1024;

function err(content: string): ToolResult {
  return { content, isError: true };
}

/**
 * How far a file has been counted, and what it was when counted: the lines of
 * a multi-GB log are counted once, and each check reads only what is new.
 */
interface LineCount {
  dev: number;
  ino: number;
  mtimeMs: number;
  /** Bytes counted. */
  size: number;
  /** `\n`s in them. */
  lines: number;
  /** Where line `lines + 1` starts: the byte after the last `\n`. */
  lastNl: number;
  /** Known line starts, ascending, about every {@link CHECKPOINT_BYTES}. */
  checkpoints: Cursor[];
  /** The bytes just before `size` (at most {@link FP_BYTES}). */
  fp: Buffer;
}

interface FileEntry {
  memory: LineMemory;
  count: LineCount;
}

/** The waited-on files of one conversation (X-69b): see the module comment. */
export class FileFollowMemory {
  private readonly files = new Map<string, FileEntry>();

  get(real: string): FileEntry | undefined {
    return this.files.get(real);
  }

  set(real: string, entry: FileEntry): void {
    this.files.set(real, entry);
  }

  /** Forget a file: its line numbers restarted, or it is gone. */
  drop(real: string): void {
    this.files.delete(real);
  }

  /** The entry for the file at `abs`, if this conversation follows it. */
  private lookup(abs: string): FileEntry | undefined {
    if (this.files.size === 0) return undefined;
    try {
      return this.files.get(fs.realpathSync(abs));
    } catch {
      return undefined;
    }
  }

  /**
   * Forget the file at `abs` (X-69b review R2): a native tool is about to
   * write, edit or delete it. An edit writes a new file and renames it into
   * place — a new inode — so the agent's own edit would otherwise read, on
   * the next call, as the file being replaced under it. Call before the
   * change, while the path still resolves to the file.
   */
  forget(abs: string): void {
    if (this.files.size === 0) return;
    const key = realTarget(abs);
    if (key !== undefined) this.files.delete(key);
    try {
      this.files.delete(fs.realpathSync(abs));
    } catch {
      /* gone already: the realTarget key covered it */
    }
  }

  /**
   * A plain read with `offset` or `limit` of the file at `abs` (X-69b review
   * R1/R2), already known to be text. When this conversation has waited on
   * it and it has only grown since — the same file, its counted bytes
   * unchanged — the read goes by the wait rules in plain read's words
   * (`readFollowedPlain`), so an offset a wait offered keeps its meaning.
   * Undefined: not followed — read it as any file. `"changed"`: followed, but
   * it is not the file that was counted (an edit, a rotation, a same-size
   * rewrite, an inode reused); the memory is dropped and the caller reads it
   * as any file. Stricter than a wait's check on purpose: a same-size change
   * with a new modification time counts as changed even when the fingerprint
   * still matches, because a plain read has no reason to trust a stale count.
   */
  async readFollowed(abs: string, label: string, req: { offset?: number; limit?: number; maxChars: number }): Promise<ToolResult | "changed" | undefined> {
    if (this.files.size === 0) return undefined;
    let real: string;
    try {
      real = fs.realpathSync(abs);
    } catch {
      this.forget(abs);
      return undefined;
    }
    const e = this.files.get(real);
    if (!e) return undefined;
    const c = e.count;
    const st = fs.statSync(real);
    const sameId = st.dev === c.dev && (st.ino === c.ino || (st.ino === 0 && c.ino === 0));
    const untouched = st.size === c.size && st.mtimeMs === c.mtimeMs;
    const grew = st.size > c.size && (c.fp.length === 0 || readAt(real, c.size - c.fp.length, c.fp.length).equals(c.fp));
    if (!sameId || !(untouched || grew)) {
      this.files.delete(real);
      return "changed";
    }
    await extend(c, real, st.size, () => true);
    c.mtimeMs = st.mtimeMs;
    const log: FollowLog = { file: real, lines: c.lines, partial: c.size > c.lastNl, ended: false, size: c.size };
    return readFollowedPlain(log, e.memory, (line) => nearIn(c, line), req, label);
  }

  /**
   * An unwindowed read of a followed file showed it from line 1 up to `line`
   * — the whole of it, or as much as fit (`data` is the text read): remember
   * its complete lines as shown. Its result is untouched (D-107c).
   */
  noteRead(abs: string, line: number, data: string): void {
    const e = this.lookup(abs);
    if (!e) return;
    let complete = 0;
    for (let i = data.indexOf("\n"); i !== -1; i = data.indexOf("\n", i + 1)) complete++;
    e.memory.noteShown(Math.min(line, complete));
  }
}

/** The known line start nearest at or before `line`. */
function nearIn(c: LineCount, line: number): Cursor {
  if (line >= c.lines + 1) return { pos: c.lastNl, line: c.lines + 1 };
  const cps = c.checkpoints;
  let lo = 0;
  let hi = cps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cps[mid]!.line <= line) lo = mid;
    else hi = mid - 1;
  }
  return { ...cps[lo]! };
}

/** A count of nothing yet, for the file `st` describes. */
function emptyCount(st: fs.Stats): LineCount {
  return { dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, size: 0, lines: 0, lastNl: 0, checkpoints: [{ pos: 0, line: 1 }], fp: Buffer.alloc(0) };
}

function readAt(file: string, pos: number, len: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(len);
    const got = fs.readSync(fd, buf, 0, len, pos);
    return buf.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Is `st` still the file `c` counted, with the counted bytes unchanged? A
 * different device or inode (rotation by rename, a delete and re-create), a
 * shrink (truncation), or changed bytes before the counted end (a rewrite —
 * checked only when the size or the modification time moved) say no.
 */
function sameFile(c: LineCount, st: fs.Stats, file: string): boolean {
  // An inode of 0 is a filesystem that has none to give: identity unknown.
  if (st.dev !== c.dev || (st.ino !== c.ino && (st.ino !== 0 || c.ino !== 0))) return false;
  if (st.size < c.size) return false;
  if (st.size === c.size && st.mtimeMs === c.mtimeMs) return true;
  if (c.fp.length > 0 && !readAt(file, c.size - c.fp.length, c.fp.length).equals(c.fp)) return false;
  c.mtimeMs = st.mtimeMs;
  return true;
}

/**
 * Count the lines in the bytes from `c.size` to `to`, in chunks, letting the
 * event loop run every {@link YIELD_BYTES} — the first wait on a multi-GB log
 * counts it all once, and Stop must still get through. `c` is consistent after
 * every chunk, so giving up (`alive()` false) leaves it right, just shorter.
 */
async function extend(c: LineCount, file: string, to: number, alive: () => boolean): Promise<boolean> {
  if (to <= c.size) return true;
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(CHUNK);
    let unyielded = 0;
    while (c.size < to) {
      const got = fs.readSync(fd, buf, 0, Math.min(CHUNK, to - c.size), c.size);
      if (got <= 0) break; // shrank while counting: the next check says so
      const chunk = buf.subarray(0, got);
      for (let i = chunk.indexOf(0x0a); i !== -1; i = chunk.indexOf(0x0a, i + 1)) {
        c.lines++;
        c.lastNl = c.size + i + 1;
        const lastCp = c.checkpoints[c.checkpoints.length - 1]!;
        if (c.lastNl - lastCp.pos >= CHECKPOINT_BYTES) c.checkpoints.push({ pos: c.lastNl, line: c.lines + 1 });
      }
      c.size += got;
      unyielded += got;
      if (unyielded >= YIELD_BYTES) {
        unyielded = 0;
        // The fingerprint follows the counted end before every pause, so a
        // count given up here still checks against the right bytes.
        fingerprint(c, fd);
        await yieldNow();
        if (!alive()) return false;
      }
    }
    return true;
  } finally {
    fingerprint(c, fd);
    fs.closeSync(fd);
  }
}

/** Take the fingerprint of the bytes just before `c.size`. */
function fingerprint(c: LineCount, fd: number): void {
  const len = Math.min(FP_BYTES, c.size);
  const fp = Buffer.alloc(len);
  const got = fs.readSync(fd, fp, 0, len, c.size - len);
  c.fp = fp.subarray(0, got);
}

/**
 * Text, or the refusal (X-69 *Files*: waiting is for text). Judged from the
 * file's first bytes as `read_file` judges any file; undefined while there is
 * nothing to judge yet (an empty file just created).
 */
async function textOrRefusal(file: string, shownAs: string): Promise<ToolResult | undefined | "text"> {
  // A wait carries a cut character to its next read, so one at the end of
  // the sample — the sample size's cut or a writer's — is not binary.
  const sample = withoutCutChar(readAt(file, 0, SAMPLE_BYTES)).buf;
  if (sample.length === 0) return undefined;
  const kind = await classifySample(sample);
  if (kind.kind === "text") return "text";
  const size = humanBytes(fs.statSync(file).size);
  const what =
    kind.kind === "image"
      ? `a ${kind.ext.toUpperCase()} image (${kind.mime}, ${size})`
      : `${kind.mime ? `a binary file (${kind.mime})` : "not UTF-8 text"}, ${size}`;
  return err(`${shownAs} is ${what} — read_file waits on and searches text only`);
}

/** "12.3s" / "2m 05s": how long a file took to appear. */
function showElapsed(ms: number): string {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms);
}

/** The ordinary error for a path that cannot be read as a file (missing, a
 *  directory): exactly what a read without `wait` says. Anything else that is
 *  not a regular file (a FIFO, a socket, a device) is never opened — opening
 *  a FIFO for reading blocks until a writer comes. */
function ordinaryError(file: string, st?: fs.Stats): ToolResult {
  if (st && !st.isDirectory()) return err(`read failed: ${file} is not a regular file`);
  try {
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, Buffer.alloc(1), 0, 1, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return err(`read failed: ${(e as Error).message}`);
  }
  return err(`read failed: ${file} is not a regular file`);
}

const isMissing = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

export interface FileWaitRequest extends WaitRequest {
  /** As the agent gave it: footers and errors name the file this way. */
  path: string;
  /** The workspace fence for this path (`ctx.sandbox.resolve(path, "read")`):
   *  run when the call begins and again when a missing file appears. */
  resolve(): Resolved;
  /** Called when the wait starts waiting for a missing file to appear
   *  (X-69c); `onWatch` follows if it does. */
  onAppearWait?: () => void;
}

/**
 * `read_file(path:, wait | until | iuntil)` (X-69b). Resolves when the wait
 * ends, with the window and a footer that says why and where to continue —
 * the same wording as a wait on a process. `files` absent (no conversation):
 * the wait works, nothing is remembered past it.
 */
export async function waitFile(
  files: FileFollowMemory | undefined,
  req: FileWaitRequest,
  interrupts?: ToolInterrupts,
  timing: WaitTiming = WAIT_TIMING,
): Promise<ToolResult> {
  const pollMs = timing.pollMs ?? FILE_POLL_MS;
  const r0 = req.resolve();
  if (!r0.ok) return err(r0.reason);
  let abs = r0.path;
  const started = Date.now();

  let st: fs.Stats;
  let appeared: string | undefined;
  try {
    st = fs.statSync(abs);
  } catch (e) {
    if (!isMissing(e)) return err(`read failed: ${(e as Error).message}`);
    // A file this conversation followed, gone since: its memory goes, and an
    // offset from its numbering is answered with what happened, not with
    // "past the end of a file that does not exist yet".
    const key = realTarget(abs);
    if (key !== undefined && files?.get(key)) {
      files.drop(key);
      if (req.offset !== undefined && req.offset > 1) {
        return err(
          `${req.path} was deleted or moved since your last read — there is no such file now; ` +
            `a wait without 'offset' waits for it to appear again`,
        );
      }
    }
    // Without a wait — a pattern alone is one check — a missing file is the
    // ordinary error (X-69 *Files*).
    if (req.waitMs === 0) return ordinaryError(abs);
    if (req.offset !== undefined && req.offset > 1) {
      return err(
        `offset ${req.offset} is past the end of ${req.path}, which does not exist yet — a wait on a file that ` +
          `has yet to appear starts at its first line (leave offset out, or use 1)`,
      );
    }
    try {
      req.onAppearWait?.();
    } catch {
      /* the status line is a courtesy */
    }
    const a = await appearance(req, abs, pollMs, interrupts);
    if ("content" in a) return a;
    abs = a.abs;
    st = a.st;
    appeared = `${req.path} appeared after ${showElapsed(a.ms)}`;
  }
  if (!st.isFile()) return ordinaryError(abs, st);
  let classified = false;
  try {
    const kind = await textOrRefusal(abs, req.path);
    if (kind !== undefined && kind !== "text") return kind;
    classified = kind === "text";
  } catch (e) {
    return err(`read failed: ${(e as Error).message}`);
  }

  // Reads go to the real path the fence admitted; the poll watches the path
  // as given, so a link moved elsewhere reads as "replaced", never as content.
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch (e) {
    return err(`read failed: ${(e as Error).message}`);
  }
  let entry = files?.get(real);
  let replacedNote = "";
  let same: boolean;
  try {
    same = !entry || sameFile(entry.count, st, real);
  } catch (e) {
    return err(`read failed: ${(e as Error).message}`);
  }
  if (entry && !same) {
    files!.drop(real);
    entry = undefined;
    // An offset from the old numbering means nothing now: say so before
    // anything is read. Without one — or with a negative one, counted from
    // the new end — the request needs no numbering, so it goes on, on the new
    // file, and says what happened.
    if (req.offset !== undefined && req.offset > 1) {
      return { content: `[${req.path} was truncated or replaced since your last read — line numbers restarted; continue with offset 1]` };
    }
    replacedNote = `[${req.path} was truncated or replaced since your last read — line numbers restarted]\n`;
  }
  if (!entry) {
    entry = { memory: new LineMemory(), count: emptyCount(st) };
    files?.set(real, entry);
  }
  const e = entry;
  const c = e.count;
  // The first wait on a big log counts it here, once; Stop gets through.
  const alive = (): boolean => !interrupts?.stop.aborted;
  try {
    if (!(await extend(c, real, st.size, alive))) return { content: `[stopped: Stop was pressed while waiting — before ${req.path} had been read to its end]` };
  } catch (err0) {
    return err(`read failed: ${(err0 as Error).message}`);
  }

  const log = (): FollowLog => ({ file: real, lines: c.lines, partial: c.size > c.lastNl, ended: false, size: c.size });
  // The stat poll (see the module comment), and the last look a timeout
  // takes; one check at a time, since each may extend the count.
  let stopped = false;
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inflight: Promise<void> | undefined;
  let events: SourceEvents | undefined;
  const goneAs = (why: "replaced" | "deleted"): void => {
    stopped = true;
    files?.drop(real);
    events?.gone(why);
  };
  const check = async (notify: boolean): Promise<void> => {
    if (stopped) return;
    try {
      let now: fs.Stats;
      try {
        now = fs.statSync(abs);
      } catch (e2) {
        if (isMissing(e2)) return goneAs("deleted");
        throw e2;
      }
      if (!now.isFile() || !sameFile(c, now, real)) return goneAs("replaced");
      if (now.size > c.size) {
        if (!classified) {
          const kind = await textOrRefusal(real, req.path);
          if (stopped) return;
          if (kind !== undefined && kind !== "text") {
            stopped = true;
            return events?.refuse(kind);
          }
          classified = kind === "text";
        }
        await extend(c, real, now.size, () => !stopped);
        if (stopped) return;
        c.mtimeMs = now.mtimeMs;
        if (notify) events?.output();
      }
    } catch (e2) {
      stopped = true;
      events?.refuse(err(`read failed: ${(e2 as Error).message}`));
    }
  };
  const tick = (): void => {
    timer = undefined;
    if (stopped || paused) return;
    inflight = check(true).finally(() => {
      inflight = undefined;
      if (!stopped && !paused) timer = setTimeout(tick, pollMs);
    });
  };

  const source: FollowSource = {
    label: req.path,
    log,
    state: () => undefined,
    memory: e.memory,
    near: (line) => nearIn(c, line),
    missing: () => err(`read failed: ${req.path} could not be read`),
    // A followed file's windowed reads come here too (see `followed`), so
    // the offered offset carries the rest however the next read is made.
    picksUp: "it picks up",
    watch: (on) => {
      events = on;
      timer = setTimeout(tick, pollMs);
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    },
    // The poll stops; once any check in flight is done, one more brings the
    // count up to date (a wait shorter than the poll still sees output).
    lastLook: async () => {
      paused = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await inflight;
      if (!stopped) await check(false);
    },
    failure: (e2) => err(`read failed: ${(e2 as Error).message}`),
  };

  const left = req.waitMs === "forever" ? "forever" : Math.max(0, req.waitMs - (Date.now() - started));
  const out = await waitOn(
    source,
    {
      ...req,
      // A file that appeared had no lines when the call began: all of its
      // lines are new, so a bare wait starts at its first — and a negative
      // offset, settled when the call began (0 lines), is line 1 too.
      ...(appeared && (req.offset === undefined || req.offset < 0) ? { offset: 1 } : {}),
      waitMs: left,
      ...(req.waitMs !== left ? { askedMs: req.waitMs as number } : {}),
      ...(appeared ? { appeared } : {}),
    },
    interrupts,
    timing,
  );
  return replacedNote && !out.isError ? { ...out, content: replacedNote + out.content } : out;
}

/**
 * Wait for a missing file to appear (X-69 *Files*), then run the fence again
 * through the same resolve: a link made while waiting must not lead outside
 * the workspace. Ends early — saying the file does not exist yet — on the
 * deadline, an arriving message, or Stop.
 */
function appearance(
  req: FileWaitRequest,
  abs0: string,
  pollMs: number,
  interrupts: ToolInterrupts | undefined,
): Promise<{ abs: string; st: fs.Stats; ms: number } | ToolResult> {
  const started = Date.now();
  const notYet = `${req.path} does not exist yet`;
  return new Promise((resolve) => {
    let done = false;
    const undo: (() => void)[] = [];
    const end = (r: { abs: string; st: fs.Stats; ms: number } | ToolResult): void => {
      if (done) return;
      done = true;
      for (const u of undo.splice(0)) {
        try {
          u();
        } catch {
          /* best effort */
        }
      }
      resolve(r);
    };
    if (interrupts?.stop.aborted) return end({ content: `[stopped: Stop was pressed while waiting — ${notYet}]` });
    const waiting = interrupts?.inboundWaiting();
    if (waiting !== undefined) return end({ content: `[interrupted: a message arrived from ${waiting} — ${notYet}]` });
    if (interrupts) {
      const onStop = (): void => end({ content: `[stopped: Stop was pressed while waiting — ${notYet}]` });
      interrupts.stop.addEventListener("abort", onStop, { once: true });
      undo.push(() => interrupts.stop.removeEventListener("abort", onStop));
      undo.push(interrupts.onInbound((from) => end({ content: `[interrupted: a message arrived from ${from} — ${notYet}]` })));
    }
    if (req.waitMs !== "forever") {
      // Re-armed in steps: setTimeout fires at once past ~24.8 days.
      let left = req.waitMs;
      let t: ReturnType<typeof setTimeout> | undefined;
      const arm = (): void => {
        const step = Math.min(left, 2 ** 31 - 1);
        left -= step;
        t = setTimeout(() => (left > 0 ? arm() : end({ content: `[timed out after ${showWait(req.waitMs as number)} — ${notYet}]` })), step);
      };
      arm();
      undo.push(() => clearTimeout(t));
    }
    let poll: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      if (done) return;
      let st: fs.Stats | undefined;
      try {
        st = fs.statSync(abs0);
      } catch (e) {
        if (!isMissing(e)) return end(err(`read failed: ${(e as Error).message}`));
      }
      if (st) {
        // The fence again, now that there is something to resolve.
        const r = req.resolve();
        if (!r.ok) return end(err(`${r.reason} — ${req.path} appeared while waiting, and it leads outside the workspace`));
        let now: fs.Stats;
        try {
          now = fs.statSync(r.path);
        } catch (e) {
          if (!isMissing(e)) return end(err(`read failed: ${(e as Error).message}`));
          poll = setTimeout(check, pollMs);
          return;
        }
        return end({ abs: r.path, st: now, ms: Date.now() - started });
      }
      poll = setTimeout(check, pollMs);
    };
    poll = setTimeout(check, pollMs);
    undo.push(() => clearTimeout(poll));
  });
}
