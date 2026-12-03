/**
 * Copy a reply's markdown source (X-18) — `web/src/clipboard.ts`.
 *
 * The button exists to hand over the **source**: selecting the rendered reply
 * loses the markdown. So the tests pin that what reaches the clipboard is
 * `entry.text` byte for byte, that a non-secure context (D-40 LAN `serve`, no
 * `navigator.clipboard`) still copies through the textarea fallback, and that
 * a copy that failed reports `false` instead of looking done.
 *
 * Whether a real browser lets the write through is the peek's job (VISUAL-LOG
 * "X-18a").
 */
import { describe, it, expect } from "vitest";
import { copySource, copyText, legacyCopy, type CopyDocument, type CopyTextarea } from "../web/src/clipboard";

const MD = "Here is **bold**, `code` and a list:\n\n- one\n- two\n\n```ts\nconst x = 1;\n```\n";

/** A fake `document` that records what the fallback did. */
function fakeDoc(execResult: boolean | "throw" = true) {
  const log: string[] = [];
  let copied: string | null = null;
  let attached: CopyTextarea | null = null;
  const focusBack = { focus: () => log.push("refocus") };
  const doc: CopyDocument = {
    activeElement: focusBack,
    body: {
      appendChild: (n) => { attached = n; log.push("append"); },
      removeChild: (n) => { if (n === attached) attached = null; log.push("remove"); },
    },
    createElement: () => {
      const ta: CopyTextarea = {
        value: "",
        style: { position: "", top: "", left: "", opacity: "" },
        setAttribute: (name) => log.push(`attr:${name}`),
        select: () => log.push("select"),
        setSelectionRange: () => log.push("range"),
      };
      return ta;
    },
    execCommand: () => {
      log.push("exec");
      if (execResult === "throw") throw new Error("nope");
      if (execResult && attached) copied = attached.value;
      return execResult;
    },
  };
  return { doc, log, copied: () => copied, attached: () => attached };
}

describe("copySource — what the button offers (X-18)", () => {
  it("is the reply's raw markdown, verbatim", () => {
    expect(copySource({ type: "assistant", text: MD })).toBe(MD);
  });

  it("does not trim or normalize the source", () => {
    const text = "  leading\n\n**x**\n\n";
    expect(copySource({ type: "assistant", text })).toBe(text);
  });

  it("offers nothing when there is no reply text (a reasoning-only turn)", () => {
    expect(copySource({ type: "assistant", text: "" })).toBeNull();
    expect(copySource({ type: "assistant", text: "  \n " })).toBeNull();
    expect(copySource({ type: "assistant" } as { type: "assistant"; text?: string })).toBeNull();
  });

  it("is for assistant replies only", () => {
    expect(copySource({ type: "user", text: "hi" })).toBeNull();
  });
});

describe("copyText — the async API (secure context)", () => {
  it("hands the markdown to navigator.clipboard untouched", async () => {
    const written: string[] = [];
    const f = fakeDoc();
    const ok = await copyText(MD, { clipboard: { writeText: async (t) => { written.push(t); } }, document: f.doc });
    expect(ok).toBe(true);
    expect(written).toEqual([MD]);
    expect(f.log).toEqual([]); // the fallback never ran
  });

  it("falls back to the textarea when the API refuses", async () => {
    const f = fakeDoc(true);
    const ok = await copyText(MD, { clipboard: { writeText: async () => { throw new Error("NotAllowedError"); } }, document: f.doc });
    expect(ok).toBe(true);
    expect(f.copied()).toBe(MD);
  });
});

describe("copyText — non-secure context (no navigator.clipboard, D-40)", () => {
  it("copies through the hidden textarea + execCommand", async () => {
    const f = fakeDoc(true);
    const ok = await copyText(MD, { clipboard: undefined, document: f.doc });
    expect(ok).toBe(true);
    expect(f.copied()).toBe(MD);
  });

  it("reports failure when execCommand says no — never a false ✓", async () => {
    const f = fakeDoc(false);
    expect(await copyText(MD, { clipboard: undefined, document: f.doc })).toBe(false);
  });

  it("reports failure when execCommand throws", async () => {
    const f = fakeDoc("throw");
    expect(await copyText(MD, { clipboard: undefined, document: f.doc })).toBe(false);
  });

  it("reports failure when both paths are unavailable", async () => {
    expect(await copyText(MD, {})).toBe(false);
    expect(
      await copyText(MD, { clipboard: { writeText: async () => { throw new Error("denied"); } } }),
    ).toBe(false);
  });
});

describe("legacyCopy — the textarea's lifecycle", () => {
  it("selects, copies, removes the textarea and gives focus back — even on failure", () => {
    for (const result of [true, false, "throw"] as const) {
      const f = fakeDoc(result);
      legacyCopy("x", f.doc);
      expect(f.attached()).toBeNull();
      expect(f.log).toEqual(["attr:readonly", "append", "select", "range", "exec", "remove", "refocus"]);
    }
  });

  it("returns false without a body to attach to", () => {
    const f = fakeDoc(true);
    expect(legacyCopy("x", { ...f.doc, body: null })).toBe(false);
  });
});
