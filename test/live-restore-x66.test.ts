/**
 * X-66a — live threads survive a restart or a crash (D-114).
 *
 *   - a root's open/closed mark is written in the index when it changes:
 *     open on its first write, on a history open, on a peek's first send;
 *     closed when it is x'd. A sub-agent's close writes no root mark;
 *   - no mark = closed, so nothing run before X-66 comes back;
 *   - boot (`restoreLive`) reopens only this folder's open roots, at rest,
 *     with their open sub-agents and without their closed ones; nothing starts;
 *   - a thread that won't load is reported and left in history, mark untouched,
 *     and never stops the others;
 *   - a "crash" (no shutdown, no store close) still restores.
 *
 * Tier 0: the fake driver, temp config/data dirs, hand-written JSONL.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { createServer } from "../src/server/server";
import { createSessionFactory } from "../src/server/session-factory";
import { ConversationStore } from "../src/persist/conversation-store";
import { ModelCatalog } from "../src/llm/models";
import { loadConfig, saveConfig, defaultConfig } from "../src/config/store";
import { addModelConfig, setBinding, resolveForCwd } from "../src/config/operations";
import { resolvePaths, type JlcodePaths } from "../src/paths";
import { fakeAgentDriver } from "../src/session/fake";
import type { ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";
import type { Conversation } from "../src/conversation/types";

const OPUS = "anthropic/claude-opus-5";
const CATALOG = {
  fetchedAt: "2099-01-01T00:00:00.000Z",
  windows: { [OPUS]: 1_000_000 },
  modalities: { [OPUS]: ["text"] },
  prices: {},
  limits: {},
};

let dir: string;
let paths: JlcodePaths;
let workspace: string;
let convDir: string;
let stores: ConversationStore[];
let catalog: ModelCatalog;
let requests: ChatRequest[];
const saved = { config: process.env.JLCODE_CONFIG_DIR, data: process.env.JLCODE_DATA_DIR };

function recordingDriver(): LlmDriver {
  const fake = fakeAgentDriver();
  return {
    async *streamChat(req, opts): AsyncGenerator<StreamEvent> {
      requests.push(req);
      yield* fake.streamChat(req, opts);
    },
  };
}

function seed(): void {
  const cfg = defaultConfig();
  const a = addModelConfig(cfg, {
    name: "opus",
    model: OPUS,
    openRouterKey: "sk-or-v1-x66-test-000000000000",
    defaultMode: "code",
    defaultApproval: "full-auto",
    environment: { turnTimestamps: false },
  });
  saveConfig(setBinding(a.config, workspace, a.added.id), paths);
}

/** A fresh store over the shared conversations dir — a new process's view. */
function openStore(): ConversationStore {
  const s = new ConversationStore(convDir, { fsync: false });
  stores.push(s);
  return s;
}

/** A server as `serve` builds one. `failFor` makes building that
 *  conversation's session throw — a thread that won't load for a reason the
 *  file itself does not show. */
function makeServer(store: ConversationStore, opts: { workingDir?: string; failFor?: string } = {}) {
  const deps = { paths, cwd: workspace, makeDriver: () => recordingDriver(), mcpTools: () => [], catalog };
  const factory = createSessionFactory(deps);
  return createServer({
    resolveConfig: () => resolveForCwd(loadConfig(paths), workspace),
    newSession: (config: ModelConfig, conversation?: Conversation) => {
      if (opts.failFor && conversation?.id === opts.failFor) throw new Error("this one is broken");
      return factory(config, conversation);
    },
    listConfigs: () => loadConfig(paths).modelConfigs,
    store,
    workingDir: opts.workingDir ?? workspace,
    version: "0.0.0",
  });
}
type Server = ReturnType<typeof makeServer>;

