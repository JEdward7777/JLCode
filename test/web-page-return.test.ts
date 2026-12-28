// @vitest-environment jsdom
/**
 * A page whose bus was away — left and brought back by the Back button, or cut
 * off for a moment (X-63, D-131). What happened meanwhile was told to nobody, so
 * the thread is read again, and nothing the page has or hears since is undone.
 * The whole page over the real server, its bus passed on by hand.
 *
 * Tier-1: jsdom.
 */
import { it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { openPage, Stream } from "./web-page";
import type { LlmDriver } from "../src/llm/types";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const u of undo.splice(0).reverse()) await u();
  vi.unstubAllGlobals();
});

const TREE = /^GET session\/[^/]+$/;
const shown = () => document.querySelector(".pane")!.textContent!;
const times = (s: string) => shown().split(s).length - 1;
const eventually = (f: () => void, ms = 1000) =>
  vi.waitFor(async () => {
    await act(async () => {}); // draws; an `expect` that fails in here would stop that
    f();
  }, ms);
const leave = (type: string) => act(async () => void window.dispatchEvent(Object.assign(new Event(type), { persisted: true })));

type Page = Awaited<ReturnType<typeof openPage>>;
/** Pass the server's bus on to the page, up to the frame `last` picks. */
async function pass(page: Page, next: Awaited<ReturnType<Page["events"]>>, last: (type: string, event: Record<string, unknown>) => boolean) {
  for (;;) {
    const f = await next();
    await page.bus()[0]!.say(f);
    if (last(f.event?.type ?? f.type, f.event ?? {})) return;
  }
}
const roster = (t: string) => t === "roster";
const rested = (t: string, e: Record<string, unknown>) => t === "status" && e.status === "idle";

it("Back shows what was said meanwhile, and what is said after; the draft stays, and nothing is read twice", async () => {
  const page = await openPage(undo);
  const id = page.ids[0]!;
  await pass(page, await page.events(), roster);
  await page.chat(id, "ONE");
  let next = await page.events();
  await pass(page, next, roster);
  await eventually(() => expect(times("You said: ONE")).toBe(1));

  await leave("pagehide");
  await page.chat(id, "TWO");
  await leave("pageshow");
  next = await page.events();
  await pass(page, next, roster);
  await eventually(() => expect(times("You said: TWO")).toBe(1));
  const reads = page.asked.filter((a) => TREE.test(a)).length;
  await page.chat(id, "THREE");
  await pass(page, next, rested);
  expect(["ONE", "TWO", "THREE"].map((s) => times(`You said: ${s}`))).toEqual([1, 1, 1]);
  expect(page.composer().value).toBe("half a draft");
  expect(page.asked.filter((a) => TREE.test(a))).toHaveLength(reads);
});

it("a tree that comes late takes back nothing the bus has said since, and one asked for before leaving counts for nothing", async () => {
  const page = await openPage(undo);
  const id = page.ids[0]!;
  const early = page.hold(TREE); // asked for now, and here only after the return
  let next = await page.events();
  await pass(page, next, roster);
  await eventually(() => expect(page.asked.filter((a) => TREE.test(a)).length).toBeGreaterThan(1));
  await leave("pagehide");
  await page.chat(id, "ONE");
  const late = page.hold(TREE);
  await leave("pageshow");
  next = await page.events();
  await pass(page, next, roster);
  await page.chat(id, "TWO");
  await pass(page, next, rested);
  await late();
  await early();
  await eventually(() => expect(["ONE", "TWO"].map((s) => times(`You said: ${s}`))).toEqual([1, 1]));
});

it("in the middle of a reply: all of it so far is there once, it goes on, and it ends as one message", async () => {
  let say = (_: string | null) => {};
  const words = () => new Promise<string | null>((r) => (say = r));
  const driver = (): LlmDriver => ({
    async *streamChat() {
      for (let w = await words(); w !== null; w = await words()) yield { type: "text", delta: w };
      yield { type: "finish", reason: "stop" };
    },
  });
  const speak = (w: string | null) => act(async () => (say(w), void (await new Promise((r) => setTimeout(r)))));
  const page = await openPage(undo, 1, driver);
  let next = await page.events();
  await pass(page, next, roster);
  void page.chat(page.ids[0]!, "go");
  await pass(page, next, (t) => t === "assistant-start");
  await speak("alpha ");
  await pass(page, next, (t) => t === "text");
  await leave("pagehide");
  await speak("beta ");
  await leave("pageshow");
  next = await page.events();
  await pass(page, next, roster);
  await eventually(() => expect(times("alpha beta")).toBe(1));
  await speak("gamma");
  await pass(page, next, (t) => t === "text");
  expect(times("alpha beta gamma")).toBe(1);
  await speak(null);
  await pass(page, next, rested);
  expect(times("alpha beta gamma")).toBe(1);
  expect(Stream.open(/^events$/)).toHaveLength(1);
});

it("a thread that cannot be read just then stays as it was, and is read again", async () => {
  const page = await openPage(undo);
  await page.chat(page.ids[0]!, "ONE");
  await pass(page, await page.events(), roster);
  await eventually(() => expect(times("You said: ONE")).toBe(1));
  await page.chat(page.ids[0]!, "TWO");
  const real = globalThis.fetch;
  let refused = 0;
  vi.stubGlobal("fetch", (url: unknown, init?: RequestInit) =>
    TREE.test(`GET ${String(url)}`) && refused++ === 0 ? Promise.resolve(new Response("{}", { status: 502 })) : real(url as string, init),
  );
  await pass(page, await page.events(), roster);
  expect(times("You said: ONE")).toBe(1);
  await eventually(() => expect(times("You said: TWO")).toBe(1), 6000);
  expect(refused).toBe(2);
});
