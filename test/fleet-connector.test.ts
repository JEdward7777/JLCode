/**
 * The fleet connector against a **fake relay** (X-05b, settled design §11): a
 * `ws` server in the test speaking `src/fleet/protocol.ts`, on localhost only.
 * The app on the other side is a real `createServer` (echo driver, temp store)
 * for the end-to-end cases, and a tiny Hono app for the stream mechanics.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, WebSocket } from "ws";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { createServer } from "../src/server/server";
import { startNodeServer } from "../src/server/node-adapter";
import { createAuthGuard, hashPassword, RELAYED } from "../src/server/auth";
import { ConversationStore } from "../src/persist/conversation-store";
import { echoDriver } from "../src/session/fake";
import { Session } from "../src/session/session";
import { SessionManager } from "../src/session/manager";
import { ToolRegistry } from "../src/tools/registry";
import { fileTools } from "../src/tools/file-tools";
import { askUserTool } from "../src/tools/ask-user";
import { Sandbox } from "../src/tools/sandbox";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import { startConnector, connectUrl, type Connector, type ConnectorTiming } from "../src/fleet/connector";
import { summarize } from "../src/fleet/status";
import {
  CHUNK_REQUEST,
  CHUNK_RESPONSE,
  CREDIT_WINDOW_BYTES,
  MAX_CHUNK_BYTES,
  MAX_REQUEST_BODY_BYTES,
  decodeChunk,
  decodeText,
  encodeChunk,
  encodeText,
  splitChunks,
  type ResFrame,
  type StatusFrame,
  type TextFrame,
} from "../src/fleet/protocol";
import type { LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";

const config: ModelConfig = {
  id: "cfg_x",
  name: "Test",
  openRouterKey: "sk",
  model: "m",
  defaultMode: "code",
  defaultApproval: "manual",
  createdAt: "",
  updatedAt: "",
};

const TOKEN = "jlf1.gh-42.bWFjaGluZQ.c2VjcmV0";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, ms = 5000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

// ── the fake relay ─────────────────────────────────────────────────────────

/** One accepted machine socket, as the DO would see it. */
class RelayConn {
  readonly frames: TextFrame[] = [];
  readonly texts: string[] = [];
  readonly chunks = new Map<number, Uint8Array[]>();
  readonly chunkSizes: number[] = [];
  closed: { code: number } | undefined;
  answerPings = true;

  constructor(
    readonly ws: WebSocket,
    readonly headers: http.IncomingHttpHeaders,
    readonly at: number,
  ) {
    ws.on("message", (data, isBinary) => {
      const bytes = data as Buffer;
      if (isBinary) {
        const c = decodeChunk(bytes)!;
        expect(c.type).toBe(CHUNK_RESPONSE);
        this.chunkSizes.push(c.payload.byteLength);
        const list = this.chunks.get(c.id) ?? [];
        list.push(new Uint8Array(c.payload));
        this.chunks.set(c.id, list);
        return;
      }
      const text = bytes.toString("utf8");
      this.texts.push(text);
      if (text === "ping") {
        if (this.answerPings) ws.send("pong");
        return;
      }
      const f = decodeText(text);
      if (f && f !== "ping" && f !== "pong") this.frames.push(f);
    });
    ws.on("close", (code) => (this.closed = { code }));
  }

  private nextId = 100;

  /** Relay one request; body (if any) goes as ≤256 KiB chunks then `end`. */
  request(method: string, p: string, opts: { headers?: [string, string][]; body?: string | Uint8Array } = {}): number {
    const id = this.nextId++;
    const body = typeof opts.body === "string" ? new TextEncoder().encode(opts.body) : opts.body;
    this.ws.send(encodeText({ t: "req", id, method, path: p, headers: opts.headers ?? [], body: body !== undefined }));
    if (body !== undefined) {
      for (const part of splitChunks(body)) this.ws.send(encodeChunk(CHUNK_REQUEST, id, part));
      this.ws.send(encodeText({ t: "end", id }));
    }
    return id;
  }

