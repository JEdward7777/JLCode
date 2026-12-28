/**
 * The pull-out terminal (X-63, D-131): one real shell per thread, Joshua's and
 * not the model's — nothing here reaches a conversation, and no fence applies.
 *
 * The server keeps the screen, not just the shell: every byte the PTY prints
 * goes through a headless xterm first. A browser that opens the panel (or
 * reloads, or fell behind) is sent that screen as one snapshot and then the
 * output that follows it, and the same snapshot on disk is what survives a
 * restart. Hiding the panel only ends the stream; the shell runs until the
 * person exits it, the thread leaves the bag or the server stops.
 *
 * Programs ask a terminal things (where is the cursor, what are you). The kept
 * screen answers, once and at once, whether or not anyone is looking; the
 * browser's copy is told not to (`web/src/TerminalPanel.tsx`).
 */
import { execFile, spawn as spawnChild } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { IPty } from "@lydell/node-pty";
import headless from "@xterm/headless";

// Required, not imported: its typings pull the whole DOM library into the server.
const { SerializeAddon } = createRequire(import.meta.url)("@xterm/addon-serialize") as {
  SerializeAddon: new () => { serialize(options?: { excludeAltBuffer?: boolean; excludeModes?: boolean }): string };
};

/** Lines kept above the screen — in memory, in a snapshot, and on disk. */
export const SCROLLBACK_LINES = 3000;
/** Output passed on per tick. A flood (`yes`, a huge `cat`) is held at the PTY,
 *  so the program waits, instead of piling up here or in the browser. */
const TICK_MS = 16;
const TICK_CHARS = 64 * 1024;
/** Unsent output a viewer may owe before it is skipped ahead to a snapshot. */
const MAX_BEHIND_CHARS = 512 * 1024;
const SAVE_DELAY_MS = 2000;
/** How long a hung-up shell gets before it and its children are killed. */
const HANGUP_GRACE_MS = 800;
/** An unfinished control string longer than this is not carried in a snapshot. */
const MAX_PARTIAL_CHARS = 64 * 1024;

export const DEFAULT_COLS = 80;
export const DEFAULT_ROWS = 24;

export type TerminalFrame =
  /** The whole screen: replace whatever is shown. */
  | { type: "screen"; data: string; cols: number; rows: number; running: boolean }
  | { type: "data"; data: string }
  /** Another viewer resized it. */
  | { type: "size"; cols: number; rows: number };

export interface TerminalDeps {
  /** Where screens are saved, one file per thread; never the repo. */
  dir: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** The shell to run; the person's own by default. */
  shell?: { file: string; args: string[] };
  /** The PTY library, loaded on first use so that a machine without a build of
   *  it loses only the terminal. Tests pass one that fails. */
  pty?: () => Promise<Pick<typeof import("@lydell/node-pty"), "spawn">>;
  onError?: (context: string, err: unknown) => void;
}

/** A size from the wire, or undefined when it isn't one. */
export function parseSize(cols: unknown, rows: unknown): { cols: number; rows: number } | undefined {
  const c = Number(cols);
  const r = Number(rows);
  if (!Number.isInteger(c) || !Number.isInteger(r) || c < 2 || r < 1 || c > 1000 || r > 500) return undefined;
  return { cols: c, rows: r };
}

/** The person's shell, as they would get it outside JLCode. */
export function defaultShell(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === "win32") return { file: "powershell.exe", args: [] };
  const file = env.SHELL && fs.existsSync(env.SHELL) ? env.SHELL : fs.existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
  return { file, args: platform === "darwin" ? ["-l"] : [] };
}

/** What describes the window JLCode was launched from, not this one. */
const LAUNCH_WINDOW = /^(TMUX|TMUX_PANE|STY|WINDOW|WINDOWID|TERMCAP|COLUMNS|LINES|TERM_PROGRAM|TERM_PROGRAM_VERSION|VTE_VERSION)$/;

/** The server's environment less what `npx` put in it: inherited, the throwaway
 *  `npm_config_cache` JLCode is launched with would steer the person's own npm.
 *  Lower case only — an `NPM_TOKEN` is the person's. */
