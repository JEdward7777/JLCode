/**
 * P9c — the agent core: tree storage, spawn/message, and the brakes (X-56,
 * D-88/D-89).
 *
 * A sub-agent is an ordinary session in the bag, linked to its parent by the
 * coordinator and persisted into its root's one JSONL file. These hold the
 * slice's edges in place:
 *
 *   - the fake driver runs a parent and its children end to end, and the tree
 *     folds back per agent from one interleaved file;
 *   - an agent message is on disk when it is *sent*, so one owed a reply
 *     survives a crash;
 *   - depth refuses, width queues (FIFO) and never refuses;
 *   - agent messages continue the tool-round budget, a human one resets it;
 *   - a model on another key is refused, naming the allowed ones;
 *   - `model` takes a name or an unambiguous model id; "default" is refused
 *     with an omit-it hint (X-59);
 *   - a message to a busy child lands at its next tool-loop pass;
 *   - Stop reaches the subtree, spend rolls up, a child's approval lights its
 *     parent.
 *
 * Tier 0: the fake driver (`src/session/fake.ts`) and gated stand-ins; waits are
 * on events and on the coordinator's own in-flight work, never on a clock.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { createServer } from "../src/server/server";
import { createSessionFactory } from "../src/server/session-factory";
import { ConversationStore, agentConversationId } from "../src/persist/conversation-store";
import { ModelCatalog } from "../src/llm/models";
import { loadConfig, saveConfig, defaultConfig } from "../src/config/store";
import { addModelConfig, resolveForCwd, setBinding, deriveModelConfig } from "../src/config/operations";
import { resolvePaths, type JlcodePaths } from "../src/paths";
import { fakeAgentDriver } from "../src/session/fake";
import { buildTitleInstruction } from "../src/session/title";
import { buildWireMessages, stripEnvironmentDetails } from "../src/conversation/wire";
import { Session } from "../src/session/session";
import { ToolRegistry } from "../src/tools/registry";
import { fileTools } from "../src/tools/file-tools";
import { Sandbox } from "../src/tools/sandbox";
import { nonDefaultSettings } from "../src/config/model-command";
import { runConfig } from "../src/config/commands";
import type { ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";
import type { Entry } from "../src/conversation/types";
import type { SessionManager } from "../src/session/manager";
import type { Tool } from "../src/tools/types";
import type { ChatMessage } from "../src/llm/types";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import { agentTools as agentToolsForTest } from "../src/tools/agent-tools";
import type { AgentHost } from "../src/session/session";
import type { TaskRegistry } from "../src/tools/task-registry";
import { HttpError } from "../src/llm/errors";

const OPUS = "anthropic/claude-opus-5";
const SONNET = "anthropic/claude-sonnet-5";
const HAIKU = "anthropic/claude-haiku-5";
const KEY_A = "sk-or-v1-client-a-0000000000aaaa";
const KEY_B = "sk-or-v1-client-b-0000000000bbbb";

const CATALOG = {
  fetchedAt: "2099-01-01T00:00:00.000Z",
  windows: { [OPUS]: 1_000_000, [SONNET]: 200_000, [HAIKU]: 100_000 },
  modalities: { [OPUS]: ["text"], [SONNET]: ["text"], [HAIKU]: ["text"] },
  prices: {},
  limits: {},
};

let dir: string;
let paths: JlcodePaths;
let workspace: string;
let store: ConversationStore;
let catalog: ModelCatalog;
let seeded: { opus: ModelConfig; sonnet: ModelConfig; haiku: ModelConfig };
const saved = { config: process.env.JLCODE_CONFIG_DIR, data: process.env.JLCODE_DATA_DIR };

/** Every turn request a driver saw, with the model it was built for. */
let requests: { model: string; req: ChatRequest }[];

/** Named gates a `hold:<name>` request waits on, released by the test. */
let gates: Map<string, { open: () => void; promise: Promise<void> }>;
function gateFor(name: string) {
  let g = gates.get(name);
  if (!g) {
    let open!: () => void;
    const promise = new Promise<void>((r) => (open = r));
    g = { open, promise };
    gates.set(name, g);
  }
  return g;
}

const HEADER = /^\[(?:Task|Message|Question) from [\s\S]*?\]\n\n/;

/** The ephemeral auto-title question (X-09), not a turn. */
const isTitleAsk = (req: ChatRequest): boolean => req.messages.at(-1)?.content === buildTitleInstruction();

/** What the last user message *says*, past its framing and attribution line. */
function lastSaid(req: ChatRequest): string {
  const last = req.messages[req.messages.length - 1];
  if (last?.role !== "user" || typeof last.content !== "string") return "";
  return stripEnvironmentDetails(last.content).trim().replace(HEADER, "").trim();
}

function text(t: string): StreamEvent[] {
  return [
    { type: "text", delta: t },
    { type: "finish", reason: "stop" },
    { type: "usage", usage: { promptTokens: 1000, completionTokens: 10 } },
  ];
}

/**
 * The fake agent driver, plus stand-ins for a model that is busy:
 *   `hold:<g>`      — answers only once gate g opens;
 *   `holdfail:<g>`  — fails for good once gate g opens;
 *   `holdread:<g>`  — once g opens, calls read_file (so the turn has a next
 *                     tool-loop pass for a queued message to land at).
 */
function treeDriver(config: ModelConfig): LlmDriver {
  const fake = fakeAgentDriver();
  return {
    async *streamChat(req, opts): AsyncGenerator<StreamEvent> {
      requests.push({ model: config.model, req });
      const said = lastSaid(req);
      if (titleGate && isTitleAsk(req)) {
        const g = titleGate;
        reached.add(g);
        for (const check of [...rechecks]) check();
        await gateFor(g).promise;
      }
      // A batch whose first call blocks on a gate, with agent traffic behind it —
      // what a Stop landing mid-batch has to keep from starting anything.
      const batch = /^stopbatch:(\S+)/.exec(said);
      if (batch) {
        const calls = [
          { name: "wait_gate", args: { gate: batch[1] } },
          { name: "send_message", args: { to: "parent", text: "done after the stop" } },
          { name: "spawn_agent", args: { task: "say hi" } },
        ];
        for (const [index, c] of calls.entries()) {
          yield { type: "tool_call", index, id: `sb_${index}`, name: c.name, argsDelta: JSON.stringify(c.args) };
        }
        yield { type: "finish", reason: "tool_calls" };
        return;
      }
      // `calls:<json>` — one batch of tool calls, args verbatim, so a turn can
      // send more than one message (X-60's count). `callsfail:<json>` is the
      // same batch, and the model call after it fails for good.
      const lastMsg = req.messages[req.messages.length - 1];
      const opener = [...req.messages].reverse().find((m) => m.role === "user" && typeof m.content === "string");
      const opened = typeof opener?.content === "string" ? stripEnvironmentDetails(opener.content).trim().replace(HEADER, "").trim() : "";
      if (lastMsg?.role === "tool" && opened.startsWith("callsfail:")) {
        throw new HttpError(402, "OpenRouter 402 Payment Required: Insufficient credits");
      }
      const batchOf = /^calls(?:fail)?:/.exec(said);
      if (batchOf) {
        const calls = JSON.parse(said.slice(batchOf[0].length)) as { name: string; args: unknown }[];
        for (const [index, c] of calls.entries()) {
          yield { type: "tool_call", index, id: `calls_${index}`, name: c.name, argsDelta: JSON.stringify(c.args) };
        }
        yield { type: "finish", reason: "tool_calls" };
        return;
      }
      const held = /^(hold|holdread|holdfail):(\S+)/.exec(said);
      if (held) {
        await gateFor(held[2]!).promise;
        if (held[1] === "holdfail") throw new HttpError(402, "OpenRouter 402 Payment Required: Insufficient credits");
        if (held[1] === "holdread") {
          yield { type: "tool_call", index: 0, id: `read_${held[2]}`, name: "read_file", argsDelta: JSON.stringify({ path: "notes.txt" }) };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        yield* text(`released ${held[2]}`);
        return;
      }
      yield* fake.streamChat(req, opts);
    },
  };
}

function seed(commands?: ModelConfig["commands"]) {
  const base = {
    defaultMode: "code" as const,
    defaultApproval: "full-auto" as const,
    compaction: { auto: true },
    // Priced, so spend has something to roll up (D-33).
    pricing: { promptPerMTok: 1, completionPerMTok: 1 },
    environment: { turnTimestamps: false },
  };
  let cfg = defaultConfig();
  const a = addModelConfig(cfg, { ...base, name: "opus", model: OPUS, openRouterKey: KEY_A, ...(commands ? { commands } : {}) });
  const b = addModelConfig(a.config, { ...base, name: "sonnet", model: SONNET, openRouterKey: KEY_A });
  const c = addModelConfig(b.config, { ...base, name: "haiku", model: HAIKU, openRouterKey: KEY_B });
  cfg = setBinding(c.config, workspace, a.added.id);
  saveConfig(cfg, paths);
  seeded = { opus: a.added, sonnet: b.added, haiku: c.added };
}

function editConfig(id: string, patch: Partial<ModelConfig>): void {
  const cfg = loadConfig(paths);
  saveConfig(
    { ...cfg, modelConfigs: cfg.modelConfigs.map((m) => (m.id === id ? { ...m, ...patch, updatedAt: new Date(Date.now() + 1000).toISOString() } : m)) },
    paths,
  );
}

/** Gates a running tool has reached — `until` waits on these. */
let reached: Set<string>;
/** When set, the auto-title ask waits on this gate. */
let titleGate: string | undefined;
/** Pending `until` checks: reaching a gate is no bus frame, so it re-runs them. */
const rechecks = new Set<() => void>();
/** A tool that blocks until its gate opens: a long command, without a process. */
const waitGate: Tool = {
  name: "wait_gate",
  kind: "read",
  mutates: false,
  def: { type: "function", function: { name: "wait_gate", description: "wait", parameters: { type: "object", properties: {} } } },
  async execute(args) {
    const g = String(args.gate);
    reached.add(g);
    for (const check of [...rechecks]) check();
    await gateFor(g).promise;
    return { content: `gate ${g} opened` };
  },
};

/** Every `tool_calls` message on the wire is answered, call for call, before
 *  anything else is said — the shape every backend insists on (D-84). */
function everyCallAnswered(messages: ChatMessage[]): boolean {
  for (let i = 0; i < messages.length; i++) {
    const ids = (messages[i]!.tool_calls ?? []).map((c) => c.id);
    for (let j = 0; j < ids.length; j++) {
      const m = messages[i + 1 + j];
      if (m?.role !== "tool" || !ids.includes(m.tool_call_id ?? "")) return false;
    }
  }
  return true;
}

function makeServer() {
  const deps = { paths, cwd: workspace, makeDriver: treeDriver, mcpTools: () => [waitGate], catalog };
  return createServer({
    resolveConfig: () => resolveForCwd(loadConfig(paths), workspace),
    newSession: createSessionFactory(deps),
    listConfigs: () => loadConfig(paths).modelConfigs,
    store,
    workingDir: workspace,
    version: "0.0.0",
  });
}
type Server = ReturnType<typeof makeServer>;

async function post(app: Server["app"], url: string, body: unknown) {
  const res = await app.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

/** Resolve once `pred` holds, re-checked on every frame of the bag's bus. */
function until(manager: SessionManager, pred: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (pred()) return resolve();
    const check = () => {
      if (pred()) {
        unsub();
        rechecks.delete(check);
        resolve();
      }
    };
    const unsub = manager.subscribe(check);
    rechecks.add(check);
  });
}

const childrenOf = (manager: SessionManager, parent: Session) =>
  manager.list().filter((s) => s.agentInfo?.parentSessionId === parent.id);
