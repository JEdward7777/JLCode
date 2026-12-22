/**
 * Shared test plumbing: drive the Worker the way a browser, a CLI and a
 * connector would — inside `workerd`, no network.
 *
 * - {@link call} sends a request through the Worker's `fetch` with the test
 *   bindings (optionally overridden — the DO keeps the configured ones).
 * - {@link signIn} gets a session cookie through `/auth/dev`.
 * - {@link pair} pairs a machine through the real `/pair/start` → `/pair/approve`
 *   → `/pair/poll` flow and returns its token.
 * - {@link connect} is a **fake connector**: a WebSocket to `/machine/connect`
 *   accepted in the test, speaking `src/fleet/protocol.ts`.
 */
import { env } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import worker from "../src/index";
import type { Person } from "../src/person";
import {
  CHUNK_RESPONSE,
  PING,
  decodeChunk,
  decodeText,
  encodeChunk,
  encodeText,
  formatToken,
  randomId,
  secretHash,
  splitChunks,
  type Chunk,
  type HeaderList,
  type ReqFrame,
  type TextFrame,
} from "../../src/fleet/protocol";
import type { Env } from "../src/env";

/** `/auth/dev` only answers on localhost, so every test request uses it. */
export const ORIGIN = "http://localhost";

export type EnvOverride = Partial<Record<keyof Env, string | undefined>>;

export function testEnv(override: EnvOverride = {}): Env {
  return { ...(env as unknown as Env), ...override } as Env;
}

export async function call(path: string, init: RequestInit = {}, override: EnvOverride = {}): Promise<Response> {
  const url = path.startsWith("http") ? path : ORIGIN + path;
  return worker.fetch(new Request(url, init), testEnv(override), createExecutionContext());
}

/** A JSON POST from the proxy's own page (cookie + matching Origin). */
export function post(path: string, cookie: string | undefined, body: unknown = {}, extra: Record<string, string> = {}): Promise<Response> {
  return call(path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}), ...extra },
    body: JSON.stringify(body),
  });
}

export function get(path: string, cookie?: string, extra: Record<string, string> = {}): Promise<Response> {
  return call(path, { headers: { ...(cookie ? { cookie } : {}), ...extra } });
}

export function del(path: string, cookie: string): Promise<Response> {
  return call(path, { method: "DELETE", headers: { origin: ORIGIN, cookie } });
}

/** The `name=value` of a `Set-Cookie` that sets `name`. */
export function cookieFrom(res: Response, name: string): string | undefined {
  for (const c of res.headers.getSetCookie()) {
    const pair = c.split(";")[0]!;
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair;
  }
  return undefined;
}

export interface Person1 {
  id: string;
  ownerKey: string;
  cookie: string;
}

/** Sign in as GitHub id `id` through `/auth/dev`. */
export async function signIn(id: string, login = `user${id}`): Promise<Person1> {
  const res = await get(`/auth/dev?id=${id}&login=${encodeURIComponent(login)}`);
  const cookie = cookieFrom(res, "__Host-jlf_session");
  if (res.status !== 302 || !cookie) throw new Error(`sign-in for ${id} failed: ${res.status} ${await res.text()}`);
  return { id, ownerKey: `gh-${id}`, cookie };
}

export function personStub(ownerKey: string): DurableObjectStub<Person> {
  return env.PERSON.get(env.PERSON.idFromName(ownerKey));
}

/** Run inside a person's DO (its internals, its timing). */
export function inPerson<R>(ownerKey: string, fn: (instance: Person, state: DurableObjectState) => R | Promise<R>): Promise<R> {
  return runInDurableObject(personStub(ownerKey), fn);
}

export interface Paired {
  token: string;
  machineId: string;
  secret: string;
}

