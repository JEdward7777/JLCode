/**
 * The spend chip's figures (D-33, X-64): a thread's **own** spend and its
 * **total** — own plus every agent under it, recursively, closed ones
 * included. On a root that total is the whole tree; on a sub-agent, its subtree.
 *
 * Pure, so the "one number or two" call and the wording are Tier-0 testable;
 * `App.tsx` only draws what this returns.
 */
import type { CapHit } from "./api";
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
  /** Hover text for this thread's own cap ("/ $X.XX"): what it limits. */
  capTitle: string;
  /** Hover text for the ancestor-cap marker (X-64b): which ancestors' caps
   *  bind this thread too. Null when none does. Never their figures. */
  ancestorHint: string | null;
  /** The chip is red (X-64b): this thread is parked on a cap, or its own cap
   *  is reached — a holder whose total an agent under it pushed over. */
  breach: boolean;
}

/** "root", "root and agent-2", "agent-3, agent-1 and root". */
const listNames = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export function spendFigures(
  slice: Pick<SessionSlice, "spendUsd" | "belowUsd" | "agent" | "capUsd" | "capReached" | "ancestorCaps">,
): SpendFigures {
  const own = slice.spendUsd;
  const total = own + slice.belowUsd;
  const split = usd(own) !== usd(total);
  const sub = !!slice.agent?.parentSessionId;
  const above = slice.ancestorCaps ?? [];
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
    // Caps nest (X-64b): the one shown is this thread's own, and it limits
    // this thread's total — never the root's, unless this is the root.
    capTitle: sub
      ? "This agent's spend cap: it limits this agent and every agent under it"
      : "This thread's spend cap: it limits this thread and every agent under it",
    ancestorHint: sub && above.length > 0 ? `Also limited by a cap on ${listNames(above)}` : null,
    breach: slice.capReached || (slice.capUsd !== null && total >= slice.capUsd),
  };
}

/** The cap holding a park (X-64b): the one the server named, else — a
 *  frame from before it said — this thread's own, against its total. */
function hitOf(slice: Pick<SessionSlice, "id" | "spendUsd" | "belowUsd" | "agent" | "capHit" | "capUsd">): CapHit | null {
  if (slice.capHit) return slice.capHit;
  if (slice.capUsd === null) return null;
  return {
    holder: slice.agent?.name ?? null,
    holderSessionId: slice.id,
    own: true,
    spendUsd: slice.spendUsd + slice.belowUsd,
    capUsd: slice.capUsd,
  };
}

type BannerSlice = Pick<SessionSlice, "id" | "spendUsd" | "belowUsd" | "agent" | "capHit" | "capUsd">;

/** The cap banner's sentence (X-64, X-64b): which cap stopped this thread —
 *  its own, or an ancestor's by name — and that holder's total and cap. */
export function capBannerText(slice: BannerSlice): string {
  const hit = hitOf(slice);
  if (!hit) return "Spend cap reached.";
  const figure = `${usd(hit.spendUsd)} of $${hit.capUsd.toFixed(2)}`;
  if (!hit.own) {
    const who = hit.holder ?? "an ancestor";
    return `Spend cap reached — ${who}'s cap: ${who} and every agent under it have spent ${figure}.`;
  }
  if (slice.belowUsd > 0) return `Spend cap reached — this thread's cap: this thread and its agents have spent ${figure}.`;
  return `Spend cap reached — this thread's cap: ${figure}.`;
}

/** What the banner's raise buttons act on (X-64b): the cap the server named
 *  as stopping this thread — so on a pane an ancestor's cap holds, they raise
 *  **that ancestor's** cap, and say so. Null without a named cap: a guess at
 *  the figures could set a cap *lower* than one just raised. */
export interface CapRaise {
  sessionId: string;
  capUsd: number;
  doubleLabel: string;
  plusLabel: string;
}

export function capRaise(slice: BannerSlice): CapRaise | null {
  const hit = slice.capHit;
  if (!hit) return null;
  const doubled = `$${(hit.capUsd * 2).toFixed(2)}`;
  if (hit.own) return { sessionId: slice.id, capUsd: hit.capUsd, doubleLabel: `Double the cap (${doubled})`, plusLabel: "+ $1.00" };
  const who = hit.holder ?? "the ancestor";
  return {
    sessionId: hit.holderSessionId,
    capUsd: hit.capUsd,
    doubleLabel: `Double ${who}'s cap (${doubled})`,
    plusLabel: `+ $1.00 on ${who}'s cap`,
  };
}