const named = (manager: SessionManager, name: string) => manager.list().find((s) => s.agentInfo?.name === name);
const toolResults = (s: Session) => s.conversation.entries.filter((e): e is Extract<Entry, { type: "tool" }> => e.type === "tool");
const inbound = (s: Session) =>
  s.conversation.entries.filter((e): e is Extract<Entry, { type: "user" }> => e.type === "user" && e.inbound !== undefined);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-p9c-"));
  process.env.JLCODE_CONFIG_DIR = path.join(dir, "config");
  process.env.JLCODE_DATA_DIR = path.join(dir, "data");
  paths = resolvePaths();
  fs.mkdirSync(path.dirname(paths.modelsCacheFile), { recursive: true });
  fs.writeFileSync(paths.modelsCacheFile, JSON.stringify(CATALOG), "utf8");
  workspace = path.join(dir, "work");
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "notes.txt"), "the notes\n");
  // No fsync: these are logic tests, and fsync made their run time scale with
  // disk contention (records still land in the file; only crash-durability goes).
  store = new ConversationStore(path.join(dir, "conversations"), { fsync: false });
  catalog = new ModelCatalog({ file: paths.modelsCacheFile });
  requests = [];
  gates = new Map();
  reached = new Set();
  titleGate = undefined;
  rechecks.clear();
});

afterEach(async () => {
  for (const g of gates.values()) g.open(); // never leave a turn hanging
  await store.close();
  process.env.JLCODE_CONFIG_DIR = saved.config;
  process.env.JLCODE_DATA_DIR = saved.data;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a parent and its children, end to end on the fake driver", () => {
  it("spawns, ends the parent's turn, routes the child's report back, and notifies on idle", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: msg: parent | hello from the child" });
    expect(first.status).toBe(200);
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;

    const [child] = childrenOf(manager, root);
    expect(child?.agentInfo).toMatchObject({ name: "agent-1", depth: 1, rootSessionId: root.id });
    expect(child!.conversation.id).toContain("~"); // lives in the root's file

    // The spawn returned the name at once and the parent's turn ended there:
    // the entry under the spawn result is not another model call of its own.
    const spawnResult = toolResults(root).find((t) => t.name === "spawn_agent")!;
    expect(spawnResult.isError).toBe(false);
    expect(spawnResult.content).toContain('"agent-1"');
    const after = root.conversation.entries.find((e) => e.parent === spawnResult.id)!;
    expect(after.type).toBe("user");

    // The child ran its task under an attributed header, on the parent's model,
    // pinned by a switch entry in its own log (never the folder binding).
    expect(child!.conversation.entries[0]).toMatchObject({ type: "model-switch", configId: seeded.opus.id });
    const task = inbound(child!)[0]!;
    expect(task.inbound).toMatchObject({ from: "root", kind: "task" });
    expect(task.text).toMatch(/^\[Task from your parent agent "root"\. You are sub-agent "agent-1"/);

    // The child's message reached the parent attributed, and so did the notice.
    const kinds = inbound(root).map((e) => [e.inbound!.from, e.inbound!.kind]);
    expect(kinds).toContainEqual(["agent-1", "message"]);
    expect(kinds).toContainEqual(["agent-1", "finished"]);
    const message = inbound(root).find((e) => e.inbound!.kind === "message")!;
    expect(message.text).toBe('[Message from your sub-agent "agent-1"]\n\nhello from the child');
    expect(root.status).toBe("idle");
    expect(child!.status).toBe("idle");

    // The roster says who hangs under whom (the rail nests by it in P9e).
    const state = await post(app, `/session/${root.id}/stop`, { scope: "soft" });
    expect(state.json.agent).toMatchObject({ name: "root", depth: 0 });
    expect(state.json.subtree).toMatchObject({ agents: 1, running: 0, waiting: 0 });
  });

  it("folds the one interleaved file back per agent, on disk as in memory", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: msg: parent | one ;; msg: parent | two" });
    await agents.idle();
    await store.flush();
    const root = manager.get(first.json.sessionId as string)!;
    const kids = childrenOf(manager, root);
    expect(kids.map((k) => k.agentInfo!.name).sort()).toEqual(["agent-1", "agent-2"]);

    // One file for the whole tree, its writers genuinely interleaved.
    const files = fs.readdirSync(path.join(dir, "conversations")).filter((f) => f.endsWith(".jsonl") && f !== "index.jsonl");
    expect(files).toEqual([`${root.conversation.id}.jsonl`]);
    const owners = fs
      .readFileSync(path.join(dir, "conversations", files[0]!), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => typeof r.id === "string" && typeof r.type === "string")
      .map((r) => (typeof r.agent === "string" ? r.agent : "root"));
    const switches = owners.filter((o, i) => i > 0 && o !== owners[i - 1]).length;
    expect(switches).toBeGreaterThan(2);

    for (const s of [root, ...kids]) {
      const loaded = store.load(s.conversation.id)!;
      expect(loaded.id).toBe(s.conversation.id);
      expect(loaded.entries.map((e) => e.id)).toEqual(s.conversation.entries.map((e) => e.id));
      expect(loaded.activeLeaf).toBe(s.conversation.activeLeaf);
      expect(loaded.inbox).toBeUndefined(); // everything sent was delivered
    }
    // A child's name is its title; the history index lists the root alone.
    expect(store.load(kids[0]!.conversation.id)!.title).toMatch(/^agent-\d$/);
    expect(store.list().map((r) => r.id)).toEqual([root.conversation.id]);
    expect(store.agents(root.conversation.id).map((r) => r.name)).toEqual(["agent-1", "agent-2"]);
  });
});

describe("the tree's file, folded by agent", () => {
  it("keeps each agent's own root, forks and activeLeaf apart however the writes interleave", async () => {
    const rootId = "cv_tree";
    await store.create({ id: rootId, workingDir: workspace });
    const a = agentConversationId(rootId, "ag_a");
    const b = agentConversationId(rootId, "ag_b");
    await store.agent(rootId, { agentId: "ag_a", parentAgentId: null, name: "agent-1", depth: 1, createdAt: "" });
    await store.agent(rootId, { agentId: "ag_b", parentAgentId: "ag_a", name: "agent-2", depth: 2, createdAt: "" });
    const e = (id: string, parent: string | null, txt: string): Entry => ({ id, parent, ts: "2026-01-01T00:00:00.000Z", type: "user", text: txt });
    // Root, a, b written turn about — each agent with a root entry of its own.
    await store.entry(rootId, e("r1", null, "root one"));
    await store.entry(a, e("a1", null, "a one"));
    await store.entry(b, e("b1", null, "b one"));
    await store.entry(a, e("a2", "a1", "a two"));
    await store.entry(rootId, e("r2", "r1", "root two"));
    await store.entry(a, e("a3", "a1", "a fork")); // a forks off a1
    await store.activeLeaf(a, "a2"); // …and a's reader goes back to the first branch
    await store.entry(b, e("b2", "b1", "b two"));
    await store.activeLeaf(rootId, "r1");
    await store.flush();

    const root = store.load(rootId)!;
    expect(root.entries.map((x) => x.id)).toEqual(["r1", "r2"]);
    expect(root.activeLeaf).toBe("r1");
    const la = store.load(a)!;
    expect(la.entries.map((x) => x.id)).toEqual(["a1", "a2", "a3"]);
    expect(la.activeLeaf).toBe("a2"); // its own activeLeaf, not root's
    expect(la.entries.every((x) => !("agent" in x))).toBe(true); // the tag stays on disk
    expect(store.load(b)!.entries.map((x) => x.id)).toEqual(["b1", "b2"]);
    // An agent id the file does not record is no conversation at all.
    expect(store.load(agentConversationId(rootId, "ag_nope"))).toBeUndefined();
  });

  it("keeps a sent-but-undelivered message as owed, and forgets a delivered or dropped one", async () => {
    const rootId = "cv_inbox";
    await store.create({ id: rootId, workingDir: workspace });
    const a = agentConversationId(rootId, "ag_a");
    await store.agent(rootId, { agentId: "ag_a", parentAgentId: null, name: "agent-1", depth: 1, createdAt: "" });
    await store.inbox(a, { id: "m1", from: "root", kind: "message", text: "first" });
    await store.inbox(a, { id: "m2", from: "root", kind: "message", text: "second" });
    await store.inbox(a, { id: "m3", from: "root", kind: "message", text: "third" });
    await store.entry(a, { id: "u1", parent: null, ts: "", type: "user", text: "first", inbound: { id: "m1", from: "root", kind: "message" } });
    await store.inboxDropped(a, ["m3"]);
    await store.flush();
    // The crash happened here: m2 was sent, never taken in.
    expect(store.load(a)!.inbox).toEqual([{ id: "m2", from: "root", kind: "message", text: "second" }]);
    expect(store.load(rootId)!.inbox).toBeUndefined(); // it was never the root's
  });

  it("hands an owed message to the session that resumes the agent, without starting a turn", async () => {
    seed();
    const rootId = "cv_resume";
    await store.create({ id: rootId, workingDir: workspace });
    const a = agentConversationId(rootId, "ag_a");
    await store.agent(rootId, { agentId: "ag_a", parentAgentId: null, name: "agent-1", depth: 1, createdAt: "" });
    await store.inbox(a, { id: "m1", from: "root", kind: "message", text: '[Message from your parent agent "root"]\n\nstill there?' });
    await store.flush();
    const factory = createSessionFactory({ paths, cwd: workspace, makeDriver: treeDriver, mcpTools: () => [], catalog });
    const s = factory(seeded.opus, store.load(a)!);
    expect(s.queuedMessages).toHaveLength(1);
    expect(s.queuedMessages[0]!.inbound).toMatchObject({ id: "m1", from: "root" });
    expect(s.status).toBe("idle");
    expect(requests).toHaveLength(0); // nothing auto-starts (X-56 Q15)
  });
});

describe("an agent message is written when it is sent", () => {
  it("records it on the receiver's log while the receiver is still busy", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: hold:busy" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-1")?.status === "running");
    const child = named(manager, "agent-1")!;

    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | are you done?" });
    await store.flush();
    // Busy: not in its transcript yet — but on disk as owed, under its agent.
    expect(inbound(child).some((e) => e.text.includes("are you done?"))).toBe(false);
    expect(store.load(child.conversation.id)!.inbox?.map((m) => m.text)).toEqual([
      '[Message from your parent agent "root"]\n\nare you done?',
    ]);
    gateFor("busy").open();
    await agents.idle();
    await store.flush();
    expect(inbound(child).some((e) => e.text.endsWith("are you done?"))).toBe(true);
    expect(store.load(child.conversation.id)!.inbox).toBeUndefined();
  });
});

