/**
 * The spend chip's figures (web/src/spend.ts, X-64, X-64b): own and total, one
 * number when they print the same, what each covers on hover, the ancestor-cap
 * hint, the red state, and which cap the banner names and its buttons raise.
 * Tier-0, pure.
 */
import { describe, it, expect } from "vitest";
import { capBannerText, capRaise, spendFigures } from "../web/src/spend";
import type { AgentInfo, CapHit } from "../web/src/api";

const sub = { name: "agent-1", depth: 1, parentSessionId: "root" } as unknown as AgentInfo;
const root = { name: "root", depth: 0 } as unknown as AgentInfo;
const chip = { capUsd: null, capReached: false, ancestorCaps: [] as string[] };

describe("spendFigures", () => {
  it("collapses to one number when nothing under the thread spent", () => {
    expect(spendFigures({ ...chip, spendUsd: 0.5, belowUsd: 0, agent: null }).split).toBe(false);
    expect(spendFigures({ ...chip, spendUsd: 0.5, belowUsd: 0, agent: sub }).split).toBe(false);
    // Below what the chip prints: still one number.
    expect(spendFigures({ ...chip, spendUsd: 0.5, belowUsd: 0.00001, agent: root }).split).toBe(false);
  });

  it("splits into own and total when agents under it spent", () => {
    const f = spendFigures({ ...chip, spendUsd: 0.5, belowUsd: 0.25, agent: root });
    expect(f).toMatchObject({ own: 0.5, total: 0.75, split: true });
    expect(f.ownTitle).toMatch(/own spend, all branches/);
    expect(f.totalTitle).toMatch(/every agent under it/);
  });

  it("says the cap shown is this thread's own, limiting it and everything under it (X-64b)", () => {
    const s = spendFigures({ ...chip, spendUsd: 0.5, belowUsd: 0, agent: sub }).capTitle;
    expect(s).toMatch(/This agent's spend cap: it limits this agent and every agent under it/);
    expect(s).not.toMatch(/whole agent tree/);
    expect(spendFigures({ ...chip, spendUsd: 0.5, belowUsd: 0, agent: root }).capTitle).toMatch(/limits this thread and every agent under it/);
  });

  it("hints at ancestors' caps by name only, never their figure (X-64b)", () => {
    expect(spendFigures({ ...chip, spendUsd: 0, belowUsd: 0, agent: sub }).ancestorHint).toBeNull();
    expect(spendFigures({ ...chip, ancestorCaps: ["root"], spendUsd: 0, belowUsd: 0, agent: sub }).ancestorHint).toBe(
      "Also limited by a cap on root",
    );
    const two = spendFigures({ ...chip, ancestorCaps: ["agent-1", "root"], spendUsd: 0, belowUsd: 0, agent: sub }).ancestorHint!;
    expect(two).toBe("Also limited by a cap on agent-1 and root");
    expect(two).not.toMatch(/\$/);
  });

  it("is red when parked on a cap, or when its own cap is reached by what is under it (X-64b)", () => {
    expect(spendFigures({ ...chip, spendUsd: 0.1, belowUsd: 0, agent: sub, capReached: true }).breach).toBe(true);
    // The root's own chip, when an agent under it pushed its total over its cap.
    expect(spendFigures({ ...chip, spendUsd: 0.2, belowUsd: 0.9, agent: root, capUsd: 1 }).breach).toBe(true);
    expect(spendFigures({ ...chip, spendUsd: 0.2, belowUsd: 0.5, agent: root, capUsd: 1 }).breach).toBe(false);
  });
});

describe("capBannerText and capRaise (X-64b)", () => {
  const ownHit: CapHit = { holder: "agent-1", holderSessionId: "a1", own: true, spendUsd: 0.5, capUsd: 0.5 };
  const rootHit: CapHit = { holder: "root", holderSessionId: "r", own: false, spendUsd: 1.2, capUsd: 1 };

  it("names this thread's own cap, with its total", () => {
    expect(capBannerText({ id: "a1", spendUsd: 0.5, belowUsd: 0, agent: sub, capHit: ownHit, capUsd: 0.5 })).toBe(
      "Spend cap reached — this thread's cap: $0.5000 of $0.50.",
    );
    expect(capBannerText({ id: "r", spendUsd: 0.4, belowUsd: 0.7, agent: root, capHit: null, capUsd: 1 })).toBe(
      "Spend cap reached — this thread's cap: this thread and its agents have spent $1.1000 of $1.00.",
    );
  });

  it("names an ancestor's cap by its holder, with that holder's figures", () => {
    // The sub-agent's own spend (0.1) and own cap (absent) are not what is quoted.
    expect(capBannerText({ id: "a1", spendUsd: 0.1, belowUsd: 0, agent: sub, capHit: rootHit, capUsd: null })).toBe(
      "Spend cap reached — root's cap: root and every agent under it have spent $1.2000 of $1.00.",
    );
  });

  it("raises the binding cap: this thread's own, or the ancestor's, and says whose", () => {
    expect(capRaise({ id: "a1", spendUsd: 0.5, belowUsd: 0, agent: sub, capHit: ownHit, capUsd: 0.5 })).toEqual({
      sessionId: "a1",
      capUsd: 0.5,
      doubleLabel: "Double the cap ($1.00)",
      plusLabel: "+ $1.00",
    });
    expect(capRaise({ id: "a1", spendUsd: 0.1, belowUsd: 0, agent: sub, capHit: rootHit, capUsd: 3 })).toEqual({
      sessionId: "r",
      capUsd: 1,
      doubleLabel: "Double root's cap ($2.00)",
      plusLabel: "+ $1.00 on root's cap",
    });
    expect(capRaise({ id: "x", spendUsd: 0, belowUsd: 0, agent: null, capHit: null, capUsd: null })).toBeNull();
    // No named cap, no buttons: a guess from the pane's own figures could lower a cap just raised.
    expect(capRaise({ id: "x", spendUsd: 0, belowUsd: 0, agent: null, capHit: null, capUsd: 100 })).toBeNull();
  });
});
