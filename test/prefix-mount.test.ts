/**
 * X-05a — JLCode serves under any path prefix (DECISIONS "X-05 — fleet proxy:
 * settled design" §1, §11).
 *
 * The server never learns its prefix: every URL the client and server hand out
 * is document-relative, resolved against the app's root page `<prefix>/`. Two
 * guards keep it that way. A **source scan** fails on a root-absolute literal
 * in the client's `fetch`/`EventSource`/`postJson` calls and in the built
 * `index.html`. A **walk through a prefix-stripping proxy** (the same
 * `harness/peek/prefix-proxy.mjs` `peek up --prefix` runs) drives the real app —
 * built client, the API the page calls on load (through `web/src/api.ts` itself),
 * a file and an attachment link, the bus, a sign-in — and the proxy records
 * every request, `Location` and cookie path that left the prefix. Zero escapes.
 *
 * Also here: the bus re-open (its backoff, pure, and a `502` then `200` through
 * the proxy), the `: keepalive` comment on both event streams (fake timers), the
 * `/assets/` 404, `CSP: sandbox` on file and attachment bytes, and the login
 * page's root at depth 0 and 2.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { EventSource } from "eventsource";
import { createServer } from "../src/server/server";
import { startNodeServer } from "../src/server/node-adapter";
import { createAuthGuard, hashPassword, rootFor, cleanLocation, loginPage } from "../src/server/auth";
import { ConversationStore } from "../src/persist/conversation-store";
import { Session } from "../src/session/session";
import { echoDriver } from "../src/session/fake";
import { Sandbox } from "../src/tools/sandbox";
import { ToolRegistry, defaultTools } from "../src/tools/registry";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import type { LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";
import * as api from "../web/src/api";
import { relativize } from "../web/src/markdown";
// @ts-expect-error — a plain .mjs harness module, no types
import { startPrefixProxy } from "../harness/peek/prefix-proxy.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_SRC = path.join(REPO, "web", "src");
const BUILT = path.join(REPO, "dist", "web");
const PREFIX = "/x/y";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d494844520000000100000001080600000" +
    "01f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082",
  "hex",
);

const config: ModelConfig = {
  id: "cfg",
  name: "T",
  openRouterKey: "sk",
  model: "m",
  defaultMode: "code",
  defaultApproval: "manual",
  acceptsImages: true,
  createdAt: "",
  updatedAt: "",
};

// ---------------------------------------------------------------------------

describe("source scan — no root-absolute URL is handed out", () => {
  const CALL = /\b(fetch|EventSource|postJson)\(\s*["'`]\//;

  it("web/src calls fetch / EventSource / postJson with relative URLs only", () => {
    const hits: string[] = [];
    for (const name of fs.readdirSync(WEB_SRC)) {
      if (!/\.(ts|tsx)$/.test(name)) continue;
      fs.readFileSync(path.join(WEB_SRC, name), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (CALL.test(line)) hits.push(`${name}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it("the scan itself catches each form it is for", () => {
    for (const bad of ['fetch("/chat")', "fetch(`/session/${id}`)", 'new EventSource("/events")', "postJson(`/x`, {})"])
      expect(CALL.test(bad), bad).toBe(true);
    expect(CALL.test('fetch("chat")')).toBe(false);
  });

  it("the built index.html names its assets and favicon relatively", () => {
    const file = path.join(BUILT, "index.html");
    expect(fs.existsSync(file), "dist/web/index.html is missing — run `npm run build` first").toBe(true);
    const html = fs.readFileSync(file, "utf8");
    expect(html).not.toMatch(/\s(src|href)\s*=\s*["']\//);
    expect(html).toMatch(/href="\.\/favicon\.svg"/);
    expect(html).toMatch(/src="\.\/assets\//);
  });
});

describe("relativize — what renderMarkdown does to agent links", () => {
  it("turns a single leading slash into ./ and leaves everything else", () => {
    expect(relativize("/conversation/c/file/t/0")).toBe("./conversation/c/file/t/0");
    expect(relativize("  /a")).toBe("./a");
    expect(relativize("//evil.example/x")).toBe("//evil.example/x");
    expect(relativize("/\\evil.example/x")).toBe("/\\evil.example/x");
    expect(relativize("https://openrouter.ai/keys")).toBe("https://openrouter.ai/keys");
    expect(relativize("conversation/c")).toBe("conversation/c");
    expect(relativize("#frag")).toBe("#frag");
  });
});

describe("login page root (depth arithmetic)", () => {
  it("is ./ at depth 0 and ../../ at depth 2", () => {
    expect(rootFor("/")).toBe("./");
    expect(rootFor("/conversation")).toBe("./");
    expect(rootFor("/a/b/c")).toBe("../../");
    expect(rootFor("/a/b/")).toBe("../../");
  });

  it("the page posts to root + login and reloads where it was", () => {
    const deep = loginPage(rootFor("/a/b/c"));
    expect(deep).toContain('fetch("../../login"');
    expect(deep).toContain("location.reload()");
    expect(deep).not.toMatch(/['"]\/(auth\/)?login['"]/);
    expect(loginPage(rootFor("/"))).toContain('fetch("./login"');
  });

  it("the one-hit redirect keeps only the last segment, ./-led", () => {
    expect(cleanLocation("/")).toBe("./");
    expect(cleanLocation("/a/b")).toBe("./b");
    expect(cleanLocation("/a/b/")).toBe("./");
  });
});

// ---------------------------------------------------------------------------

describe("bus re-open backoff (pure)", () => {
  it("1 s doubling to a 30 s cap", () => {
    const mid = () => 0.5; // no jitter
    expect([0, 1, 2, 3, 4, 5, 6, 10].map((n) => api.busRetryDelay(n, mid))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  it("±20 % jitter", () => {
    expect(api.busRetryDelay(0, () => 0)).toBe(800);
    expect(api.busRetryDelay(0, () => 1)).toBe(1200);
    expect(api.busRetryDelay(9, () => 0)).toBe(24000);
    expect(api.busRetryDelay(9, () => 1)).toBe(36000);
  });

  /** A hand-driven EventSource: the test says when it opens, errors, closes. */
  class FakeSource implements api.BusSource {
    readyState = 0;
    onopen: ((ev: any) => void) | null = null;
    onmessage: ((ev: any) => void) | null = null;
    onerror: ((ev: any) => void) | null = null;
    closed = false;
    constructor(readonly url: string) {}
    close() {
      this.closed = true;
      this.readyState = 2;
    }
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    fail(state: number) {
      this.readyState = state;
      this.onerror?.({});
    }
  }

  function harness() {
    const made: FakeSource[] = [];
    const delays: number[] = [];
    const down = vi.fn();
    const frames: unknown[] = [];
    const deps: api.BusDeps = {
      open: (url) => {
        const s = new FakeSource(url);
        made.push(s);
        return s;
      },
      setTimeout: (fn, ms) => {
        delays.push(ms);
        return setTimeout(fn, ms);
      },
      clearTimeout: (h) => clearTimeout(h),
      random: () => 0.5,
    };
    const bus = api.openBus((f) => frames.push(f), down, deps);
    return { made, delays, down, frames, bus };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("opens the relative 'events', re-opens on CLOSED with backoff, resets on open", async () => {
    const h = harness();
    expect(h.made.map((s) => s.url)).toEqual(["events"]);

    h.made[0]!.fail(2); // an HTTP error: the browser will not retry this one
    expect(h.down).toHaveBeenCalledTimes(1);
    expect(h.made[0]!.closed).toBe(true);
    expect(h.delays).toEqual([1000]);
    await vi.advanceTimersByTimeAsync(999);
    expect(h.made).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.made).toHaveLength(2);

    h.made[1]!.fail(2);
    await vi.advanceTimersByTimeAsync(2000);
    h.made[2]!.fail(2);
    expect(h.delays).toEqual([1000, 2000, 4000]);
    await vi.advanceTimersByTimeAsync(4000);

    h.made[3]!.open(); // a good connection resets the ladder
    h.made[3]!.onmessage?.({ data: JSON.stringify({ type: "roster", sessions: [] }) });
    expect(h.frames).toEqual([{ type: "roster", sessions: [] }]);
    h.made[3]!.fail(2);
    expect(h.delays.at(-1)).toBe(1000);
    h.bus.close();
  });

  it("leaves a CONNECTING source to the browser's own retry", () => {
    const h = harness();
    h.made[0]!.fail(0); // a mid-stream drop: readyState CONNECTING
    expect(h.down).toHaveBeenCalledTimes(1); // still reported, so `connected` goes false
    expect(h.delays).toEqual([]);
    expect(h.made[0]!.closed).toBe(false);
    h.bus.close();
  });

  it("whileOnPage closes when the page is left, opens again if it comes back, and lets go for good", () => {
    const on: Record<string, (e: any) => void> = {};
    const page = {
      addEventListener: (type: string, f: any) => void (on[type] = f),
      removeEventListener: (type: string) => void delete on[type],
    };
    const made: { closed: number }[] = [];
    const held = api.whileOnPage(() => {
      const it = { closed: 0, close: () => void it.closed++ };
      made.push(it);
      return it;
    }, page as never);
    on.pageshow!({ persisted: false }); // the first load says so too
    expect(made).toHaveLength(1);
    on.pagehide!({ persisted: true });
    expect(made[0]!.closed).toBe(1);
    on.pageshow!({ persisted: true });
    expect(made).toHaveLength(2);
    held.close();
    expect(made.map((m) => m.closed)).toEqual([1, 1]);
    expect(Object.keys(on)).toEqual([]);
  });

  it("close cancels a pending re-open and silences the old source", async () => {
    const h = harness();
    h.made[0]!.fail(2);
    h.bus.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.made).toHaveLength(1);
    h.made[0]!.onerror?.({});
    expect(h.down).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------

/** One turn: read an image (→ an attachment) and share it (→ a file URL), then
 *  answer with a markdown link to that file URL, the way an agent writes it. */
function shareDriver(): LlmDriver {
  let n = 0;
  return {
    async *streamChat(req: any): AsyncGenerator<StreamEvent> {
      n++;
      if (n === 1) {
        yield { type: "tool_call", index: 0, id: "c1", name: "read_file", argsDelta: JSON.stringify({ path: "shot.png" }) };
        yield { type: "tool_call", index: 1, id: "c2", name: "file_url", argsDelta: JSON.stringify({ paths: ["shot.png"] }) };
        yield { type: "finish", reason: "tool_calls" };
      } else {
        const seen = JSON.stringify(req?.messages ?? req ?? "");
        const url = /\/conversation\/[^\s"\\)]+/.exec(seen)?.[0] ?? "/conversation/missing";
        yield { type: "text", delta: `See [the shot](${url}).` };
        yield { type: "finish", reason: "stop" };
      }
    },
  };
}

describe("under a prefix-stripping proxy (/x/y/) — zero escapes", () => {
  let work: string;
  let storeDir: string;
  let store: ConversationStore;
  let server: Server;
  let proxy: any;
  let failEvents = 0;
  const realFetch = globalThis.fetch;

  async function mount(auth?: ReturnType<typeof createAuthGuard>) {
    const { app } = createServer({
      resolveConfig: () => config,
      store,
      workingDir: work,
      staticDir: BUILT,
      version: "0.0.0",
      auth,
      newSession: (c, conversation) =>
        new Session({
          config: c,
          driver: shareDriver(),
          tools: new ToolRegistry(defaultTools({ acceptsImages: true })),
          sandbox: new Sandbox([work]),
          gate: new ModeApprovalGate("code", "full-auto"),
          acceptsImages: true,
          conversation,
        }),
    });
    server = await startNodeServer(app.fetch, { host: "127.0.0.1", port: 0 });
    const port = (server.address() as { port: number }).port;
    proxy = await startPrefixProxy({
      prefix: `${PREFIX}/`,
      target: `http://127.0.0.1:${port}`,
      // The relay's answer while an instance is offline (§2): a plain 502.
      intercept: (_req: unknown, p: string) =>
        p === "/events" && failEvents > 0 ? (failEvents--, { status: 502, body: "instance offline" }) : null,
    });
  }

  beforeEach(() => {
    expect(fs.existsSync(path.join(BUILT, "index.html")), "run `npm run build` first").toBe(true);
    work = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-prefix-"));
    storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-prefix-store-"));
    store = new ConversationStore(storeDir);
    fs.writeFileSync(path.join(work, "shot.png"), PNG);
    failEvents = 0;
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await proxy?.close();
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
    await store.close();
    for (const d of [work, storeDir]) fs.rmSync(d, { recursive: true, force: true });
  });

  /** The page's `fetch`: a relative URL resolved against the page, as a browser does. */
  const pageFetch = (base: string) => (u: RequestInfo | URL, init?: RequestInit) =>
    realFetch(new URL(String(u), base), init);

  it("redirects the bare prefix to the root page, keeping the query", async () => {
    await mount();
    const res = await realFetch(`${proxy.origin}${PREFIX}?c=cv_abc`, { redirect: "manual" });
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${PREFIX}/?c=cv_abc`);
    expect(proxy.escapes).toEqual([]);
  });

  it("serves the page, its assets, the load-time API, a file and an attachment link", async () => {
    await mount();
    const base = proxy.base as string;

    const page = await realFetch(base);
    expect(page.status).toBe(200);
    const html = await page.text();
    const refs = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThanOrEqual(3); // favicon, script, stylesheet
    for (const ref of refs) {
      const res = await realFetch(new URL(ref, base));
      expect(res.status, ref).toBe(200);
      expect(res.headers.get("content-type"), ref).not.toContain("text/html");
    }

    // The client's own URL strings, through the proxy.
    vi.stubGlobal("fetch", pageFetch(base));
    expect(Array.isArray(await api.listConversations())).toBe(true);
    await api.fetchConfig();
    await api.fetchMcpStatus();
    const sessionId = await api.createSession();
    const state = await api.fetchSessionState(sessionId);
    expect(state).toBeTruthy();
    const sent = await api.sendChat(sessionId, "show me");
    const tree = await api.loadTree(sent.sessionId);
    expect(tree.conversationId).toBeTruthy();
    // This app has no config store, so the server refuses — with its own words,
    // which is the point: the request reached JLCode, not the host's root.
    await expect(api.fetchConfigs(sent.sessionId)).rejects.toThrow(/config listing not supported/);
    await api.loadConversation(tree.conversationId!);
    await api.listTreeAgents(tree.conversationId!);
    await api.fetchJournal(tree.conversationId!);

    // An attachment: its URL is relative as the server hands it out.
    const tool = tree.entries.find((e) => e.type === "tool" && e.attachments?.length);
    const attUrl = tool!.attachments![0]!.url;
    expect(attUrl.startsWith("/")).toBe(false);
    const att = await realFetch(new URL(attUrl, base));
    expect(att.status).toBe(200);
    expect(att.headers.get("content-type")).toBe("image/png");
    expect(att.headers.get("content-security-policy")).toBe("sandbox");

    // A file_url link, minted root-absolute (D-118) and written into markdown by
    // the agent: what renderMarkdown makes of it resolves under the prefix.
    const reply = tree.entries.find((e) => e.type === "assistant" && /\]\(\/conversation\//.test(e.text ?? ""));
    const minted = /\]\((\/conversation\/[^)]+)\)/.exec(reply!.text!)![1]!;
    const resolved = new URL(relativize(minted), base);
    expect(resolved.pathname.startsWith(`${PREFIX}/conversation/`)).toBe(true);
    const file = await realFetch(resolved);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(file.headers.get("content-security-policy")).toBe("sandbox");

    expect(proxy.escapes).toEqual([]);
  });

  it("an /assets/ miss is a 404 under the prefix, never index.html", async () => {
    await mount();
    for (const p of ["assets/nope.js", "deeper/assets/index.js"]) {
      const res = await realFetch(new URL(p, proxy.base));
      expect(res.status, p).toBe(404);
      expect(await res.text(), p).not.toContain("<!doctype html");
    }
    expect(proxy.escapes).toEqual([]);
  });

  it("the bus survives a 502: re-opened with backoff, then live", async () => {
    await mount();
    failEvents = 1;
    const opened: string[] = [];
    const frames: api.BusFrame[] = [];
    const down = vi.fn();
    const bus = api.openBus((f) => frames.push(f), down, {
      open: (url) => {
        const abs = new URL(url, proxy.base).href;
        opened.push(abs);
        return new EventSource(abs) as unknown as api.BusSource;
      },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h),
      random: () => 0, // the shortest jittered first step: 800 ms
    });
    try {
      await vi.waitFor(() => expect(frames.some((f) => f.type === "roster")).toBe(true), { timeout: 5000 });
      expect(down).toHaveBeenCalled();
      expect(opened).toEqual([`${proxy.base}events`, `${proxy.base}events`]);
    } finally {
      bus.close();
    }
    expect(proxy.escapes).toEqual([]);
  });

  it("signs in under the prefix: one-hit and password, cookies with no Path", async () => {
    const { salt, hash } = hashPassword("open-sesame");
    await mount(
      createAuthGuard({
        secrets: { passwordHash: hash, salt, cookieSecret: "test-cookie-secret", updatedAt: "" },
        oneHitToken: "TOK",
      }),
    );
    const base = proxy.base as string;

    // One-hit: the redirect is relative and lands back on the mount.
    const hit = await realFetch(`${base}?token=TOK`, { redirect: "manual" });
    expect(hit.status).toBe(303);
    const loc = hit.headers.get("location")!;
    expect(new URL(loc, `${base}?token=TOK`).href).toBe(base);
    const oneHitCookie = hit.headers.get("set-cookie")!;
    expect(oneHitCookie).toContain("jlcode_session=");
    expect(oneHitCookie).not.toMatch(/path=/i);

    // A deep page asked for unauthenticated: the login page's post target,
    // resolved against that page, is `<mount>/login`.
    const deepUrl = `${base}conversation/cv_x/file/fu_y/0`;
    const deep = await realFetch(deepUrl, { headers: { accept: "text/html" } });
    expect(deep.status).toBe(401);
    const target = /fetch\("([^"]+)"/.exec(await deep.text())![1]!;
    const loginUrl = new URL(target, deepUrl);
    expect(loginUrl.pathname).toBe(`${PREFIX}/login`);

    const bad = await realFetch(loginUrl, { method: "POST", headers: { "content-type": "application/json" }, body: '{"password":"no"}' });
    expect(bad.status).toBe(401);
    const ok = await realFetch(loginUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "open-sesame" }),
    });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")!;
    expect(cookie).not.toMatch(/path=/i);

    // The cookie unlocks the app under the prefix.
    const health = await realFetch(new URL("health", base), { headers: { cookie: cookie.split(";")[0]! } });
    expect(health.status).toBe(200);

    expect(proxy.escapes).toEqual([]);
  });

  it("the proxy does record an escape (so zero means something)", async () => {
    await mount();
    await realFetch(`${proxy.origin}/chat`);
    expect(proxy.escapes).toHaveLength(1);
    expect(proxy.escapes[0]).toMatchObject({ kind: "request", url: "/chat" });
    // The browser's own favicon probe (a file opened top-level) is set apart.
    await realFetch(`${proxy.origin}/favicon.ico`);
    expect(proxy.escapes).toHaveLength(1);
    expect(proxy.implicit).toMatchObject([{ kind: "browser-implicit", url: "/favicon.ico" }]);
  });
});

// ---------------------------------------------------------------------------

describe("SSE keepalive after 25 s idle (both event streams)", () => {
  let storeDir: string;
  let store: ConversationStore;
  beforeEach(() => {
    storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-keepalive-"));
    store = new ConversationStore(storeDir);
  });
  afterEach(async () => {
    vi.useRealTimers();
    await store.close();
    fs.rmSync(storeDir, { recursive: true, force: true });
  });

  function makeApp() {
    return createServer({
      resolveConfig: () => config,
      newSession: (c, conversation) => new Session({ config: c, driver: echoDriver(), conversation }),
      store,
      workingDir: "/work/test",
      version: "0.0.0",
    }).app;
  }

  /** Has `p` settled after the microtask queue drains? */
  async function settled(p: Promise<unknown>): Promise<boolean> {
    let done = false;
    void p.then(() => (done = true));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return done;
  }

  for (const which of ["/events", "/session/:id/events"]) {
    it(`${which} writes ': keepalive' after 25 s without output, and not before`, async () => {
      const app = makeApp();
      const id = which === "/events" ? "" : ((await (await app.request("/session", { method: "POST" })).json()) as { sessionId: string }).sessionId;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const res = await app.request(which.replace(":id", id));
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      const first = dec.decode((await reader.read()).value);
      expect(first).toMatch(/^data: /); // the roster / ready frame

      const next = reader.read();
      await vi.advanceTimersByTimeAsync(24_999);
      expect(await settled(next)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(dec.decode((await next).value)).toBe(": keepalive\n\n");

      // …and again after another 25 s of silence.
      const again = reader.read();
      await vi.advanceTimersByTimeAsync(25_000);
      expect(dec.decode((await again).value)).toBe(": keepalive\n\n");
      await reader.cancel();
    });
  }
});
