/**
 * The pull-out terminal's browser logic (X-63, D-131): which keys are the
 * page's, keystrokes up in order, the stream down and its re-opening. No DOM
 * and no xterm in here, so all of it is Tier-0 testable; `TerminalPanel.tsx`
 * is the part that draws, and the server keeps the screen itself.
 */
import { busRetryDelay, type BusDeps, type BusSource } from "./api";

export interface TerminalSize {
  cols: number;
  rows: number;
}

/** What the stream carries (`src/terminal/terminal.ts`). */
export type TerminalFrame =
  | ({ type: "screen"; data: string; running: boolean } & TerminalSize)
  | { type: "data"; data: string }
  | ({ type: "size" } & TerminalSize)
  /** This machine cannot run one; the stream is over. */
  | { type: "error"; message: string };

// ---- keys ------------------------------------------------------------------

export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** F4 and nothing with it: Alt+F4 and the rest are the browser's. */
export function isToggleKey(e: KeyPress): boolean {
  return e.key === "F4" && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
}

/** Ctrl+Shift+C / Ctrl+Shift+V, or Cmd+C / Cmd+V. Plain Ctrl+C and Ctrl+V are
 *  the shell's, always. By `code` as well as `key`: on a non-Latin layout the
 *  key is not "c". */
export function clipboardKey(e: KeyPress): "copy" | "paste" | null {
  const chord = !e.altKey && ((e.ctrlKey && e.shiftKey && !e.metaKey) || (e.metaKey && !e.ctrlKey && !e.shiftKey));
  if (!chord) return null;
  const is = (letter: string) => (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === letter : e.code === `Key${letter.toUpperCase()}`);
  return is("c") ? "copy" : is("v") ? "paste" : null;
}

/** The key row a phone gets, whose own keyboard has none of these. Arrows
 *  depend on a mode the running program sets. */
export const KEY_ROW = ["Esc", "Tab", "Ctrl-C", "↑", "↓"] as const;
export function keyRowData(key: (typeof KEY_ROW)[number], applicationCursorKeys: boolean): string {
  const arrow = applicationCursorKeys ? "\x1bO" : "\x1b[";
  return { Esc: "\x1b", Tab: "\t", "Ctrl-C": "\x03", "↑": `${arrow}A`, "↓": `${arrow}B` }[key];
}

// ---- up --------------------------------------------------------------------

/**
 * Keystrokes to the shell, in order: one request in flight, and what is typed
 * meanwhile goes together in the next.
 *
 * A failed request may still have reached the shell (only the reply was lost),
 * so nothing is sent twice. And what was typed after it is not sent either: the
 * rest of a command whose middle went missing is a different command. The queue
 * stops, says how much is in doubt, and takes no keys until `resume` — by a
 * person who has looked at the line.
 */
export class InputQueue {
  private pending = "";
  private busy = false;
  /** Characters that may not have arrived; 0 while all is well. */
  lost = 0;
  /** Told when `lost` changes. */
  onChange: () => void = () => {};

  constructor(private readonly send: (data: string) => Promise<void>) {}

  push(data: string): void {
    if (this.lost > 0 || !data) return;
    this.pending += data;
    void this.pump();
  }

  resume(): void {
    this.lost = 0;
    this.onChange();
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    while (this.pending) {
      const batch = this.pending;
      this.pending = "";
      try {
        await this.send(batch);
      } catch {
        this.lost = [...batch, ...this.pending].length;
        this.pending = "";
        this.onChange();
      }
    }
    this.busy = false;
  }
}

/** Send only the newest value, one request at a time — a resize or a toggle,
 *  where a stale one arriving last would undo the newer. Failures are dropped:
 *  neither is worth a message, and the next one says it all again. */
export function latestOnly<T>(send: (value: T) => Promise<unknown>): (value: T) => void {
  let next: { value: T } | null = null;
  let busy = false;
  return (value) => {
    next = { value };
    if (busy) return;
    busy = true;
    void (async () => {
      while (next) {
        const { value: v } = next;
        next = null;
        await send(v).catch(() => {});
      }
      busy = false;
    })();
  };
}

/** One `make(id)` per id, kept: hiding a panel and showing it again must find
 *  the same queue, or keys still on their way are overtaken by new ones. */
export function perId<T>(make: (id: string) => T): (id: string) => T {
  const made = new Map<string, T>();
  return (id) => {
    let t = made.get(id);
    if (!t) made.set(id, (t = make(id)));
    return t;
  };
}

// ---- down ------------------------------------------------------------------

const browserDeps = (): BusDeps => ({
  open: (url) => new EventSource(url),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h),
  random: Math.random,
});

/**
 * One thread's terminal stream. Unlike the bus (`openBus`) it never leaves a
 * retry to the browser, which would ask again with the size the *first* request
 * named, and so resize the terminal under whoever has sized it since: every
 * break closes the source and opens a new one, `url()` read afresh. The first
 * frame of each is the whole screen, so nothing needs resuming.
 */
export function openTerminal(
  url: () => string,
  on: { frame: (f: TerminalFrame) => void; down: () => void },
  deps: BusDeps = browserDeps(),
): { close(): void } {
  let es: BusSource | null = null;
  let timer: unknown = null;
  let attempt = 0;
  const close = () => {
    if (timer !== null) deps.clearTimeout(timer);
    timer = null;
    es?.close();
    es = null;
  };
  const open = () => {
    timer = null;
    const src = deps.open(url());
    es = src;
    src.onmessage = (ev) => {
      if (es !== src) return;
      let frame: TerminalFrame;
      try {
        frame = JSON.parse(ev.data) as TerminalFrame;
      } catch {
        return;
      }
      attempt = 0;
      if (frame.type === "error") close(); // asking again gets the same answer
      on.frame(frame);
    };
    src.onerror = () => {
      if (es !== src) return;
      close();
      timer = deps.setTimeout(open, busRetryDelay(attempt++, deps.random));
      on.down();
    };
  };
  open();
  return { close };
}
