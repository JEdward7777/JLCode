/**
 * The whole page in jsdom, for tests of what its parts do to each other: the
 * real `App` over the real server's routes, with streams the test speaks for.
 * Not a test file. The caller's file needs `@vitest-environment jsdom`.
 */
import { vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../web/src/App";
import { createServer } from "../src/server/server";
import { ConversationStore } from "../src/persist/conversation-store";
import { TerminalStore } from "../src/terminal/terminal";
import { echoDriver } from "../src/session/fake";
import { Session } from "../src/session/session";
import type { ModelConfig } from "../src/config/types";
import type { LlmDriver } from "../src/llm/types";

/** Every `EventSource` the page opened. */
export class Stream {
  static all: Stream[] = [];
  onopen: unknown;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readyState = 1;
  constructor(readonly url: string) {
    Stream.all.push(this);
  }
  close(): void {
    this.readyState = 2;
  }
  say(frame: unknown): Promise<void> {
    return act(async () => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
  static open(what: RegExp): Stream[] {
    return Stream.all.filter((s) => s.readyState !== 2 && what.test(s.url));
  }
}

export async function openPage(undo: (() => unknown)[], sessions = 1, driver: () => LlmDriver = echoDriver) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-page-"));
  undo.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConversationStore(path.join(root, "conv"), { fsync: false } as never);
  undo.push(() => store.close());
  const config = { name: "fake", model: "fake/model" } as ModelConfig;
  const { app } = createServer({
    resolveConfig: () => config,
    newSession: (c, conversation) => new Session({ config: c, driver: driver(), conversation }),
    store,
    workingDir: root,
    version: "0",
    terminals: new TerminalStore({ dir: path.join(root, "t"), cwd: root }),
  });
  /** What was asked of the server, and what was typed into which terminal. */
  const asked: string[] = [];
  const typed: { id: string; data: string }[] = [];
  let held: { what: RegExp; until: Promise<void> } | undefined;
  const server = async (url: unknown, init?: RequestInit): Promise<Response> => {
    const ask = `${init?.method ?? "GET"} ${String(url)}`;
    asked.push(ask);
    const late = held?.what.test(ask) ? held.until : undefined;
    const answer = await serve(url, init);
    await late;
    return answer;
  };
  /** Answers to requests like `what` are made now and arrive when released. */
  const hold = (what: RegExp) => {
    let release = () => {};
    held = { what, until: new Promise((r) => (release = r)) };
    return () => act(async () => ((held = undefined), release()));
  };
  const serve = (url: unknown, init?: RequestInit) => {
    const shell = /session\/([^/]+)\/terminal\/(input|resize)/.exec(String(url));
    if (shell) {
      if (shell[2] === "input") typed.push({ id: shell[1]!, data: JSON.parse(String(init!.body)).data });
      return Promise.resolve(new Response("{}", { status: 200 }));
    }
    return Promise.resolve(app.fetch(new Request(new URL(String(url), "http://x/"), init)));
  };
  /** The server's own bus, to be passed on to the page frame by frame. */
  const events = async () => {
    const stream = (await serve("events")).body!.getReader();
    undo.push(() => stream.cancel());
    const text = new TextDecoder();
    let got = "";
    return async function next(): Promise<{ type: string; event?: { type: string; [k: string]: unknown }; [k: string]: unknown }> {
      for (;;) {
        const end = got.indexOf("\n\n");
        if (end < 0) {
          got += text.decode((await stream.read()).value, { stream: true });
          continue;
        }
        const data = /^data: (.*)$/m.exec(got.slice(0, end));
        got = got.slice(end + 2);
        if (data) return JSON.parse(data[1]!);
      }
    };
  };
  const ids: string[] = [];
  const roster: unknown[] = [];
  for (let i = 0; i < sessions; i++) {
    const made = await server("session", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const { sessionId } = (await made.json()) as { sessionId: string };
    ids.push(sessionId);
    roster.push({ id: sessionId, model: config.model, agent: null, state: await (await server(`session/${sessionId}/state`)).json() });
  }

  Stream.all = [];
  const nothing = { observe() {}, unobserve() {}, disconnect() {} };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", server);
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal("ResizeObserver", function () { return nothing; }); // prettier-ignore
  Element.prototype.scrollTo = () => {}; // jsdom has none
  HTMLCanvasElement.prototype.getContext = (() => null) as never;

  document.body.innerHTML = `<div id="root"></div>`;
  const page = createRoot(document.getElementById("root")!);
  undo.push(() => act(async () => page.unmount()));
  await act(async () => page.render(createElement(App)));
  await Stream.open(/^events$/)[0]!.say({ type: "roster", sessions: roster });
  await vi.waitFor(() => {
    if (!document.querySelector(".composer textarea")) throw new Error("no composer yet");
  });
  const composer = () => document.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(composer(), "half a draft");
    composer().dispatchEvent(new Event("input", { bubbles: true }));
  });
  composer().focus();

  /** Press a key where focus is, as a browser does: a character's keypress
   *  follows only if nobody took the keydown. */
  const press = (key: string, mods: KeyboardEventInit = {}) =>
    act(async () => {
      const el = document.activeElement ?? document.body;
      const codes: Record<string, number> = { Enter: 13, Backspace: 8, Escape: 27, Tab: 9, ArrowUp: 38, F4: 115, " ": 32 };
      const keyCode = codes[key] ?? key.toUpperCase().charCodeAt(0);
      const init = { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...mods };
      const taken = !el.dispatchEvent(new KeyboardEvent("keydown", { ...init, keyCode }));
      const charCode = key === "Enter" ? 13 : key.charCodeAt(0);
      if (!taken && (key.length === 1 || key === "Enter") && !mods.ctrlKey)
        el.dispatchEvent(new KeyboardEvent("keypress", { ...init, keyCode: charCode, charCode }));
    });
  const type = async (text: string) => {
    for (const c of text) await press(c === "\r" ? "Enter" : c);
  };
  return {
    ids,
    asked,
    hold,
    events,
    /** Say something to a thread as another page would. */
    chat: (sessionId: string, text: string) =>
      serve("chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, text }) }),
    typed,
    composer,
    press,
    type,
    panel: () => document.querySelector(".terminal-panel"),
    toModel: () => asked.filter((a) => /POST .*(chat|queue)/.test(a)),
    bus: () => Stream.open(/^events$/),
    terminal: () => Stream.open(/\/terminal/),
  };
}
