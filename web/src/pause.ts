/**
 * After an approve/answer POST failed (X-21): what is true now, and what to say.
 *
 * A failed request is ambiguous — it may never have arrived, or it landed and
 * only the reply was lost — so the browser re-reads the settled state and this
 * decides from it. Pure, so the wording and the "was it applied?" call are
 * Tier-0 testable.
 */
import { ApiError, type SessionState } from "./api";

export interface FailedDecision {
  /** What the notice says. */
  notice: string;
  /** Text sent with the decision goes back to the composer. False only when the
   *  decision looks to have landed, taking the text into the thread with it; not
   *  knowing gives it back, since a spare draft costs less than a lost one. */
  returnText: boolean;
}

/**
 * `state` is the re-read settled state, or null when that failed too. The next
 * request of a batch must never read as the retry of the one that just failed:
 * the reflex click would approve something unread.
 */
export function afterFailedDecision(
  err: unknown,
  what: "approval" | "answer",
  requestId: string,
  state: SessionState | null,
): FailedDecision {
  const why = err instanceof Error ? err.message : String(err);
  const refused = err instanceof ApiError && err.status < 500;
  if (!state) return { notice: `Your ${what} may not have arrived: ${why}`, returnText: true };
  const now = what === "approval" ? state.approvalRequest : state.question;
  if (now?.id === requestId) return { notice: `Your ${what} was not applied: ${why}`, returnText: true };
  const fate = refused
    ? `Your ${what} was not applied: ${why}`
    : `The connection failed (${why}), but the request you responded to is no longer waiting.`;
  const next = state.approvalRequest || state.question ? " What is on screen now is a different request: read it before deciding." : "";
  return { notice: fate + next, returnText: refused };
}
