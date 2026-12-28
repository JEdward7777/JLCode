/**
 * What is typed at the terminal (X-63, D-131) before there is one. After F4 the
 * drawing code may still be on its way, and then the first screen; keys must
 * neither go on into the composer nor lose their beginning. So a plain text box
 * takes focus at once and everything done in it is kept, in order. When the
 * screen is there it is all done again on xterm, which so gives each key the
 * meaning it has in the program that is running. No xterm in here.
 */
import { clipboardKey, isToggleKey } from "./terminal";

/** As much of xterm's `Terminal` as taking the keys over needs. */
export interface KeyTaker {
  readonly textarea: HTMLTextAreaElement | undefined;
  paste(text: string): void;
  input(text: string): void;
}

type Done = KeyboardEvent | { paste: string } | { text: (term: KeyTaker) => string };

/** What a phone's keyboard does without a key, as the keys a shell knows. */
const EDITS: Record<string, string> = {
  insertLineBreak: "\r",
  insertParagraph: "\r",
  deleteContentBackward: "\x7f",
  deleteContentForward: "\x1b[3~",
  deleteWordBackward: "\x17",
  deleteSoftLineBackward: "\x15",
  deleteHardLineBackward: "\x15",
};

export class EarlyKeys {
  private done: Done[] = [];
  private composing = false;
  private waiting: (() => void) | undefined;
  private refusing: ((any: boolean) => void) | undefined;
  /** The last keydown was recorded, so its keypress goes with it. */
  private keyIsDown = false;

  /** Record what is done in `box`. Returns the undo. */
  listen(box: HTMLTextAreaElement): () => void {
    const text = (s: string) => s && this.add({ text: () => s });
    const paste = (s: string | undefined) => s && this.add({ paste: s });
    const on: { [K in keyof HTMLElementEventMap]?: (e: HTMLElementEventMap[K]) => void } = {
      keydown: (e) => {
        e.stopPropagation(); // Escape must not also shut a drawer
        this.keyIsDown = false;
        if (isToggleKey(e)) return;
        const clip = clipboardKey(e);
        if (clip === "copy") e.preventDefault(); // else Chrome opens its inspector
        if (clip) return; // a paste comes as its own event
        // The old keys for copy and paste, which xterm leaves to the browser too.
        if (e.key === "Insert" && e.shiftKey !== e.ctrlKey && !e.altKey) return;
        // Cmd is the browser's. An input method at work, or a phone's keyboard:
        // what comes of it is told by the events further down.
        if (e.metaKey || e.isComposing || e.keyCode === 229 || e.key === "Dead" || e.key === "Process") return;
        // A character may still be made into another; its keypress follows.
        const altGr = e.getModifierState("AltGraph") || (e.altKey && (e.ctrlKey || /Mac/.test(navigator.platform)));
        if (e.key.length !== 1 || ((e.ctrlKey || e.altKey) && !altGr)) e.preventDefault();
        this.keyIsDown = true;
        this.add(e);
      },
      keypress: (e) => {
        e.stopPropagation();
        e.preventDefault(); // so no `input` event says it again
        if (this.keyIsDown) this.add(e);
        else text(String.fromCharCode(e.charCode)); // a dead key's: xterm would take it for the key before
      },
      keyup: (e) => e.stopPropagation(),
      paste: (e) => {
        e.preventDefault();
        paste(e.clipboardData?.getData("text/plain"));
      },
      beforeinput: (e) => {
        if (this.composing) return;
        e.preventDefault();
        if (e.inputType === "insertFromDrop") paste(e.data ?? e.dataTransfer?.getData("text/plain"));
        else text(EDITS[e.inputType] ?? e.data ?? "");
      },
      compositionstart: () => void (this.composing = true),
      compositionend: (e) => {
        this.composing = false;
        text(e.data);
        // After the browser has put it in the box, which must be empty for the next.
        setTimeout(() => this.composing || (box.value = ""));
        const go = this.waiting;
        this.waiting = undefined;
        go?.();
      },
    };
    const all = Object.entries(on) as [string, (e: Event) => void][];
    for (const [type, f] of all) box.addEventListener(type, f);
    return () => {
      for (const [type, f] of all) box.removeEventListener(type, f);
    };
  }

  /** A key whose code depends on the program (the phone's key row). */
  key(code: (term: KeyTaker) => string): void {
    this.add({ text: code });
  }

  private add(what: Done): void {
    if (this.refusing) this.refusing(true);
    else this.done.push(what);
  }

  /** Run `f` now, or when the character being composed is finished. */
  whenWhole(f: () => void): void {
    if (this.composing) this.waiting = f;
    else f();
  }

  /** Forget all of it and take no more: a beginning that is lost must not leave
   *  an end behind. `say` is told whether there was anything, and again when
   *  something more is typed. */
  drop(say: (any: boolean) => void): void {
    const any = this.done.length > 0 || this.composing;
    this.done = [];
    this.waiting = undefined;
    this.refusing = say;
    say(any);
  }

  /** Do it all again on the terminal. */
  replay(term: KeyTaker): void {
    let answered = false;
    for (const d of this.done.splice(0)) {
      if (!(d instanceof Event)) {
        answered = false;
        if ("paste" in d) term.paste(d.paste);
        else term.input(d.text(term));
        continue;
      }
      // A keydown that xterm acts on it cancels, and then a browser sends no
      // keypress: skip the one recorded.
      if (d.type === "keypress" && answered) answered = false;
      else answered = !term.textarea!.dispatchEvent(d) && d.type === "keydown";
    }
  }
}
