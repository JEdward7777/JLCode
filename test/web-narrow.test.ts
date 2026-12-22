/**
 * The narrow layout (X-05f, D-128) — `web/src/narrow.ts` and the `styles.css`
 * block it pairs with.
 *
 * The layout is CSS, which no Tier-0 test can render; what is asserted here is
 * the state CSS cannot hold (the rail drawer's flag and its button's count) and
 * the invariants that keep the CSS honest without a browser: one breakpoint,
 * stated once in each language and equal; the narrow-only pieces hidden above
 * it, so the desktop layout is untouched; inputs at 16px below it, so iOS does
 * not zoom on focus. How it *looks* was checked in a real browser at 390×844,
 * 360×740 and 1280×800, at the root, under a prefix and through the fleet
 * frame — VISUAL-LOG "X-05f".
 *
 * Tier-0: pure functions and a source read, no DOM, no React.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  NARROW_MAX_PX,
  railFocusOnOpen,
  railRefocusIndex,
  RAIL_ID,
  railDrawerStep,
  railWaitingCount,
} from "../web/src/narrow";
import { fitModelLabel, MODEL_CHIP_CHARS, MODEL_CHIP_SHORT_CHARS } from "../web/src/model-label";
import { newSlice, type SessionSlice } from "../web/src/session-state";

const CSS = fs.readFileSync(new URL("../web/src/styles.css", import.meta.url), "utf8");

/** A slice in whatever shape the case needs. */
function slice(id: string, patch: Partial<SessionSlice> = {}): SessionSlice {
  return { ...newSlice(id), ...patch };
}
const approval = { id: "a1", tool: "run_command", kind: "command", args: {}, reason: "policy" } as SessionSlice["pendingApproval"];
const ask = { id: "q1", question: "which one?" } as unknown as SessionSlice["pendingAsk"];

/** The body of the one `@media (max-width: …)` block, by brace matching. */
function narrowBlock(): string {
  const at = CSS.indexOf(`@media (max-width: ${NARROW_MAX_PX}px)`);
  expect(at).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = CSS.indexOf("{", at); i < CSS.length; i++) {
    if (CSS[i] === "{") depth++;
    else if (CSS[i] === "}" && --depth === 0) return CSS.slice(at, i + 1);
  }
  throw new Error("unterminated @media block");
}

describe("the rail drawer (railDrawerStep)", () => {
  it("starts shut and toggles open and shut", () => {
    expect(railDrawerStep(false, "toggle")).toBe(true);
    expect(railDrawerStep(true, "toggle")).toBe(false);
  });

  it("shuts on a pick, the scrim, Escape or the window widening — and stays shut if it already was", () => {
    for (const e of ["picked", "close", "escape", "widened"] as const) {
      expect(railDrawerStep(true, e)).toBe(false);
      expect(railDrawerStep(false, e)).toBe(false);
    }
  });
});

describe("the drawer's focus rules", () => {
  // Escape's field guard (`escapeClosesRail`) runs against real elements in
  // web-narrow-dom.test.ts, so the real `TEXT_ENTRY` selector is what is tested.

  it("focus lands on the card of what the pane shows, else on + New", () => {
    expect(railFocusOnOpen(false)).toEqual([".rail-item.focused", ".rail-new"]);
    // A history peek is up: its row, not the live card still marked behind it.
    expect(railFocusOnOpen(true)).toEqual([".rail-item.history.focused", ".rail-new"]);
  });

  it("after ✕ closes a card, focus goes to the one that took its place, else the one above", () => {
    expect(railRefocusIndex(1, 3)).toBe(1); // the next card moved up into slot 1
    expect(railRefocusIndex(2, 2)).toBe(1); // the last card closed: the one above it
    expect(railRefocusIndex(0, 1)).toBe(0);
    expect(railRefocusIndex(-1, 2)).toBe(0); // focus was not on a card: the first
  });

  it("…and to + New when no live card is left", () => {
    expect(railRefocusIndex(0, 0)).toBe(-1);
  });

  it("the drawer button names the rail it controls", () => {
    const app = fs.readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
    expect(app).toMatch(/<aside className="rail" id=\{RAIL_ID\}>/);
    expect(app).toMatch(/aria-controls=\{RAIL_ID\}/);
    expect(RAIL_ID).toBe("session-rail");
  });
});

describe("the drawer button's count (railWaitingCount)", () => {
  it("counts the other sessions that are waiting on you", () => {
    const sessions = [
      slice("a"),
      slice("b", { pendingApproval: approval }),
      slice("c", { pendingAsk: ask }),
      slice("d", { capReached: true }),
    ];
    expect(railWaitingCount(sessions, "a")).toBe(3);
  });

  it("leaves out the session in view — its card is already in front of you", () => {
    const sessions = [slice("a", { pendingApproval: approval }), slice("b", { pendingAsk: ask })];
    expect(railWaitingCount(sessions, "a")).toBe(1);
    expect(railWaitingCount(sessions, null)).toBe(2);
  });

  it("does not count a turn that simply landed, or one still working", () => {
    // Every finished thread is idle; a badge that is always lit says nothing.
    expect(railWaitingCount([slice("a"), slice("b"), slice("c", { working: true })], null)).toBe(0);
  });

  it("does not count a sub-agent's question to its parent agent", () => {
    const toParent = { ...ask, to: "parent" } as SessionSlice["pendingAsk"];
    expect(railWaitingCount([slice("a", { pendingAsk: toParent })], null)).toBe(0);
  });

  it("is zero with no sessions", () => {
    expect(railWaitingCount([], null)).toBe(0);
  });
});

