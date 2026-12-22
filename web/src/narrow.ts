/**
 * The narrow layout (X-05f, D-128): JLCode on a phone, at the root, under a
 * prefix, or inside the fleet's sandboxed frame — the same page in all three.
 *
 * The layout itself is CSS (`styles.css`, the `max-width: 640px` block): below
 * the breakpoint the session rail becomes a drawer and the topbar folds its
 * secondary controls behind a menu button. What lives here is the little state
 * that CSS cannot hold — whether the drawer is open — and the one number the
 * drawer's button shows, so both are Tier-0 testable without a browser.
 *
 * Neither is persisted. A drawer that reopens itself on the next load would
 * cover the transcript you came back to read, and inside the fleet's frame
 * `localStorage` throws anyway (D-127) — there is nothing to tolerate if
 * nothing is stored.
 */
import { attentionOf } from "./attention";
import type { SessionSlice } from "./session-state";

/** The breakpoint, in CSS pixels: at or below it the narrow layout applies.
 *  Phones in portrait (360–430) and a fleet frame on a phone sit well under it;
 *  a tablet in portrait (768+) and every desktop window keep the desktop layout,
 *  rail and all. `styles.css` states the same number in its media queries — a
 *  test holds the two together. */
export const NARROW_MAX_PX = 640;

/** The rail's element id — what the drawer button's `aria-controls` names. */
export const RAIL_ID = "session-rail";

/** What can happen to the rail drawer. `picked` is a choice made *in* the
 *  drawer that moves the pane (focus a session, open a history peek, start a new
 *  one): the drawer has done its job and gets out of the way. Renaming, closing
 *  or deleting a row is not a pick — the drawer stays, so the next row is one
 *  tap away. `widened` is the window growing past the breakpoint (a rotate, a
 *  resize): the drawer shuts, so a stale flag cannot reopen it — or leave the
 *  pane inert — the next time the window narrows. */
export type RailDrawerEvent = "toggle" | "close" | "picked" | "escape" | "widened";

/** The drawer's next state. On a wide screen the flag is inert — CSS ignores it
 *  — so the same reducer runs everywhere and a window resized across the
 *  breakpoint simply shows whatever the flag already says. */
export function railDrawerStep(open: boolean, event: RailDrawerEvent): boolean {
  switch (event) {
    case "toggle":
      return !open;
    case "close":
    case "picked":
    case "escape":
    case "widened":
      return false;
  }
}

/** How many *other* live sessions are waiting on you — the count on the
 *  drawer's button, since a hidden rail can no longer show its amber dots.
 *  "Waiting" is attention short of a plain landed turn: an approval, a
 *  question, a pause, a fault, a cap. An idle session is not counted — every
 *  finished thread is idle, and a badge that is always lit says nothing. The
 *  session in view is not counted either: its card is already in front of you. */
export function railWaitingCount(sessions: readonly SessionSlice[], focusedId: string | null): number {
  let n = 0;
  for (const s of sessions) {
    if (s.id === focusedId) continue;
    const why = attentionOf(s);
    if (why !== null && why !== "idle") n++;
  }
  return n;
}

/** Where typing happens — and with it, a field's own Escape. A checkbox is not
 *  one: Tab lands on the rail's "all folders" box, and Escape there must still
 *  shut the drawer. */
export const TEXT_ENTRY =
  "textarea, select, [contenteditable='true'], input:not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit'])";

/** Should this Escape shut the drawer? Not when a text field has it: Escape in
 *  the rail's rename box cancels the rename and the drawer stays, and a handler
 *  that already consumed the key (`defaultPrevented`) keeps it. */
export function escapeClosesRail(target: { closest?: (sel: string) => unknown } | null, defaultPrevented: boolean): boolean {
  if (defaultPrevented) return false;
  return !target?.closest?.(TEXT_ENTRY);
}

/** Where focus goes when the drawer opens, first match wins: the card of what
 *  the pane shows — the history row while a history peek is up (its live card
 *  may still be marked focused behind it), else the live session's card — and
 *  failing both, `+ New`, the first thing in the drawer worth landing on. */
export function railFocusOnOpen(peekUp: boolean): readonly string[] {
  return peekUp ? [".rail-item.history.focused", ".rail-new"] : [".rail-item.focused", ".rail-new"];
}

/** After ✕ closes the live card that stood at `closedAt`, which of the
 *  `remaining` cards takes focus: the one that moved up into its place, else
 *  the new last one; `-1` when none is left (focus `+ New` instead). */
export function railRefocusIndex(closedAt: number, remaining: number): number {
  if (remaining <= 0) return -1;
  return Math.min(Math.max(closedAt, 0), remaining - 1);
}
