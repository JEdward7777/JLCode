// @vitest-environment jsdom
/**
 * Where focus and keys go when the pull-out terminal opens and closes (X-63,
 * D-131), in the whole page with the real panel and the real xterm: the parts
 * that have to come over the network first — xterm, then the first screen — come
 * when the test says. A key typed too soon must never reach the composer (an
 * Enter there talks to the model), nor the shell without the ones before it.
 *
 * Tier-1: jsdom.
 */
import { it, expect, vi, afterEach, describe } from "vitest";
import { act } from "react";
import { openPage, Stream } from "./web-page";

/** Holds back xterm's code, for the first test: a page loads it once. */
const chunk = vi.hoisted(() => {
  let arrive = () => {};
  return { arrived: new Promise<void>((r) => (arrive = r)), arrive: () => arrive() };
});
vi.mock("@xterm/xterm", async (original) => {
  await chunk.arrived;
  return original();
});

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const u of undo.splice(0).reverse()) await u();
  vi.unstubAllGlobals();
});
const SCREEN = { type: "screen", data: "$ ", cols: 80, rows: 24, running: true };
const inTerminal = () => document.activeElement?.className === "xterm-helper-textarea";
const taken = (f: () => boolean) => vi.waitFor(() => act(async () => expect(f()).toBe(true)));

const paste = (text: string) =>
  act(async () => void document.activeElement!.dispatchEvent(Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } })));

describe("opening", () => {
  it("focus leaves the composer at once, and all that is typed before there is a screen goes to the shell, whole and as one", async () => {
    const page = await openPage(undo);
    await page.press("F4");
    expect(page.panel()!.contains(document.activeElement)).toBe(true);
    await page.type("git statu5 X");
    await page.press("Backspace");
    await paste("a\nb");
    expect(page.terminal()).toHaveLength(0); // xterm is still not there
    chunk.arrive();
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    // Now it is, the first screen is not.
    await page.press("c", { ctrlKey: true });
    await page.type("ls\r");
    await page.press("ArrowUp");
    // A character put together by an input method, and one from a phone.
    await act(async () => {
      const box = document.activeElement!;
      box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true }));
      box.dispatchEvent(new CompositionEvent("compositionend", { data: "é", bubbles: true }));
      box.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "漢", bubbles: true, cancelable: true }));
    });
    expect(page.typed).toEqual([]);
    // The program has asked for the other arrow keys and for marked pastes.
    await page.terminal()[0]!.say({ ...SCREEN, data: "\x1b[?1h\x1b[?2004h$ " });
    await taken(inTerminal);
    expect(page.typed).toEqual([{ id: page.ids[0], data: "git statu5 X\x7f\x1b[200~a\rb\x1b[201~\x03ls\r\x1bOAé漢" }]);
    await page.type("x");
    expect(page.typed.slice(1)).toEqual([{ id: page.ids[0], data: "x" }]);
    expect(page.composer().value).toBe("half a draft");
    expect(page.toModel()).toEqual([]);
  });

  it("leaves the paste of Shift+Insert to the browser, and keeps what comes without a key of its own", async () => {
    const page = await openPage(undo);
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    const box = document.activeElement!;
    const down = async (init: KeyboardEventInit) => {
      const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      await act(async () => void box.dispatchEvent(e));
      return e.defaultPrevented;
    };
    const edit = (inputType: string, data: string | null = null) =>
      act(async () => void box.dispatchEvent(new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true })));
    await page.type("rm ");
    expect(await down({ key: "Insert", code: "Insert", keyCode: 45, shiftKey: true })).toBe(false); // else no paste comes
    await paste("notes");
    expect(await down({ key: "Insert", code: "Insert", keyCode: 45 })).toBe(true); // xterm's
    // é by a dead key, right after a key that xterm takes for itself.
    await page.press("Backspace");
    await down({ key: "Dead", keyCode: 229 });
    await act(async () => void box.dispatchEvent(new KeyboardEvent("keypress", { key: "é", charCode: 233, keyCode: 233, bubbles: true, cancelable: true })));
    await edit("insertFromDrop", "dropped");
    await edit("deleteWordBackward");
    await page.terminal()[0]!.say({ ...SCREEN, data: "\x1b[?2004h$ " });
    await taken(inTerminal);
    expect(page.typed.map((t) => t.data)).toEqual(["rm \x1b[200~notes\x1b[201~\x1b[2~\x7fé\x1b[200~dropped\x1b[201~\x17"]);
  });

  it("waits for a character that is still being put together", async () => {
    const page = await openPage(undo);
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    await page.type("a");
    const box = document.activeElement!;
    await act(async () => void box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await page.terminal()[0]!.say(SCREEN);
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(page.typed).toEqual([]);
    expect(document.activeElement).toBe(box);
    await act(async () => void box.dispatchEvent(new CompositionEvent("compositionend", { data: "ü", bubbles: true })));
    await taken(inTerminal);
    expect(page.typed.map((t) => t.data)).toEqual(["aü"]);
  });

  it("a connection that breaks before the first screen keeps the keys; one that breaks later refuses them", async () => {
    const page = await openPage(undo);
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    await page.type("ec");
    await act(async () => page.terminal()[0]!.onerror!({}));
    await page.type("ho\r");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1), 4000);
    await page.terminal()[0]!.say(SCREEN);
    await taken(inTerminal);
    expect(page.typed.map((t) => t.data)).toEqual(["echo\r"]);
    await act(async () => page.terminal()[0]!.onerror!({}));
    await page.type("rm ");
    expect(page.typed).toHaveLength(1);
  });

  it("closed or gone to another thread before there is a screen: what was typed goes nowhere, then or later", async () => {
    const page = await openPage(undo, 2);
    await page.press("F4");
    await page.type("rm notes\r");
    await page.press("F4");
    expect(page.panel()).toBeNull();
    expect(document.activeElement).toBe(page.composer());
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    await page.type("one");
    const other = [...document.querySelectorAll<HTMLElement>(".rail-item")].find((e) => !e.classList.contains("focused"))!;
    await act(async () => other.click());
    expect(page.terminal()).toHaveLength(0);
    await vi.waitFor(() => expect(page.composer()).toBeTruthy());
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    await page.type("two");
    await page.terminal()[0]!.say(SCREEN);
    await taken(inTerminal);
    expect(page.typed).toEqual([{ id: page.ids[1], data: "two" }]);
  });

  it("when it will not open, or the shell has ended, it says that what was typed was not sent, and nothing of it is", async () => {
    const page = await openPage(undo);
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    await page.type("rm no");
    await page.terminal()[0]!.say({ type: "error", message: "no terminal here" });
    expect(page.panel()!.textContent).toContain("no terminal here — what you typed was not sent");
    await page.type("tes\r");
    await act(async () => [...page.panel()!.querySelectorAll("button")].find((b) => b.textContent === "try again")!.click());
    expect(page.panel()!.contains(document.activeElement)).toBe(true);
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    await page.type("ls");
    await page.terminal()[0]!.say({ ...SCREEN, running: false });
    await taken(inTerminal);
    expect(page.panel()!.textContent).toContain("the shell has ended — what you typed was not sent");
    expect(page.typed).toEqual([]);
    expect(page.toModel()).toEqual([]);
  });

  it("says so too when typing begins only after the shell was found ended", async () => {
    const page = await openPage(undo);
    await page.press("F4");
    await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
    const box = document.activeElement!;
    await act(async () => {
      page.terminal()[0]!.onmessage!({ data: JSON.stringify({ ...SCREEN, running: false }) });
      // Still in the box: xterm draws a screen a moment later.
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "l", keyCode: 76, bubbles: true, cancelable: true }));
    });
    await taken(inTerminal);
    expect(page.panel()!.textContent).toContain("the shell has ended — what you typed was not sent");
    expect(page.typed).toEqual([]);
  });
});

