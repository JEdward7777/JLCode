/**
 * The spend chip's figures (D-33, X-64): a thread's **own** spend and its
 * **total** — own plus every agent under it, recursively, closed ones
 * included. On a root that total is the whole tree; on a sub-agent, its subtree.
 *
 * Pure, so the "one number or two" call and the wording are Tier-0 testable;
 * `App.tsx` only draws what this returns.
 */
import type { SessionSlice } from "./session-state";

/** How the chip prints a figure. Two figures that print the same are one. */
export const usd = (v: number): string => `$${v.toFixed(4)}`;

export interface SpendFigures {
  own: number;
  total: number;
  /** Own and total differ as printed: show both. Otherwise one number (a leaf
   *  agent, or a root that spawned nothing). */
  split: boolean;
  /** What each number covers — its hover text. */
  ownTitle: string;
  totalTitle: string;
  /** Hover text for the cap ("/ $X.XX"): which figure it is measured against. */
  capTitle: string;
}

export function spendFigures(slice: Pick<SessionSlice, "spendUsd" | "belowUsd" | "agent">): SpendFigures {
  const own = slice.spendUsd;
  const total = own + slice.belowUsd;
  const split = usd(own) !== usd(total);
  const sub = !!slice.agent?.parentSessionId;
  return {
    own,
    total,
    split,
    ownTitle: split
      ? "This thread's own spend, all branches"
      : sub
        ? "This agent's spend, all branches (nothing spent under it)"
        : "This thread's spend, all branches (no agents under it)",
    totalTitle: sub ? "This agent plus every agent under it" : "This thread plus every agent under it — the whole tree",
    // Today every member carries the root's cap and it is measured against the
    // whole tree (D-33); on a sub-agent that is more than its own total, so say so.
    capTitle: sub
      ? "Spend cap, measured against the whole agent tree from the root thread down"
      : "Spend cap, measured against this thread plus every agent under it",
  };
}

/** The cap banner's sentence (X-64): the figure the cap was measured against
 *  when it stopped this thread, and what that figure covers. */
export function capBannerText(slice: Pick<SessionSlice, "spendUsd" | "belowUsd" | "agent" | "capSpentUsd" | "capUsd">): string {
  const sub = !!slice.agent?.parentSessionId;
  const spent = slice.capSpentUsd ?? slice.spendUsd + slice.belowUsd;
  const cap = slice.capUsd !== null ? ` / $${slice.capUsd.toFixed(2)}` : "";
  const figure = `${usd(spent)}${cap}`;
  if (sub) return `Spend cap reached — the whole agent tree has spent ${figure}.`;
  if (slice.belowUsd > 0) return `Spend cap reached — this thread and its agents have spent ${figure}.`;
  return `Spend cap reached — ${figure}.`;
}
