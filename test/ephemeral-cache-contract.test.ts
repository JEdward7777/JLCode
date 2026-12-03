/**
 * D-81 — the cache contract for **ephemeral asks**: the title question
 * (X-09/X-17) and the same-model compaction summary (D-29).
 *
 * Both append one instruction to the exact live transcript so the provider can
 * serve the prefix from prompt cache. That only works if the ask matches the
 * live request on every field the cache keys on. Anthropic renders
 * `tools -> system -> messages` and invalidates top-down, so dropping the tools
 * changes the prompt at byte zero; a `tool_choice` or `reasoning` change
 * invalidates the messages cache; and an unpinned route can land on a backend
 * that never saw the prefix.
 *
 * The original defect was invisible because every ephemeral-ask test built a
 * session with **no tools** — so "same tools as the live turn" was trivially
 * true. These tests give the session real tools and a provider pin, then assert
 * the ephemeral request against the live request that preceded it.
 *
 * D-84 is the next layer of the same blind spot: every turn scripted here
 * finished with `stop`, so no test ever put an ask behind a turn that ended in
 * a **tool call** — the shape an agentic run is in most of the time, and the
 * one where the window an ask appends to is not yet sendable. The last test
 * below is that shape.
 *
 * Tier-1 (offline scripted driver — no live spend).
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConversationStore } from "../src/persist/conversation-store";
import { Session } from "../src/session/session";
import { ToolRegistry } from "../src/tools/registry";
import { fileTools } from "../src/tools/file-tools";
import { Sandbox } from "../src/tools/sandbox";
import type { ModelConfig } from "../src/config/types";
import type { ChatMessage, ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";

const SYS = "SYS";

const config: ModelConfig = {
  id: "cfg",
  name: "Test",
  openRouterKey: "sk",
  model: "work-model",
  defaultMode: "code",
  defaultApproval: "manual",
  reasoningEffort: "high", // so `reasoning` is actually on the live request
  createdAt: "",
  updatedAt: "",
};

/** A turn that reports which backend served it, so the conversation pins. */
function turn(text: string): StreamEvent[] {
  return [
    { type: "provider", name: "Anthropic" },
    { type: "text", delta: text },
    { type: "finish", reason: "stop" },
    { type: "usage", usage: { promptTokens: 50, completionTokens: 10 } },
  ];
}

/** A turn that says something **and** asks for a tool — what an agentic model
 *  does on most turns, and what no test here used to script. */
function toolCallTurn(text: string, name: string, args: unknown): StreamEvent[] {
  return [
    { type: "provider", name: "Anthropic" },
    { type: "text", delta: text },
    { type: "tool_call", index: 0, id: "call_1", name, argsDelta: JSON.stringify(args) },
    { type: "finish", reason: "tool_calls" },
    { type: "usage", usage: { promptTokens: 50, completionTokens: 10 } },
  ];
}

/** Every backend on this protocol requires a `tool_calls` message to be answered
 *  by one `tool` message per call. This is that rule, stated over a window. */
function danglingToolCall(messages: ChatMessage[]): boolean {
  return messages.some((m, i) => {
    if (m.role !== "assistant" || !m.tool_calls?.length) return false;
    const answers = messages.slice(i + 1, i + 1 + m.tool_calls.length);
    return answers.length < m.tool_calls.length || answers.some((a) => a.role !== "tool");
  });
}

function sequenceDriver(steps: StreamEvent[][]) {
  const requests: ChatRequest[] = [];
  let i = 0;
  const driver: LlmDriver = {
    // eslint-disable-next-line require-yield
    async *streamChat(req): AsyncGenerator<StreamEvent> {
      requests.push(req);
      const step = steps[i++];
      if (!step) throw new Error(`sequenceDriver: script exhausted at #${i - 1}`);
      for (const ev of step) yield ev;
    },
  };
  return { driver, requests };
}

function newSession(driver: LlmDriver, opts: { autoTitle?: boolean } = {}) {
  return new Session({
    config,
    driver,
    systemPrompt: SYS,
    contextWindow: 200_000,
    tools: new ToolRegistry(fileTools()),
    sandbox: new Sandbox([process.cwd()]),
    ...opts,
  });
}

/** Everything the provider's cache keys on, ahead of the instruction. */
function cacheKeyedFields(req: ChatRequest) {
  return {
    model: req.model,
    tools: (req.tools ?? []).map((t) => t.function.name),
    provider: req.provider,
    reasoning: req.reasoning,
    tool_choice: req.tool_choice,
    // A 1h lookup misses a 5m entry (X-53, D-112), so the TTL is cache-keyed too.
    cacheTtl: req.cacheTtl,
  };
}

