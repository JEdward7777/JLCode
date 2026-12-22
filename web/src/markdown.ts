/**
 * Markdown → sanitized HTML for assistant messages, plus rich rendering (P5d,
 * §11). `marked` renders, DOMPurify scrubs — the agent's output is untrusted
 * content on a page that will later be auth'd/remote (P5f), so we sanitize from
 * the start. Inline images are allowed (http/https/data); ```mermaid fences are
 * left as `<code class="language-mermaid">` markers and turned into diagrams
 * after mount by `renderMermaid` (the real mermaid library, lazy-loaded so a
 * diagram-free page never pays for it).
 */
import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({ gfm: true, breaks: true });

/**
 * Root-absolute → document-relative (X-05a). JLCode is mounted under whatever
 * prefix its host gives it, and the page is always the app's root, so `./x`
 * reaches this JLCode where `/x` would reach the host's root instead. In agent
 * output a URL with a single leading slash can only ever have meant "this
 * JLCode" — `file_url` links (D-118) and old attachment links alike — so the
 * rule is general, not a `/conversation/` special case. `//host` and `/\host`
 * are other hosts, as a browser reads them, and are left alone. Leading
 * whitespace is skipped the way a browser skips it.
 */
export function relativize(url: string): string {
  const u = url.replace(/^[\u0000-\u0020]+/, "");
  return u.startsWith("/") && u[1] !== "/" && u[1] !== "\\" ? "." + u : url;
}

/** `relativize` over every candidate URL of a `srcset`, parsed the way the HTML
 *  spec splits one: a URL is a run of non-whitespace (trailing commas end the
 *  candidate), then descriptors up to a comma outside parentheses. A plain
 *  split on commas would cut a `data:` URL apart and could "relativize" a piece
 *  of its base64 that happens to start with `/`. */
export function relativizeSrcset(srcset: string): string {
  let out = "";
  let i = 0;
  while (i < srcset.length) {
    const lead = /^[\s,]*/.exec(srcset.slice(i))![0];
    out += lead;
    i += lead.length;
    if (i >= srcset.length) break;
    let url = /^\S+/.exec(srcset.slice(i))![0];
    i += url.length;
    const commas = /,+$/.exec(url)?.[0] ?? "";
    url = url.slice(0, url.length - commas.length);
    out += relativize(url) + commas;
    if (commas) continue;
    let depth = 0;
    while (i < srcset.length) {
      const ch = srcset[i]!;
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) break;
      out += ch;
      i++;
    }
  }
  return out;
}

/** One `afterSanitizeAttributes` pass: links and sources made relative, and
 *  `download` traded for a new tab — inside a sandboxed frame (the fleet relay)
 *  `<a download>` is ignored and navigates the frame away instead, while a new
 *  tab gets the file through its `Content-Disposition` either way. */
function rewriteNode(node: Element): void {
  const set = node.getAttribute("srcset");
  if (set !== null) {
    const next = relativizeSrcset(set);
    if (next !== set) node.setAttribute("srcset", next);
  }
  for (const attr of ["href", "src", "xlink:href", "poster"]) {
    const v = node.getAttribute(attr);
    if (v !== null) {
      const next = relativize(v);
      if (next !== v) node.setAttribute(attr, next);
    }
  }
  if (node.hasAttribute("download")) {
    node.removeAttribute("download");
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener");
  }
}

type Purifier = ReturnType<typeof DOMPurify>;
let purifier: Purifier | null = null;

/** A **dedicated** DOMPurify for agent markdown: `addHook` is global per
 *  instance, and mermaid sanitizes with the shared default copy, which must not
 *  have its URLs rewritten under it. Made on first use, so importing this
 *  module needs no DOM. */
function markdownPurifier(): Purifier {
  if (!purifier) {
    purifier = DOMPurify(window);
    purifier.addHook("afterSanitizeAttributes", rewriteNode);
  }
  return purifier;
}

// Allow inline images (the agent may embed screenshots/diagrams) with safe
// schemes only. `<img>` is default-allowed; we keep DOMPurify's default URI
// policy, which permits http/https and data: image URIs but blocks javascript:.
export function renderMarkdown(src: string): string {
  const html = marked.parse(src, { async: false }) as string;
  return markdownPurifier().sanitize(html, { ADD_ATTR: ["target"] });
}

/** True if a rendered fragment contains at least one mermaid code block. */
export function hasMermaid(html: string): boolean {
  return html.includes("language-mermaid");
}

let mermaidReady: Promise<typeof import("mermaid").default> | null = null;

/** Lazy-load + init mermaid once (strict security for untrusted agent input). */
async function loadMermaid() {
  if (!mermaidReady) {
    mermaidReady = import("mermaid").then((m) => {
      // Pinned dark, not asked of the OS (X-55). The app chrome is one `:root`
      // palette with no `prefers-color-scheme` anywhere and no light mode, so
      // asking rendered a *light* diagram onto JLCode's dark panel for anyone on
      // a light desktop — half of a light mode, which is worse than neither. If
      // the app ever grows one, this follows it rather than the OS.
      m.default.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark" });
      return m.default;
    });
  }
  return mermaidReady;
}

let mermaidSeq = 0;

/**
 * Turn any `pre > code.language-mermaid` blocks under `root` into rendered SVG.
 * Idempotent: a processed block is marked so re-renders skip it. Render failures
 * leave the source visible with an error note rather than throwing.
 */
export async function renderMermaid(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("code.language-mermaid")).filter(
    (el) => !el.dataset.mermaidDone,
  );
  if (blocks.length === 0) return;
  const mermaid = await loadMermaid();
  for (const code of blocks) {
    const pre = code.closest("pre") ?? code;
    const source = code.textContent ?? "";
    try {
      const { svg } = await mermaid.render(`mmd-${++mermaidSeq}`, source);
      code.dataset.mermaidDone = "1"; // only on success, so a partial block can retry
      const fig = document.createElement("figure");
      fig.className = "mermaid";
      fig.innerHTML = svg; // mermaid strict-mode output is already sanitized
      pre.replaceWith(fig);
    } catch (err) {
      const note = document.createElement("div");
      note.className = "mermaid-err";
      note.textContent = `mermaid: ${(err as Error).message}`;
      pre.after(note);
    }
  }
}
