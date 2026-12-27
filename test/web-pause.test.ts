/** X-21: recovering from an approve/answer POST that failed. Tier 0. */
import { describe, it, expect } from "vitest";
import { ApiError, type ApprovalRequest, type SessionState } from "../web/src/api";
import { afterFailedDecision } from "../web/src/pause";
import { newSlice, restorePause } from "../web/src/session-state";

const req = (id: string): ApprovalRequest => ({ id, tool: "run_command", kind: "command", args: {}, reason: "policy" });
const dropped = new TypeError("Failed to fetch");
const refused = new ApiError("that approval request is no longer pending", 409, { code: "stale-request" });
const state = (s: Partial<SessionState>) => s as SessionState;

describe("afterFailedDecision", () => {
  it("still pending: not applied, and the note goes back", () => {
    const r = afterFailedDecision(dropped, "approval", "a1", state({ status: "awaiting-approval", approvalRequest: req("a1") }));
    expect(r.returnText).toBe(true);
    expect(r.notice).toContain("not applied");
  });

  it("landed with the reply lost: says so, and keeps the note out of the composer", () => {
    const r = afterFailedDecision(dropped, "approval", "a1", state({ status: "running" }));
    expect(r.returnText).toBe(false);
    expect(r.notice).toContain("no longer waiting");
    expect(r.notice).not.toContain("different request");
  });

  it("the next request of the batch is announced as a different one", () => {
    const next = state({ status: "awaiting-approval", approvalRequest: req("a2") });
    expect(afterFailedDecision(dropped, "approval", "a1", next).notice).toContain("different request");
    const r = afterFailedDecision(refused, "approval", "a1", next);
    expect(r.notice).toContain("different request");
    expect(r.returnText).toBe(true);
  });

  it("the re-read failed too: claims nothing it cannot know, and loses no text", () => {
    const r = afterFailedDecision(dropped, "answer", "q1", null);
    expect(r.notice).toContain("may not have arrived");
    expect(r.returnText).toBe(true);
  });
});

describe("restorePause", () => {
  it("puts the card back while the session is still known to be paused on it", () => {
    const s = restorePause({ ...newSlice("s1"), status: "awaiting-approval", working: true }, { approval: req("a1") });
    expect(s.pendingApproval?.id).toBe("a1");
    expect(s.working).toBe(false);
  });

  it("leaves a session that moved on, or shows another card, alone", () => {
    const moved = { ...newSlice("s1"), status: "running" };
    expect(restorePause(moved, { approval: req("a1") })).toBe(moved);
    const other = { ...newSlice("s1"), status: "awaiting-approval", pendingApproval: req("a2") };
    expect(restorePause(other, { approval: req("a1") })).toBe(other);
  });
});
