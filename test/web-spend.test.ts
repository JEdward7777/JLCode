/**
 * The spend chip's figures (web/src/spend.ts, X-64): own and total, one number
 * when they print the same, what each covers on hover, and what the cap
 * banner quotes. Tier-0, pure.
 */
import { describe, it, expect } from "vitest";
import { capBannerText, spendFigures } from "../web/src/spend";
import type { AgentInfo } from "../web/src/api";

const sub = { name: "agent-1", depth: 1, parentSessionId: "root" } as unknown as AgentInfo;
const root = { name: "root", depth: 0 } as unknown as AgentInfo;

describe("spendFigures", () => {
  it("collapses to one number when nothing under the thread spent", () => {
    expect(spendFigures({ spendUsd: 0.5, belowUsd: 0, agent: null }).split).toBe(false);
    expect(spendFigures({ spendUsd: 0.5, belowUsd: 0, agent: sub }).split).toBe(false);
    // Below what the chip prints: still one number.
    expect(spendFigures({ spendUsd: 0.5, belowUsd: 0.00001, agent: root }).split).toBe(false);
  });

  it("splits into own and total when agents under it spent", () => {
    const f = spendFigures({ spendUsd: 0.5, belowUsd: 0.25, agent: root });
    expect(f).toMatchObject({ own: 0.5, total: 0.75, split: true });
    expect(f.ownTitle).toMatch(/own spend, all branches/);
    expect(f.totalTitle).toMatch(/every agent under it/);
  });

  it("says on a sub-agent that the cap measures the whole tree, today", () => {
    expect(spendFigures({ spendUsd: 0.5, belowUsd: 0, agent: sub }).capTitle).toMatch(/whole agent tree/);
    expect(spendFigures({ spendUsd: 0.5, belowUsd: 0, agent: root }).capTitle).toMatch(/this thread plus every agent/);
  });
});

describe("capBannerText", () => {
  it("quotes the figure the cap measured, not the thread's own", () => {
    const t = capBannerText({ spendUsd: 0.1, belowUsd: 0, agent: sub, capSpentUsd: 1.2, capUsd: 1 });
    expect(t).toBe("Spend cap reached — the whole agent tree has spent $1.2000 / $1.00.");
  });

  it("on a root with agents names them; alone, just the figure", () => {
    expect(capBannerText({ spendUsd: 0.4, belowUsd: 0.7, agent: root, capSpentUsd: 1.1, capUsd: 1 })).toBe(
      "Spend cap reached — this thread and its agents have spent $1.1000 / $1.00.",
    );
    expect(capBannerText({ spendUsd: 1.05, belowUsd: 0, agent: null, capSpentUsd: null, capUsd: 1 })).toBe("Spend cap reached — $1.0500 / $1.00.");
  });
});