describe("the depth brake (D-89)", () => {
  it("refuses a spawn past the root's agent depth, and the agent carries on itself", async () => {
    seed({ agentDepth: 1 });
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: spawn: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    const refusal = toolResults(child).find((t) => t.name === "spawn_agent")!;
    expect(refusal.isError).toBe(true);
    expect(refusal.content).toMatch(/refused: you are 1 level below the root and this tree allows sub-agents 1 level deep/);
    expect(childrenOf(manager, child)).toHaveLength(0);
    // The turn was not ended by a refused spawn — the model was asked again.
    const after = child.conversation.entries.find((e) => e.parent === refusal.id);
    expect(after?.type).toBe("assistant");
  });

  it("reads the root's config live, and depth 0 switches spawning off", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    editConfig(seeded.opus.id, { commands: { agentDepth: 0 } });
    const first = await post(app, "/chat", { text: "spawn: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    expect(toolResults(root)[0]!.content).toMatch(/switched off for this thread \(agent depth 0\)/);
    expect(childrenOf(manager, root)).toHaveLength(0);
  });
});

describe("the width brake (D-89)", () => {
  it("queues the fifth agent of a tree and starts it when one goes idle", async () => {
    seed(); // default cap 4 — and the root counts
    const { app, manager, agents } = makeServer();
    const seen = new Map<string, string[]>();
    manager.subscribe((f) => {
      if (f.kind === "event" && f.event.type === "status") {
        const name = manager.get(f.sessionId)?.agentInfo?.name ?? "?";
        seen.set(name, [...(seen.get(name) ?? []), f.event.status]);
      }
    });
    const first = await post(app, "/chat", { text: "spawn: hold:a ;; hold:b ;; hold:c ;; hold:d" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-4")?.status === "running");
    // agent-4 found root + three children running and waited, never refused.
    expect(seen.get("agent-4")).toEqual(["queued", "idle", "running"]);
    expect(seen.get("agent-1")!.includes("queued")).toBe(false);
    // It started only once the root's turn had ended (the slot it freed).
    expect(root.status).toBe("idle");
    for (const g of ["a", "b", "c", "d"]) gateFor(g).open();
    await agents.idle();
    expect(childrenOf(manager, root).every((c) => c.status === "idle")).toBe(true);
  });

  it("starts waiters first-in first-out — a notice to the parent queues behind them", async () => {
    seed({ agentConcurrency: 2 });
    const { app, manager, agents } = makeServer();
    const starts: string[] = [];
    manager.subscribe((f) => {
      if (f.kind === "event" && f.event.type === "status" && f.event.status === "running") {
        starts.push(manager.get(f.sessionId)?.agentInfo?.name ?? "?");
      }
    });
    await post(app, "/chat", { text: "spawn: hold:a ;; hold:b ;; hold:c" });
    // root + agent-1 fill the cap; agent-2 and agent-3 wait; the root yields.
    await until(manager, () => named(manager, "agent-2")?.status === "running");
    expect(named(manager, "agent-3")!.status).toBe("queued");
    gateFor("a").open(); // agent-1 goes idle → its notice wants the root…
    await until(manager, () => named(manager, "agent-3")?.status === "running");
    // …but agent-3 was waiting first, so the root's notice turn queued behind it.
    expect(starts.slice(0, 4)).toEqual(["root", "agent-1", "agent-2", "agent-3"]);
    gateFor("b").open();
    gateFor("c").open();
    await agents.idle();
    expect(starts.filter((n) => n === "root").length).toBeGreaterThan(1); // the notices got their turns
    expect(manager.list().every((s) => s.status === "idle")).toBe(true);
  });

  it("a spend-cap raise resumes parked members through the width cap, never past it", async () => {
    seed({ agentConcurrency: 2 });
    const { app, manager, agents } = makeServer();
    let running = 0;
    let most = 0;
    manager.subscribe((f) => {
      if (f.kind !== "event" || f.event.type !== "status") return;
      running = manager.list().filter((s) => s.status === "running").length;
      most = Math.max(most, running);
    });
    const first = await post(app, "/chat", { text: "spawn: holdread:a ;; holdread:b ;; holdread:c" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-2")?.status === "running");
    // Cap the tree where it stands: every next model call is over it.
    await post(app, `/session/${root.id}/cap`, { capUsd: root.treeSpendUsd });
    gateFor("a").open();
    gateFor("b").open();
    gateFor("c").open();
    await until(manager, () => ["agent-1", "agent-2", "agent-3"].every((n) => named(manager, n)?.capReached));
    await agents.idle();
    expect(childrenOf(manager, root).filter((c) => c.capReached)).toHaveLength(3); // more parked than the cap

    most = 0;
    await post(app, `/session/${root.id}/cap`, { capUsd: 100 });
    await agents.idle();
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(2);
    expect(manager.list().every((s) => s.status === "idle" && !s.capReached)).toBe(true);
    expect(childrenOf(manager, root).every((c) => toolResults(c).some((t) => t.name === "read_file"))).toBe(true);
  });

  it("off means no cap", async () => {
    seed({ agentConcurrency: 0 });
    const { app, manager, agents } = makeServer();
    await post(app, "/chat", { text: "spawn: hold:a ;; hold:b ;; hold:c ;; hold:d ;; hold:e" });
    await until(manager, () => ["agent-1", "agent-2", "agent-3", "agent-4", "agent-5"].every((n) => named(manager, n)?.status === "running"));
    for (const g of ["a", "b", "c", "d", "e"]) gateFor(g).open();
    await agents.idle();
  });
});

describe("the tool-round budget resets only on human input (D-89)", () => {
  /** A lone session: `read: x` takes two model turns (a call, then an answer). */
  function lone() {
    const config = { ...seeded.opus };
    return new Session({
      config,
      driver: fakeAgentDriver(),
      tools: new ToolRegistry(fileTools()),
      sandbox: new Sandbox([workspace]),
      maxToolIterations: 3,
    });
  }
  const agentSays = (s: Session, id: string, body: string) =>
    s.receive({ id, from: "root", kind: "message", text: `[Message from your parent agent "root"]\n\n${body}` });

  it("an agent's message continues the count and pauses; a person's starts it over", async () => {
    seed();
    const s = lone();
    await s.send("read: notes.txt"); // 2 rounds of 3
    expect(s.status).toBe("idle");

    agentSays(s, "m1", "read: notes.txt");
    await s.startNext();
    // Round 3 asked for a tool; round 4 would be over budget → the pause.
    expect(s.status).toBe("awaiting-continue");
    expect(s.awaitingContinue).toMatchObject({ rounds: 3, budget: 3 });

    // A human message is a fresh budget: the same work runs to the end.
    await s.send("read: notes.txt");
    expect(s.status).toBe("idle");
  });

  it("a person's message waiting in the queue counts as human input when it opens the turn", async () => {
    seed();
    const s = lone();
    await s.send("read: notes.txt"); // 2 of 3 spent
    agentSays(s, "m1", "read: notes.txt");
    await s.enqueue("read: notes.txt"); // idle → opens a turn; a person is in the queue
    expect(s.status).toBe("idle"); // budget reset: no pause
  });
});

describe("spawn_agent's model is checked live against the caller's key", () => {
  it("refuses a model on another key, naming the ones allowed", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn@haiku: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const refusal = toolResults(root)[0]!;
    expect(refusal.isError).toBe(true);
    expect(refusal.content).toBe(
      'Model config "haiku" uses a different OpenRouter key, and a sub-agent may only use your own key. Allowed: "opus", "sonnet".',
    );
    expect(childrenOf(manager, root)).toHaveLength(0);
  });

  it("runs a same-key sibling, and list_models lists exactly the same-key set", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn@sonnet: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    expect(child.config.model).toBe(SONNET);
    expect(requests.some((r) => r.model === SONNET)).toBe(true);

    await post(app, "/chat", { sessionId: root.id, text: "models:" });
    const listing = toolResults(root).find((t) => t.name === "list_models")!.content;
    expect(listing).toContain("- opus — anthropic/claude-opus-5 (your own)");
    expect(listing).toContain("- sonnet — anthropic/claude-sonnet-5");
    expect(listing).not.toContain("haiku");
    expect(listing).not.toContain(KEY_A);
  });
});

describe("a sub-agent's calls use its own thread's prompt-cache TTL (X-53, D-112)", () => {
  it("the child runs on its config's 5m while the root stays on the default 1h", async () => {
    seed();
    editConfig(seeded.sonnet.id, { cacheTtl: "5m" });
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn@sonnet: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    expect(childrenOf(manager, root)[0]!.config.model).toBe(SONNET);

    const ttls = (model: string) => [...new Set(requests.filter((r) => r.req.model === model).map((r) => r.req.cacheTtl))];
    expect(ttls(SONNET)).toEqual(["5m"]);
    expect(ttls(OPUS)).toEqual(["1h"]);
  });
});

describe("spawn_agent's model: a name, or an unambiguous model id (X-59)", () => {
  /** One more config on disk, priced and full-auto like the seeded ones. */
  function addConfig(name: string, model: string, key = KEY_A): ModelConfig {
    const r = addModelConfig(loadConfig(paths), {
      defaultMode: "code",
      defaultApproval: "full-auto",
      compaction: { auto: true },
      pricing: { promptPerMTok: 1, completionPerMTok: 1 },
      environment: { turnTimestamps: false },
      name,
      model,
      openRouterKey: key,
    });
    saveConfig(r.config, paths);
    return r.added;
  }

  /** The root's first tool result and its children, after `text` is sent. */
  async function spawnWith(text: string, server = makeServer()) {
    const { app, manager, agents } = server;
    const first = await post(app, "/chat", { text });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    return { result: toolResults(root)[0]!, children: childrenOf(manager, root) };
  }

  it("takes a name case-insensitively", async () => {
    seed();
    const { result, children } = await spawnWith("spawn@SONNET: say hi");
    expect(result.isError).toBeFalsy();
    expect(children.map((c) => c.config.id)).toEqual([seeded.sonnet.id]);
  });

  it("takes a model id that only one same-key config runs", async () => {
    seed();
    const { result, children } = await spawnWith(`spawn@${SONNET.toUpperCase()}: say hi`);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('on sonnet (anthropic/claude-sonnet-5)');
    expect(children.map((c) => c.config.id)).toEqual([seeded.sonnet.id]);
  });

  it("refuses a model id several same-key configs run, naming them", async () => {
    seed();
    addConfig("sonnet-fast", SONNET);
    addConfig("sonnet-far", SONNET, KEY_B); // another key: not named
    const { result, children } = await spawnWith(`spawn@${SONNET}: say hi`);
    expect(result.isError).toBe(true);
    expect(result.content).toBe(`"${SONNET}" is the model of several configs: "sonnet", "sonnet-fast" — pass one name.`);
    expect(children).toHaveLength(0);
  });

  it("takes the caller's own config when it is one of several with that model id", async () => {
    seed();
    addConfig("opus-twin", OPUS);
    const { result, children } = await spawnWith(`spawn@${OPUS}: say hi`);
    expect(result.isError).toBeFalsy();
    expect(children.map((c) => c.config.id)).toEqual([seeded.opus.id]);
  });

  it("refuses \"default\" with the omit-it hint, naming the caller's own config", async () => {
    seed();
    const { result, children } = await spawnWith("spawn@Default: say hi");
    expect(result.isError).toBe(true);
    expect(result.content).toBe(
      '"default" is not a model config name — omit `model` to use your own model ("opus"), or pass one of: "opus", "sonnet".',
    );
    expect(children).toHaveLength(0);
  });

  it("drops the own-name part of the \"default\" hint when the caller's config is gone", async () => {
    seed();
    const deps = { paths, cwd: workspace, makeDriver: treeDriver, mcpTools: () => [waitGate], catalog };
    // The store the coordinator reads has lost the root's config; the root still holds it.
    const server = createServer({
      resolveConfig: () => resolveForCwd(loadConfig(paths), workspace),
      newSession: createSessionFactory(deps),
      listConfigs: () => loadConfig(paths).modelConfigs.filter((c) => c.id !== seeded.opus.id),
      store,
      workingDir: workspace,
      version: "0.0.0",
    });
    const { result } = await spawnWith("spawn@default: say hi", server);
    expect(result.content).toBe('"default" is not a model config name — omit `model` to use your own model, or pass one of: "sonnet".');
  });

  it("picks a same-key config that is named \"default\"", async () => {
    seed();
    const dflt = addConfig("default", HAIKU);
    const { result, children } = await spawnWith("spawn@default: say hi");
    expect(result.isError).toBeFalsy();
    expect(children.map((c) => c.config.id)).toEqual([dflt.id]);
  });

  it("refuses a model id only another key's config runs, as cross-key", async () => {
    seed();
    const { result, children } = await spawnWith(`spawn@${HAIKU}: say hi`);
    expect(result.content).toBe(
      'Model config "haiku" uses a different OpenRouter key, and a sub-agent may only use your own key. Allowed: "opus", "sonnet".',
    );
    expect(children).toHaveLength(0);
  });

  it("refuses an unknown name as before", async () => {
    seed();
    const { result, children } = await spawnWith("spawn@gpt-9: say hi");
    expect(result.content).toBe('No model config named "gpt-9". Allowed (call list_models for their models): "opus", "sonnet".');
    expect(children).toHaveLength(0);
  });
});

describe("the finished notice says what the child already sent (X-60)", () => {
  const NONE = "It has not sent you anything since its last notice — ask it with send_message if you need its results.";
  const notices = (s: Session) => inbound(s).filter((e) => e.inbound!.kind === "finished").map((e) => e.text);
  async function tree(task: string) {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: `spawn: ${task}` });
    await agents.idle();
    return { app, manager, agents, root: manager.get(first.json.sessionId as string)! };
  }
  const send = (to: string, text: string) => ({ name: "send_message", args: { to, text } });

  it("a child that sent nothing keeps the ask-it hint", async () => {
    const { root } = await tree("say hi");
    expect(notices(root)).toEqual([`[Sub-agent "agent-1" has finished its turn and is idle. ${NONE}]`]);
  });

  it("one message is counted, singular", async () => {
    const { root } = await tree("msg: parent | the results");
    expect(notices(root)).toEqual([
      '[Sub-agent "agent-1" has finished its turn and is idle. It has sent you 1 message since its last notice, above.]',
    ]);
  });

  it("two messages are counted, plural — the parent addressed by name counts too", async () => {
    const { root } = await tree(`calls:${JSON.stringify([send("parent", "part one"), send("root", "part two")])}`);
    expect(inbound(root).filter((e) => e.inbound!.kind === "message")).toHaveLength(2);
    expect(notices(root)).toEqual([
      '[Sub-agent "agent-1" has finished its turn and is idle. It has sent you 2 messages since its last notice, above.]',
    ]);
  });

  it("the parent addressed by name alone counts", async () => {
    const { root } = await tree("msg: root | the results");
    expect(notices(root)[0]).toContain("It has sent you 1 message since its last notice, above.");
  });

  it("the count resets with each notice", async () => {
    const { app, agents, root } = await tree("msg: parent | the results");
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | anything else?" });
    await agents.idle();
    const [first, second] = notices(root);
    expect(first).toContain("It has sent you 1 message");
    expect(second).toBe(`[Sub-agent "agent-1" has finished its turn and is idle. ${NONE}]`);
  });

  it("a message to its own sub-agent is not counted", async () => {
    const { app, manager, agents, root } = await tree("spawn: say hi");
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | msg: agent-2 | hello down there" });
    await agents.idle();
    const child = named(manager, "agent-1")!;
    expect(toolResults(child).filter((t) => t.name === "send_message").map((t) => t.content)).toEqual(['Sent to "agent-2".']);
    // One per time agent-1 and what is under it were all done: the spawn, the
    // message (X-73) — not one per turn agent-1 came to rest on.
    const all = notices(root);
    expect(all).toHaveLength(2);
    for (const n of all) expect(n).toContain(NONE);
  });

  it("the still-working parenthetical comes before the clause", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const task = `calls:${JSON.stringify([send("parent", "partial"), { name: "spawn_agent", args: { task: "hold:gc" } }])}`;
    const first = await post(app, "/chat", { text: `spawn: ${task}` });
    const root = manager.get(first.json.sessionId as string)!;
    // Only a failure (or a Stop) is told over work still under way (X-73).
    await until(manager, () => named(manager, "agent-1")?.restedAs === "finished" && named(manager, "agent-2")?.status === "running");
    await post(app, "/chat", { sessionId: named(manager, "agent-1")!.id, text: `callsfail:${JSON.stringify([{ name: "list_agents", args: {} }])}` });
    await until(manager, () => notices(root).length > 0);
    expect(notices(root)[0]).toBe(
      '[Sub-agent "agent-1" stopped on an error and is idle (1 of its own sub-agent is still working). ' +
        "It has sent you 1 message since its last notice, above.]",
    );
    gateFor("gc").open();
    await agents.idle();
    expect(named(manager, "agent-2")!.status).toBe("idle");
  });

  it("a failed turn's notice counts what it sent before the fault", async () => {
    const { root } = await tree(`callsfail:${JSON.stringify([send("parent", "before the fault")])}`);
    expect(notices(root)).toEqual([
      '[Sub-agent "agent-1" stopped on an error and is idle. It has sent you 1 message since its last notice, above.]',
    ]);
  });

  it("a parked stopped notice counts, and resets the count", async () => {
    seed();
    editConfig(seeded.opus.id, { defaultApproval: "manual" });
    const { app, manager, agents } = makeServer();
    const task = `calls:${JSON.stringify([send("parent", "the results"), { name: "write_file", args: { path: "out.txt", content: "hi" } }])}`;
    const first = await post(app, "/chat", { text: `spawn: ${task}` });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-1")?.status === "awaiting-approval");
    await agents.idle();
    // The results were read: the root's turn on them came and went.
    expect(root.status).toBe("idle");
    expect(root.queuedMessages).toEqual([]);

    await post(app, `/session/${root.id}/stop`, { scope: "hard" });
    await agents.idle();
    expect(root.queuedMessages.map((q) => q.text)).toEqual([
      '[Sub-agent "agent-1" was stopped by the user. It has sent you 1 message since its last notice, above.]',
    ]);

    await post(app, `/session/${root.id}/queue`, { queue: [] });
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | anything else?" });
    await agents.idle();
    expect(notices(root).at(-1)).toBe(`[Sub-agent "agent-1" has finished its turn and is idle. ${NONE}]`);
  });

  it("a message the parent's queue drops on a hard Stop was not sent", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const task = `calls:${JSON.stringify([
      { name: "wait_gate", args: { gate: "a" } },
      send("parent", "the results"),
      { name: "wait_gate", args: { gate: "b" } },
    ])}`;
    const first = await post(app, "/chat", { text: `spawn: ${task}` });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => reached.has("a"));
    const busy = post(app, "/chat", { sessionId: root.id, text: "hold:busy" }); // the root is mid-turn; answers when its turn ends
    await until(manager, () => root.status === "running");
    gateFor("a").open();
    await until(manager, () => root.queuedMessages.length > 0);
    expect(root.queuedMessages.map((q) => q.inbound?.kind)).toEqual(["message"]); // queued, not read

    await post(app, `/session/${root.id}/stop`, { scope: "hard" });
    gateFor("b").open();
    gateFor("busy").open();
    await busy;
    await agents.idle();
    // The results never reached the root, so the notice must not say they did.
    // Read it wherever it sits: parked on the queue, or in the log if a turn
    // took it anyway (`hold:` ignores the abort, H-27) — that is not X-60's.
    expect(inbound(root).filter((e) => e.inbound!.kind === "message")).toEqual([]);
    const parked = root.queuedMessages.filter((q) => q.inbound?.kind === "finished").map((q) => q.text);
    expect([...parked, ...notices(root)]).toEqual([`[Sub-agent "agent-1" was stopped by the user. ${NONE}]`]);
  });

  it("a message the person takes off the parent's queue was not sent", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const task = `calls:${JSON.stringify([
      { name: "wait_gate", args: { gate: "a" } },
      send("parent", "the results"),
      { name: "wait_gate", args: { gate: "b" } },
    ])}`;
    const first = await post(app, "/chat", { text: `spawn: ${task}` });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => reached.has("a"));
    const busy = post(app, "/chat", { sessionId: root.id, text: "hold:busy" }); // answers when its turn ends
    await until(manager, () => root.status === "running");
    gateFor("a").open();
    await until(manager, () => root.queuedMessages.length > 0);
    expect(root.queuedMessages.map((q) => q.inbound?.kind)).toEqual(["message"]); // queued, not read

    await post(app, `/session/${root.id}/queue`, { queue: [] });
    gateFor("b").open();
    gateFor("busy").open();
    await busy;
    await agents.idle();
    expect(notices(root)).toEqual([`[Sub-agent "agent-1" has finished its turn and is idle. ${NONE}]`]);
  });
});