  head(id: number): ResFrame | undefined {
    return this.frames.find((f): f is ResFrame => f.t === "res" && f.id === id);
  }
  ended(id: number): boolean {
    return this.frames.some((f) => f.t === "end" && f.id === id);
  }
  errored(id: number): string | undefined {
    const f = this.frames.find((x) => x.t === "error" && x.id === id);
    return f && f.t === "error" ? f.message : undefined;
  }
  bytes(id: number): number {
    return (this.chunks.get(id) ?? []).reduce((n, c) => n + c.byteLength, 0);
  }
  body(id: number): Uint8Array {
    const parts = this.chunks.get(id) ?? [];
    const out = new Uint8Array(this.bytes(id));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  }
  text(id: number): string {
    return new TextDecoder().decode(this.body(id));
  }
  statuses(): StatusFrame[] {
    return this.frames.filter((f): f is StatusFrame => f.t === "status");
  }
  async response(id: number): Promise<{ head: ResFrame; text: string }> {
    await until(() => this.ended(id) || this.errored(id) !== undefined, 5000, `response ${id}`);
    if (this.errored(id) !== undefined) throw new Error(`relayed error: ${this.errored(id)}`);
    return { head: this.head(id)!, text: this.text(id) };
  }
}

/** `hold`: send the head and body but never end the response — an endless body. */
type Decision = { status: number; body?: string; hold?: boolean } | undefined;

class FakeRelay {
  readonly conns: RelayConn[] = [];
  readonly attempts: { at: number; headers: http.IncomingHttpHeaders; refused?: number }[] = [];
  /** Refuse an upgrade with an HTTP status, or accept (undefined). */
  decide: (attempt: number) => Decision = () => undefined;
  private server!: http.Server;
  private wss!: WebSocketServer;
  private held: import("node:stream").Duplex[] = [];
  url = "";

