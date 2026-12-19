/**
 * The pane's status line while a read_file wait is in progress (X-69c): what
 * is waited on, for what, and for how long — "waiting on task_3 for
 * /listening on/i · 2m", "waiting on logs/app.log for new lines · 40s",
 * "waiting for report.json to appear · 12s". One line, in the place the
 * working word goes, never a panel of its own; the hover text carries the
 * untruncated version and the deadline. Pure, so it is Tier-0 testable.
 */
import type { WaitView } from "./api";

/** A wait as the slice keeps it: the server's view, with the browser's own
 *  start time in place of the server's elapsed figure (`since`, local epoch
 *  ms), so the count is right whatever the two clocks say. */
export type ActiveWait = Omit<WaitView, "elapsedMs" | "startedAt" | "deadline"> & {
  since: number;
  /** How long the wait was asked to last, or null for "forever". */
  limitMs: number | null;
};

/** Fold a wire view into what the slice keeps, as of `now` (local). */
export function activeWait(v: WaitView, now: number): ActiveWait {
  const limitMs = v.deadline === null ? null : Math.max(0, v.deadline - v.startedAt);
  return {
    kind: v.kind,
    target: v.target,
    ...(v.stream ? { stream: v.stream } : {}),
    patterns: v.patterns ?? [],
    since: now - Math.max(0, v.elapsedMs || 0),
    limitMs,
  };
}

/** Longest a path is shown before its head gives way. */
export const MAX_TARGET = 40;
/** Longest a pattern is shown before its tail gives way. */
export const MAX_PATTERN = 32;

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

/** The first `n` UTF-16 units of `s`, one fewer if the cut would split a
 *  surrogate pair (an emoji). */
function headUnits(s: string, n: number): string {
  return n > 0 && n < s.length && isHigh(s.charCodeAt(n - 1)) && isLow(s.charCodeAt(n)) ? s.slice(0, n - 1) : s.slice(0, n);
}

/** The last `n` UTF-16 units of `s`, one fewer if the cut would split a
 *  surrogate pair. */
function tailUnits(s: string, n: number): string {
  const at = s.length - n;
  return at > 0 && at < s.length && isLow(s.charCodeAt(at)) && isHigh(s.charCodeAt(at - 1)) ? s.slice(at + 1) : s.slice(Math.max(0, at));
}

/** A long path keeps its end — the file name is what tells two logs apart —
 *  cut at a folder boundary where one is near. */
export function shortTarget(target: string, max = MAX_TARGET): string {
  if (target.length <= max) return target;
  const tail = tailUnits(target, max - 1);
  const slash = tail.indexOf("/");
  // Prefer "…/dir/app.log" when the boundary leaves most of the room in use.
  const cut = slash > 0 && slash < tail.length - 8 && slash <= max / 2 ? tail.slice(slash) : tail;
  return `…${cut}`;
}

/** `/source/` or `/source/i`, a long source cut at the end. */
export function showPattern(p: { source: string; caseless: boolean }, max = MAX_PATTERN): string {
  const src = p.source.length > max ? `${headUnits(p.source, max - 1)}…` : p.source;
  return `/${src}/${p.caseless ? "i" : ""}`;
}

/** How long, coarse and short: "12s", "2m", "1h 05m". */
export function showElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function what(w: Pick<ActiveWait, "patterns">, max: number): string {
  return w.patterns.length === 0 ? "new lines" : w.patterns.map((p) => showPattern(p, max)).join(" or ");
}

function subject(w: Pick<ActiveWait, "kind" | "target" | "stream" | "patterns">, full: boolean): string {
  const target = full ? w.target : shortTarget(w.target);
  const max = full ? Infinity : MAX_PATTERN;
  if (w.kind === "appear") {
    const then = w.patterns.length > 0 ? `, then for ${what(w, max)}` : "";
    return `waiting for ${target} to appear${then}`;
  }
  const stream = w.stream ? ` (${w.stream})` : "";
  return `waiting on ${target}${stream} for ${what(w, max)}`;
}

/** The status line itself. */
export function waitStatusText(w: Pick<ActiveWait, "kind" | "target" | "stream" | "patterns">, elapsedMs: number): string {
  return `${subject(w, false)} · ${showElapsed(elapsedMs)}`;
}

/** A wait's length as asked for, exact: "0.5s", "90s" → "1m 30s". */
export function showLimit(ms: number): string {
  const secs = Number((ms / 1000).toFixed(1));
  if (secs < 60) return `${secs}s`;
  const whole = Math.round(secs);
  const m = Math.floor(whole / 60);
  const rest = whole % 60;
  if (m < 60) return rest ? `${m}m ${rest}s` : `${m}m`;
  const mm = m % 60;
  return `${Math.floor(m / 60)}h${mm ? ` ${mm}m` : ""}`;
}

/** The hover text: nothing cut, and when it gives up. */
export function waitStatusTitle(w: ActiveWait): string {
  const limit = w.limitMs === null ? "no time limit (forever)" : `gives up after ${showLimit(w.limitMs)}`;
  return `${subject(w, true)} — ${limit}`;
}