describe("ephemeral asks ride the live prefix (D-81)", () => {
  it("compaction sends the live turn's tools, pin and reasoning — and no tool_choice", async () => {
    const { driver, requests } = sequenceDriver([turn("first answer"), turn("## Goal\nShip it.\n")]);
    const session = newSession(driver);

    await session.send("original request");
    // What a live turn would send *right now* — the prefix the ask must ride.
    // (Taken before the fold: compaction itself releases the pin, D-49/H-02.)
    const live = session.buildRequest();
    expect(await session.compact()).toBe(true);

    // The reference really does carry the things that matter — otherwise this
    // test would pass for the wrong reason, which is how D-81 survived.
    expect(live.tools?.length).toBeGreaterThan(0);
    expect(live.provider).toEqual({ order: ["Anthropic"], allow_fallbacks: false });
    expect(live.reasoning).toEqual({ effort: "high" });

    const ask = requests[1]!;
    expect(cacheKeyedFields(ask)).toEqual(cacheKeyedFields(live));
    expect(ask.tool_choice).toBeUndefined();
  });

  it("the title ask does the same", async () => {
    const { driver, requests } = sequenceDriver([turn("first answer"), turn("A Good Name")]);
    const session = newSession(driver, { autoTitle: true });

    await session.send("original request");
    expect(session.conversation.title).toBe("A Good Name");

    // The title fires mid-run, so state the contract explicitly rather than
    // against a snapshot: same model, same tools, the pin the answered turn
    // established, the same reasoning — and no `tool_choice`.
    const ask = requests[1]!;
    expect(requests[0]!.tools?.length).toBeGreaterThan(0);
    expect(cacheKeyedFields(ask)).toEqual({
      model: "work-model",
      tools: (requests[0]!.tools ?? []).map((t) => t.function.name),
      provider: { order: ["Anthropic"], allow_fallbacks: false },
      reasoning: { effort: "high" },
      tool_choice: undefined,
      cacheTtl: "1h", // absent from the config = the default (X-53)
    });
  });

  it("configured routing rides along on the title ask, not the cross-model compactor — D-86", async () => {
    const routing = { only: ["openai/flex"], allow_fallbacks: false };
    const { driver, requests } = sequenceDriver([turn("first answer"), turn("A Good Name"), turn("## Goal\nShip it.\n")]);
    const session = new Session({
      config: { ...config, provider: routing, compaction: { auto: false, model: "cheap-model" } },
      driver,
      systemPrompt: SYS,
      contextWindow: 200_000,
      tools: new ToolRegistry(fileTools()),
      sandbox: new Sandbox([process.cwd()]),
      autoTitle: true,
    });

    await session.send("original request");
    expect(requests[0]!.provider).toEqual(routing);
    // Same routing as the turn whose cache it rides…
    expect(requests[1]!.provider).toEqual(routing);
    // …but an endpoint named for the working model means nothing to another one.
    // (Same-model compaction rides like the title does; see the next test.)
    expect(await session.compact()).toBe(true);
    expect(requests[2]!.model).toBe("cheap-model");
    expect(requests[2]!.provider).toBeUndefined();
  });

  it("same-model compaction carries configured routing too — D-86", async () => {
    const routing = { only: ["openai/flex"], allow_fallbacks: false };
    const { driver, requests } = sequenceDriver([turn("first answer"), turn("## Goal\nShip it.\n")]);
    const session = new Session({
      config: { ...config, provider: routing },
      driver,
      systemPrompt: SYS,
      contextWindow: 200_000,
      tools: new ToolRegistry(fileTools()),
      sandbox: new Sandbox([process.cwd()]),
    });
    await session.send("original request");
    expect(await session.compact()).toBe(true);
    expect(requests[1]!.model).toBe("work-model");
    expect(requests[1]!.provider).toEqual(routing);
  });

  it("a cross-model compactor inherits neither the pin nor the tools", async () => {
    // Caches are model-scoped, so there is no prefix to ride — and the working
    // model's pin would point the compactor at the wrong backend entirely.
    const { driver, requests } = sequenceDriver([turn("first answer"), turn("## Goal\nShip it.\n")]);
    const session = new Session({
      config: { ...config, compaction: { auto: false, model: "cheap-model" } },
      driver,
      systemPrompt: SYS,
      contextWindow: 200_000,
      tools: new ToolRegistry(fileTools()),
      sandbox: new Sandbox([process.cwd()]),
    });

    await session.send("original request");
    expect(await session.compact()).toBe(true);

    const ask = requests[1]!;
    expect(ask.model).toBe("cheap-model");
    expect(ask.tools).toBeUndefined();
    expect(ask.provider).toBeUndefined();
    expect(ask.reasoning).toBeUndefined();
    // …and with no cache at stake, the hard prose guarantee is free.
    expect(ask.tool_choice).toBe("none");
  });

  it("the title ask waits for the tool batch to drain — D-84", async () => {
    // The regression: D-81 put the early title call directly behind the model
    // turn, where the model has *asked* for a tool and nothing has answered it.
    // The ask appends a user message there, which every backend on this protocol
    // rejects outright — so for a week every agentic thread went unnamed, and
    // the swallowed error left no journal line to say why.
    const { driver, requests } = sequenceDriver([
      toolCallTurn("I'll read the harness first.", "list_dir", { path: "." }),
      turn("A Good Name"), // the title ask, once the window is sendable again
      turn("final answer"),
    ]);
    const session = newSession(driver, { autoTitle: true });

    await session.send("go");

    // Every window we sent must be answerable — the ask included.
    for (const [i, req] of requests.entries()) {
      expect(`#${i}: ${danglingToolCall(req.messages) ? "dangling" : "sendable"}`).toBe(`#${i}: sendable`);
    }
    // …and the ask really did happen early: behind the *first* tool result,
    // not held to the settle (which is the run's third call here).
    const ask = requests[1]!;
    expect(ask.messages[ask.messages.length - 1]!.content).toContain("Name this conversation");
    expect(ask.messages[ask.messages.length - 2]!.role).toBe("tool");
    expect(session.conversation.title).toBe("A Good Name");
  });

  it("every call shares the thread's TTL — turn, title, both compactions (X-53, D-112)", async () => {
    // On the non-default TTL, so a call that fell back to the default would show.
    const { driver, requests } = sequenceDriver([
      turn("first answer"),
      turn("A Good Name"),
      turn("## Goal\nShip it.\n"), // same-model compaction
      turn("second answer"),
      turn("## Goal\nShip it again.\n"), // cross-model compaction
    ]);
    const live: ModelConfig = { ...config, cacheTtl: "5m" };
    const session = new Session({
      config: live,
      driver,
      systemPrompt: SYS,
      contextWindow: 200_000,
      tools: new ToolRegistry(fileTools()),
      sandbox: new Sandbox([process.cwd()]),
      autoTitle: true,
    });
    await session.send("original request");
    expect(await session.compact()).toBe(true);
    await session.send("more");
    // The cross-model compactor has no live prefix to match (caches are
    // model-scoped), but stays on the config's one rule rather than an exception.
    session.config.compaction = { auto: false, model: "cheap-model" };
    expect(await session.compact()).toBe(true);

    expect(requests.map((r) => r.model)).toEqual(["work-model", "work-model", "work-model", "work-model", "cheap-model"]);
    expect(requests.map((r) => r.cacheTtl)).toEqual(["5m", "5m", "5m", "5m", "5m"]);
  });

  it("records cache writes on the assistant entry, and they survive the journal (X-53, D-112)", async () => {
    const { driver } = sequenceDriver([
      [
        { type: "text", delta: "hi" },
        { type: "finish", reason: "stop" },
        { type: "usage", usage: { promptTokens: 900, completionTokens: 2, cachedTokens: 0, cacheWriteTokens: 880 } },
      ],
    ]);
    const session = new Session({ config, driver, systemPrompt: SYS, contextWindow: 200_000 });
    await session.send("hello");
    const assistant = session.conversation.entries.find((e) => e.type === "assistant")!;
    expect(assistant.type === "assistant" && assistant.usage).toMatchObject({ cachedTokens: 0, cacheWriteTokens: 880 });

    // Through the real append-only store and back.
    const dir = mkdtempSync(path.join(os.tmpdir(), "jlcode-ttl-"));
    const store = new ConversationStore(dir, { fsync: false });
    try {
      await store.create({ id: "cv_ttl", workingDir: "/w" });
      for (const e of session.conversation.entries) await store.entry("cv_ttl", e);
      await store.flush();
      const back = store.load("cv_ttl")!.entries.find((e) => e.type === "assistant")!;
      expect(back.type === "assistant" && back.usage?.cacheWriteTokens).toBe(880);
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
