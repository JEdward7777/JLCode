// @vitest-environment jsdom
/**
 * The rail drawer's Escape guard (X-05f, D-128) — `escapeClosesRail` in
 * `web/src/narrow.ts`, against real elements so the real `TEXT_ENTRY` selector
 * is what decides. Escape in a text field is the field's (the rail's rename box
 * cancels the rename and the drawer stays); anywhere else — a card, a button, a
 * checkbox Tab happened to land on — it shuts the drawer.
 *
 * Tier-0: jsdom, no React.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { escapeClosesRail } from "../web/src/narrow";

/** Build `html` inside a rail-shaped container and return its first element's
 *  innermost descendant (or itself) — the thing a keydown would target. */
function target(html: string): Element {
  document.body.innerHTML = `<aside id="session-rail"><div class="rail-item" role="button" tabindex="0">${html}</div></aside>`;
  let el = document.querySelector(".rail-item")!.firstElementChild!;
  while (el.firstElementChild) el = el.firstElementChild;
  return el;
}

describe("Escape and the rail drawer (escapeClosesRail)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("is the field's in a text input — with no type, or type=text", () => {
    expect(escapeClosesRail(target(`<input class="rail-rename">`), false)).toBe(false);
    expect(escapeClosesRail(target(`<input type="text">`), false)).toBe(false);
    expect(escapeClosesRail(target(`<input type="search">`), false)).toBe(false);
  });

  it("is the field's in a textarea, a select, or an editable region (and anything inside one)", () => {
    expect(escapeClosesRail(target(`<textarea></textarea>`), false)).toBe(false);
    expect(escapeClosesRail(target(`<select><option>a</option></select>`), false)).toBe(false);
    expect(escapeClosesRail(target(`<div contenteditable="true"><span>typed</span></div>`), false)).toBe(false);
  });

  it("shuts the drawer from a checkbox or radio — Tab lands on the rail's \"all folders\" box", () => {
    expect(escapeClosesRail(target(`<input type="checkbox">`), false)).toBe(true);
    expect(escapeClosesRail(target(`<input type="radio">`), false)).toBe(true);
  });

  it("shuts the drawer from a card, a button, or the page itself", () => {
    expect(escapeClosesRail(target(`<button class="rail-close">✕</button>`), false)).toBe(true);
    expect(escapeClosesRail(document.querySelector(".rail-item"), false)).toBe(true);
    expect(escapeClosesRail(document.body, false)).toBe(true);
    expect(escapeClosesRail(null, false)).toBe(true);
  });

  it("leaves an Escape another handler already consumed alone", () => {
    expect(escapeClosesRail(target(`<button>x</button>`), true)).toBe(false);
  });
});
