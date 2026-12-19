/**
 * X-69c: a read_file wait tells the pane it is waiting, and stops telling it
 * however it ends. Three layers: the tool's `onWait` hook (start, the appear →
 * follow phase change, and the end for every way a wait ends), the Session's
 * `wait` events and `activeWait`, and the server's state snapshot — what a
 * page loaded mid-wait reads.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { Sandbox } from "../src/tools/sandbox";
import { TaskRegistry } from "../src/tools/task-registry";
import { ProcessStore } from "../src/tools/process-store";
import { FileFollowMemory } from "../src/tools/file-follow";
import { fileTools } from "../src/tools/file-tools";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import { ToolRegistry } from "../src/tools/registry";
import { Session } from "../src/session/session";
import { createServer } from "../src/server/server";
import { ConversationStore } from "../src/persist/conversation-store";
import type { Tool, ToolContext, ToolInterrupts, WaitStatus } from "../src/tools/types";
import type { ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";
import type { SessionEvent, WaitView } from "../src/session/types";

let root: string;
let data: string;
let store: ProcessStore;
let tasks: TaskRegistry;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69c-ws-"));
  data = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69c-data-"));
  store = new ProcessStore(path.join(data, "processes"));
  tasks = new TaskRegistry({ dir: () => store.lease("cv_test"), graceMs: 50 });
});
const opened: Session[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) s.disposeProcesses();
  tasks.dispose();
  store.stop();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
});

const tick = () => new Promise((r) => setImmediate(r));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeChild(): ChildProcess {
  return Object.assign(new EventEmitter(), {
    pid: 4747,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => true,
  }) as unknown as ChildProcess;
}

/** A stand-in process on `reg`: write to it, end it. */
function fake(reg: TaskRegistry = tasks) {
  const child = fakeChild();
  const { id } = reg.start("fake job", child, () => {}, { background: true });
  return {
    id,
    async out(s: string) {
      child.stdout!.write(s);
      await tick();
    },
    end(code = 0) {
      child.emit("exit", code, null);
      child.emit("close", code, null);
    },
  };
}