it("a tab that starts in the background takes no connection for its terminal until it is looked at", async () => {
  let seen = "hidden";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen });
  undo.push(() => delete (document as { visibilityState?: unknown }).visibilityState);
  const page = await openPage(undo);
  await page.press("F4");
  await vi.waitFor(() => expect(document.querySelector(".xterm")).toBeTruthy());
  expect(page.terminal()).toHaveLength(0);
  // Nor does the Back button give it one.
  for (const type of ["pagehide", "pageshow"])
    await act(async () => void window.dispatchEvent(Object.assign(new Event(type), { persisted: true })));
  expect(page.terminal()).toHaveLength(0);
  seen = "visible";
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  expect(page.terminal()).toHaveLength(1);
});

it("exiting the shell leaves focus on nothing and the draft alone; F4 still works, and returns to the composer", async () => {
  const page = await openPage(undo);
  await page.press("F4");
  expect(page.panel()!.contains(document.activeElement)).toBe(true);
  await page.bus()[0]!.say({ type: "terminal-closed", sessionId: page.ids[0] });
  await act(async () => void (await new Promise((r) => requestAnimationFrame(r)))); // nor a moment later
  expect(page.panel()).toBeNull();
  expect(document.activeElement).toBe(document.body);
  await page.press("Enter");
  expect(page.composer().value).toBe("half a draft");
  expect(page.toModel()).toEqual([]);

  await page.press("F4");
  expect(page.panel()!.contains(document.activeElement)).toBe(true);
  await page.press("F4");
  expect(page.panel()).toBeNull();
  expect(document.activeElement).toBe(page.composer());
});

it("a page that was left holds no connection, and has them all again when the Back button brings it back", async () => {
  const page = await openPage(undo);
  await page.press("F4");
  await vi.waitFor(() => expect(page.terminal()).toHaveLength(1));
  await page.terminal()[0]!.say(SCREEN);
  await taken(inTerminal);
  const leave = (type: string) => act(async () => void window.dispatchEvent(Object.assign(new Event(type), { persisted: true })));
  for (let i = 0; i < 3; i++) {
    await leave("pagehide");
    expect(Stream.open(/./)).toEqual([]);
    await leave("pageshow");
    expect([page.bus().length, page.terminal().length]).toEqual([1, 1]);
  }
  await page.terminal()[0]!.say(SCREEN);
  expect(page.panel()!.textContent).not.toContain("disconnected");
  await page.type("x");
  expect(page.typed.at(-1)!.data).toBe("x");
});