  async start(): Promise<void> {
    this.wss = new WebSocketServer({ noServer: true });
    this.server = http.createServer((_req, res) => res.writeHead(404).end());
    this.server.on("upgrade", (req, socket, head) => {
      // Node takes its own listener off a socket it hands over here, and the
      // connector drops the connection as soon as it has read a refusal: the
      // reset that can follow is no error of anyone's.
      socket.on("error", () => {});
      expect(req.url).toBe("/machine/connect");
      const decision = this.decide(this.attempts.length);
      this.attempts.push({ at: Date.now(), headers: req.headers, refused: decision?.status });
      if (decision?.hold) {
        socket.write(`HTTP/1.1 ${decision.status} Refused\r\nContent-Type: text/plain\r\n\r\n${decision.body ?? ""}`);
        this.held.push(socket);
        return;
      }
      if (decision) {
        const body = decision.body ?? "";
        socket.end(
          `HTTP/1.1 ${decision.status} Refused\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
        );
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.conns.push(new RelayConn(ws, req.headers, Date.now())));
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async conn(n: number): Promise<RelayConn> {
    await until(() => this.conns.length > n, 5000, `connection #${n}`);
    return this.conns[n]!;
  }

  async stop(): Promise<void> {
    for (const c of this.conns) c.ws.terminate();
    for (const s of this.held) s.destroy();
    this.wss.close();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

// ── fixtures ───────────────────────────────────────────────────────────────

let relay: FakeRelay;
let storeDir: string;
let store: ConversationStore;
let connectors: Connector[];
let log: string[];
const savedEnv = { config: process.env.JLCODE_CONFIG_DIR, data: process.env.JLCODE_DATA_DIR };

beforeEach(async () => {
  storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-fleet-"));
  // Never Joshua's real config: anything that resolves paths lands here.
  process.env.JLCODE_CONFIG_DIR = path.join(storeDir, "config");
  process.env.JLCODE_DATA_DIR = path.join(storeDir, "data");
  store = new ConversationStore(path.join(storeDir, "conversations"));
  relay = new FakeRelay();
  await relay.start();
  connectors = [];
  log = [];
});

afterEach(async () => {
  await Promise.all(connectors.map((c) => c.close()));
  await relay.stop();
  await store.close();
  fs.rmSync(storeDir, { recursive: true, force: true });
  process.env.JLCODE_CONFIG_DIR = savedEnv.config;
  process.env.JLCODE_DATA_DIR = savedEnv.data;
  if (savedEnv.config === undefined) delete process.env.JLCODE_CONFIG_DIR;
  if (savedEnv.data === undefined) delete process.env.JLCODE_DATA_DIR;
});

function realServer(extra: Partial<Parameters<typeof createServer>[0]> = {}) {
  return createServer({
    resolveConfig: () => config,
    newSession: (c, conversation) => new Session({ config: c, driver: echoDriver(), conversation }),
    store,
    workingDir: "/work/test",
    version: "0.0.0",
    ...extra,
  });
}

function connect(
  app: { fetch(r: Request, env?: unknown): Response | Promise<Response> },
  opts: { manager?: SessionManager; timing?: Partial<ConnectorTiming>; nonce?: string; name?: string } = {},
): Connector {
  const c = startConnector({
    app,
    manager: opts.manager ?? new SessionManager(),
    fleet: { url: relay.url, token: TOKEN, instanceId: "inst-abc" },
    name: opts.name ?? "box · proj",
    version: "9.9.9",
    log: (line) => log.push(line),
    random: () => 0.5, // jitter factor exactly 1.0
    ...(opts.nonce ? { processNonce: opts.nonce } : {}),
    timing: { backoffBaseMs: 20, backoffCapMs: 200, conflictRetryMs: 100, statusSettleMs: 10, statusMinGapMs: 100, ...opts.timing },
  });
  connectors.push(c);
  return c;
}

// ── tests ──────────────────────────────────────────────────────────────────

describe("connecting (§2 Connection)", () => {
  it("builds the ws URL from the proxy origin", () => {
    expect(connectUrl("https://fleet.example.dev")).toBe("wss://fleet.example.dev/machine/connect");
    expect(connectUrl("http://127.0.0.1:8787/")).toBe("ws://127.0.0.1:8787/machine/connect");
  });

  it("sends the token, version, kind, instance, nonce, encoded name and version; pings first, then status", async () => {
    const { app, manager } = realServer();
    connect(app, { manager, name: "box · my proj" });
    const conn = await relay.conn(0);
    const h = conn.headers;
    expect(h.authorization).toBe(`Bearer ${TOKEN}`);
    expect(h["x-jlcode-fleet"]).toBe("1");
    expect(h["x-jlcode-kind"]).toBe("jlcode");
    expect(h["x-jlcode-instance"]).toBe("inst-abc");
    expect(h["x-jlcode-process"]).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(decodeURIComponent(String(h["x-jlcode-name"]))).toBe("box · my proj");
    expect(h["x-jlcode-version"]).toBe("9.9.9");
    await until(() => conn.statuses().length === 1);
    expect(conn.texts[0]).toBe("ping");
    expect(log).toContain("fleet: connected");
  });
});

describe("relayed requests, end to end through app.fetch (§8 Dispatch)", () => {
  it("answers a GET with head, body and end", async () => {
    const { app } = realServer();
    connect(app);
    const conn = await relay.conn(0);
    const id = conn.request("GET", "/health");
    const { head, text } = await conn.response(id);
    expect(head.status).toBe(200);
    expect(head.headers.find(([n]) => n === "content-type")?.[1]).toContain("application/json");
    expect(JSON.parse(text)).toMatchObject({ ok: true, version: "0.0.0" });
  });

  it("answers a POST whose body arrives in chunks, and a second POST continues the thread", async () => {
    const { app, manager } = realServer();
    connect(app, { manager });
    const conn = await relay.conn(0);
    const first = await conn.response(
      conn.request("POST", "/chat", { headers: [["content-type", "application/json"]], body: JSON.stringify({ text: "hello fleet" }) }),
    );
    expect(first.head.status).toBe(200);
    const { sessionId } = JSON.parse(first.text) as { sessionId: string };
    expect(manager.get(sessionId)).toBeDefined();
    const second = await conn.response(
      conn.request("POST", "/chat", { headers: [["content-type", "application/json"]], body: JSON.stringify({ text: "again", sessionId }) }),
    );
    expect(JSON.parse(second.text).sessionId).toBe(sessionId);
    const said = manager.get(sessionId)!.conversation.entries.filter((e) => e.type === "user").map((e) => (e as { text: string }).text);
    expect(said).toEqual(["hello fleet", "again"]);
  });

  it("reassembles a request body larger than one chunk", async () => {
    const app = new Hono();
    app.post("/echo-len", async (c) => c.json({ n: (await c.req.arrayBuffer()).byteLength }));
    connect(app);
    const conn = await relay.conn(0);
    const body = new Uint8Array(MAX_CHUNK_BYTES * 2 + 5).fill(1);
    const { text } = await conn.response(conn.request("POST", "/echo-len", { body }));
    expect(JSON.parse(text).n).toBe(body.byteLength);
  });

  it("streams the multiplexed /events SSE, and a cancel from the relay unsubscribes it from the manager", async () => {
    const { app, manager } = realServer();
    connect(app, { manager });
    const conn = await relay.conn(0);
    await until(() => conn.statuses().length === 1);
    const baseline = manager.listenerCount; // the connector's own status subscription
    const id = conn.request("GET", "/events", { headers: [["accept", "text/event-stream"]] });
    await until(() => conn.text(id).includes('"type":"roster"'), 5000, "roster");
    expect(conn.head(id)!.headers.find(([n]) => n === "content-type")?.[1]).toContain("text/event-stream");
    expect(manager.listenerCount).toBe(baseline + 1);

    // A session event made directly on the app arrives through the relay.
    await app.request("/session", { method: "POST" });
    await until(() => conn.text(id).includes('"type":"session-added"'), 5000, "session-added");

    conn.ws.send(encodeText({ t: "cancel", id }));
    await until(() => manager.listenerCount === baseline, 5000, "listener released");
    expect(conn.ended(id)).toBe(false); // cancelled, not finished
  });

  it("sends `error` before a head when the app throws", async () => {
    const app = { fetch: () => Promise.reject(new Error("kaboom")) };
    connect(app);
    const conn = await relay.conn(0);
    const id = conn.request("GET", "/x");
    await until(() => conn.errored(id) !== undefined);
    expect(conn.errored(id)).toBe("kaboom");
    expect(conn.head(id)).toBeUndefined();
  });

  it("answers 413 itself for a request body over 32 MiB, and never calls the app", async () => {
    let called = false;
    const app = new Hono();
    app.post("/up", (c) => {
      called = true;
      return c.text("ok");
    });
    connect(app);
    const conn = await relay.conn(0);
    const { head, text } = await conn.response(conn.request("POST", "/up", { body: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1) }));
    expect(head.status).toBe(413);
    expect(JSON.parse(text).error).toContain("too large");
    expect(called).toBe(false);
    // and the link is still good for the next request
    const next = await conn.response(conn.request("POST", "/up", { body: "small" }));
    expect(next.head.status).toBe(200);
  });

  it("drops cookie, authorization and accept-encoding before the app sees the request", async () => {
    let seen: Record<string, string> = {};
    const app = new Hono();
    app.get("/h", (c) => {
      seen = Object.fromEntries(c.req.raw.headers.entries());
      return c.text("ok");
    });
    connect(app);
    const conn = await relay.conn(0);
    await conn.response(
      conn.request("GET", "/h", {
        headers: [
          ["cookie", "__Host-jlf_session=secret"],
          ["authorization", "Bearer x"],
          ["accept-encoding", "gzip, br"],
          ["x-forwarded-for", "1.2.3.4"],
          ["accept", "text/html"],
        ],
      }),
    );
    expect(seen.cookie).toBeUndefined();
    expect(seen.authorization).toBeUndefined();
    expect(seen["accept-encoding"]).toBeUndefined();
    expect(seen["x-forwarded-for"]).toBeUndefined();
    expect(seen.accept).toBe("text/html");
  });
});

describe("streaming: coalescing, chunking, credit, cancel (§2 Bodies, Flow control)", () => {
  it("coalesces a fast trickle into ≤ 20 frames a second and reassembles it exactly", async () => {
    const app = new Hono();
    app.get("/trickle", (c) =>
      streamSSE(c, async (stream) => {
        for (let i = 0; i < 100; i++) {
          await stream.writeSSE({ data: `token ${i}` });
          await sleep(3);
        }
      }),
    );
    connect(app);
    const conn = await relay.conn(0);
    const started = Date.now();
    const id = conn.request("GET", "/trickle");
    const { text } = await conn.response(id);
    const elapsed = Date.now() - started;
    for (let i = 0; i < 100; i++) expect(text).toContain(`data: token ${i}\n\n`);
    const frames = conn.chunks.get(id)!.length;
    // One frame per 50 ms window at most, plus the end-of-stream flush.
    expect(frames).toBeLessThanOrEqual(Math.ceil(elapsed / 50) + 2);
    expect(frames).toBeLessThan(100);
  });

  it("answers a short JSON body without waiting out the coalescing window", async () => {
    const app = new Hono();
    app.get("/j", (c) => c.json({ a: 1 }));
    connect(app, { timing: { coalesceMs: 5_000 } });
    const conn = await relay.conn(0);
    const started = Date.now();
    await conn.response(conn.request("GET", "/j"));
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("stops at the 1 MiB credit window and resumes as credit is granted", async () => {
    const total = 3 * 1024 * 1024 + 1234;
    const source = new Uint8Array(total);
    for (let i = 0; i < total; i++) source[i] = (i * 7) % 256;
    let pulled = 0;
    const app = {
      fetch: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (pulled >= total) return controller.close();
              const n = Math.min(64 * 1024, total - pulled);
              controller.enqueue(source.slice(pulled, pulled + n));
              pulled += n;
            },
          }),
          { headers: { "content-type": "application/octet-stream" } },
        ),
    };
    connect(app);
    const conn = await relay.conn(0);
    const id = conn.request("GET", "/big");
    await until(() => conn.bytes(id) >= CREDIT_WINDOW_BYTES, 5000, "first window");
    await sleep(150);
    expect(conn.bytes(id)).toBe(CREDIT_WINDOW_BYTES); // paused: nothing past the window
    expect(pulled).toBeLessThan(CREDIT_WINDOW_BYTES + 3 * MAX_CHUNK_BYTES); // and not reading ahead without bound
    expect(conn.ended(id)).toBe(false);

    let granted = 0;
    while (!conn.ended(id)) {
      const have = conn.bytes(id);
      if (have - granted >= CREDIT_WINDOW_BYTES || have === total) {
        conn.ws.send(encodeText({ t: "credit", id, bytes: have - granted }));
        granted = have;
      }
      await sleep(5);
      expect(conn.bytes(id) - granted).toBeLessThanOrEqual(CREDIT_WINDOW_BYTES);
    }
    expect(Buffer.compare(conn.body(id), source)).toBe(0); // `toEqual` takes many seconds over 3 MB
    expect(Math.max(...conn.chunkSizes)).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
  });

  it("a single 10 MiB buffer response never runs past the window plus one chunk", async () => {
    const total = 10 * 1024 * 1024;
    const source = new Uint8Array(total);
    for (let i = 0; i < total; i++) source[i] = (i * 13) % 256;
    // One whole buffer — as JLCode's file routes answer (`readFile` → `new Response(bytes)`).
    const app = { fetch: () => new Response(source, { headers: { "content-type": "application/octet-stream" } }) };
    connect(app);
    const conn = await relay.conn(0);
    const id = conn.request("GET", "/file");
    await until(() => conn.bytes(id) >= CREDIT_WINDOW_BYTES, 5000, "first window");
    await sleep(150);
    expect(conn.bytes(id)).toBeLessThanOrEqual(CREDIT_WINDOW_BYTES + MAX_CHUNK_BYTES);
    let granted = 0;
    let worst = 0;
    while (!conn.ended(id)) {
      const have = conn.bytes(id);
      worst = Math.max(worst, have - granted);
      if (have > granted) {
        conn.ws.send(encodeText({ t: "credit", id, bytes: have - granted }));
        granted = have;
      }
      await sleep(5);
    }
    worst = Math.max(worst, conn.bytes(id) - granted);
    expect(worst).toBeLessThanOrEqual(CREDIT_WINDOW_BYTES + MAX_CHUNK_BYTES);
    // Byte compare: a deep `toEqual` over 10 MiB takes longer than the test.
    expect(Buffer.compare(Buffer.from(conn.body(id)), Buffer.from(source))).toBe(0);
    expect(Math.max(...conn.chunkSizes)).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
  });

  it("a cancel aborts the handler's stream and the request's signal", async () => {
    let aborted = false;
    let signalAborted = false;
    const app = new Hono();
    app.get("/forever", (c) =>
      streamSSE(c, async (stream) => {
        stream.onAbort(() => (aborted = true));
        c.req.raw.signal.addEventListener("abort", () => (signalAborted = true));
        while (!stream.aborted) {
          await stream.writeSSE({ data: "tick" });
          await sleep(10);
        }
      }),
    );
    connect(app);
    const conn = await relay.conn(0);
    const id = conn.request("GET", "/forever");
    await until(() => conn.bytes(id) > 0);
    conn.ws.send(encodeText({ t: "cancel", id }));
    await until(() => aborted && signalAborted, 5000, "abort");
    const after = conn.bytes(id);
    await sleep(150);
    expect(conn.bytes(id)).toBe(after); // nothing more sent for a cancelled stream
  });

  it("losing the socket cancels what was in flight on it", async () => {
    let aborted = false;
    const app = new Hono();
    app.get("/forever", (c) =>
      streamSSE(c, async (stream) => {
        stream.onAbort(() => (aborted = true));
        while (!stream.aborted) {
          await stream.writeSSE({ data: "tick" });
          await sleep(10);
        }
      }),
    );
    connect(app);
    const conn = await relay.conn(0);
    const id = conn.request("GET", "/forever");
    await until(() => conn.bytes(id) > 0);
    conn.ws.terminate();
    await until(() => aborted, 5000, "abort on socket loss");
  });
});

describe("RELAYED and the password guard (§8, D-40)", () => {
  function guardedServer() {
    const { salt, hash } = hashPassword("pw");
    return realServer({ auth: createAuthGuard({ secrets: { passwordHash: hash, salt, cookieSecret: "c".repeat(64), updatedAt: "" } }) });
  }

  it("a relayed request passes an outward serve's guard", async () => {
    const { app } = guardedServer();
    connect(app);
    const conn = await relay.conn(0);
    const { head } = await conn.response(conn.request("GET", "/health"));
    expect(head.status).toBe(200);
  });

  it("a direct request is still guarded, and nothing from outside can claim RELAYED", async () => {
    const { app } = guardedServer();
    expect((await app.request("/health")).status).toBe(401);
    // Look-alike envs: a string key, the symbol's description, a forged flag.
    for (const env of [{ RELAYED: true }, { "jlcode.fleet.relayed": true }, { [Symbol("jlcode.fleet.relayed")]: true }, { [RELAYED]: "true" }]) {
      expect((await app.fetch(new Request("http://x/health"), env)).status).toBe(401);
    }
    expect((await app.fetch(new Request("http://x/health"), { [RELAYED]: true })).status).toBe(200);

    // Over a real socket: the Node adapter passes no env, so headers can't help.
    const server = await startNodeServer((req) => app.fetch(req), { host: "127.0.0.1", port: 0, fallback: false });
    try {
      const port = (server.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { "x-jlcode-relayed": "true", "x-jlcode-fleet": "1" } });
      expect(res.status).toBe(401);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("reconnecting (§8 Reconnect)", () => {
  it("backs off 1×, 2×, 4× … to the cap, and a connection that stayed up resets it", async () => {
    // Accept, then the relay closes at once (1012, a redeploy) — five times;
    // the sixth stays up past stableMs before it is closed.
    const app = new Hono();
    connect(app, { timing: { backoffBaseMs: 40, backoffCapMs: 320, stableMs: 200 } });
    for (let n = 0; n < 5; n++) {
      const c = await relay.conn(n);
      c.ws.close(1012);
    }
    const stable = await relay.conn(5);
    await sleep(260);
    stable.ws.close(1012);
    await relay.conn(6);
    const gaps = relay.conns.slice(1, 6).map((c, i) => c.at - relay.conns[i]!.at);
    // 40, 80, 160, 320, 320 (capped) — a timer never fires early, so each gap
    // is at least its delay; the slack above is for a loaded machine.
    for (const [i, want] of [40, 80, 160, 320, 320].entries()) expect(gaps[i]).toBeGreaterThanOrEqual(want - 2);
    expect(gaps[4]).toBeLessThan(320 + 250); // capped, not 640
    // after the stable connection: back to the base delay (40), not the cap (320)
    const resetGap = relay.conns[6]!.at - (stable.at + 260);
    expect(resetGap).toBeLessThan(250);
    expect(log.filter((l) => l.startsWith("fleet: connection lost"))).toHaveLength(6);
  });

  it("a blip reconnects with the same process nonce; another process has its own", async () => {
    const app = new Hono();
    connect(app);
    const first = await relay.conn(0);
    first.ws.terminate(); // no close frame: a dropped TCP connection
    const second = await relay.conn(1);
    expect(second.headers["x-jlcode-process"]).toBe(first.headers["x-jlcode-process"]);
    connect(app, { nonce: "another-process-nonce" });
    const third = await relay.conn(2);
    expect(third.headers["x-jlcode-process"]).toBe("another-process-nonce");
  });

  it("a missing pong drops the socket and reconnects with the same nonce", async () => {
    const app = new Hono();
    connect(app, { timing: { pingMs: 40 } });
    const first = await relay.conn(0);
    first.answerPings = false;
    const second = await relay.conn(1);
    expect(second.headers["x-jlcode-process"]).toBe(first.headers["x-jlcode-process"]);
    await until(() => first.closed !== undefined, 5000, "old socket closed");
    expect(second.at - first.at).toBeGreaterThanOrEqual(80); // two intervals without a pong
    expect(log.some((l) => l.includes("no reply to keepalive"))).toBe(true);
  });

  it("the proxy's 503 (not configured) is transient: retried, printed once per outage", async () => {
    relay.decide = (n) => (n < 3 ? { status: 503, body: "proxy not configured" } : undefined);
    const c = connect(new Hono());
    await relay.conn(0);
    await until(() => c.state === "connected");
    expect(relay.attempts.slice(0, 3).every((a) => a.refused === 503)).toBe(true);
    expect(log.filter((l) => l.startsWith("fleet: connection lost"))).toEqual([
      "fleet: connection lost — retrying (HTTP 503: proxy not configured)",
    ]);
    expect(log.at(-1)).toBe("fleet: connected");
  });

  it("reminds every interval while down, with the last error", async () => {
    relay.decide = () => ({ status: 502, body: "bad gateway" });
    connect(new Hono(), { timing: { reminderMs: 60 } });
    await until(() => log.some((l) => l.startsWith("fleet: still not connected")), 5000, "reminder");
    expect(log.find((l) => l.startsWith("fleet: still not connected"))).toBe("fleet: still not connected — last error: HTTP 502: bad gateway");
    expect(log.filter((l) => l.startsWith("fleet: connection lost"))).toHaveLength(1);
  });

  it("409 — another serve of this workspace — retries slowly and says so once", async () => {
    relay.decide = (n) => (n < 4 ? { status: 409 } : undefined);
    const c = connect(new Hono(), { timing: { conflictRetryMs: 60, backoffBaseMs: 1 } });
    await relay.conn(0);
    await until(() => c.state === "connected");
    const dup = log.filter((l) => l.includes("another serve of this workspace"));
    expect(dup).toEqual(["fleet: another serve of this workspace is on the fleet — this one is local for now"]);
    const gaps = relay.attempts.slice(1, 5).map((a, i) => a.at - relay.attempts[i]!.at);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(58); // the slow retry, not the 1 ms backoff
    expect(log.some((l) => l.startsWith("fleet: connection lost"))).toBe(false);
    expect(c.state).toBe("connected");
  });
});

describe("stop conditions (§8)", () => {
  async function refusedOnce(status: number, body = ""): Promise<Connector> {
    relay.decide = () => ({ status, body });
    const c = connect(new Hono());
    await until(() => c.state === "stopped", 5000, "stopped");
    await sleep(120); // several base backoffs: no second attempt
    expect(relay.attempts).toHaveLength(1);
    return c;
  }

  it("an endless refusal body is read only so far — the attempt still settles and retries", async () => {
    relay.decide = (n) => (n === 0 ? { status: 503, body: "x".repeat(8192), hold: true } : undefined);
    const c = connect(new Hono());
    await relay.conn(0);
    await until(() => c.state === "connected");
    expect(log[0]).toMatch(/^fleet: connection lost — retrying \(HTTP 503: x+…\)$/);
  });

  it("a fleet.url that isn't a URL stops with a clear line instead of throwing", async () => {
    const c = startConnector({
      app: new Hono(),
      manager: new SessionManager(),
      fleet: { url: "not a url at all", token: TOKEN, instanceId: "i" },
      name: "n",
      version: "v",
      log: (line) => log.push(line),
    });
    connectors.push(c);
    expect(c.state).toBe("stopped");
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('fleet: cannot connect to "not a url at all"');
  });

  it("401 stops: revoked", async () => {
    await refusedOnce(401);
    expect(log).toEqual([
      `fleet: this machine was revoked on the fleet page — serving locally; pair again with \`jlcode fleet pair ${relay.url}\``,
    ]);
  });

  it("403 stops, showing the proxy's own reason (control characters stripped)", async () => {
    await refusedOnce(403, "this proxy is private\u001b[2J — ask its owner\u202e");
    expect(log[0]).toContain("belongs to another machine");
    expect(log[0]).toContain("HTTP 403: this proxy is private[2J — ask its owner)");
    expect(log[0]).not.toMatch(/[\u001b\u202e]/);
  });

  it("426 stops and names the versions the proxy speaks", async () => {
    await refusedOnce(426, JSON.stringify({ supported: [2, 3] }));
    expect(log[0]).toContain("the proxy speaks fleet protocol 2, 3, this JLCode speaks 1");
  });

  it("close 4001 after accept stops: revoked", async () => {
    const c = connect(new Hono());
    const conn = await relay.conn(0);
    conn.ws.close(4001, "revoked");
    await until(() => c.state === "stopped", 5000, "stopped");
    await sleep(120);
    expect(relay.conns).toHaveLength(1);
    expect(log.at(-1)).toContain("revoked on the fleet page");
  });

  it("close() ends the socket cleanly and never reconnects", async () => {
    const c = connect(new Hono());
    const conn = await relay.conn(0);
    await until(() => c.state === "connected"); // the relay has the socket a moment before the connector does
    await c.close();
    await until(() => conn.closed !== undefined);
    expect(conn.closed!.code).toBe(1000);
    await sleep(100);
    expect(relay.conns).toHaveLength(1);
  });
});

// ── status summary (§6) ────────────────────────────────────────────────────

/** First turn asks the person a question (or calls a tool needing approval). */
function callThenAnswer(name: string, args: unknown): LlmDriver {
  let n = 0;
  return {
    async *streamChat(): AsyncGenerator<StreamEvent> {
      n++;
      if (n === 1) {
        yield { type: "tool_call", index: 0, id: "c1", name, argsDelta: JSON.stringify(args) };
        yield { type: "finish", reason: "tool_calls" };
      } else {
        yield { type: "text", delta: "Done." };
        yield { type: "finish", reason: "stop" };
      }
    },
  };
}

function toolSession(driver: LlmDriver): Session {
  return new Session({
    config,
    driver,
    tools: new ToolRegistry([...fileTools(), askUserTool()]),
    sandbox: new Sandbox([storeDir]),
    gate: new ModeApprovalGate("code", "manual"),
  });
}

describe("status summary (§6)", () => {
  it("is agent-neutral at its core, with the JLCode detail in the extension — and carries no text", () => {
    const manager = new SessionManager();
    manager.add(new Session({ config, driver: echoDriver() }));
    const s = summarize(manager, "1.2.3");
    expect(Object.keys(s).sort()).toEqual(["awaiting", "busy", "jlcode", "kind", "t", "title"]);
    expect(s).toEqual({ t: "status", kind: "jlcode", busy: false, awaiting: [], title: null, jlcode: { sessions: 1, agents: 0, version: "1.2.3" } });
  });

  it("is pushed from real session events: awaiting-input, then approval, highest rank first", async () => {
    const manager = new SessionManager();
    connect(new Hono(), { manager });
    const conn = await relay.conn(0);
    await until(() => conn.statuses().length === 1);
    expect(conn.statuses()[0]).toMatchObject({ busy: false, awaiting: [], title: null, jlcode: { sessions: 0, agents: 0 } });

    const asker = manager.add(toolSession(callThenAnswer("ask_user", { question: "Which one?" })));
    await asker.send("go");
    expect(asker.status).toBe("awaiting-input");
    await until(() => conn.statuses().at(-1)!.awaiting.includes("input"), 5000, "input status");

    const writer = manager.add(toolSession(callThenAnswer("write_file", { path: "a.txt", content: "x" })));
    await writer.send("write");
    expect(writer.status).toBe("awaiting-approval");
    await until(() => conn.statuses().at(-1)!.awaiting.length === 2, 5000, "approval status");
    const last = conn.statuses().at(-1)!;
    expect(last.awaiting).toEqual(["approval", "input"]);
    expect(last.jlcode).toEqual({ sessions: 2, agents: 0, version: "9.9.9" });
    expect(typeof last.lastActivity).toBe("number");
    expect(JSON.stringify(conn.statuses())).not.toContain("Which one?");

    await writer.approve({ approve: true });
    await until(() => JSON.stringify(conn.statuses().at(-1)!.awaiting) === '["input"]', 5000, "approval cleared");
  });

  it("is debounced — at most one per gap, leading and trailing — and sent only on change", async () => {
    const manager = new SessionManager();
    connect(new Hono(), { manager, timing: { statusMinGapMs: 300, statusSettleMs: 5 } });
    const conn = await relay.conn(0);
    await until(() => conn.statuses().length === 1);
    // A burst of changes: sessions added one after another.
    for (let i = 0; i < 6; i++) {
      manager.add(new Session({ config, driver: echoDriver() }));
      await sleep(20);
    }
    await until(() => conn.statuses().at(-1)!.jlcode!.sessions === 6, 5000, "trailing edge");
    await sleep(350);
    const st = conn.statuses();
    expect(st.length).toBeLessThanOrEqual(3); // connect + at most leading + trailing within the burst
    const times = conn.frames.filter((f) => f.t === "status").length;
    expect(times).toBe(st.length);
    // No change → nothing new.
    const before = st.length;
    manager.get(manager.list()[0]!.id)!.setModeApproval("ask", undefined); // an event that alters nothing in the summary
    await sleep(350);
    expect(conn.statuses().length).toBe(before);
  });

  it("is pushed again on every reconnect", async () => {
    const manager = new SessionManager();
    connect(new Hono(), { manager });
    const first = await relay.conn(0);
    await until(() => first.statuses().length === 1);
    first.ws.close(1012);
    const second = await relay.conn(1);
    await until(() => second.statuses().length === 1, 5000, "status on reconnect");
  });
});