/** Pair a machine for `who` through the real device-code flow. */
export async function pair(who: Person1, hostname = "box", ip = "192.0.2.1"): Promise<Paired> {
  const secret = randomId(32);
  const start = await call("/pair/start", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ protocol: 1, hostname, secretHash: await secretHash(secret) }),
  });
  if (start.status !== 200) throw new Error(`pair/start ${start.status}: ${await start.text()}`);
  const s = (await start.json()) as { device_code: string; user_code: string };
  const approve = await post("/pair/approve", who.cookie, { userCode: s.user_code });
  if (approve.status !== 200) throw new Error(`pair/approve ${approve.status}: ${await approve.text()}`);
  const poll = await call("/pair/poll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_code: s.device_code }) });
  const p = (await poll.json()) as { ok?: boolean; ownerKey: string; machineId: string };
  if (!p.ok) throw new Error(`pair/poll: ${JSON.stringify(p)}`);
  return { token: formatToken({ ownerKey: p.ownerKey, machineId: p.machineId, secret }), machineId: p.machineId, secret };
}

export const newInstanceId = (): string => randomId(16);

export type Received = { kind: "text"; frame: TextFrame | string } | { kind: "chunk"; chunk: Chunk } | { kind: "close"; code: number; reason: string };

/** The fake connector: one machine socket, accepted in the test. */
export class FakeMachine {
  readonly received: Received[] = [];
  private waiters: Array<() => void> = [];
  closed: { code: number; reason: string } | undefined;
  /** Request bodies reassembled per stream id. */
  readonly bodies = new Map<number, Uint8Array[]>();