async function post(app: Server["app"], url: string, body: unknown = {}) {
  const res = await app.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

/** The index's `live` records, in order. */
function marks(): { id: string; live: boolean }[] {
  const text = fs.readFileSync(path.join(convDir, "index.jsonl"), "utf8");
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((r) => r.kind === "live")
    .map((r) => ({ id: r.id as string, live: r.live as boolean }));
}

// ---- Crafted logs: a tree as a previous process (or a crash) left it. ----

let seq = 0;
const ts = () => new Date(Date.UTC(2026, 11, 1, 0, 0, seq++)).toISOString();

function craft(
  rootId: string,
  opts: { workingDir?: string; live?: boolean; agents?: boolean; index?: boolean; file?: string } = {},
): void {
  const wd = opts.workingDir ?? workspace;
  fs.mkdirSync(convDir, { recursive: true });
  const lines: Record<string, unknown>[] = [{ kind: "header", id: rootId, workingDir: wd, createdAt: ts() }];
  const u = `e_${seq++}`;
  lines.push({ type: "user", id: u, parent: null, text: "hello", ts: ts() });
  lines.push({ type: "assistant", id: `e_${seq++}`, parent: u, text: "hi", finishReason: "stop", ts: ts() });
  if (opts.agents) {
    // a1 open and a2 closed; a3 open but under the closed a2, so it folds away.
    lines.push({ kind: "agent", agentId: "a1", parentAgentId: null, name: "agent-1", depth: 1, createdAt: ts() });
    lines.push({ kind: "agent", agentId: "a2", parentAgentId: null, name: "agent-2", depth: 1, createdAt: ts() });
    lines.push({ kind: "agent", agentId: "a3", parentAgentId: "a2", name: "agent-3", depth: 2, createdAt: ts() });
    lines.push({ kind: "agent-closed", agentId: "a2", closed: true, ts: ts() });
    for (const a of ["a1", "a2", "a3"]) {
      const au = `e_${seq++}`;
      lines.push({ type: "user", id: au, parent: null, text: "say hi", inbound: { id: `in_${a}`, from: "root", kind: "task" }, agent: a, ts: ts() });
      lines.push({ type: "assistant", id: `e_${seq++}`, parent: au, text: "hi", finishReason: "stop", agent: a, ts: ts() });
    }
  }
  if (opts.file !== undefined) fs.writeFileSync(path.join(convDir, `${rootId}.jsonl`), opts.file);
  else fs.writeFileSync(path.join(convDir, `${rootId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  if (opts.index === false) return;
  const idx = [JSON.stringify({ id: rootId, workingDir: wd, createdAt: ts() })];
  if (opts.live !== undefined) idx.push(JSON.stringify({ kind: "live", id: rootId, live: opts.live, ts: ts() }));
  fs.appendFileSync(path.join(convDir, "index.jsonl"), idx.join("\n") + "\n");
}

/** An index row (and optional mark) with no file behind it. */
function indexOnly(rootId: string, live: boolean): void {
  fs.mkdirSync(convDir, { recursive: true });
  fs.appendFileSync(
    path.join(convDir, "index.jsonl"),
    [
      JSON.stringify({ id: rootId, workingDir: workspace, createdAt: ts() }),
      JSON.stringify({ kind: "live", id: rootId, live, ts: ts() }),
    ].join("\n") + "\n",
  );
}

const convIds = (server: Server) => server.manager.list().map((s) => s.conversation.id).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-x66-"));
  process.env.JLCODE_CONFIG_DIR = path.join(dir, "config");
  process.env.JLCODE_DATA_DIR = path.join(dir, "data");
  paths = resolvePaths();
  fs.mkdirSync(path.dirname(paths.modelsCacheFile), { recursive: true });
  fs.writeFileSync(paths.modelsCacheFile, JSON.stringify(CATALOG), "utf8");
  workspace = path.join(dir, "work");
  fs.mkdirSync(workspace, { recursive: true });
  convDir = path.join(dir, "conversations");
  stores = [];
  catalog = new ModelCatalog({ file: paths.modelsCacheFile });
  requests = [];
});

afterEach(async () => {
  for (const s of stores) await s.close();
  process.env.JLCODE_CONFIG_DIR = saved.config;
  process.env.JLCODE_DATA_DIR = saved.data;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the mark is written when it changes (X-66)", () => {
  beforeEach(() => seed());

  it("open on a new thread's first write — not before — and closed when it is x'd", async () => {
    const store = openStore();
    const server = makeServer(store);
    // An empty thread has no index row, so no mark either (X-12b).
    const empty = await post(server.app, "/session");
    await post(server.app, `/session/${empty.json.sessionId}/close`);
    expect(fs.existsSync(path.join(convDir, "index.jsonl")) ? marks() : []).toEqual([]);

    const chat = await post(server.app, "/chat", { text: "hello" });
    expect(chat.status).toBe(200);
    const convId = chat.json.conversationId as string;
    expect(marks()).toEqual([{ id: convId, live: true }]);
    expect(store.liveRoots(workspace)).toEqual([convId]);

    await post(server.app, `/session/${chat.json.sessionId}/close`);
    expect(marks()).toEqual([
      { id: convId, live: true },
      { id: convId, live: false },
    ]);
    expect(store.liveRoots(workspace)).toEqual([]);
  });

  it("open again on a history open and on a peek's first send", async () => {
    craft("cv_a");
    craft("cv_b");
    const store = openStore();
    const server = makeServer(store);
    expect((await post(server.app, "/conversation/cv_a/open")).status).toBe(200);
    expect((await post(server.app, "/chat", { text: "back again", conversationId: "cv_b" })).status).toBe(200);
    await store.flush();
    expect(marks()).toEqual([
      { id: "cv_a", live: true },
      { id: "cv_b", live: true },
    ]);
    // Attaching to one already live is not a change: no second record.
    await post(server.app, "/conversation/cv_a/open");
    await store.flush();
    expect(marks()).toHaveLength(2);
  });

  it("closing a sub-agent writes no root mark; its root stays open", async () => {
    craft("cv_tree", { agents: true, live: true });
    const store = openStore();
    const server = makeServer(store);
    server.restoreLive();
    const a1 = server.manager.list().find((s) => s.agentInfo?.name === "agent-1")!;
    await post(server.app, `/session/${a1.id}/close`);
    expect(marks()).toEqual([{ id: "cv_tree", live: true }]);
    expect(store.liveRoots(workspace)).toEqual(["cv_tree"]);
    // …and it carries its own closed flag, as before (P9f).
    expect(store.agents("cv_tree").find((r) => r.agentId === "a1")?.closed).toBe(true);
  });

  it("a mark on a sub-agent's id is ignored by the store", async () => {
    craft("cv_tree", { agents: true });
    const store = openStore();
    await store.setLive("cv_tree~a1", true);
    await store.flush();
    expect(marks()).toEqual([]);
  });
});

describe("boot reopens this folder's open roots (X-66)", () => {
  beforeEach(() => seed());

  it("a root with no mark counts as closed: nothing run before X-66 comes back", () => {
    craft("cv_old1");
    craft("cv_old2");
    const server = makeServer(openStore());
    expect(server.restoreLive()).toEqual({ restored: [], failed: [] });
    expect(server.manager.list()).toHaveLength(0);
  });

  it("only open ones, only this folder's, oldest first; deleted and closed ones stay in history", async () => {
    const elsewhere = path.join(dir, "other");
    fs.mkdirSync(elsewhere);
    craft("cv_open1", { live: true });
    craft("cv_closed", { live: true });
    fs.appendFileSync(path.join(convDir, "index.jsonl"), JSON.stringify({ kind: "live", id: "cv_closed", live: false, ts: ts() }) + "\n");
    craft("cv_other", { live: true, workingDir: elsewhere });
    craft("cv_deleted", { live: true });
    fs.appendFileSync(path.join(convDir, "index.jsonl"), JSON.stringify({ kind: "deleted", id: "cv_deleted", deleted: true, ts: ts() }) + "\n");
    craft("cv_open2", { live: true });
    const server = makeServer(openStore());
    const { restored, failed } = server.restoreLive();
    expect(failed).toEqual([]);
    expect(restored.map((s) => s.conversation.id)).toEqual(["cv_open1", "cv_open2"]);
    expect(convIds(server)).toEqual(["cv_open1", "cv_open2"]);
    // At rest: nothing started.
    expect(requests).toHaveLength(0);
    expect(server.manager.list().every((s) => s.status === "idle")).toBe(true);
  });

  it("'this folder' is the real directory: a launch through a symlink finds the same threads", () => {
    craft("cv_open", { live: true });
    const link = path.join(dir, "link-to-work");
    fs.symlinkSync(workspace, link);
    const server = makeServer(openStore(), { workingDir: link + path.sep });
    expect(server.restoreLive().restored.map((s) => s.conversation.id)).toEqual(["cv_open"]);
  });

  it("brings back a root's open sub-agents, not its closed ones (nor what is under them)", () => {
    craft("cv_tree", { agents: true, live: true });
    const server = makeServer(openStore());
    const { restored } = server.restoreLive();
    expect(restored.map((s) => s.conversation.id)).toEqual(["cv_tree"]);
    expect(convIds(server)).toEqual(["cv_tree", "cv_tree~a1"]);
    expect(restored[0]!.subtree?.closed.map((c) => c.name)).toEqual(["agent-2"]);
    expect(requests).toHaveLength(0);
  });

  it("does not rewrite the marks it read", async () => {
    craft("cv_open", { live: true });
    const store = openStore();
    makeServer(store).restoreLive();
    await store.flush();
    expect(marks()).toEqual([{ id: "cv_open", live: true }]);
  });

  it("with no model config at all, a live thread still comes back, on the placeholder (D-111)", () => {
    craft("cv_open", { live: true });
    saveConfig(defaultConfig(), paths); // every config gone
    const server = makeServer(openStore());
    const { restored, failed } = server.restoreLive();
    expect(failed).toEqual([]);
    expect(restored.map((s) => s.conversation.id)).toEqual(["cv_open"]);
  });
});

describe("another folder's server never moves this folder's marks (X-66 b, D-114)", () => {
  beforeEach(() => seed());

  it("opening and x-ing folder A's threads from folder B leaves A's restore set as it was — both ways", async () => {
    const other = path.join(dir, "other");
    fs.mkdirSync(other);
    craft("cv_closed_in_a", { live: false });
    craft("cv_open_in_a", { live: true });
    const store = openStore();
    const b = makeServer(store, { workingDir: other });
    // x'd in A, opened (and sent to) in B: still closed for A.
    expect((await post(b.app, "/conversation/cv_closed_in_a/open")).status).toBe(200);
    expect((await post(b.app, "/chat", { text: "from B", conversationId: "cv_closed_in_a" })).status).toBe(200);
    // Open in A, opened and x'd in B: still open for A.
    const opened = await post(b.app, "/conversation/cv_open_in_a/open");
    await post(b.app, `/session/${opened.json.sessionId}/close`);
    await store.flush();
    expect(marks()).toEqual([
      { id: "cv_closed_in_a", live: false },
      { id: "cv_open_in_a", live: true },
    ]);
    // A's next boot restores exactly what A left open; B's restores nothing of A's.
    expect(makeServer(openStore()).restoreLive().restored.map((s) => s.conversation.id)).toEqual(["cv_open_in_a"]);
    expect(makeServer(openStore(), { workingDir: other }).restoreLive().restored).toEqual([]);
  });
});

describe("a thread that won't load never stops boot (X-66 d)", () => {
  beforeEach(() => seed());

  it("missing file, unreadable file, a session that throws: each reported, the others reopened, marks untouched", async () => {
    craft("cv_good1", { live: true });
    indexOnly("cv_missing", true);
    craft("cv_corrupt", { live: true, file: "{not json\n\u0000garbage\n" });
    craft("cv_throws", { live: true, agents: true });
    craft("cv_good2", { live: true });
    const store = openStore();
    const server = makeServer(store, { failFor: "cv_throws" });
    const { restored, failed } = server.restoreLive();
    expect(restored.map((s) => s.conversation.id)).toEqual(["cv_good1", "cv_good2"]);
    expect(failed.map((f) => f.conversationId)).toEqual(["cv_missing", "cv_corrupt", "cv_throws"]);
    expect(failed.find((f) => f.conversationId === "cv_throws")?.error).toBe("this one is broken");
    // Nothing half-built lingers live.
    expect(convIds(server)).toEqual(["cv_good1", "cv_good2"]);
    // Left in history, still marked open: a later boot may load it once fixed.
    await store.flush();
    expect(store.liveRoots(workspace)).toEqual(["cv_good1", "cv_missing", "cv_corrupt", "cv_throws", "cv_good2"]);
    expect(store.list(workspace).map((r) => r.id)).toContain("cv_throws");
  });

  it("an unreadable index reopens nothing and still boots", () => {
    fs.mkdirSync(path.join(convDir, "index.jsonl"), { recursive: true }); // a directory: read fails
    const server = makeServer(openStore());
    expect(server.restoreLive()).toEqual({ restored: [], failed: [] });
  });
});

describe("a crash still restores (X-66)", () => {
  beforeEach(() => seed());

  it("two threads, one x'd, the process dies without a shutdown: the other is back, and takes a message", async () => {
    const before = makeServer(openStore());
    const one = await post(before.app, "/chat", { text: "first thread" });
    const two = await post(before.app, "/chat", { text: "second thread" });
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    await post(before.app, `/session/${one.json.sessionId}/close`);
    // No shutdown, no store close, no flush beyond what the routes did: the
    // next process opens its own store over whatever is on disk.
    const after = makeServer(openStore());
    const { restored, failed } = after.restoreLive();
    expect(failed).toEqual([]);
    expect(restored.map((s) => s.conversation.id)).toEqual([two.json.conversationId]);
    const back = restored[0]!;
    expect(back.conversation.entries.filter((e) => e.type === "user").map((e) => (e as { text: string }).text)).toEqual(["second thread"]);
    const sent = await post(after.app, "/chat", { text: "still here?", sessionId: back.id });
    expect(sent.status).toBe(200);
    expect(sent.json.sessionId).toBe(back.id);
    expect(sent.json.conversationId).toBe(two.json.conversationId);
    // The x'd one is in history and reopens by hand, open again from then on.
    const reopened = await post(after.app, `/conversation/${one.json.conversationId}/open`);
    expect(reopened.status).toBe(200);
    expect(after.manager.list()).toHaveLength(2);
  });
});
