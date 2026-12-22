// @vitest-environment jsdom
/**
 * `renderMarkdown`'s hook (X-05a): agent output is rendered on a page mounted
 * under any prefix, so a root-absolute `href`/`src` — a `file_url` link (D-118),
 * an old attachment link — is made relative, and `<a download>` (ignored inside
 * the fleet's sandboxed frame, where it navigates the frame away) becomes a
 * new-tab link. On a **dedicated** DOMPurify: the shared default copy, which
 * mermaid sanitizes with, must come through untouched.
 */
import { describe, it, expect } from "vitest";
import DOMPurify from "dompurify";
import { renderMarkdown, relativizeSrcset } from "../web/src/markdown";

function parse(html: string): HTMLElement {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
}

describe("renderMarkdown under a prefix", () => {
  it("makes a minted file_url link and image relative", () => {
    const out = parse(
      renderMarkdown("See [the shot](/conversation/cv_1/file/fu_2/0) and ![img](/conversation/cv_1/attachment/e/0)"),
    );
    expect(out.querySelector("a")!.getAttribute("href")).toBe("./conversation/cv_1/file/fu_2/0");
    expect(out.querySelector("img")!.getAttribute("src")).toBe("./conversation/cv_1/attachment/e/0");
    // Resolved against the app's root page under a prefix, it stays inside it.
    expect(new URL(out.querySelector("a")!.getAttribute("href")!, "https://h.example/x/y/").pathname).toBe(
      "/x/y/conversation/cv_1/file/fu_2/0",
    );
  });

  it("leaves absolute, protocol-relative and relative URLs alone", () => {
    const out = parse(renderMarkdown("[a](https://openrouter.ai/keys) [b](//cdn.example/x) [c](notes.md) [d](#top)"));
    expect([...out.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://openrouter.ai/keys",
      "//cdn.example/x",
      "notes.md",
      "#top",
    ]);
  });

  it("strips download and forces a new tab", () => {
    const out = parse(renderMarkdown('<a href="/conversation/c/file/t/0" download="x.png">get it</a>'));
    const a = out.querySelector("a")!;
    expect(a.hasAttribute("download")).toBe(false);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener");
    expect(a.getAttribute("href")).toBe("./conversation/c/file/t/0");
  });

  it("an ordinary link keeps opening where it did", () => {
    const a = parse(renderMarkdown("[x](https://example.com)")).querySelector("a")!;
    expect(a.hasAttribute("target")).toBe(false);
  });

  it("relativizes each srcset candidate and a video poster", () => {
    const out = parse(
      renderMarkdown(
        '<img src="/a.png" srcset="/a.png 1x, /conversation/c/file/t/0 2x, https://cdn.example/b.png 3x">' +
          '<video src="/conversation/c/file/t/1" poster="/conversation/c/file/t/2"></video>',
      ),
    );
    expect(out.querySelector("img")!.getAttribute("srcset")).toBe(
      "./a.png 1x, ./conversation/c/file/t/0 2x, https://cdn.example/b.png 3x",
    );
    const video = out.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("./conversation/c/file/t/1");
    expect(video.getAttribute("poster")).toBe("./conversation/c/file/t/2");
  });

  it("parses srcset like a browser: a data: URL is never split at its comma", () => {
    expect(relativizeSrcset("data:image/png;base64,/9j/4AAQ 1x, /b.png 2x")).toBe(
      "data:image/png;base64,/9j/4AAQ 1x, ./b.png 2x",
    );
    expect(relativizeSrcset("/a.png 1x,/b.png 2x")).toBe("./a.png 1x,./b.png 2x");
    expect(relativizeSrcset("/a.png,, /b.png 2x")).toBe("./a.png,, ./b.png 2x");
    // No whitespace after the comma and no descriptor: the spec reads one URL.
    expect(relativizeSrcset("/a.png,/b.png 2x")).toBe("./a.png,/b.png 2x");
    expect(relativizeSrcset("//cdn.example/a.png 100w")).toBe("//cdn.example/a.png 100w");
  });

  it("still sanitizes", () => {
    const out = renderMarkdown('<a href="javascript:alert(1)">x</a><script>alert(1)</script>');
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("<script");
  });

  it("does not hook the shared default DOMPurify mermaid uses", () => {
    renderMarkdown("[warm](/a)"); // make sure the dedicated instance exists
    expect(DOMPurify.sanitize('<a href="/a" download="f">x</a>')).toBe('<a href="/a" download="f">x</a>');
  });
});
