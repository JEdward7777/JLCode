/**
 * Copy a reply's markdown source to the clipboard (X-18).
 *
 * The point of the button is the **source**: selecting the rendered reply hands
 * over what `renderMarkdown` made of it, and the `**`, the fences and the list
 * markers are gone. The client renders from `entry.text`, so copying is handing
 * that same string over untouched — never `innerText`, never the HTML.
 *
 * `navigator.clipboard` exists only in a secure context. `serve` bound to a LAN
 * address over plain http (D-40) is not one, so a phone on the LAN sees
 * `undefined` where a same-box `localhost` tab sees the API. Hence the old
 * hidden-textarea + `execCommand("copy")` fallback, which still works there. It
 * is deprecated but has no replacement for exactly this case, and every browser
 * still ships it.
 *
 * Hand-rolled rather than a dependency (D-45 weighed): the mainline packages
 * either predate the async API or wrap these same two calls, and the part that
 * matters here — an honest `false` when neither worked, so the button can say so
 * instead of looking copied — is the caller's, not theirs.
 *
 * DOM-free behind `ClipboardHost` so both paths are Tier-0 testable.
 */
import type { EntryView } from "./api";

/** The few pieces of `document` the fallback needs. */
export interface CopyDocument {
  createElement(tag: "textarea"): CopyTextarea;
  body: { appendChild(node: CopyTextarea): unknown; removeChild(node: CopyTextarea): unknown } | null;
  execCommand(command: "copy"): boolean;
  activeElement: { focus?: () => void } | null;
}

export interface CopyTextarea {
  value: string;
  style: { position: string; top: string; left: string; opacity: string };
  setAttribute(name: string, value: string): void;
  select(): void;
  setSelectionRange(start: number, end: number): void;
}

export interface ClipboardHost {
  /** `navigator.clipboard`, which is `undefined` in a non-secure context. */
  clipboard?: { writeText(text: string): Promise<void> } | undefined;
  document?: CopyDocument | undefined;
}

function browserHost(): ClipboardHost {
  return {
    clipboard: typeof navigator !== "undefined" ? navigator.clipboard : undefined,
    document: typeof document !== "undefined" ? (document as unknown as CopyDocument) : undefined,
  };
}

/** What the copy button hands over for this entry, or `null` when there is no
 *  reply to copy (a tool-calling turn that only reasoned). Verbatim: a reply is
 *  not trimmed or normalized, since the notes it is pasted into want it as the
 *  model wrote it. */
export function copySource(entry: Pick<EntryView, "type" | "text">): string | null {
  if (entry.type !== "assistant") return null;
  const text = entry.text ?? "";
  return text.trim() === "" ? null : text;
}

/** The pre-async-API copy: put the text in an off-screen textarea, select it,
 *  `execCommand("copy")`. Returns whether the browser says it copied. Focus is
 *  handed back so the click doesn't strand the caret (e.g. out of the composer). */
export function legacyCopy(text: string, doc: CopyDocument): boolean {
  if (!doc.body) return false;
  const previous = doc.activeElement;
  const ta = doc.createElement("textarea");
  ta.value = text;
  // readonly keeps a phone from raising its keyboard for the instant it is focused.
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "-9999px";
  ta.style.opacity = "0";
  doc.body.appendChild(ta);
  try {
    ta.select();
    ta.setSelectionRange(0, text.length); // iOS ignores select() alone
    return doc.execCommand("copy");
  } catch {
    return false;
  } finally {
    doc.body.removeChild(ta);
    previous?.focus?.();
  }
}

/**
 * Copy `text`, preferring the async API and falling back to `legacyCopy` when the
 * API is absent (non-secure context) **or** refuses (permission denied, the page
 * not focused). Resolves `true` only when one of them reports success — the
 * button's ✓ is a claim, and a silent failure that looks copied is the worst case.
 *
 * With no API the fallback runs synchronously, inside the click's user gesture,
 * which is what `execCommand("copy")` requires.
 */
export async function copyText(text: string, host: ClipboardHost = browserHost()): Promise<boolean> {
  if (host.clipboard) {
    try {
      await host.clipboard.writeText(text);
      return true;
    } catch {
      // fall through: the legacy path may still be allowed where the API isn't
    }
  }
  return host.document ? legacyCopy(text, host.document) : false;
}