export function shellEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.startsWith("npm_") || k === "INIT_CWD" || LAUNCH_WINDOW.test(k)) continue;
    out[k] = v;
  }
  return { ...out, TERM: "xterm-256color", COLORTERM: "truecolor" };
}

/** The escape sequence `text` stops in the middle of, or "". Output arrives cut
 *  anywhere, and a snapshot taken at such a cut must carry the half sequence, or
 *  the other half is printed as text by whoever reads on from there. */
export function unfinished(text: string): string {
  const at = /\x1b(?:\[[0-?]*[ -/]*|[\]P_^X][^\x07\x18\x1a\x1b]*\x1b?|[ -/]*)$/.exec(text)?.[0] ?? "";
  return at.length > MAX_PARTIAL_CHARS ? at.slice(0, 2) : at;
}

export interface Proc {
  pid: number;
  ppid: number;
  /** Its session (from `ps`, its process group): a terminal's shell leads both,
   *  so its pid is the number to look for. */
  group: number;
  /** Start time: with the pid, tells a process from a later one given its number. */
  started: string;
}

/** Every process on the machine. From `/proc` where there is one: `ps` may not
 *  be installed (small containers), and is slow on a busy machine. Rejects when
 *  neither can say. */
async function listProcesses(): Promise<Proc[]> {
  if (process.platform === "linux") {
    const all: Proc[] = [];
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        // "pid (name) state ppid pgrp session tty …", start time 22nd; the name may hold anything.
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        all.push({ pid: Number(pid), ppid: Number(f[1]), group: Number(f[3]), started: f[19]! });
      } catch {
        // ended while we read
      }
    }
    if (all.length > 0) return all;
  }
  return new Promise((resolve, reject) => {
    execFile("ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="], { timeout: 400, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return reject(err);
      const rows = out.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/gm);
      resolve([...rows].map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), group: Number(m[3]), started: m[4]! })));
    });
  });
}

/** `roots` and everything under them in `all`. */
function withDescendants(all: Proc[], roots: Proc[]): Proc[] {
  const out = new Set(roots);
  for (const p of out) for (const c of all) if (c.ppid === p.pid) out.add(c);
  return [...out];
}

/** What runs in the terminal of `shell`: its session, and everything started
 *  from there. Not "has the same tty": terminals are numbered from 0 again in
 *  every container, so another's may carry this one's number. */
export function inTerminal(all: Proc[], shell: number): Proc[] {
  return withDescendants(all, all.filter((p) => p.pid === shell || p.group === shell));
}