describe("a parent hears \"finished\" once everything under the child is done (X-73, D-129)", () => {
  const notices = (s: Session) => inbound(s).filter((e) => e.inbound!.kind === "finished").map((e) => e.text);
  const parkedNotices = (s: Session) => s.queuedMessages.filter((q) => q.inbound?.kind === "finished" && q.parked).map((q) => q.text);
  const DONE = '[Sub-agent "agent-1" has finished its turn and is idle.';
  const STOPPED = '[Sub-agent "agent-1" stopped on an error and is idle.';
  const dropConfig = (id: string) => {
    const cfg = loadConfig(paths);
    saveConfig({ ...cfg, modelConfigs: cfg.modelConfigs.filter((m) => m.id !== id) }, paths);
  };
  const NONE = "It has not sent you anything since its last notice — ask it with send_message if you need its results.";
  const call = (name: string, args: unknown) => ({ name, args });
  const spawn = (task: string) => call("spawn_agent", { task });
  const batch = (...calls: unknown[]) => `calls:${JSON.stringify(calls)}`;
  /** Runs until its stdin closes, on any OS (quotes as in processes-p10c). */
  const CAT = `"${process.execPath}" -e "process.stdin.resume()"`;
  const tasksOf = (s: Session) => (s as unknown as { tasks: TaskRegistry }).tasks;
  const endProcess = (s: Session) => tasksOf(s).write(tasksOf(s).all()[0]!.id, "", true);
  /** The root's own model calls: a sub-agent's request opens on its task header.
   *  Its one title ask is left out — it rides a turn, and never makes one. */
  const rootCalls = () =>
    requests.filter(({ req }) => !String(req.messages.find((m) => m.role === "user")?.content).includes("[Task from your parent") && !isTitleAsk(req)).length;
  /** At rest on its own reply — not on a message it is just taking in. */
  const rested = (s: Session | undefined) => s?.restedAs === "finished" && s.conversation.entries.at(-1)?.type === "assistant";
  /** Let everything already in flight land, so "nothing came" means something. */
  const quiet = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };

  let servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) for (const x of s.manager.list()) x.disposeProcesses();
  });

  /** root → agent-1, run on `task`; back once agent-1 has settled its first
   *  turn and `ready` holds of what it started. */
  async function held(task: string, ready: (of: (name: string) => Session) => boolean, how = "spawn") {
    seed();
    const server = makeServer();
    servers.push(server);
    const { app, manager, agents } = server;
    const first = await post(app, "/chat", { text: `${how}: ${task}` });
    const root = manager.get(first.json.sessionId as string)!;
    const of = (name: string) => named(manager, name)!;
    await until(manager, () => of("agent-1")?.restedAs === "finished" && ready(of));
    await quiet();
    return { app, manager, agents, root, of, calls: rootCalls() };
  }
  const working = (name: string) => (of: (n: string) => Session) => of(name)?.status === "running";

  /** A release check runs now — something parked reached agent-1 — and lets
   *  nothing go: what is under it is not done, however still it looks. */
  async function expectStillHeld(t: { root: Session; of: (name: string) => Session }) {
    await quiet();
    t.of("agent-1").receive({ id: "msg_nudge", from: "agent-2", kind: "message", text: "[parked]" }, { parked: true });
    await quiet();
    expect(t.of("agent-2").engaged).toBe(true);
    expect(t.root.queuedMessages).toEqual([]);
    expect(notices(t.root)).toEqual([]);
  }

  /** Fail `name` until its breaker trips, and let agent-1 read of each failure. */
  async function halt(t: { app: Server["app"]; manager: SessionManager; of: (name: string) => Session }, name: string) {
    const failures = () => notices(t.of("agent-1")).filter((n) => n.includes(`"${name}" stopped on an error`)).length;
    gateFor("f").open();
    for (let i = 0; i < 3; i++) await post(t.app, "/chat", { sessionId: t.of(name).id, text: "holdfail:f" });
    expect(t.of(name).status).toBe("halted");
    await until(t.manager, () => failures() === 3 && rested(t.of("agent-1")));
    await quiet();
  }

  /** The root was told without a turn of its own, and hears it on the next one. */
  async function expectParked(t: { app: Server["app"]; agents: Server["agents"]; root: Session; calls: number }) {
    await t.agents.idle();
    await quiet();
    expect(notices(t.root)).toEqual([]);
    expect(parkedNotices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(t.root.status).toBe("idle");
    expect(rootCalls()).toBe(t.calls);
    await post(t.app, "/chat", { sessionId: t.root.id, text: "how is it going?" });
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
  }

  it("a working grandchild holds it: no notice and no model call for the root, then exactly one", async () => {
    const t = await held("spawn: hold:gc", working("agent-2"));
    expect(t.root.queuedMessages).toEqual([]);
    expect(notices(t.root)).toEqual([]);
    gateFor("gc").open();
    await t.agents.idle();
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("a grandchild's messages open several child turns, and still one root notice", async () => {
    const report = (text: string) => call("send_message", { to: "parent", text });
    const wait = (gate: string) => call("wait_gate", { gate });
    const t = await held(`spawn: ${batch(wait("a"), report("one"), wait("b"), report("two"), wait("c"))}`, () => reached.has("a"));
    const child = t.of("agent-1");
    const saidBy = () => child.conversation.entries.filter((e) => e.type === "assistant").length;
    for (const gate of ["a", "b"]) {
      const before = saidBy();
      gateFor(gate).open();
      await until(t.manager, () => saidBy() > before && child.restedAs === "finished");
      await quiet();
      expect(notices(t.root)).toEqual([]);
      expect(rootCalls()).toBe(t.calls);
    }
    gateFor("c").open();
    await t.agents.idle();
    expect(inbound(child).map((e) => e.inbound!.kind)).toEqual(["task", "message", "message", "finished"]);
    expect(notices(t.root)).toHaveLength(1);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("two grandchildren: the first to finish releases nothing", async () => {
    const t = await held(batch(spawn("hold:x"), spawn("hold:y")), (of) => working("agent-2")(of) && working("agent-3")(of));
    gateFor("x").open();
    await until(t.manager, () => notices(t.of("agent-1")).length === 1 && rested(t.of("agent-1")));
    await quiet();
    expect(notices(t.root)).toEqual([]);
    expect(rootCalls()).toBe(t.calls);
    gateFor("y").open();
    await t.agents.idle();
    expect(notices(t.root)).toHaveLength(1);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("the child's own background process holds it; its end wakes the child, whose settle reports", async () => {
    const t = await held(`bg: ${CAT}`, (of) => of("agent-1").backgroundRunning === 1);
    expect(notices(t.root)).toEqual([]);
    await endProcess(t.of("agent-1"));
    await until(t.manager, () => notices(t.root).length > 0);
    await t.agents.idle();
    expect(inbound(t.of("agent-1")).map((e) => e.inbound!.kind)).toEqual(["task", "process"]);
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("a grandchild's background process holds it at every level", async () => {
    const t = await held(`spawn: bg: ${CAT}`, (of) => of("agent-2")?.backgroundRunning === 1 && of("agent-2").restedAs === "finished");
    expect(notices(t.root)).toEqual([]);
    expect(notices(t.of("agent-1"))).toEqual([]);
    await endProcess(t.of("agent-2"));
    await until(t.manager, () => notices(t.root).length > 0);
    await t.agents.idle();
    expect(notices(t.of("agent-1"))).toHaveLength(1);
    expect(notices(t.root)).toHaveLength(1);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("a grandchild waiting on a person holds it, until the approval lets it finish", async () => {
    seed();
    editConfig(seeded.opus.id, { defaultApproval: "manual" });
    const server = makeServer();
    servers.push(server);
    const { app, manager, agents } = server;
    const first = await post(app, "/chat", { text: "spawn: spawn: write: out.txt | hi" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-2")?.status === "awaiting-approval");
    await agents.idle();
    expect(notices(root)).toEqual([]);
    await post(app, `/session/${named(manager, "agent-2")!.id}/approve`, { approved: true });
    await agents.idle();
    expect(fs.existsSync(path.join(workspace, "out.txt"))).toBe(true);
    expect(notices(root)).toHaveLength(1);
  });

  it("a grandchild parked on its spend cap holds it, until a raise lets it finish", async () => {
    const t = await held("spawn: holdread:gc", working("agent-2"));
    await post(t.app, `/session/${t.of("agent-2").id}/cap`, { capUsd: 0 });
    gateFor("gc").open();
    await until(t.manager, () => t.of("agent-2").capReached);
    await expectStillHeld(t);
    await post(t.app, `/session/${t.of("agent-2").id}/cap`, { capUsd: null });
    await t.agents.idle();
    await until(t.manager, () => rested(t.root) && notices(t.root).length > 0);
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("a failure is not held: it goes at once and opens a turn, over the work still under way", async () => {
    const t = await held("spawn: hold:gc", working("agent-2"));
    await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: `callsfail:${JSON.stringify([call("list_agents", {})])}` });
    await until(t.manager, () => notices(t.root).length > 0 && t.root.restedAs === "finished");
    expect(notices(t.root)).toEqual([
      `[Sub-agent "agent-1" stopped on an error and is idle (1 of its own sub-agent is still working). ${NONE}]`,
    ]);
    expect(rootCalls()).toBe(t.calls + 1);
    // Its sub-agent's end wakes it again, and that turn's finish is told too.
    gateFor("gc").open();
    await t.agents.idle();
    expect(notices(t.root)).toHaveLength(2);
    expect(notices(t.root)[1]).toBe(`${DONE} ${NONE}]`);
  });

  it("a message to the parent goes through at once, and is counted on the notice that follows the hold", async () => {
    const report = call("send_message", { to: "parent", text: "partial" });
    const t = await held(batch(report, spawn("hold:gc")), working("agent-2"));
    await until(t.manager, () => t.root.restedAs === "finished");
    expect(inbound(t.root).map((e) => e.inbound!.kind)).toEqual(["message"]);
    gateFor("gc").open();
    await t.agents.idle();
    expect(notices(t.root)).toEqual([`${DONE} It has sent you 1 message since its last notice, above.]`]);
  });

  it("list_agents says what an idle agent is waiting on", async () => {
    const t = await held(batch(spawn("hold:gc"), call("run_command", { command: CAT, background: true })), working("agent-2"));
    expect(t.agents.listAgents(t.root, false)).toContain(
      "— idle, waiting on 1 of its own sub-agents and 1 background process (you are told when it is all done)",
    );
    gateFor("gc").open();
    await until(t.manager, () => notices(t.of("agent-1")).length === 1 && rested(t.of("agent-1")));
    expect(t.agents.listAgents(t.root, false)).toContain("— idle, waiting on 1 background process (you are told");
    await endProcess(t.of("agent-1"));
    await until(t.manager, () => notices(t.root).length > 0);
    await t.agents.idle();
    expect(t.agents.listAgents(t.root, false)).toContain("— finished its turn, idle");
  });

  describe("work a person ends wakes nobody: the held notice goes up parked", () => {
    it("closing the grandchild", async () => {
      const t = await held("spawn: hold:gc", working("agent-2"));
      await post(t.app, `/session/${t.of("agent-2").id}/close`, {});
      gateFor("gc").open();
      await expectParked(t);
    });

    for (const scope of ["hard", "soft"] as const) {
      it(`a ${scope} Stop on the grandchild`, async () => {
        const t = await held("spawn: hold:gc", working("agent-2"));
        await post(t.app, `/session/${t.of("agent-2").id}/stop`, { scope });
        gateFor("gc").open();
        await expectParked(t);
        expect(parkedNotices(t.of("agent-1"))[0]).toContain('"agent-2" was stopped by the user');
      });

      // Never started, so it has no turn to settle — and a soft Stop leaves its
      // task on the queue, where nothing will open it.
      it(`a ${scope} Stop on a grandchild still waiting for a slot`, async () => {
        const t = await held(batch(spawn("hold:x"), spawn("say hi")), working("agent-2"));
        editConfig(seeded.opus.id, { commands: { agentConcurrency: 1 } });
        t.agents.send(t.of("agent-1"), "agent-3", "one more thing");
        await until(t.manager, () => t.of("agent-3").status === "queued");
        await post(t.app, `/session/${t.of("agent-3").id}/stop`, { scope });
        await post(t.app, `/session/${t.of("agent-2").id}/close`, {});
        gateFor("x").open();
        await expectParked(t);
      });
    }

    it("Stop on the middle agent, which reaches what is under it", async () => {
      const t = await held("spawn: hold:gc", working("agent-2"));
      await post(t.app, `/session/${t.of("agent-1").id}/stop`, { scope: "hard" });
      gateFor("gc").open();
      await expectParked(t);
    });

    it("Stop on a grandchild's card", async () => {
      seed();
      editConfig(seeded.opus.id, { defaultApproval: "manual" });
      const server = makeServer();
      servers.push(server);
      const { app, manager, agents } = server;
      const first = await post(app, "/chat", { text: "spawn: spawn: write: out.txt | hi" });
      const root = manager.get(first.json.sessionId as string)!;
      await until(manager, () => named(manager, "agent-2")?.status === "awaiting-approval");
      await agents.idle();
      const calls = rootCalls();
      await post(app, `/session/${named(manager, "agent-2")!.id}/stop`, { scope: "hard" });
      await expectParked({ app, agents, root, calls });
    });

    // A soft Stop leaves this turn's work whole, so nothing settles it: the
    // release rests on `advance` having let go of the turn when it paused.
    it("a soft Stop on a grandchild's round-pause card", async () => {
      const t = await held("spawn: hold:gc", working("agent-2"));
      const gc = t.of("agent-2") as unknown as { iterationBudget: number };
      gc.iterationBudget = 1;
      t.agents.send(t.of("agent-1"), "agent-2", "loop: notes.txt");
      gateFor("gc").open();
      await until(t.manager, () => t.of("agent-2").status === "awaiting-continue");
      await expectStillHeld(t);
      await post(t.app, `/session/${t.of("agent-2").id}/stop`, { scope: "soft" });
      await expectParked(t);
    });

    it("Stop on a grandchild parked on its spend cap", async () => {
      const t = await held("spawn: holdread:gc", working("agent-2"));
      await post(t.app, `/session/${t.of("agent-2").id}/cap`, { capUsd: 0 });
      gateFor("gc").open();
      await until(t.manager, () => t.of("agent-2").capReached);
      await expectStillHeld(t); // a raise resumes it
      await post(t.app, `/session/${t.of("agent-2").id}/stop`, { scope: "hard" });
      await expectParked(t);
    });

    it("a grandchild a disk fault stopped, once the fault clears — not before", async () => {
      const t = await held("spawn: holdread:gc", working("agent-2"));
      const gc = t.of("agent-2");
      gc.raisePersistenceFault({ filePath: "tree.jsonl", message: "ENOSPC", pending: 1 });
      gateFor("gc").open();
      await until(t.manager, () => gc.status === "awaiting-persistence");
      await quiet();
      expect(parkedNotices(t.root)).toEqual([]);
      gc.discardPersistence(() => 0);
      await expectParked(t);
    });

    it("Stop and kill processes", async () => {
      const t = await held(`bg: ${CAT}`, (of) => of("agent-1").backgroundRunning === 1);
      const ended = tasksOf(t.of("agent-1")).whenEnded(tasksOf(t.of("agent-1")).all()[0]!.id, 10_000);
      await post(t.app, `/session/${t.root.id}/stop`, { killProcesses: true });
      expect(await ended).toMatchObject({ killReason: "stop" });
      await expectParked(t);
    });

    it("the waiting message taken off a queued grandchild's queue", async () => {
      const t = await held(batch(spawn("hold:x"), spawn("say hi")), working("agent-2"));
      editConfig(seeded.opus.id, { commands: { agentConcurrency: 1 } });
      t.agents.send(t.of("agent-1"), "agent-3", "one more thing");
      await until(t.manager, () => t.of("agent-3").status === "queued");
      await post(t.app, `/session/${t.of("agent-3").id}/queue`, { queue: [] });
      await post(t.app, `/session/${t.of("agent-2").id}/close`, {}); // the slot frees; agent-3 finds nothing to open
      gateFor("x").open();
      await expectParked(t);
      expect(t.of("agent-3").status).toBe("idle");
    });

    it("a chain of held notices goes up in one pass", async () => {
      const t = await held("spawn: spawn: hold:gc", (of) => working("agent-3")(of) && of("agent-2").restedAs === "finished");
      await post(t.app, `/session/${t.of("agent-3").id}/close`, {});
      gateFor("gc").open();
      await quiet();
      expect(parkedNotices(t.of("agent-1"))).toHaveLength(1);
      await expectParked(t);
    });

    it("two trees released in the same tick both hear", async () => {
      const a = await held("spawn: hold:gc", working("agent-2"));
      const second = await post(a.app, "/chat", { text: "spawn: spawn: hold:gc" });
      const other = a.manager.get(second.json.sessionId as string)!;
      const under = (s: Session) => childrenOf(a.manager, s)[0]!;
      await until(a.manager, () => under(other)?.restedAs === "finished" && under(under(other))?.status === "running");
      const grandchildren = [under(under(a.root)), under(under(other))];
      for (const g of grandchildren) a.agents.close(g);
      await quiet();
      expect(parkedNotices(a.root)).toHaveLength(1);
      expect(parkedNotices(other)).toHaveLength(1);
      gateFor("gc").open();
    });
  });

  describe("an unanswered question to the parent agent is a stop, not work to come (Joshua's ruling)", () => {
    const CARD = (of: (name: string) => Session) => of("agent-2")?.status === "awaiting-input";
    /** agent-1 reads the question and ends its turn on gate q, never answering. */
    const ASK = call("ask", { question: "hold:q", to: "parent" });

    it("none while it is being read, one once both are at rest, one more after a late answer", async () => {
      const t = await held(`spawn: ${batch(call("wait_gate", { gate: "a" }), ASK)}`, () => reached.has("a"));
      gateFor("a").open();
      await until(t.manager, () => CARD(t.of) && t.of("agent-1").status === "running");
      await quiet();
      expect(notices(t.root)).toEqual([]);
      expect(rootCalls()).toBe(t.calls);
      gateFor("q").open();
      await t.agents.idle();
      expect(CARD(t.of)).toBe(true);
      expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
      expect(rootCalls()).toBe(t.calls + 1);

      await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: "msg: agent-2 | blue" });
      await t.agents.idle();
      expect(t.of("agent-2").restedAs).toBe("finished");
      expect(notices(t.root)).toHaveLength(2);
      expect(rootCalls()).toBe(t.calls + 2);
      expect(parkedNotices(t.root)).toEqual([]);
    });

    it("the asker's own background process holds nothing: its end cannot wake it", async () => {
      const t = await held(`spawn: ${batch(call("run_command", { command: CAT, background: true }), call("wait_gate", { gate: "a" }), ASK)}`, () => reached.has("a"));
      gateFor("a").open();
      await until(t.manager, () => CARD(t.of) && t.of("agent-1").status === "running");
      gateFor("q").open();
      await t.agents.idle();
      expect(t.of("agent-2").backgroundRunning).toBe(1);
      expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
      expect(rootCalls()).toBe(t.calls + 1);
      const ended = tasksOf(t.of("agent-2")).whenEnded(tasksOf(t.of("agent-2")).all()[0]!.id, 10_000);
      await endProcess(t.of("agent-2"));
      await ended;
      await quiet();
      expect(CARD(t.of)).toBe(true);
      expect(notices(t.root)).toHaveLength(1);
      expect(t.root.queuedMessages).toEqual([]);
    });

    it("a parent agent that cannot take the question's turn is told of as stopped", async () => {
      const t = await held(`spawn@opus: ${batch(call("wait_gate", { gate: "a" }), ASK)}`, () => reached.has("a"), "spawn@sonnet");
      dropConfig(seeded.sonnet.id);
      gateFor("a").open();
      await until(t.manager, () => CARD(t.of));
      await t.agents.idle();
      expect(notices(t.root)).toEqual([`${STOPPED} ${NONE}]`]);
      expect(rootCalls()).toBe(t.calls + 1);
    });

    it("an agent paused on its own question has not finished: its held notice waits for that turn", async () => {
      const t = await held("spawn: hold:gc", working("agent-2"));
      gateFor("q").open();
      await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: batch(ASK) });
      await until(t.manager, () => rested(t.root) && inbound(t.root).length === 1);
      await post(t.app, `/session/${t.of("agent-2").id}/close`, {});
      gateFor("gc").open();
      await t.agents.idle();
      expect(t.of("agent-1").status).toBe("awaiting-input");
      expect(inbound(t.root).map((e) => e.inbound!.kind)).toEqual(["question"]);
      expect(t.root.queuedMessages).toEqual([]);
      await post(t.app, "/chat", { sessionId: t.root.id, text: "msg: agent-1 | blue" });
      await t.agents.idle();
      expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    });
  });

  it("a halted grandchild's background process holds nothing: its end cannot wake it", async () => {
    const t = await held(`spawn: bg: ${CAT}`, (of) => of("agent-2")?.backgroundRunning === 1 && of("agent-2").restedAs === "finished");
    gateFor("f").open();
    const fail = () => post(t.app, "/chat", { sessionId: t.of("agent-2").id, text: "holdfail:f" });
    await fail();
    await fail();
    await t.agents.idle();
    expect(notices(t.root)).toEqual([]); // failed, but its process would still wake it
    await fail();
    expect(t.of("agent-2").status).toBe("halted");
    await t.agents.idle();
    expect(t.of("agent-2").backgroundRunning).toBe(1);
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("a middle agent whose model is gone cannot pass the end on: the root is told it stopped, and gets a turn", async () => {
    const t = await held("spawn@opus: hold:gc", working("agent-2"), "spawn@sonnet");
    dropConfig(seeded.sonnet.id);
    gateFor("gc").open();
    await t.agents.idle();
    expect(t.of("agent-1").queuedMessages.map((q) => q.inbound?.kind)).toEqual(["finished"]);
    expect(notices(t.root)).toEqual([`${STOPPED} ${NONE}]`]);
    expect(parkedNotices(t.root)).toEqual([]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("the same agent, its child closed by a person: a parked finish, not a failure", async () => {
    const t = await held("spawn@opus: hold:gc", working("agent-2"), "spawn@sonnet");
    dropConfig(seeded.sonnet.id);
    await post(t.app, `/session/${t.of("agent-2").id}/close`, {});
    gateFor("gc").open();
    await expectParked(t);
  });

  it("a process ending on an agent whose model is gone opens the root's turn", async () => {
    const t = await held(`bg: ${CAT}`, (of) => of("agent-1").backgroundRunning === 1, "spawn@sonnet");
    dropConfig(seeded.sonnet.id);
    await endProcess(t.of("agent-1"));
    await until(t.manager, () => notices(t.root).length > 0);
    await t.agents.idle();
    expect(notices(t.root)).toEqual([`${STOPPED} ${NONE}]`]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  describe("an end nobody chose, below an agent that cannot take its turn, still opens the root's", () => {
    it("the agent between waits on an answer its parent never gave", async () => {
      const middle = batch(spawn("hold:gc"), call("wait_gate", { gate: "a" }), call("ask", { question: "hold:q", to: "parent" }));
      const t = await held(`spawn: ${middle}`, () => reached.has("a"));
      gateFor("a").open();
      gateFor("q").open();
      await until(t.manager, () => t.of("agent-2").status === "awaiting-input" && inbound(t.of("agent-1")).length === 2 && rested(t.of("agent-1")));
      await quiet();
      expect(notices(t.root)).toEqual([]); // agent-3 is still at work
      gateFor("gc").open();
      await t.agents.idle();
      expect(t.of("agent-2").status).toBe("awaiting-input");
      expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
      expect(parkedNotices(t.root)).toEqual([]);
      expect(rootCalls()).toBe(t.calls + 1);
    });

    for (const [how, last] of [
      ["finishes", []],
      ["asks it a question", [call("ask", { question: "which shade?", to: "parent" })]],
    ] as const) {
      it(`the agent between halted, and the one below it ${how}`, async () => {
        const t = await held(`spawn: spawn: ${batch(call("wait_gate", { gate: "gc" }), ...last)}`, (of) => reached.has("gc") && of("agent-2").restedAs === "finished");
        await halt(t, "agent-2");
        expect(notices(t.root)).toEqual([]);
        gateFor("gc").open();
        await t.agents.idle();
        expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
        expect(parkedNotices(t.root)).toEqual([]);
        expect(rootCalls()).toBe(t.calls + 1);
      });
    }

    // A close leaves nothing on the blocked agent; a Stop leaves a parked notice.
    for (const act of ["close", "stop"] as const) {
      it(`but a person's ${act} of what was below it is still told parked`, async () => {
        const t = await held("spawn: spawn: hold:gc", (of) => working("agent-3")(of) && of("agent-2").restedAs === "finished");
        await halt(t, "agent-2");
        await post(t.app, `/session/${t.of("agent-3").id}/${act}`, act === "stop" ? { scope: "hard" } : {});
        gateFor("gc").open();
        await expectParked(t);
        expect(parkedNotices(t.of("agent-2"))).toHaveLength(act === "stop" ? 1 : 0);
      });
    }

    it("once told, it is old news: a later Stop by a person is parked", async () => {
      const t = await held("spawn: spawn: hold:gc", (of) => working("agent-3")(of) && of("agent-2").restedAs === "finished");
      await halt(t, "agent-2");
      gateFor("gc").open();
      await t.agents.idle();
      expect(notices(t.root)).toHaveLength(1);
      expect(rootCalls()).toBe(t.calls + 1);

      await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: "spawn: hold:y" });
      await until(t.manager, () => t.of("agent-4")?.status === "running" && t.of("agent-1").restedAs === "finished");
      await post(t.app, `/session/${t.of("agent-4").id}/stop`, { scope: "hard" });
      gateFor("y").open();
      await t.agents.idle();
      await quiet();
      expect(parkedNotices(t.root)).toHaveLength(1);
      expect(notices(t.root)).toHaveLength(1);
      expect(rootCalls()).toBe(t.calls + 1);
    });

    it("a message its own parent sent a halted agent is no end: a close by a person is parked", async () => {
      const t = await held(batch(spawn("hold:x"), spawn("say hi")), (of) => working("agent-2")(of) && rested(of("agent-3")));
      await halt(t, "agent-3");
      await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: "msg: agent-3 | try again" });
      expect(t.of("agent-3").queuedMessages.map((q) => q.inbound?.kind)).toEqual(["message"]);
      await post(t.app, `/session/${t.of("agent-2").id}/close`, {});
      gateFor("x").open();
      await expectParked(t);
    });

    it("nor is it to a notice held further up", async () => {
      const t = await held(`spawn: ${batch(spawn("hold:x"), spawn("hold:y"))}`, (of) => working("agent-3")(of) && working("agent-4")(of));
      gateFor("f").open();
      gateFor("y").open();
      await until(t.manager, () => rested(t.of("agent-4")) && rested(t.of("agent-2")) && notices(t.of("agent-2")).length === 1);
      for (let i = 0; i < 3; i++) await post(t.app, "/chat", { sessionId: t.of("agent-4").id, text: "holdfail:f" });
      expect(t.of("agent-4").status).toBe("halted");
      await until(t.manager, () => notices(t.of("agent-2")).length === 4 && rested(t.of("agent-2")));
      await post(t.app, "/chat", { sessionId: t.of("agent-2").id, text: "msg: agent-4 | try again" });
      await quiet();
      expect(t.of("agent-4").queuedMessages).toHaveLength(1);
      await post(t.app, `/session/${t.of("agent-3").id}/close`, {});
      gateFor("x").open();
      await expectParked(t);
    });

    it("nor is the root's own message to the holder, when that is the blocked one", async () => {
      const t = await held("spawn@opus: hold:gc", working("agent-2"), "spawn@sonnet");
      dropConfig(seeded.sonnet.id);
      t.agents.send(t.root, "agent-1", "how is it going?");
      await quiet();
      expect(t.of("agent-1").queuedMessages).toHaveLength(1);
      await post(t.app, `/session/${t.of("agent-2").id}/close`, {});
      gateFor("gc").open();
      await expectParked(t);
    });

    it("an end stranded between two holds is still untold, so it opens the turn", async () => {
      const middle = batch(spawn("spawn: hold:gc"), spawn("hold:y"));
      const t = await held(middle, (of) => ["agent-2", "agent-3", "agent-4"].filter((n) => working(n)(of)).length === 2 && !!of("agent-4"));
      const [parent, below, other] = [t.of("agent-2"), t.of("agent-4"), t.of("agent-3")];
      expect(below.agentInfo?.parentSessionId).toBe(parent.id);
      await halt(t, "agent-2");
      gateFor("gc").open();
      await until(t.manager, () => parent.queuedMessages.length === 1);
      await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: "how is it going?" }); // settles, and is held again
      await quiet();
      expect(notices(t.root)).toEqual([]);
      await post(t.app, `/session/${other.id}/close`, {});
      gateFor("y").open();
      await t.agents.idle();
      expect(notices(t.root)).toHaveLength(1);
      expect(rootCalls()).toBe(t.calls + 1);
    });

    it("a task still waiting for a slot when the hold begins is not old news: its agent's model going is an end to tell", async () => {
      seed({ agentConcurrency: 1 });
      const server = makeServer();
      servers.push(server);
      const { app, manager, agents } = server;
      const task = batch(spawn("hold:x"), call("spawn_agent", { task: "say hi", model: "sonnet" }), call("wait_gate", { gate: "z" }));
      const first = await post(app, "/chat", { text: `spawn: ${task}` });
      const root = manager.get(first.json.sessionId as string)!;
      const of = (name: string) => named(manager, name)!;
      await until(manager, () => reached.has("z"));
      dropConfig(seeded.sonnet.id);
      gateFor("z").open();
      await until(manager, () => of("agent-1").restedAs === "finished" && of("agent-2").status === "running");
      await quiet();
      expect(of("agent-3").status).toBe("queued");
      expect(notices(root)).toEqual([]);
      const calls = rootCalls();
      await post(app, `/session/${of("agent-2").id}/close`, {}); // the slot frees, and agent-3 cannot use it
      gateFor("x").open();
      await agents.idle();
      expect(of("agent-3").queuedMessages).toHaveLength(1);
      expect(notices(root)).toEqual([`${DONE} ${NONE}]`]);
      expect(rootCalls()).toBe(calls + 1);
    });
  });

  it("a notice that opens a turn part-way up holds the ones above it, which then go as usual", async () => {
    const t = await held("spawn@sonnet: spawn@opus: hold:gc", (of) => working("agent-3")(of) && of("agent-2").restedAs === "finished");
    dropConfig(seeded.sonnet.id);
    gateFor("gc").open();
    await t.agents.idle();
    expect(notices(t.of("agent-1"))).toEqual([expect.stringContaining('"agent-2" stopped on an error')]);
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(parkedNotices(t.root)).toEqual([]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("the child closing its own grandchild is work of its own: its settle sends the one notice, as usual", async () => {
    const t = await held("spawn: hold:gc", working("agent-2"));
    await post(t.app, "/chat", { sessionId: t.of("agent-1").id, text: batch(call("close_agent", { name: "agent-2" })) });
    gateFor("gc").open();
    await t.agents.idle();
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
    expect(rootCalls()).toBe(t.calls + 1);
  });

  it("a message stranded on a failed grandchild's queue holds nothing: no turn is coming for it", async () => {
    const t = await held("spawn: holdfail:gc", working("agent-2"));
    t.agents.send(t.of("agent-1"), "agent-2", "one more thing");
    gateFor("gc").open();
    await t.agents.idle();
    expect(t.of("agent-2").queuedMessages).toHaveLength(1);
    expect(notices(t.of("agent-1"))[0]).toContain('"agent-2" stopped on an error');
    expect(notices(t.root)).toEqual([`${DONE} ${NONE}]`]);
  });

  it("a turn still settling through its title ask counts as going, though its status reads idle", async () => {
    seed();
    const { app, manager } = makeServer();
    titleGate = "title";
    const chat = post(app, "/chat", { text: "hello" });
    await until(manager, () => reached.has("title"));
    const root = manager.list()[0]!;
    expect(root.status).toBe("idle");
    expect(root.engaged).toBe(true);
    gateFor("title").open();
    await chat;
    expect(root.engaged).toBe(false);
  });
});

describe("a message to a busy child", () => {
  it("lands at the child's next tool-loop pass, before its next model call", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: holdread:work" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-1")?.status === "running");
    const child = named(manager, "agent-1")!;

    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | change of plan" });
    gateFor("work").open();
    await agents.idle();

    // task → tool call → result → the correction → the answer that read it.
    expect(child.conversation.entries.map((e) => e.type)).toEqual(["model-switch", "user", "assistant", "tool", "user", "assistant"]);
    const correction = child.conversation.entries[4] as Extract<Entry, { type: "user" }>;
    expect(correction.inbound).toMatchObject({ from: "root", kind: "message" });
    const childCalls = requests.filter((r) => r.req.messages.some((m) => typeof m.content === "string" && m.content.includes("You are sub-agent")));
    expect(lastSaid(childCalls[1]!.req)).toBe("change of plan");
    expect(childCalls[1]!.req.messages.at(-2)?.role).toBe("tool");
  });
});

describe("tree-wide controls", () => {
  it("lights the parent when a child waits on the human, and Stop reaches the subtree", async () => {
    seed();
    editConfig(seeded.opus.id, { defaultApproval: "manual" });
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: write: out.txt | hi" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => named(manager, "agent-1")?.status === "awaiting-approval");
    const child = named(manager, "agent-1")!;
    expect(child.approval).toBe("manual"); // inherited from the parent
    await agents.idle();

    const state = await post(app, `/session/${root.id}/cap`, { capUsd: 100 });
    expect(state.json.subtree).toMatchObject({ agents: 1, waiting: 1 });
    // Caps nest (X-64b): the root's cap is the root's, never copied down — it
    // binds the child through the root's total instead.
    expect(child.spendCapUsd).toBeUndefined();
    expect(state.json.spendCapUsd).toBe(100);

    const stopped = await post(app, `/session/${root.id}/stop`, { scope: "hard" });
    expect(stopped.status).toBe(200);
    expect(child.status).toBe("idle");
    expect(child.awaitingApproval).toBeUndefined();
    await agents.idle();
    // The parent heard, but a Stop never starts a turn: the notice is parked.
    expect(root.status).toBe("idle");
    expect(root.queuedMessages.map((q) => q.inbound?.kind)).toEqual(["finished"]);
    expect(root.queuedMessages[0]!.text).toContain("was stopped by the user");
    // Parked on the entry too (P10c, R4 nit): no later drain opens a turn on it.
    expect(root.queuedMessages[0]!.parked).toBe(true);

    // The card's call was answered by the Stop (H-10), so a later message to
    // the child makes a request every backend accepts.
    expect(toolResults(child).at(-1)).toMatchObject({ name: "write_file", isError: true, content: expect.stringContaining("stopped by the user") });
    // (Cancel the parked notice, or it would land after the command below and
    // be what the fake driver answers.)
    await post(app, `/session/${root.id}/queue`, { queue: [] });
    const before = requests.length;
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | hello again" });
    await agents.idle();
    const childReqs = requests.slice(before).filter((r) => r.req.messages.some((m) => typeof m.content === "string" && m.content.includes("You are sub-agent")));
    expect(childReqs.length).toBeGreaterThan(0);
    for (const r of childReqs) expect(everyCallAnswered(r.req.messages)).toBe(true);
    expect(child.status).toBe("idle");
  });

  it("a soft Stop reaches the subtree: the rest of a stopped batch starts nothing", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: stopbatch:g" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => reached.has("g"));
    const child = named(manager, "agent-1")!;
    const rootCalls = () => requests.filter((r) => !r.req.messages.some((m) => typeof m.content === "string" && m.content.includes("You are sub-agent"))).length;
    const rootBefore = rootCalls();

    await post(app, `/session/${root.id}/stop`, { scope: "soft" });
    gateFor("g").open(); // the long tool finishes; send_message and spawn_agent run after the Stop
    await agents.idle();

    expect(rootCalls()).toBe(rootBefore); // no turn opened on the root
    expect(root.status).toBe("idle");
    // Delivered — on disk and in the queue, owed — but parked.
    expect(root.queuedMessages.map((q) => q.inbound?.kind)).toEqual(["message", "finished"]);
    const spawn = toolResults(child).find((t) => t.name === "spawn_agent")!;
    expect(spawn).toMatchObject({ isError: true, content: expect.stringContaining("the user stopped this turn") });
    expect(named(manager, "agent-2")).toBeUndefined();
    expect(child.status).toBe("idle");
  });

  it("rolls spend up to the tree, and the cap measures the tree", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    expect(child.spendUsd).toBeGreaterThan(0);
    const state = await post(app, `/session/${root.id}/cap`, { capUsd: null });
    expect(state.json.treeSpendUsd).toBeCloseTo(root.spendUsd + child.spendUsd, 10);
    expect(state.json.subtree.spendUsd).toBeCloseTo(child.spendUsd, 10);

    // A cap the child alone is under but the tree is over blocks the child too.
    const cap = root.spendUsd + child.spendUsd / 2;
    expect(child.spendUsd).toBeLessThan(cap);
    await post(app, `/session/${root.id}/cap`, { capUsd: cap });
    const before = requests.length;
    await post(app, "/chat", { sessionId: child.id, text: "again" });
    expect(child.capReached).toBe(true);
    expect(requests.length).toBe(before); // no model call was made
  });

  it("close takes the subtree out of the bag; a later message revives the child from disk", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    const closed = await post(app, `/session/${child.id}/close`, {});
    expect(closed.json.closed).toBe(true);
    expect(manager.get(child.id)).toBeUndefined();
    await store.flush();

    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | welcome back" });
    await agents.idle();
    const revived = named(manager, "agent-1")!;
    expect(revived.id).not.toBe(child.id);
    expect(revived.conversation.id).toBe(child.conversation.id);
    expect(revived.config.model).toBe(OPUS); // its own switch entry decided
    expect(inbound(revived).at(-1)!.text.endsWith("welcome back")).toBe(true);
    // Closing the root closes everything under it.
    await post(app, `/session/${root.id}/close`, {});
    expect(manager.list()).toHaveLength(0);
  });

  it("refuses to revive a sub-agent on its own through /chat", async () => {
    seed();
    const { app } = makeServer();
    const res = await post(app, "/chat", { conversationId: "cv_x~ag_y", text: "hi" });
    expect(res.status).toBe(409);
    expect(res.json.error).toMatch(/sub-agent/);
  });

  it("send_message to someone unknown is refused with who can be reached", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: msg: agent-9 | hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    const refusal = toolResults(child).find((t) => t.name === "send_message")!;
    expect(refusal.isError).toBe(true);
    expect(refusal.content).toBe('No agent "agent-9" you can message. You can reach: "parent".');
    const own = await post(app, "/chat", { sessionId: root.id, text: "msg: parent | hi" });
    expect(own.status).toBe(200);
    expect(toolResults(root).at(-1)!.content).toMatch(/You have no parent agent/);
  });
});

describe("the brakes' config fields (D-89)", () => {
  let out: string[];
  let restore: () => void;
  beforeEach(() => {
    seed();
    out = [];
    const real = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((s: string) => (out.push(String(s)), true)) as typeof process.stdout.write;
    restore = () => (process.stdout.write = real);
  });
  afterEach(() => restore());
  const stored = () => loadConfig(paths).modelConfigs.find((c) => c.name === "opus")!;

  it("config set stores and reads both back; default clears them", async () => {
    expect(await runConfig(["set", "opus", "--agent-depth", "2", "--agent-concurrency", "off", "--offline"])).toBe(0);
    expect(stored().commands).toMatchObject({ agentDepth: 2, agentConcurrency: 0 });
    expect(out.join("")).toContain("agents: sub-agents up to 2 levels below the root, no cap on how many run at once");
    await runConfig(["set", "opus", "--agent-depth", "0", "--offline"]);
    expect(out.join("")).toContain("agents: no sub-agents (agent depth 0)");
    await runConfig(["set", "opus", "--agent-depth", "default", "--agent-concurrency", "default", "--offline"]);
    expect(stored().commands?.agentDepth).toBeUndefined();
    expect(stored().commands?.agentConcurrency).toBeUndefined();
  });

  it("rejects malformed values", async () => {
    await expect(runConfig(["set", "opus", "--agent-depth", "-1", "--offline"])).rejects.toThrow(/whole number/);
    await expect(runConfig(["set", "opus", "--agent-concurrency", "0", "--offline"])).rejects.toThrow(/positive whole number/);
  });

  it("config which states them, defaults included", async () => {
    const cwd = process.cwd();
    process.chdir(workspace);
    try {
      expect(await runConfig(["which", "--offline"])).toBe(0);
    } finally {
      process.chdir(cwd);
    }
    expect(out.join("")).toContain("agents: sub-agents up to 3 levels below the root, at most 4 running at once (the rest wait queued)");
  });

  it("config model carries them, and prints them when they are not the defaults", () => {
    const source = { ...stored(), commands: { agentDepth: 1, agentConcurrency: 8 } };
    const derived = deriveModelConfig(source, { model: SONNET, name: "x" });
    expect(derived.commands).toEqual({ agentDepth: 1, agentConcurrency: 8 });
    expect(nonDefaultSettings(source)).toEqual(expect.arrayContaining(["agentDepth:1", "agentConcurrency:8"]));
    expect(nonDefaultSettings({ ...source, cacheTtl: "5m" })).toContain("cacheTtl:5m");
    expect(nonDefaultSettings({ ...source, cacheTtl: "1h" })).not.toContain("cacheTtl:5m");
    expect(nonDefaultSettings({ ...source, commands: { agentDepth: 0, agentConcurrency: 0 } })).toEqual(
      expect.arrayContaining(["agents:off", "agentConcurrency:off"]),
    );
  });
});

describe("a Stop on a card answers the card's call (H-10)", () => {
  function carded() {
    return new Session({
      config: { ...seeded.opus },
      driver: fakeAgentDriver(),
      tools: new ToolRegistry(fileTools()), // ask_user is the session's own
      sandbox: new Sandbox([workspace]),
      gate: new ModeApprovalGate("code", "manual"),
    });
  }

  for (const scope of ["hard", "soft"] as const) {
    for (const [card, text, status] of [
      ["approval", "write: out.txt | hi", "awaiting-approval"],
      ["question", "ask: which one? | a, b", "awaiting-input"],
    ] as const) {
      it(`${scope} Stop on the ${card} card leaves no call unanswered, and the next send is a valid request`, async () => {
        seed();
        const s = carded();
        const seen: ChatRequest[] = [];
        await s.send(text);
        expect(s.status).toBe(status);
        s.stop(scope);
        expect(s.status).toBe("idle");
        expect(s.awaitingApproval).toBeUndefined();
        expect(s.awaitingInput).toBeUndefined();
        const answer = toolResults(s).at(-1)!;
        expect(answer).toMatchObject({ isError: true, content: expect.stringContaining("stopped by the user") });
        await expect(s.approve({ approve: true })).rejects.toThrow(/No pending approval/);
        expect(everyCallAnswered(s.buildRequest().messages)).toBe(true);
        // …and the turn after it really is accepted as sent.
        const driver = fakeAgentDriver();
        (s as unknown as { driver: LlmDriver }).driver = {
          async *streamChat(req, opts) {
            seen.push(req);
            yield* driver.streamChat(req, opts);
          },
        };
        await s.send("carry on");
        expect(seen.length).toBeGreaterThan(0);
        for (const r of seen) expect(everyCallAnswered(r.messages)).toBe(true);
        expect(s.status).toBe("idle");
      });
    }
  }
});

describe("a hard Stop mid-batch answers the calls it kept from running", () => {
  async function stoppedMidBatch(how: "stop" | "close") {
    seed();
    const server = makeServer();
    const { app, manager, agents } = server;
    const first = await post(app, "/chat", { text: "spawn: stopbatch:g" });
    const root = manager.get(first.json.sessionId as string)!;
    await until(manager, () => reached.has("g"));
    const child = named(manager, "agent-1")!;
    if (how === "stop") await post(app, `/session/${root.id}/stop`, { scope: "hard" });
    else await post(app, `/session/${child.id}/close`, {});
    gateFor("g").open(); // the in-flight call's real result still lands
    await agents.idle();
    await store.flush();
    return { ...server, root, child };
  }

  it("on a tree Stop: the in-flight call keeps its result, the rest are refused, and the next message is a valid request", async () => {
    const { app, agents, root, child } = await stoppedMidBatch("stop");
    const results = toolResults(child).map((t) => [t.name, t.isError]);
    expect(results).toEqual([
      ["wait_gate", false],
      ["send_message", true],
      ["spawn_agent", true],
    ]);
    expect(toolResults(child).at(-1)!.content).toContain("stopped by the user");
    expect(everyCallAnswered(child.buildRequest().messages)).toBe(true);

    await post(app, `/session/${root.id}/queue`, { queue: [] }); // drop the parked notice
    const before = requests.length;
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | carry on" });
    await agents.idle();
    const childReqs = requests.slice(before).filter((r) => r.req.messages.some((m) => typeof m.content === "string" && m.content.includes("You are sub-agent")));
    expect(childReqs.length).toBeGreaterThan(0);
    for (const r of childReqs) expect(everyCallAnswered(r.req.messages)).toBe(true);
  });

  it("on a Close: the revived child's log is whole, and its next request valid", async () => {
    const { app, manager, agents, root, child } = await stoppedMidBatch("close");
    // What a revival will read back: the log on disk, answered call for call.
    expect(everyCallAnswered(buildWireMessages(store.load(child.conversation.id)!))).toBe(true);
    const before = requests.length;
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | back again" });
    await agents.idle();
    const revived = named(manager, "agent-1")!;
    expect(revived.id).not.toBe(child.id);
    expect(toolResults(revived).map((t) => t.name)).toEqual(["wait_gate", "send_message", "spawn_agent"]);
    const childReqs = requests.slice(before).filter((r) => r.req.messages.some((m) => typeof m.content === "string" && m.content.includes("You are sub-agent")));
    expect(childReqs.length).toBeGreaterThan(0);
    for (const r of childReqs) expect(everyCallAnswered(r.req.messages)).toBe(true);
  });
});

describe("a Stop on a turn a cap raise has queued (queued resume)", () => {
  /** A lone session in a stub tree: `admit` is the test's to answer. */
  function parked() {
    let slot = false;
    const seenStopping: boolean[] = [];
    const host: AgentHost = {
      async spawn(s) {
        seenStopping.push(s.stopping);
        return "started";
      },
      send(s) {
        seenStopping.push(s.stopping);
        return "sent";
      },
      listModels: () => "",
      admit: () => slot,
      treeSpendUsd: (s) => s.spendUsd,
      subtree: () => ({ agents: 0, running: 0, queued: 0, waiting: 0, spendUsd: 0 }),
    };
    const calls: ChatRequest[] = [];
    const inner = fakeAgentDriver();
    const s = new Session({
      config: { ...seeded.opus },
      driver: {
        async *streamChat(req, opts) {
          calls.push(req);
          yield* inner.streamChat(req, opts);
        },
      },
      tools: new ToolRegistry([...fileTools(), ...agentToolsForTest()]),
      sandbox: new Sandbox([workspace]),
      spendCapUsd: 0, // parked before its first model call
    });
    s.setAgentHost(host, { name: "agent-1", depth: 1, parentSessionId: "p", rootSessionId: "p" });
    const outcomes: string[] = [];
    s.onEvent((e) => {
      if (e.type === "settled") outcomes.push(e.outcome);
    });
    return { s, calls, seenStopping, outcomes, open: () => (slot = true) };
  }

  async function queuedResume() {
    const t = parked();
    await t.s.send("spawn: msg: parent | hi");
    expect(t.s.capReached).toBe(true);
    expect(t.calls).toHaveLength(0);
    await t.s.setSpendCap(100); // the raise — but no slot: waits queued
    expect(t.s.status).toBe("queued");
    return t;
  }

  it("soft, no cap holding it any more: the Stop ends it, as it ends a resumed turn (X-64b)", async () => {
    seed();
    const t = await queuedResume();
    t.s.stop("soft");
    // Not re-parked: nothing would hold the park, and it would block delivery
    // with no banner to clear it.
    expect(t.s.capReached).toBe(false);
    expect(t.s.status).toBe("idle");
    expect(t.outcomes).toEqual(["stopped"]);
    t.open();
    await t.s.startQueued();
    expect(t.calls).toHaveLength(0);
  });

  it("soft, a cap still holding it: stays parked; the next raise runs it as a normal turn", async () => {
    seed();
    const t = await queuedResume();
    t.s.spendCapUsd = 0; // lowered again before a slot came
    const named: unknown[] = [];
    t.s.onEvent((e) => e.type === "cap-reached" && named.push(e.capUsd));
    t.s.stop("soft");
    expect(named).toEqual([0]); // the banner comes back, naming the cap (X-64b)
    expect(t.s.capReached).toBe(true); // parked again, nothing ended
    expect(t.outcomes).toEqual([]);
    expect(t.s.stopping).toBe(false);

    t.open();
    await t.s.setSpendCap(200);
    expect(t.calls.length).toBeGreaterThan(0);
    expect(t.seenStopping).toEqual([false]); // the spawn ran as any spawn would
    expect(t.s.status).toBe("idle");
    expect(t.outcomes).toEqual(["finished"]);
  });

  it("hard: the turn is ended and a later raise or slot never restarts it", async () => {
    seed();
    const t = await queuedResume();
    t.s.stop("hard");
    expect(t.s.status).toBe("idle");
    expect(t.s.capReached).toBe(false);
    expect(t.outcomes).toEqual(["stopped"]);
    t.open();
    await t.s.setSpendCap(200);
    await t.s.startQueued();
    expect(t.calls).toHaveLength(0);
    expect(t.seenStopping).toEqual([]);
  });
});

describe("what the browser needs to nest the tree (P9e)", () => {
  /** Every frame the bag's bus delivers, in order. */
  function record(manager: SessionManager) {
    const frames: { kind: string; sessionId?: string; type?: string; agent?: unknown }[] = [];
    manager.subscribe((f) => {
      if (f.kind === "added") frames.push({ kind: "added", sessionId: f.session.id, agent: f.session.agentInfo ?? null });
      else if (f.kind === "event") frames.push({ kind: "event", sessionId: f.sessionId, type: f.event.type, ...(f.event.type === "agent" ? { agent: f.event.info } : {}) });
    });
    return frames;
  }

  it("a child's place in the tree follows its `added` frame as an `agent` event", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const frames = record(manager);
    const first = await post(app, "/chat", { text: "spawn: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    const added = frames.findIndex((f) => f.kind === "added" && f.sessionId === child.id);
    const linked = frames.findIndex((f) => f.type === "agent" && f.sessionId === child.id);
    expect(added).toBeGreaterThanOrEqual(0);
    expect(linked).toBeGreaterThan(added);
    expect(frames[linked]!.agent).toMatchObject({ name: "agent-1", depth: 1, parentSessionId: root.id, rootSessionId: root.id });
    // The root was linked before it joined the bag: its descriptor carries it.
    expect(frames.find((f) => f.kind === "added" && f.sessionId === root.id)!.agent).toMatchObject({ name: "root", depth: 0 });
  });

  it("states how a turn came to rest, so a finished sub-agent reads finished", async () => {
    seed();
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: say hi" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    const state = await app.request(`/session/${child.id}/state`);
    expect(((await state.json()) as Record<string, unknown>).restedAs).toBe("finished");

    // A turn under way is not at rest.
    const held = await post(app, "/chat", { text: "spawn: hold:p9e" });
    const heldRoot = manager.get(held.json.sessionId as string)!;
    await until(manager, () => childrenOf(manager, heldRoot)[0]?.status === "running");
    expect(childrenOf(manager, heldRoot)[0]!.restedAs).toBeNull();
    gateFor("p9e").open();
    await agents.idle();
    expect(childrenOf(manager, heldRoot)[0]!.restedAs).toBe("finished");
  });

  it("ships who sent an agent's message on the entry, for the transcript's cards", async () => {
    seed();
    const { app, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: msg: parent | hello" });
    await agents.idle();
    const res = await app.request(`/session/${first.json.sessionId as string}`);
    const entries = ((await res.json()) as { entries: { type: string; inbound?: unknown; text?: string }[] }).entries;
    const users = entries.filter((e) => e.type === "user");
    expect(users[0]!.inbound).toBeUndefined(); // the person's own message
    expect(users.map((e) => e.inbound).filter(Boolean)).toEqual([
      expect.objectContaining({ from: "agent-1", kind: "message" }),
      expect.objectContaining({ from: "agent-1", kind: "finished" }),
    ]);
  });

  it("typing in a sub-agent's own pane is human input: its tool-round budget starts over", async () => {
    seed({ toolRounds: 3 });
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: read: notes.txt" }); // the child spends 2 of 3
    await agents.idle();
    const child = childrenOf(manager, manager.get(first.json.sessionId as string)!)[0]!;
    expect(child.status).toBe("idle");
    // Another two rounds would cross 3 on an agent's message; from the person
    // in the child's own pane (`/chat` with its session id) they run through.
    const typed = await post(app, "/chat", { sessionId: child.id, text: "read: notes.txt" });
    expect(typed.status).toBe(200);
    await agents.idle();
    expect(child.status).toBe("idle");
    expect(child.awaitingContinue).toBeUndefined();
  });
});

describe("the control for the pane's budget reset (P9e)", () => {
  it("the same work sent by the parent agent instead pauses on the budget", async () => {
    seed({ toolRounds: 3 });
    const { app, manager, agents } = makeServer();
    const first = await post(app, "/chat", { text: "spawn: read: notes.txt" });
    await agents.idle();
    const root = manager.get(first.json.sessionId as string)!;
    const child = childrenOf(manager, root)[0]!;
    await post(app, "/chat", { sessionId: root.id, text: "msg: agent-1 | read: notes.txt" });
    await agents.idle();
    expect(child.status).toBe("awaiting-continue");
  });
});