describe("the breakpoint in styles.css", () => {
  it("is the one width-based media query, and it equals NARROW_MAX_PX", () => {
    const widths = [...CSS.matchAll(/@media[^{]*\((?:max|min)-width:\s*(\d+)px\)/g)].map((m) => Number(m[1]));
    expect(widths).toEqual([NARROW_MAX_PX]);
  });

  it("hides the narrow-only pieces outside the block, so the desktop layout is unchanged", () => {
    const outside = CSS.slice(0, CSS.indexOf(`@media (max-width: ${NARROW_MAX_PX}px)`));
    const hidden = /((?:\.[\w-]+,\s*)*\.[\w-]+)\s*\{\s*display:\s*none;\s*\}\s*$/.exec(outside.trimEnd() + "\n")?.[1] ?? "";
    for (const cls of [".rail-toggle", ".rail-scrim", ".topbar-more", ".topbar-break", ".model-chip-short", ".empty-pane-rail"]) {
      expect(hidden, `${cls} must be display:none above the breakpoint`).toContain(cls);
    }
  });

  it("sets text inputs to 16px inside the block (iOS zooms on focus below that)", () => {
    const block = narrowBlock();
    const rule = /([^{}]*\btextarea[^{}]*)\{[^}]*font-size:\s*16px/.exec(block);
    expect(rule, "a rule covering textarea at 16px").not.toBeNull();
    for (const sel of ["select", ".composer textarea", ".ask .free", ".field input", ".mm-field input[type=\"text\"]"]) {
      expect(rule![1]).toContain(sel);
    }
  });

  it("turns the rail into a fixed drawer only inside the block", () => {
    const block = narrowBlock();
    expect(block).toMatch(/\.rail\s*\{[^}]*position:\s*fixed/);
    expect(block).toMatch(/\.app-shell\.rail-open \.rail\s*\{/);
    const outside = CSS.replace(block, "");
    expect(outside).not.toMatch(/\.rail\s*\{[^}]*position:\s*fixed/);
  });
});

describe("H-48: a long unbroken word never scrolls the transcript sideways", () => {
  it("lets a bubble break anywhere, and caps the user bubble against the row, not itself", () => {
    expect(CSS).toMatch(/\.bubble\s*\{[^}]*overflow-wrap:\s*anywhere/);
    // The cap on `.msg-inner` (a percentage of the full-width row): on the bubble
    // inside a shrink-to-fit column it was cyclic, and "todo:" wrapped as "tod / o:".
    expect(CSS).toMatch(/\.msg\.user \.msg-inner\s*\{[^}]*max-width:\s*85%/);
    expect(CSS).toMatch(/\.msg\.user \.bubble\s*\{[^}]*max-width:\s*100%/);
  });

  it("keeps code blocks scrolling within themselves", () => {
    expect(CSS).toMatch(/\.markdown pre\s*\{[^}]*overflow-x:\s*auto/);
  });

  it("keeps tables whole — they opt out of `anywhere` and scroll within themselves", () => {
    // Without the opt-out a table that fits splits `another_long_identifier_value` mid-word.
    const rule = /\.markdown table\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? "";
    expect(rule).toMatch(/display:\s*block/);
    expect(rule).toMatch(/width:\s*max-content/);
    expect(rule).toMatch(/overflow-x:\s*auto/);
    expect(rule).toMatch(/overflow-wrap:\s*normal/);
    expect(rule).toMatch(/max-width:\s*100%/);
  });

  it("wraps an ask option's long token inside its pill (live button and answered record alike)", () => {
    const rule = [...CSS.matchAll(/(?:^|\n)\.opt\s*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
    expect(rule).toMatch(/max-width:\s*100%/);
    expect(rule).toMatch(/min-width:\s*0/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

describe("the chip's short label (MODEL_CHIP_SHORT_CHARS)", () => {
  it("is shorter than the desktop budget", () => {
    expect(MODEL_CHIP_SHORT_CHARS).toBeLessThan(MODEL_CHIP_CHARS);
  });

  it("still elides from the front, so the tail that names the variant survives", () => {
    for (const id of ["anthropic/claude-opus-5:online", "openai/gpt-4o-mini", "peek/model", "deepseek/deepseek-r1"]) {
      const short = fitModelLabel(id, MODEL_CHIP_SHORT_CHARS);
      expect(short.length).toBeLessThanOrEqual(MODEL_CHIP_SHORT_CHARS);
      expect(id.endsWith(short.replace(/^.*…/, ""))).toBe(true);
    }
    expect(fitModelLabel("anthropic/claude-opus-5:online", MODEL_CHIP_SHORT_CHARS)).toMatch(/:online$/);
    expect(fitModelLabel("peek/model", MODEL_CHIP_SHORT_CHARS)).toBe("peek/model");
  });
});