function signal(pid: number, sig: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false; // gone already
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What node-pty's Unix terminal has beyond its typings. */
interface UnixPty {
  fd: number;
  ptsName: string;
  _socket: { destroyed: boolean };
}

/** The start or end of a bracketed paste, or a key that a terminal turns into a
 *  signal: ^C, ^\, ^Z. */
const MARKER_OR_INTERRUPT = /\x1b\[20([01])~|[\x03\x1c\x1a]/g;
const PASTE_END = "\x1b[201~";
/** How long "signals are off" is believed: asking starts a process, and an
 *  editor may get a ^C for every few words. */
const RAW_MS = 1000;
const RETRY_MS = { first: 4, cap: 100 };
/** As much unread input as leaves the kernel sure to look at the next key: it
 *  takes in 4096 bytes, and keeps the rest unlooked at until those are read. */
const KERNEL_ROOM = 4000;

/**
 * What is typed, on its way into the shell. Instead of node-pty's own `write`,
 * which queues inside the library and has two faults when a paste is larger
 * than the kernel takes (about 64 KB nobody is reading):
 *
 * - It keeps writing to the fd's *number* after the terminal has closed. By then
 *   the number may be the conversation log's, or another thread's shell. The
 *   write runs on a thread of its own, so nothing done here could recall one.
 * - It tries again without pause, a whole CPU's worth, until someone reads.
 *
 * Here every write is synchronous (the fd is non-blocking, so it returns at
 * once) and made only while the socket that owns the fd is not destroyed. The
 * fd is closed in one place, that socket's `destroy()`, which runs on this same
 * thread and sets `destroyed` first. So the check and the write cannot be
 * separated by a close, and nothing is ever in flight when one happens.
 *
 * And ^C works behind a paste nobody is reading (`interrupt`).
 */
export class PtyInput {
  private queue = Buffer.alloc(0);
  private timer: NodeJS.Timeout | undefined;
  private wait = RETRY_MS.first;
  private closed = false;
  private readonly unix: UnixPty | undefined;
  /** An `interrupt` is at work; what is typed meanwhile waits behind it. */
  private interrupting = false;
  /** Where in `queue` the last interrupt key is. One inside a bracketed paste is
   *  text, not a key. */
  private key: number | undefined;
  private pasting = false;
  /** The end of what was typed so far, if it may be half a paste marker. */
  private half = "";
  /** At most this much is with the kernel, unread. */
  private unread = 0;
  private complained = false;
  /** Signals were off a moment ago; not asked again until then. */
  private rawUntil = 0;

  /** Throws when the library is not as this was written for: going by its own
   *  `write` instead would bring both faults back unseen. */
  constructor(
    private readonly pty: IPty,
    private readonly onError: (err: unknown) => void,
  ) {
    if (process.platform === "win32") return;
    const p = pty as unknown as Partial<UnixPty>;
    if (typeof p.fd !== "number" || typeof p.ptsName !== "string" || typeof p._socket?.destroyed !== "boolean")
      throw new Error("the terminal library installed here (@lydell/node-pty) is not the version JLCode works with");
    this.unix = p as UnixPty;
  }

  /** The fd still belongs to this terminal. True on Windows, which has none. */
  get open(): boolean {
    return !this.closed && !this.unix?._socket.destroyed;
  }

  write(data: string): void {
    if (!this.open) return;
    if (!this.unix) return this.pty.write(data);
    const bytes = Buffer.from(data, "utf8");
    const text = this.half + bytes.toString("latin1"); // a character per byte
    const from = this.queue.length - this.half.length;
    let pressed = false;
    for (const m of text.matchAll(MARKER_OR_INTERRUPT)) {
      if (m[1]) this.pasting = m[1] === "0";
      else if (!this.pasting) {
        this.key = from + m.index;
        pressed = true;
      }
    }
    this.half = /\x1b(?:\[(?:2(?:0[01]?)?)?)?$/.exec(text)?.[0] ?? "";
    this.queue = Buffer.concat([this.queue, bytes]);
    // An interrupt does not wait for the next try.
    if (this.timer === undefined || pressed) this.step();
  }

  /** Nothing more is written; what is unsent is dropped. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.queue = Buffer.alloc(0);
    this.key = undefined;
  }

  private step(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.interrupting) return; // it steps when done
    if (!this.open) return this.close();
    if (this.queue.length === 0) return;
    // Up to the interrupt and no further: `interrupt` may have to throw away
    // what is with the kernel, which must not include what was typed after it.
    const upTo = this.key === undefined ? this.queue.length : this.key + 1;
    let sent = 0;
    try {
      sent = fs.writeSync(this.unix!.fd, this.queue, 0, Math.min(upTo, 64 * 1024));
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== "EAGAIN") {
        this.queue = Buffer.alloc(0);
        this.key = undefined;
        if (code !== "EIO") this.complain(err); // EIO: the shell has gone
        return;
      }
    }
    this.queue = this.queue.subarray(sent);
    this.unread += sent;
    this.wait = sent > 0 ? RETRY_MS.first : Math.min(this.wait * 2, RETRY_MS.cap);
    if (this.key !== undefined) {
      if (sent > this.key) {
        this.key = undefined;
        if (this.unread > KERNEL_ROOM) return void this.interrupt(true);
        return this.step(); // what was typed after it
      }
      this.key -= sent;
      if (sent === 0) return void this.interrupt(false);
    }
    if (this.queue.length > 0) this.timer = setTimeout(() => this.step(), this.wait);
  }

  /**
   * ^C typed after a paste the program is not reading. The kernel acts on a ^C
   * only when it gets to it, and it does not get past the first 4 KB of unread
   * input; an ordinary terminal is stuck here until the program ends, and then
   * the shell runs the paste. Instead the paste is read back through the
   * terminal's other end and dropped.
   *
   * `sent`: the kernel has the ^C, behind the paste. Reading brings it forward,
   * and since the ^C stays in its place in the line, nothing before it can be
   * left over for the shell. A program that turned signals off (raw mode) gets
   * all of it to read, as it would anywhere.
   *
   * Not `sent`: the kernel is full and would not take it. The paste is dropped,
   * ours too, and the ^C sent after that, in raw mode as well.
   */
  private async interrupt(sent: boolean): Promise<void> {
    this.interrupting = true;
    try {
      // By name, so before any wait: while the terminal is open the name is its own.
      const fd = this.openOtherEnd();
      const signals = this.signals();
      try {
        if (!sent) {
          const dropped = await this.drain(fd);
          if (this.key !== undefined) {
            // A program that was told a paste has begun must hear that it is
            // over: so it was, if what it missed has an end before any start
            // (or opens with the rest of an end it got half of).
            const cut = Buffer.concat([dropped, this.queue.subarray(0, this.key)]).toString("latin1");
            const m = /^\[?2?0?1?~|\x1b\[20([01])~/.exec(cut);
            const over = Buffer.from(m && m[1] !== "0" ? PASTE_END : "");
            this.queue = Buffer.concat([over, this.queue.subarray(this.key)]);
            this.key = over.length;
          }
          // With signals on, `unread` stays, so that sending the ^C comes back
          // here and makes sure of it.
          if (!(await signals)) this.unread = 0;
        } else if (await signals) {
          await this.drain(fd);
          this.unread = 0;
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      this.complain(err);
      this.key = undefined; // it waits its turn
    }
    this.interrupting = false;
    if (!this.open) return this.close();
    this.timer = setTimeout(() => this.step(), sent ? 0 : this.wait);
  }

  private openOtherEnd(): number {
    const { O_RDONLY, O_NOCTTY, O_NONBLOCK } = fs.constants;
    return fs.openSync(this.unix!.ptsName, O_RDONLY | O_NOCTTY | O_NONBLOCK);
  }

  /** Does the terminal turn ^C into a signal just now? Node cannot ask. */
  private async signals(): Promise<boolean> {
    if (Date.now() < this.rawUntil) return false;
    try {
      const out = await new Promise<string>((resolve, reject) => {
        // An opening of its own: Node makes what a child gets as stdin blocking.
        const fd = this.openOtherEnd();
        try {
          const stty = spawnChild("stty", ["-a"], { stdio: [fd, "pipe", "ignore"], timeout: 400 });
          let said = "";
          stty.stdout!.on("data", (d) => (said += d));
          stty.on("error", reject);
          stty.on("close", () => resolve(said));
        } finally {
          fs.closeSync(fd);
        }
      });
      const isig = /(-?)\bisig\b/.exec(out);
      if (!isig) throw new Error("stty did not say how the terminal is set");
      if (isig[1] === "") return true;
      this.rawUntil = Date.now() + RAW_MS;
      return false;
    } catch (err) {
      this.complain(err);
      return false;
    }
  }

  /** Read all the input nobody has read. The kernel moves up more a moment after
   *  some is read, so empty means empty several times running. */
  private async drain(fd: number): Promise<Buffer> {
    const all: Buffer[] = [];
    for (let empty = 0, round = 0; empty < 3 && round < 200 && this.open; round++) {
      empty++;
      try {
        for (;;) {
          const some = Buffer.alloc(16 * 1024);
          const n = fs.readSync(fd, some);
          empty = 0;
          if (n === 0) break; // a ^D in the paste
          all.push(some.subarray(0, n));
        }
      } catch {
        // EAGAIN: nothing left just now
      }
      await delay(4);
    }
    return Buffer.concat(all);
  }

  private complain(err: unknown): void {
    if (!this.complained) this.onError(err);
    this.complained = true;
  }
}

class Viewer {
  private frames: TerminalFrame[] = [];
  private behind = 0;
  private wake: (() => void) | null = null;
  closed = false;

  constructor(private readonly snapshot: () => TerminalFrame) {
    this.frames.push(snapshot());
  }

  push(frame: TerminalFrame): void {
    const last = this.frames.at(-1);
    if (frame.type === "data") {
      this.behind += frame.data.length;
      if (this.behind > MAX_BEHIND_CHARS) {
        this.frames = [];
        this.stale = true;
      } else if (last?.type === "data") last.data += frame.data;
      else this.frames.push({ ...frame });
    } else if (!this.stale) this.frames.push(frame);
    this.bump();
  }

  /** Fell too far behind: the next frame is a fresh screen, taken when asked. */
  private stale = false;

  next(): TerminalFrame | undefined {
    if (this.stale) {
      this.stale = false;
      this.behind = 0;
      return this.snapshot();
    }
    const frame = this.frames.shift();
    if (frame?.type === "data") this.behind -= frame.data.length;
    return frame;
  }

  close(): void {
    this.closed = true;
    this.bump();
  }

  /** Resolves on the next push or close, or after `ms`; false on the timeout. */
  wait(ms: number): Promise<boolean> {
    if (this.closed || this.stale || this.frames.length > 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve(false);
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
  }

  private bump(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }
}
export type TerminalViewer = Pick<Viewer, "next" | "wait" | "close" | "closed">;

interface XtermCore {
  buffer: { scrollTop: number; scrollBottom: number };
  coreService: { isCursorHidden: boolean };
  coreMouseService: { activeEncoding: string };
}

class ThreadTerminal {
  private readonly term: InstanceType<typeof headless.Terminal>;
  private readonly screen = new SerializeAddon();
  private readonly viewers = new Set<Viewer>();
  private pty: IPty | undefined;
  private keys: PtyInput | undefined;
  private exited: Promise<void> = Promise.resolve();
  private saveTimer: NodeJS.Timeout | undefined;
  private tickChars = 0;
  /** Printed by the shell and not yet parsed into the kept screen. */
  private unparsed = 0;
  /** The sequence the output so far stops in the middle of (`unfinished`). */
  private partial = "";
  /** Something was typed since this was loaded. Until then the saved screen is
   *  left as it is, so restarts nobody used don't stack up prompts in it. */
  private used = false;
  /** The person has typed into the shell that is running, or ran last. */
  private typed = false;
  /** What is on the screen is a finished shell's; the next one says so first. */
  private old = false;
  private starting: Promise<void> | undefined;
  /** Typed for the shell that is being started, and written once it runs. */
  private held: string | undefined;
  private ended = false;

  constructor(
    private readonly file: string,
    private readonly deps: TerminalDeps,
    private readonly spawn: typeof import("@lydell/node-pty").spawn,
    size: { cols: number; rows: number },
    /** The person is done with it: the shell they typed into has ended. */
    private readonly onDone: () => void,
  ) {
    this.term = new headless.Terminal({ ...size, scrollback: SCROLLBACK_LINES, allowProposedApi: true });
    this.term.loadAddon(this.screen as never);
    this.term.onData((reply) => this.keys?.write(reply));
    // The page's colours, for a program that asks whether it is on a dark
    // background (vim picks its palette by it); a headless screen has none.
    for (const [osc, rgb] of [[10, "e6e6/e8e8/ecec"], [11, "0f0f/1111/1515"]] as const)
      this.term.parser.registerOscHandler(osc, (data) => {
        if (data !== "?") return false;
        this.keys?.write(`\x1b]${osc};rgb:${rgb}\x1b\\`);
        return true;
      });
    const saved = this.load();
    this.old = saved !== "";
    if (saved) this.print(saved);
  }

  get running(): boolean {
    return this.pty !== undefined;
  }

  /** See that a shell is running, under whatever the last one left. */
  run(): Promise<void> {
    if (this.pty || this.ended) return Promise.resolve();
    return (this.starting ??= (async () => {
      await this.settled(); // `note` goes by what is on the screen
      this.start();
      if (this.old) this.note("earlier output; that shell has ended"); // before anything it prints
      this.old = false;
    })().finally(() => (this.starting = undefined)));
  }

  /** Everything printed so far is on the kept screen. */
  private settled(): Promise<void> {
    return new Promise((resolve) => this.term.write("", resolve));
  }

  private start(): void {
    if (this.ended) return;
    const env = this.deps.env ?? process.env;
    const shell = this.deps.shell ?? defaultShell(env);
    const pty = this.spawn(shell.file, shell.args, {
      name: "xterm-256color",
      cols: this.term.cols,
      rows: this.term.rows,
      cwd: this.deps.cwd,
      env: shellEnv(env),
    });
    let keys: PtyInput;
    try {
      keys = new PtyInput(pty, (err) => this.deps.onError?.("trouble typing into a terminal", err));
    } catch (err) {
      pty.kill("SIGKILL");
      throw err;
    }
    this.pty = pty;
    this.keys = keys;
    this.typed = false;
    pty.onData((data) => {
      this.unparsed += data.length;
      this.print(data, () => (this.unparsed -= data.length));
      this.throttle(pty, data.length);
    });
    this.exited = new Promise((resolve) => {
      pty.onExit(() => {
        keys.close();
        if (this.pty === pty) this.pty = undefined;
        resolve();
        if (this.ended) return; // by us, not by the person
        if (this.typed) {
          this.old = true;
          this.onDone();
        } else {
          // It never got as far as being used — a bad $SHELL, a broken rc file.
          // Whatever it said about that has to stay readable.
          void this.settled().then(() => this.ended || this.note("the shell ended by itself; press Enter to try again"));
        }
      });
    });
  }

  /** A line of the terminal's own, under whatever is there. Whatever modes the
   *  last program left on are put back first — a program killed in the alternate
   *  screen must not leave the next shell in it. Call it between writes. */
  private note(text: string): void {
    const leaveAlt = this.term.buffer.active.type === "alternate" ? "\x1b[?1049l" : "";
    const buf = this.term.buffer.normal;
    let row = this.term.rows;
    while (row > 1 && !buf.getLine(buf.baseY + row - 1)?.translateToString(true)) row--;
    const abort = this.partial ? "\x18" : ""; // ends a half sequence
    this.print(
      `${abort}${leaveAlt}\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[!p\x1b[0m` +
        `\x1b[${row};1H\r\n\x1b[2m— ${text} —\x1b[0m\r\n`,
    );
  }

  /** Everything shown goes through here: parsed into the kept screen first, and
   *  sent on only then, so a snapshot and the output after it meet exactly. */
  private print(data: string, then?: () => void): void {
    this.term.write(data, () => {
      this.partial = unfinished(this.partial + data);
      if (data) this.publish({ type: "data", data });
      then?.();
      this.saveSoon();
    });
  }

  private throttle(pty: IPty, chars: number): void {
    const before = this.tickChars;
    this.tickChars += chars;
    if (before < TICK_CHARS && this.tickChars >= TICK_CHARS) pty.pause();
    if (before > 0) return;
    const tick = () => {
      const held = this.tickChars >= TICK_CHARS;
      // Not before the last lot is parsed: a slow machine sets its own pace.
      if (held && this.unparsed > 0 && this.pty === pty && !this.ended) return void setTimeout(tick, TICK_MS);
      this.tickChars = 0;
      if (held && this.pty === pty) pty.resume();
    };
    setTimeout(tick, TICK_MS);
  }

  private publish(frame: TerminalFrame): void {
    for (const v of this.viewers) v.push(frame);
  }

  /** The screen as text that redraws it, with what the serializer leaves out:
   *  the scroll margins, a hidden cursor, the mouse encoding. Those are not in
   *  xterm's public API; without them a full-screen program redraws wrongly
   *  after the panel was hidden (the tests hold this to the real thing). */
  private snapshot(): string {
    const { scrollTop, scrollBottom } = (this.term as unknown as { _core: XtermCore })._core.buffer;
    const { coreService, coreMouseService } = (this.term as unknown as { _core: XtermCore })._core;
    const { cursorX, cursorY } = this.term.buffer.active;
    let extra = "";
    if (scrollTop > 0 || scrollBottom < this.term.rows - 1)
      extra += `\x1b[${scrollTop + 1};${scrollBottom + 1}r\x1b[${cursorY + 1};${cursorX + 1}H`; // margins home the cursor
    if (coreService.isCursorHidden) extra += "\x1b[?25l";
    if (coreMouseService.activeEncoding === "SGR") extra += "\x1b[?1006h";
    return this.screen.serialize() + extra + this.partial;
  }

  view(): Viewer {
    const viewer = new Viewer(() => ({
      type: "screen",
      data: this.snapshot(),
      cols: this.term.cols,
      rows: this.term.rows,
      running: this.running,
    }));
    this.viewers.add(viewer);
    return viewer;
  }

  leave(viewer: TerminalViewer): void {
    viewer.close();
    this.viewers.delete(viewer as Viewer);
  }

  input(data: string): void {
    if (this.held !== undefined) {
      this.held += data;
    } else if (this.pty) {
      if (data) this.used = this.typed = true;
      this.keys?.write(data);
    } else if (!this.typed && (this.starting || data.includes("\r"))) {
      // Only after a shell that ended by itself: what is typed behind an `exit`
      // must not start another. The Enter that starts it is not for it; what
      // comes after is, and all of it or, should it not start, nothing.
      this.held = this.starting ? data : data.slice(data.indexOf("\r") + 1);
      const held = () => {
        const text = this.held!;
        this.held = undefined;
        return text;
      };
      this.run().then(
        () => {
          const text = held();
          if (this.pty) this.input(text);
        },
        (err: Error) => {
          held();
          this.print(`could not start a shell: ${err.message}\r\n`);
        },
      );
    }
  }

  resize(cols: number, rows: number): void {
    if (this.ended || (cols === this.term.cols && rows === this.term.rows)) return;
    this.term.resize(cols, rows);
    if (this.keys?.open) this.pty?.resize(cols, rows); // by fd too (`PtyInput`)
    this.publish({ type: "size", cols, rows });
  }

  /** Hang up the shell and all it started, kill what will not go, and keep the
   *  last screen. Every process of its session counts, not just the shell's
   *  children: a hung-up shell exits at once and leaves behind whatever ignored
   *  the hangup. */
  async end(): Promise<void> {
    if (this.ended) return this.exited;
    this.ended = true;
    this.keys?.close();
    clearTimeout(this.saveTimer);
    for (const v of [...this.viewers]) this.leave(v);
    await this.settled();
    this.save();
    const pty = this.pty;
    if (pty) {
      pty.resume(); // a held one never reports its exit
      const all = await this.processes();
      // Gone already, its exit just not reported yet: the number is no longer its own.
      const gone = all.length > 0 && !all.some((p) => p.pid === pty.pid);
      const inIt = inTerminal(all, pty.pid);
      if (this.pty === pty && !gone) pty.kill();
      for (const p of inIt) if (p.pid !== pty.pid) signal(p.pid, "SIGHUP");
      const until = Date.now() + HANGUP_GRACE_MS;
      const left = () => this.pty === pty || inIt.some((p) => p.pid !== pty.pid && signal(p.pid, 0));
      while (left() && Date.now() < until) await delay(20);
      if (left() && process.platform !== "win32") {
        // Read again, by pid and start time: a number may have been reused.
        const now = await this.processes();
        const same = now.filter((p) => inIt.some((q) => q.pid === p.pid && q.started === p.started));
        for (const p of withDescendants(now, same)) signal(p.pid, "SIGKILL");
        if (this.pty === pty && now.length === 0) signal(pty.pid, "SIGKILL");
        await Promise.race([this.exited, delay(400)]);
      }
    }
    this.term.dispose();
  }

  private async processes(): Promise<Proc[]> {
    if (process.platform === "win32") return []; // closing the console ends them
    try {
      return await listProcesses();
    } catch (err) {
      this.deps.onError?.("could not list processes; a program that ignores its terminal closing may keep running", err);
      return [];
    }
  }

  private load(): string {
    try {
      return fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.deps.onError?.("could not read a saved terminal screen", err);
      return "";
    }
  }

  private saveSoon(): void {
    if (this.ended) return;
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref();
  }

  private save(): void {
    if (!this.used) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      // Whole-file and renamed, so a crash mid-write keeps the last good one.
      // Private: whatever the shell printed is in it.
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, this.screen.serialize({ excludeAltBuffer: true, excludeModes: true }), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      this.deps.onError?.("could not save a terminal screen", err);
    }
  }
}

/** Every thread's terminal on this server, keyed by conversation id. */
export class TerminalStore {
  private readonly terminals = new Map<string, ThreadTerminal>();
  /** Threads whose last shell is still being ended — a reopen waits for it. */
  private readonly ending = new Map<string, Promise<void>>();
  private closed = false;

  /** Whether each thread's panel is open, as asked so far (`isShown`). */
  private readonly shown = new Map<string, boolean>();
  private readonly doneListeners = new Set<(thread: string) => void>();

  constructor(private readonly deps: TerminalDeps) {}

  private file(thread: string, ext: string): string {
    if (!/^[\w~-]+$/.test(thread)) throw new Error("bad thread id");
    return path.join(this.deps.dir, `${thread}.${ext}`);
  }

  /** Is this thread's panel open? Remembered here and not by the browser, which
   *  has no storage inside the fleet's frame — as an empty file per thread, so
   *  two servers on one data dir cannot overwrite each other's. Asking starts
   *  nothing. */
  isShown(thread: string): boolean {
    let shown = this.shown.get(thread);
    if (shown === undefined) {
      try {
        shown = fs.existsSync(this.file(thread, "open"));
      } catch {
        shown = false;
      }
      this.shown.set(thread, shown);
    }
    return shown;
  }

  setShown(thread: string, shown: boolean): void {
    const file = this.file(thread, "open");
    this.shown.set(thread, shown);
    try {
      if (shown) {
        fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, "", { mode: 0o600 });
      } else fs.rmSync(file, { force: true });
    } catch (err) {
      this.deps.onError?.("could not remember a terminal panel", err);
    }
  }

  /** Hear when the person has exited a thread's shell, which closes its panel
   *  wherever it is open. Returns an unsubscribe. */
  onDone(listener: (thread: string) => void): () => void {
    this.doneListeners.add(listener);
    return () => this.doneListeners.delete(listener);
  }

  private done(thread: string): void {
    this.setShown(thread, false);
    for (const listener of this.doneListeners) listener(thread);
  }

  /** Open a thread's terminal, with a shell running in it: the one it has, or
   *  a new one. Undefined when it was closed meanwhile. Rejects when this
   *  machine cannot run one (no prebuilt PTY for the platform). */
  async open(thread: string, size: { cols: number; rows: number }): Promise<TerminalViewer | undefined> {
    const spawn = await this.loadPty();
    await this.ending.get(thread);
    if (this.closed) return undefined;
    let t = this.terminals.get(thread);
    if (!t) {
      t = new ThreadTerminal(this.file(thread, "ansi"), this.deps, spawn, size, () => this.done(thread));
      this.terminals.set(thread, t);
    } else t.resize(size.cols, size.rows);
    await t.run();
    return this.terminals.get(thread) === t ? t.view() : undefined;
  }

  private async loadPty(): Promise<typeof import("@lydell/node-pty").spawn> {
    try {
      return (await (this.deps.pty ?? (() => import("@lydell/node-pty")))()).spawn;
    } catch (err) {
      this.deps.onError?.("no terminal on this machine", err);
      throw new Error(`no terminal support for ${process.platform}-${process.arch} on this machine; everything else works`);
    }
  }

  leave(thread: string, viewer: TerminalViewer): void {
    viewer.close();
    this.terminals.get(thread)?.leave(viewer);
  }

  /** False when the thread has no terminal open on this server. */
  input(thread: string, data: string): boolean {
    const t = this.terminals.get(thread);
    t?.input(data);
    return t !== undefined;
  }

  resize(thread: string, cols: number, rows: number): boolean {
    const t = this.terminals.get(thread);
    t?.resize(cols, rows);
    return t !== undefined;
  }

  isRunning(thread: string): boolean {
    return this.terminals.get(thread)?.running ?? false;
  }

  /** The thread left the bag (✕): its shell ends, its last screen is kept. */
  close(thread: string): Promise<void> {
    const t = this.terminals.get(thread);
    if (!t) return this.ending.get(thread) ?? Promise.resolve();
    this.terminals.delete(thread);
    const done = t.end().finally(() => this.ending.delete(thread));
    this.ending.set(thread, done);
    return done;
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.terminals.keys()].map((k) => this.close(k)).concat([...this.ending.values()]));
  }
}