  constructor(
    readonly ws: WebSocket,
    readonly instanceId: string,
  ) {
    // workerd hands a fetched (client) socket's binary messages over as Blobs
    // unless asked otherwise; Blob reads are async and would reorder frames.
    (ws as WebSocket & { binaryType: string }).binaryType = "arraybuffer";
    ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") {
        const frame = decodeText(e.data);
        this.push({ kind: "text", frame: frame ?? e.data });
      } else {
        const chunk = decodeChunk(new Uint8Array(e.data as ArrayBuffer));
        if (chunk) {
          const list = this.bodies.get(chunk.id) ?? [];
          list.push(chunk.payload.slice());
          this.bodies.set(chunk.id, list);
          this.push({ kind: "chunk", chunk });
        }
      }
    });
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
      this.push({ kind: "close", code: e.code, reason: e.reason });
    });
  }

  private push(r: Received): void {
    this.received.push(r);
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  /** Wait until something received matches; returns it (and leaves it in place). */
  async waitFor<T extends Received>(pred: (r: Received) => r is T, timeoutMs?: number): Promise<T>;
  async waitFor(pred: (r: Received) => boolean, timeoutMs?: number): Promise<Received>;
  async waitFor(pred: (r: Received) => boolean, timeoutMs = 5_000): Promise<Received> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.received.find(pred);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`timed out waiting; received: ${JSON.stringify(this.received.map((r) => (r.kind === "chunk" ? `chunk ${r.chunk.id}` : r)))}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  frames<T extends TextFrame["t"]>(t: T): Extract<TextFrame, { t: T }>[] {
    return this.received
      .filter((r): r is { kind: "text"; frame: TextFrame } => r.kind === "text" && typeof r.frame === "object" && r.frame.t === t)
      .map((r) => r.frame as Extract<TextFrame, { t: T }>);
  }

  async nextReq(after = 0): Promise<ReqFrame> {
    const r = await this.waitFor((x) => x.kind === "text" && typeof x.frame === "object" && x.frame.t === "req" && this.frames("req").indexOf(x.frame) >= after);
    return (r as { frame: ReqFrame }).frame;
  }

  async waitClose(timeoutMs = 5_000): Promise<{ code: number; reason: string }> {
    const r = await this.waitFor((x) => x.kind === "close", timeoutMs);
    return r as { kind: "close"; code: number; reason: string };
  }

  send(frame: TextFrame): void {
    this.ws.send(encodeText(frame));
  }

  ping(): void {
    this.ws.send(PING);
  }

  /** Answer a request: head, body (chunked), end. */
  respond(id: number, status: number, headers: HeaderList, body?: string | Uint8Array): void {
    this.send({ t: "res", id, status, headers });
    if (body !== undefined) {
      const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
      for (const part of splitChunks(bytes)) this.ws.send(encodeChunk(CHUNK_RESPONSE, id, part));
    }
    this.send({ t: "end", id });
  }

  chunk(id: number, data: string | Uint8Array): void {
    this.ws.send(encodeChunk(CHUNK_RESPONSE, id, typeof data === "string" ? new TextEncoder().encode(data) : data));
  }

  status(extra: Partial<import("../../src/fleet/protocol").StatusFrame> = {}): void {
    this.send({ t: "status", kind: "jlcode", busy: false, awaiting: [], title: null, lastActivity: Date.now(), jlcode: { sessions: 1, agents: 0, version: "0.0.0" }, ...extra });
  }

  close(code = 1000): void {
    try {
      this.ws.close(code, "test");
    } catch {
      // already closed
    }
  }
}

export interface ConnectOptions {
  instanceId?: string;
  process?: string;
  name?: string;
  kind?: string;
  version?: string;
  headers?: Record<string, string>;
}

export function connectRequest(token: string, o: ConnectOptions = {}): RequestInit {
  return {
    headers: {
      upgrade: "websocket",
      authorization: `Bearer ${token}`,
      "x-jlcode-fleet": "1",
      "x-jlcode-kind": o.kind ?? "jlcode",
      "x-jlcode-instance": o.instanceId ?? newInstanceId(),
      "x-jlcode-process": o.process ?? "process-nonce-1",
      "x-jlcode-name": encodeURIComponent(o.name ?? "box · repo"),
      "x-jlcode-version": o.version ?? "0.0.0",
      ...o.headers,
    },
  };
}

/** Connect a fake machine; throws with the refusal unless it was accepted. */
export async function connect(token: string, o: ConnectOptions = {}, override: EnvOverride = {}): Promise<FakeMachine> {
  const instanceId = o.instanceId ?? newInstanceId();
  const res = await call("/machine/connect", connectRequest(token, { ...o, instanceId }), override);
  if (res.status !== 101 || !res.webSocket) throw new Error(`connect refused: ${res.status} ${await res.text()}`);
  res.webSocket.accept();
  return new FakeMachine(res.webSocket, instanceId);
}

/** A fleet-page roster socket, collecting what the DO pushes. */
export class Roster {
  readonly messages: Array<Record<string, unknown>> = [];
  closed: { code: number; reason: string } | undefined;
  constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => this.messages.push(JSON.parse(e.data as string) as Record<string, unknown>));
    ws.addEventListener("close", (e) => (this.closed = { code: e.code, reason: e.reason }));
  }
  last(t = "fleet"): Record<string, unknown> | undefined {
    return [...this.messages].reverse().find((m) => m.t === t);
  }
  async waitFor(pred: (m: Record<string, unknown>) => boolean, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = [...this.messages].reverse().find(pred);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`roster: timed out; got ${JSON.stringify(this.messages)}`);
      await sleep(20);
    }
  }
  async waitClosed(timeoutMs = 5_000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error("roster: not closed");
      await sleep(20);
    }
    return this.closed;
  }
}

export async function openRoster(cookie: string, origin = ORIGIN): Promise<Roster | Response> {
  const res = await call("/fleet/ws", { headers: { upgrade: "websocket", cookie, origin } });
  if (res.status !== 101 || !res.webSocket) return res;
  res.webSocket.accept();
  return new Roster(res.webSocket);
}

/** Mint a relay pass for an instance (the fleet page's call). */
export async function mintPass(who: Person1, instanceId: string): Promise<string> {
  const res = await post(`/fleet/instances/${instanceId}/pass`, who.cookie);
  if (res.status !== 200) throw new Error(`pass: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { pass: string }).pass;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
