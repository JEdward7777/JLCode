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
import coreJs from "../public/core.js?raw";
import busyJs from "../public/busy.js?raw";
import indexHtml from "../public/index.html?raw";
import { SANDBOX } from "../src/http";
import wrangler from "../wrangler.jsonc?raw";

describe("static assets", () => {
  it("_headers forbids framing every static page", () => {
    const lines = headers.split("\n").map((l) => l.trim());
    const at = lines.indexOf("/*");
    expect(at).toBeGreaterThanOrEqual(0);
    const block = lines.slice(at + 1).filter((l) => l && !l.startsWith("#"));
    expect(block).toEqual(expect.arrayContaining(["X-Frame-Options: DENY", "Referrer-Policy: same-origin"]));
    const csp = block.find((l) => l.startsWith("Content-Security-Policy: "))!;
    const directives = csp.slice("Content-Security-Policy: ".length).split(";").map((d) => d.trim());
    expect(directives).toEqual(
      expect.arrayContaining(["frame-ancestors 'none'", "script-src 'self'", "style-src 'self'", "frame-src 'self'", "object-src 'none'", "base-uri 'none'"]),
    );
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
  });

  it("the static pages need nothing the CSP forbids: no inline script or style", () => {
    for (const html of [indexHtml, pairHtml]) {
      expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
      for (const tag of html.match(/<script[^>]*>/g) ?? []) expect(tag).toMatch(/\ssrc="\/[a-z]+\.js"/);
    }
    expect(indexHtml).toContain('<script type="module" src="/app.js"></script>');
  });

  it("the fleet page frames instances with exactly the relay's sandbox (§9)", () => {
    const attr = /const SANDBOX = "([^"]+)";/.exec(appJs)?.[1];
    expect(`sandbox ${attr}`).toBe(SANDBOX);
    expect(attr).not.toMatch(/allow-same-origin|allow-top-navigation/);
    expect(appJs).toContain('allow: "clipboard-write; autoplay"');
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
    for (const src of [pairJs, appJs, coreJs, busyJs].map(code)) {
      expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe|DOMParser|srcdoc/);
    }
    for (const src of [pairJs, appJs].map(code)) expect(src).toContain("textContent");
  });

  it("the busy page's script follows only a sign-in link, at most a few times per tab", () => {
    // A classic script (the page loads it without type=module): no export/import.
    expect(busyJs).not.toMatch(/^\s*(export|import)\s/m);
    expect(busyJs).toContain('href.startsWith("/auth/github")');
    expect(busyJs).toMatch(/const MAX_AUTO = [1-5];/);
    expect(busyJs).toContain("textContent");
  });
});