/** Interrupts a test drives by hand. */
function handInterrupts() {
  const stop = new AbortController();
  const listeners = new Set<(from: string) => void>();
  const api: ToolInterrupts = {
    stop: stop.signal,
    inboundWaiting: () => undefined,
    onInbound: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { api, stop, send: (from: string) => [...listeners].forEach((l) => l(from)) };
}

/** A context whose `onWait` writes down what the pane would be told. */
function recording(extra: Partial<ToolContext> = {}) {
  const log: string[] = [];
  const seen: WaitStatus[] = [];
  const ctx: ToolContext = {
    sandbox: new Sandbox([root]),
    tasks,
    files: new FileFollowMemory(),
    onWait: (st) => {
      log.push(`start ${st.kind}`);
      seen.push(st);
      return {
        update: (next) => {
          log.push(`update ${next.kind}`);
          seen.push(next);
        },
        end: () => log.push("end"),
      };
    },
    ...extra,
  };
  return { ctx, log, seen };
}
const read = (args: Record<string, unknown>, ctx: ToolContext) => fileTools()[0]!.execute(args, ctx);

describe("the tool tells the pane a process wait started and ended, for every end (X-69c)", () => {
  it("a match: what, for what, since when, until when", async () => {
    const { ctx, log, seen } = recording();
    const p = fake();
    const before = Date.now();
    const res = read({ process: p.id, until: "ready", iuntil: "listening on", wait: 5 }, ctx);
    await pause(20);
    expect(log).toEqual(["start process"]);
    await p.out("Listening on 8080\n");
    expect((await res).content).toMatch(/matched \/listening on\/i/);
    expect(log).toEqual(["start process", "end"]);
    const st = seen[0]!;
    expect(st).toMatchObject({
      kind: "process",
      target: p.id,
      patterns: [
        { source: "ready", caseless: false },
        { source: "listening on", caseless: true },
      ],
    });
    expect(st.stream).toBeUndefined();
    expect(st.startedAt).toBeGreaterThanOrEqual(before);
    expect(st.deadline).toBe(st.startedAt + 5_000);
  });

  it("new output (no pattern), and a named stream", async () => {
    const { ctx, log, seen } = recording();
    const p = fake();
    const res = read({ process: p.id, stream: "stdout", wait: 5 }, ctx);
    await pause(20);
    await p.out("hello\n");
    expect((await res).content).toMatch(/new output/);
    expect(log).toEqual(["start process", "end"]);
    expect(seen[0]).toMatchObject({ stream: "stdout", patterns: [] });
  });

  it("the time running out", async () => {
    const { ctx, log } = recording();
    const p = fake();
    expect((await read({ process: p.id, wait: 0.05 }, ctx)).content).toMatch(/timed out after 0.05s/);
    expect(log).toEqual(["start process", "end"]);
  });

  it("the process ending, on a forever wait (no deadline)", async () => {
    const { ctx, log, seen } = recording();
    const p = fake();
    const res = read({ process: p.id, until: "never", wait: "forever" }, ctx);
    await pause(20);
    p.end(3);
    expect((await res).content).toMatch(/process ended \(exited 3\)/);
    expect(log).toEqual(["start process", "end"]);
    expect(seen[0]!.deadline).toBeNull();
  });

  it("Stop, and an arriving message", async () => {
    for (const how of ["stop", "inbound"] as const) {
      const hand = handInterrupts();
      const { ctx, log } = recording({ interrupts: hand.api });
      const p = fake();
      const res = read({ process: p.id, wait: "forever" }, ctx);
      await pause(20);
      if (how === "stop") hand.stop.abort();
      else hand.send("the user");
      expect((await res).content, how).toMatch(how === "stop" ? /^\[stopped/ : /^\[interrupted: a message arrived from the user/);
      expect(log, how).toEqual(["start process", "end"]);
    }
  });

  it("nothing is said for a one-check search, a wait the first check answers, or a refusal", async () => {
    const { ctx, log } = recording();
    const p = fake();
    await p.out("ready\n");
    await read({ process: p.id, until: "ready" }, ctx); // a pattern alone is one check
    await read({ process: p.id, offset: 1, wait: 5 }, ctx); // lines already there: no wait
    await read({ process: p.id, until: "(", wait: 5 }, ctx); // an invalid pattern
    await read({ process: "task_nope", wait: 5 }, ctx); // no such process
    p.end(0);
    await tick();
    await read({ process: p.id, wait: 5 }, ctx); // ended: nothing new can come
    expect(log).toEqual([]);
  });
});

describe("the tool tells the pane a file wait started and ended (X-69c)", () => {
  it("new lines in a followed file", async () => {
    const { ctx, log, seen } = recording();
    fs.writeFileSync(path.join(root, "app.log"), "one\n");
    const res = read({ path: "app.log", wait: 5 }, ctx);
    await pause(30);
    fs.appendFileSync(path.join(root, "app.log"), "two\n");
    expect((await res).content).toMatch(/two/);
    expect(log).toEqual(["start file", "end"]);
    expect(seen[0]).toMatchObject({ kind: "file", target: "app.log", patterns: [] });
  });

  it("the file truncated, and the file deleted", async () => {
    for (const how of ["truncated", "deleted"] as const) {
      const { ctx, log } = recording();
      const f = path.join(root, `${how}.log`);
      fs.writeFileSync(f, "a long first line\nsecond\n");
      const res = read({ path: `${how}.log`, wait: "forever" }, ctx);
      await pause(30);
      if (how === "truncated") fs.writeFileSync(f, "x\n");
      else fs.unlinkSync(f);
      expect((await res).content, how).toMatch(how === "truncated" ? /truncated or replaced/ : /was deleted \(or moved away\) while waiting/);
      expect(log, how).toEqual(["start file", "end"]);
    }
  });

  it("a file to appear: the phase changes, the clock does not restart", async () => {
    const { ctx, log, seen } = recording();
    const res = read({ path: "report.json", until: "done", wait: 5 }, ctx);
    await pause(30);
    expect(log).toEqual(["start appear"]);
    fs.writeFileSync(path.join(root, "report.json"), "building\n");
    await pause(250);
    expect(log).toEqual(["start appear", "update file"]);
    fs.appendFileSync(path.join(root, "report.json"), "done\n");
    expect((await res).content).toMatch(/matched \/done\//);
    expect(log).toEqual(["start appear", "update file", "end"]);
    expect(seen[1]!.startedAt).toBe(seen[0]!.startedAt);
    expect(seen[1]!.deadline).toBe(seen[0]!.deadline);
  });

  it("a file that never appears", async () => {
    const { ctx, log } = recording();
    expect((await read({ path: "never.json", wait: 0.15 }, ctx)).content).toMatch(/timed out after 0.15s — never.json does not exist yet/);
    expect(log).toEqual(["start appear", "end"]);
  });
});

// ---------------------------------------------------------------------------
// The Session: `wait` events and `activeWait`, cleared on every end.
// ---------------------------------------------------------------------------

const config = (): ModelConfig => ({
  id: "cfg_x",
  name: "cfg_x",
  openRouterKey: "sk",
  model: "m",
  defaultMode: "code",
  defaultApproval: "full-auto",
  environment: { turnTimestamps: false },
  createdAt: "",
  updatedAt: "",
});
const toolCall = (name: string, args: unknown): StreamEvent[] => [
  { type: "tool_call", index: 0, id: `c_${Math.random().toString(16).slice(2)}`, name, argsDelta: JSON.stringify(args) },
  { type: "finish", reason: "tool_calls" },
];
const text = (t: string): StreamEvent[] => [
  { type: "text", delta: t },
  { type: "finish", reason: "stop" },
];

function sessionWith(script: (n: number, req: ChatRequest) => StreamEvent[], extra: Tool[] = []) {
  const requests: ChatRequest[] = [];
  const driver: LlmDriver = {
    async *streamChat(req): AsyncGenerator<StreamEvent> {
      requests.push(req);
      yield* script(requests.length, req);
    },
  };
  const reg = new TaskRegistry({ graceMs: 50 });
  const session = new Session({
    config: config(),
    driver,
    tools: new ToolRegistry([...fileTools(), ...extra]),
    sandbox: new Sandbox([root]),
    processes: store,
    tasks: reg,
    mode: "code",
    approval: "full-auto",
    buildGate: (m, a) => new ModeApprovalGate(m, a, []),
  });
  opened.push(session);
  const waits: (WaitView | null)[] = [];
  session.onEvent((e: SessionEvent) => {
    if (e.type === "wait") waits.push(e.wait);
  });
  return { session, reg, waits };
}
/** Resolves once the session has announced a wait. */
const waitStarted = (s: Session) =>
  new Promise<void>((resolve) => {
    const off = s.onEvent((e) => {
      if (e.type === "wait" && e.wait) {
        off();
        resolve();
      }
    });
  });

describe("the Session announces a wait and its end (X-69c)", () => {
  it("start and end events, and the wait in its state while it lasts", async () => {
    let id = "";
    const { session, reg, waits } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, iuntil: "ready", wait: 30 }) : text("ok")));
    const p = fake(reg);
    id = p.id;
    expect(session.activeWait).toBeNull();
    const started = waitStarted(session);
    const turn = session.send("go");
    await started;
    await pause(30);
    const mid = session.activeWait!;
    expect(mid).toMatchObject({ kind: "process", target: id, patterns: [{ source: "ready", caseless: true }] });
    expect(mid.elapsedMs).toBeGreaterThanOrEqual(20);
    expect(mid.deadline).toBe(mid.startedAt + 30_000);
    await p.out("READY\n");
    await turn;
    expect(waits.map((w) => w?.kind ?? null)).toEqual(["process", null]);
    expect(waits[0]!.elapsedMs).toBeLessThan(1_000);
    expect(session.activeWait).toBeNull();
  });

  it("Stop (either scope) and an arriving message each clear it", async () => {
    for (const how of ["hard", "soft", "inbound"] as const) {
      let id = "";
      const { session, reg, waits } = sessionWith((n) => (n === 1 ? toolCall("read_file", { process: id, wait: "forever" }) : text("ok")));
      id = fake(reg).id;
      const started = waitStarted(session);
      const turn = session.send("go");
      await started;
      if (how === "inbound") await session.enqueue("never mind");
      else session.stop(how);
      await turn;
      expect(waits.map((w) => w?.kind ?? null), how).toEqual(["process", null]);
      expect(session.activeWait, how).toBeNull();
    }
  });

  it("a tool that throws past its wait still clears it", async () => {
    const thrower: Tool = {
      name: "thrower",
      kind: "read",
      mutates: false,
      def: { type: "function", function: { name: "thrower", description: "waits, then throws", parameters: { type: "object", properties: {} } } },
      async execute(_args, ctx) {
        ctx.onWait!({ kind: "file", target: "x.log", patterns: [], startedAt: Date.now(), deadline: null });
        await pause(10);
        throw new Error("boom");
      },
    };
    const { session, waits } = sessionWith((n) => (n === 1 ? toolCall("thrower", {}) : text("ok")), [thrower]);
    await session.send("go").catch(() => undefined);
    expect(waits.map((w) => w?.kind ?? null)).toEqual(["file", null]);
    expect(session.activeWait).toBeNull();
  });

  it("a late end from an older wait never blanks a newer one", async () => {
    let first: { end(): void } | undefined;
    const twice: Tool = {
      name: "twice",
      kind: "read",
      mutates: false,
      def: { type: "function", function: { name: "twice", description: "two waits", parameters: { type: "object", properties: {} } } },
      async execute(_args, ctx) {
        first = ctx.onWait!({ kind: "file", target: "a.log", patterns: [], startedAt: Date.now(), deadline: null });
        const second = ctx.onWait!({ kind: "file", target: "b.log", patterns: [], startedAt: Date.now(), deadline: null });
        first.end();
        expect(session.activeWait?.target).toBe("b.log");
        second.end();
        return { content: "done" };
      },
    };
    const { session, waits } = sessionWith((n) => (n === 1 ? toolCall("twice", {}) : text("ok")), [twice]);
    await session.send("go");
    expect(waits.map((w) => w?.target ?? null)).toEqual(["a.log", "b.log", null]);
    expect(first).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// The server: a page loaded mid-wait reads the wait from the state snapshot.
// ---------------------------------------------------------------------------

describe("the server's state carries the wait (X-69c)", () => {
  let convDir: string;
  let convs: ConversationStore;
  beforeEach(() => {
    convDir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x69c-store-"));
    convs = new ConversationStore(convDir);
  });
  afterEach(async () => {
    await convs.close();
    fs.rmSync(convDir, { recursive: true, force: true });
  });

  it("present while it lasts, null once Stop ends it", async () => {
    let n = 0;
    const driver: LlmDriver = {
      async *streamChat(): AsyncGenerator<StreamEvent> {
        n += 1;
        yield* n === 1 ? toolCall("read_file", { path: "report.json", wait: "forever" }) : text("ok");
      },
    };
    const app = createServer({
      resolveConfig: () => config(),
      store: convs,
      workingDir: root,
      newSession: (c, conversation) =>
        new Session({
          config: c,
          driver,
          tools: new ToolRegistry([...fileTools()]),
          sandbox: new Sandbox([root]),
          conversation,
          mode: "code",
          approval: "full-auto",
          buildGate: (m, a) => new ModeApprovalGate(m, a, []),
        }),
      version: "0.0.0",
    }).app;
    const created = (await (await app.request("/session", { method: "POST" })).json()) as { sessionId: string };
    const id = created.sessionId;
    const chat = app.request("/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: id, text: "wait for it" }),
    });
    let state: { wait?: WaitView | null } = {};
    for (let i = 0; i < 100 && !state.wait; i++) {
      await pause(20);
      state = (await (await app.request(`/session/${id}/state`)).json()) as typeof state;
    }
    expect(state.wait).toMatchObject({ kind: "appear", target: "report.json", patterns: [], deadline: null });
    expect(state.wait!.elapsedMs).toBeGreaterThanOrEqual(0);
    await app.request(`/session/${id}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "hard" }),
    });
    await chat;
    const after = (await (await app.request(`/session/${id}/state`)).json()) as { wait?: WaitView | null };
    expect(after.wait).toBeNull();
  });
});
