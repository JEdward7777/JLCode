/**
 * The static pages (settled design §3, §7, §9). The test runtime does not
 * serve Workers static assets, so the files are checked as text here and their
 * serving (`_headers`, `/pair`, no SPA fallback) is checked against
 * `wrangler dev` by the interop run.
 */
import { describe, it, expect } from "vitest";
import headers from "../public/_headers?raw";
import pairHtml from "../public/pair.html?raw";
import pairJs from "../public/pair.js?raw";
import appJs from "../public/app.js?raw";
import wrangler from "../wrangler.jsonc?raw";

describe("static assets", () => {
  it("_headers forbids framing every static page", () => {
    const lines = headers.split("\n").map((l) => l.trim());
    const at = lines.indexOf("/*");
    expect(at).toBeGreaterThanOrEqual(0);
    const block = lines.slice(at + 1).filter((l) => l && !l.startsWith("#"));
    expect(block).toEqual(
      expect.arrayContaining([
        "Content-Security-Policy: frame-ancestors 'none'",
        "X-Frame-Options: DENY",
        "Referrer-Policy: same-origin",
      ]),
    );
  });

  it("wrangler.jsonc pins no SPA fallback and the SQLite DO migration, and holds no secret", () => {
    expect(wrangler).toMatch(/"not_found_handling":\s*"none"/);
    expect(wrangler).toMatch(/"new_sqlite_classes":\s*\[\s*"Person",\s*"Pairing"\s*\]/);
    expect(wrangler).not.toMatch(/"(SESSION_SECRET|GITHUB_CLIENT_SECRET|GITHUB_CLIENT_ID|DEV_SIGNIN)"\s*:/);
    // Deliberate exact pins: Joshua's call (D-126) is open sign-up with the guard
    // on at 8 h. Changing the shipped config means changing this test with it.
    expect(wrangler).toMatch(/^\s*"ALLOWED_GITHUB_IDS":\s*"\*"/m);
    expect(wrangler).toMatch(/^\s*"GUARD_HOURS_PER_DAY":\s*"8"/m);
  });

  it("the pairing page takes the code typed, never from the URL", () => {
    for (const src of [pairJs, pairHtml]) {
      expect(src).not.toMatch(/location\.(search|hash)|URLSearchParams|searchParams/);
    }
    expect(pairJs).toContain('$("code").value');
  });

  it("machine-supplied text is rendered as text only", () => {
    const code = (src: string) => src.replace(/\/\/.*$/gm, "");
    for (const src of [pairJs, appJs].map(code)) {
      expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
      expect(src).toContain("textContent");
    }
  });
});
