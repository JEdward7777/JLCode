/**
 * The instance's status summary for the fleet (X-05b, settled design §6): what
 * a fleet tab's badge is drawn from. Built from `manager.list()`, mirroring
 * `attentionOf` in `web/src/attention.ts` (minus `idle`) so the fleet badge and
 * the tab's own blip agree on what "wants you" means.
 *
 * **No titles, text or paths leave the machine** — only counts and closed-enum
 * reasons. `title` is null for JLCode (D-122 (g)).
 */
import type { SessionManager } from "../session/manager.js";
import type { Session } from "../session/session.js";
import { AWAITING_KINDS, MAX_AWAITING, type AwaitingKind, type StatusFrame } from "./protocol.js";

/** A summary without its timestamp — what "did anything change?" compares. */
export type StatusCore = Omit<StatusFrame, "lastActivity">;

/** The one demand a session puts on a person, or null — `attentionOf`'s order. */
export function awaitingOf(s: Session): AwaitingKind | null {
  if (s.awaitingPersistence || s.status === "awaiting-persistence") return "fault";
  if (s.status === "awaiting-approval") return "approval";
  // A sub-agent's question to its parent agent is the parent's to answer (P9d).
  if (s.status === "awaiting-input") return s.asksParent ? null : "input";
  if (s.status === "awaiting-compaction") return "compaction";
  if (s.status === "awaiting-continue") return "continue";
  if (s.capHit !== null) return "cap";
  return null;
}

export function summarize(manager: SessionManager, version: string): StatusCore {
  const awaiting: AwaitingKind[] = [];
  let busy = false;
  let sessions = 0;
  let agents = 0;
  for (const s of manager.list()) {
    if (s.status === "running" || s.status === "queued") busy = true;
    if (s.agentInfo?.parentSessionId) agents++;
    else sessions++;
    const reason = awaitingOf(s);
    if (reason) awaiting.push(reason);
  }
  awaiting.sort((a, b) => AWAITING_KINDS.indexOf(a) - AWAITING_KINDS.indexOf(b));
  return {
    t: "status",
    kind: "jlcode",
    busy,
    awaiting: awaiting.slice(0, MAX_AWAITING),
    title: null,
    jlcode: { sessions, agents, version },
  };
}

export function sameStatus(a: StatusCore | undefined, b: StatusCore): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}
