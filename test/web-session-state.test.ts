/**
 * The browser's per-session state reducer (web/src/session-state.ts) folds the
 * multiplexed bus (D-43) into independent slices so N sessions stay live at once.
 * Tier-0 coverage of the fold: settled snapshots, streaming deltas, tree growth,
 * and the events that flip status/spend/prompt state.
 */
import { describe, it, expect } from "vitest";
import { newSlice, reduceEvent, sliceFromDescriptor, applyState, isUnresumable, isAwaiting, nextFocus, applyDescriptor, needsViewResync, applyViewState, applyTree, reapplyDescriptor } from "../web/src/session-state";
import type { SessionDescriptor, WireEvent } from "../web/src/api";

describe("session slice from a roster descriptor", () => {
  it("adopts identity + settled state", () => {
    const d: SessionDescriptor = {
      id: "s1",
      model: "gpt-x",
      state: { status: "running", mode: "plan", approval: "auto-safe", spendUsd: 0.5, spendCapUsd: 2, capReached: false },
    };
    const s = sliceFromDescriptor(d);
    expect(s.id).toBe("s1");
    expect(s.model).toBe("gpt-x");
    expect(s.mode).toBe("plan");
    expect(s.approval).toBe("auto-safe");
    expect(s.spendUsd).toBe(0.5);
    expect(s.capUsd).toBe(2);
    expect(s.working).toBe(true); // status running → working
  });

  it("applyState surfaces a pending approval / question", () => {
    const s = applyState(newSlice("s1"), {
      status: "awaiting-approval",
      approvalRequest: { id: "a1", tool: "run_command", kind: "command", args: { command: "ls" }, reason: "policy" },
    });
    expect(s.pendingApproval?.tool).toBe("run_command");
    expect(s.working).toBe(false);
  });

  it("applyState carries the live trigger mode + a pending compaction pause (D-27)", () => {
    const s = applyState(newSlice("s1"), {
      status: "awaiting-compaction",
      triggerMode: "hard",
      needsCompaction: true,
      compactionRequest: { id: "comp1", mode: "hard", cancelable: false, prefixTokens: 900, threshold: 800, window: 1000 },
    });
    expect(s.triggerMode).toBe("hard");
    expect(s.needsCompaction).toBe(true);
    expect(s.pendingCompaction?.cancelable).toBe(false);
  });
});

describe("compaction events fold into the slice (D-27, P6c)", () => {
  it("trigger-mode switches, needs-compaction lights up, compacted clears", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, { type: "trigger-mode", mode: "suggest" } as WireEvent);
    expect(s.triggerMode).toBe("suggest");
    s = reduceEvent(s, { type: "needs-compaction", mode: "suggest", prefixTokens: 1, threshold: 0, window: 2 } as WireEvent);
    expect(s.needsCompaction).toBe(true);
    s = reduceEvent(s, { type: "compacted", entryId: "c1", forced: false, summaryChars: 100 } as WireEvent);
    expect(s.needsCompaction).toBe(false);
    expect(s.pendingCompaction).toBeNull();
  });

  it("awaiting-compaction sets the pause; the held turn starting clears it (Skip path)", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, {
      type: "awaiting-compaction",
      request: { id: "comp1", mode: "cancelable", cancelable: true, prefixTokens: 900, threshold: 800, window: 1000 },
    } as unknown as WireEvent);
    expect(s.pendingCompaction?.cancelable).toBe(true);
    expect(s.working).toBe(false);
    s = reduceEvent(s, { type: "assistant-start" } as WireEvent);
    expect(s.pendingCompaction).toBeNull(); // Skip emits no `compacted`; assistant-start clears it
    expect(s.working).toBe(true);
  });
});

describe("the tool-round budget pause folds into the slice (D-79)", () => {
  it("applyState surfaces a pending Continue", () => {
    const s = applyState(newSlice("s1"), {
      status: "awaiting-continue",
      stallRequest: { id: "stall1", rounds: 50, budget: 50, nextBudget: 100 },
    });
    expect(s.pendingStall?.nextBudget).toBe(100);
    expect(s.working).toBe(false);
  });

  it("awaiting-continue sets the card; the resumed turn clears it", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, {
      type: "awaiting-continue",
      request: { id: "stall1", rounds: 50, budget: 50, nextBudget: 100 },
    } as unknown as WireEvent);
    expect(s.pendingStall?.rounds).toBe(50);
    expect(s.working).toBe(false);
    s = reduceEvent(s, { type: "assistant-start" } as WireEvent);
    expect(s.pendingStall).toBeNull();
    expect(s.working).toBe(true);
  });

  it("counts as a settle — the turn came back to you (X-26)", () => {
    const before = newSlice("s1");
    const after = reduceEvent(before, {
      type: "awaiting-continue",
      request: { id: "stall1", rounds: 3, budget: 3, nextBudget: 6 },
    } as unknown as WireEvent);
    expect(after.settleSeq).toBe(before.settleSeq + 1);
  });
});

describe("a pause this build does not know about (D-80)", () => {
  // A tab older than the server it is talking to. The card cannot be drawn — but
  // calling the session `idle` would make a stopped turn look like a finished
  // one, which is the whole of D-79 wearing a stale-bundle disguise.
  it("every awaiting-* status reads as waiting, known or not", () => {
    expect(isAwaiting("awaiting-continue")).toBe(true);
    expect(isAwaiting("awaiting-approval")).toBe(true);
    expect(isAwaiting("awaiting-something-not-invented-yet")).toBe(true);
    expect(isAwaiting("idle")).toBe(false);
    expect(isAwaiting("running")).toBe(false);
    expect(isAwaiting("halted")).toBe(false);
  });

  it("an unknown pause still lands as not-working, with no card to draw", () => {
    const s = applyState(newSlice("s1"), { status: "awaiting-something-new" as never });
    expect(s.working).toBe(false);
    expect(s.pendingStall).toBeNull();
    expect(isAwaiting(s.status)).toBe(true);
  });
});

describe("the context meter's reading folds into the slice (X-24)", () => {
  it("a live `context` event updates tokens, and carries window/threshold when known", () => {
    let s = newSlice("s1");
    expect(s.contextTokens).toBe(0); // 0 = not measured yet, rendered as unknown
    s = reduceEvent(s, { type: "context", tokens: 1500, threshold: 180_000, window: 200_000 } as WireEvent);
    expect(s.contextTokens).toBe(1500);
    expect(s.contextWindow).toBe(200_000);
    expect(s.contextThreshold).toBe(180_000);
    // A later event without the window (e.g. the post-compaction reset) must not
    // wipe what we already know, or the bar would vanish on a successful compact.
    s = reduceEvent(s, { type: "context", tokens: 0 } as WireEvent);
    expect(s.contextTokens).toBe(0);
    expect(s.contextWindow).toBe(200_000);
    expect(s.contextThreshold).toBe(180_000);
  });

  it("applyState carries the reading + window provenance", () => {
    const s = applyState(newSlice("s1"), {
      contextTokens: 4200,
      contextWindow: 128_000,
      contextThreshold: 108_000,
      contextWindowSource: "fallback",
    });
    expect(s.contextTokens).toBe(4200);
    expect(s.contextWindow).toBe(128_000);
    expect(s.contextThreshold).toBe(108_000);
    expect(s.contextWindowSource).toBe("fallback"); // meter must mark this a guess
  });
});

describe("reduceEvent folds live events", () => {
  it("streams reasoning + text into the live overlay, then retires it on the entry", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, { type: "assistant-start" });
    expect(s.working).toBe(true);
    s = reduceEvent(s, { type: "reasoning", delta: "hm" } as WireEvent);
    s = reduceEvent(s, { type: "text", delta: "Hel" } as WireEvent);
    s = reduceEvent(s, { type: "text", delta: "lo" } as WireEvent);
    expect(s.live).toEqual({ text: "Hello", reasoning: "hm" });

    // The assistant entry materializes → the overlay is dropped.
    s = reduceEvent(s, {
      type: "entry",
      entry: { id: "a1", parent: null, type: "assistant", text: "Hello" },
    } as unknown as WireEvent);
    expect(s.live).toBeNull();
    expect(s.entries.map((e) => e.id)).toEqual(["a1"]);
  });

  it("advances the active leaf along the branch being built and dedupes entries", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, { type: "entry", entry: { id: "u1", parent: null, type: "user", text: "q" } } as unknown as WireEvent);
    expect(s.activeLeaf).toBe("u1");
    s = reduceEvent(s, { type: "entry", entry: { id: "a1", parent: "u1", type: "assistant", text: "a" } } as unknown as WireEvent);
    expect(s.activeLeaf).toBe("a1");
    // A duplicate entry frame is ignored.
    s = reduceEvent(s, { type: "entry", entry: { id: "a1", parent: "u1", type: "assistant", text: "a" } } as unknown as WireEvent);
    expect(s.entries.length).toBe(2);
  });

  it("tracks the branch a streaming turn belongs to (H-05)", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, { type: "entry", entry: { id: "u1", parent: null, type: "user", text: "q" } } as unknown as WireEvent);
    s = reduceEvent(s, { type: "assistant-start", parent: "u1" } as unknown as WireEvent);
    // On the turn's branch → the overlay is ours to render.
    expect(s.liveParent).toBe("u1");
    expect(s.activeLeaf).toBe(s.liveParent);
    // Read a sibling mid-turn → the overlay no longer belongs to what's on screen.
    s = reduceEvent(s, { type: "active-leaf", leaf: "other" } as unknown as WireEvent);
    expect(s.activeLeaf).not.toBe(s.liveParent);
    // An entry appended to the turn's branch must not drag the pointer back.
    s = reduceEvent(s, { type: "entry", entry: { id: "a1", parent: "u1", type: "assistant", text: "a" } } as unknown as WireEvent);
    expect(s.activeLeaf).toBe("other");
  });

  it("tracks spend, cap, cap-reached and tasks", () => {
    let s = newSlice("s1");
    s = reduceEvent(s, { type: "spend", totalUsd: 1.25 } as WireEvent);
    expect(s.spendUsd).toBe(1.25);
    s = reduceEvent(s, { type: "cap", capUsd: 2 } as WireEvent);
    expect(s.capUsd).toBe(2);
    s = reduceEvent(s, { type: "cap-reached", spendUsd: 2.1, capUsd: 2 } as WireEvent);
    expect(s.capReached).toBe(true);
    expect(s.working).toBe(false);
    // The figure the cap measured (X-64); no holder named → its own (X-64b).
    expect(s.capHit).toMatchObject({ spendUsd: 2.1, capUsd: 2, own: true, holderSessionId: "s1" });

    s = reduceEvent(s, { type: "task-start", task: { id: "t1", command: "sleep 9", startedAt: 0, status: "running" } } as WireEvent);
    expect(s.tasks.map((t) => t.id)).toEqual(["t1"]);
    s = reduceEvent(s, { type: "task-end", task: { id: "t1", command: "sleep 9", startedAt: 0, status: "killed" } } as WireEvent);
    expect(s.tasks.length).toBe(0);
  });

  it("keeps what the agents under it spent, from a state frame and live from `subtree` (X-64)", () => {
    let s = applyState(newSlice("s1"), {
      spendUsd: 1,
      treeSpendUsd: 4,
      subtree: { agents: 2, running: 0, queued: 0, waiting: 0, spendUsd: 0.5, closed: [] },
    });
    expect(s.spendUsd).toBe(1);
    expect(s.belowUsd).toBe(0.5);
    s = reduceEvent(s, { type: "subtree", summary: { agents: 2, running: 1, queued: 0, waiting: 0, spendUsd: 0.75, closed: [] } } as unknown as WireEvent);
    expect(s.belowUsd).toBe(0.75);
    expect(s.spendUsd).toBe(1); // own is untouched
  });

  it("names the binding cap from a cap-reached event and from a reloaded state frame (X-64b)", () => {
    const agent = { name: "agent-2", depth: 1, parentSessionId: "r", rootSessionId: "r" };
    const hit = { holder: "root", holderSessionId: "r", own: false, spendUsd: 1.5, capUsd: 1 };
    let s = reduceEvent(newSlice("s2"), { type: "cap-reached", ...hit } as unknown as WireEvent);
    expect(s.capHit).toEqual(hit);
    expect(s.notice).toMatch(/Spend cap on root reached/);
    // Released by a raise above it: no `cap` event of its own came.
    s = reduceEvent(s, { type: "cap-released" } as WireEvent);
    expect(s.capReached).toBe(false);
    expect(s.capHit).toBeNull();
    expect(s.notice).toBeNull();
    // After a reload, the state frame says the same.
    const r = applyState(newSlice("s2"), { agent, capReached: true, capHit: hit, spendCapUsd: null, ancestorCaps: ["root"] } as never);
    expect(r.capHit).toEqual(hit);
    expect(r.ancestorCaps).toEqual(["root"]);
  });

  it("shows no cap banner for a park no cap holds — a resume waiting on recovery (X-64b)", () => {
    const s = applyState(newSlice("s2"), { capReached: true, capHit: null, spendCapUsd: 100 } as never);
    expect(s.capReached).toBe(false);
  });

  it("takes the ancestor hint live, and never from an unlinked frame (X-64b)", () => {
    let s = reduceEvent(newSlice("s2"), { type: "ancestor-caps", holders: ["agent-1", "root"] } as unknown as WireEvent);
    expect(s.ancestorCaps).toEqual(["agent-1", "root"]);
    // An `added` frame built before the link carries no place and no hint.
    s = applyState(s, { agent: null, ancestorCaps: [] } as never);
    expect(s.ancestorCaps).toEqual(["agent-1", "root"]);
  });

  it("surfaces awaiting-approval / awaiting-input and clears the overlay", () => {
    let s = reduceEvent(newSlice("s1"), { type: "assistant-start" });
    s = reduceEvent(s, {
      type: "awaiting-approval",
      request: { id: "a1", tool: "write_file", kind: "write", args: {}, reason: "policy" },
    } as unknown as WireEvent);
    expect(s.pendingApproval?.tool).toBe("write_file");
    expect(s.working).toBe(false);
    expect(s.live).toBeNull();
  });

  it("follows a live model switch, so the pane's chip cannot lie (X-40, D-82a)", () => {
    // The server adopted a new config at the top of a user turn; the slice was
    // built from a roster descriptor naming the model the thread *started* on.
    const s = reduceEvent(newSlice("s1", "anthropic/claude-opus-5"), {
      type: "config",
      configName: "JLCode — claude-sonnet-5",
      model: "anthropic/claude-sonnet-5",
      from: { name: "JLCode — opus", model: "anthropic/claude-opus-5" },
    } as unknown as WireEvent);
    expect(s.model).toBe("anthropic/claude-sonnet-5");
  });

  it("keeps unrelated slices untouched (pure fold)", () => {
    const s = newSlice("s1");
    const next = reduceEvent(s, { type: "spend", totalUsd: 3 } as WireEvent);
    expect(s.spendUsd).toBe(0); // original not mutated
    expect(next.spendUsd).toBe(3);
  });
});

describe("the bus was away, and the tree is read again (X-63)", () => {
  const e = (id: string, parent: string | null, type = "assistant") => ({ id, parent, type, ts: "", text: id }) as never;
  const said = (id: string, parent: string | null) => ({ type: "entry", entry: e(id, parent) }) as WireEvent;
  const tree = (leaf: string, ...ids: string[]) => ({ entries: ids.map((id, i) => e(id, ids[i - 1] ?? null)), activeLeaf: leaf, conversationId: "c" });
  const d = (state: object, live?: object): SessionDescriptor => ({ id: "s", model: "m", live, state }) as never;
  const held = () => applyTree(newSlice("s"), tree("a", "a"));
  const ids = (s: { entries: { id: string }[] }) => s.entries.map((x) => x.id);

  it("a roster marks a tree that was read as stale, and keeps it, the draft and the leaf until it is read again", () => {
    const s = reapplyDescriptor({ ...held(), input: "draft" }, d({ status: "idle" }));
    expect(s).toMatchObject({ treeLoaded: true, treeStale: true, activeLeaf: "a", input: "draft" });
    expect(ids(s)).toEqual(["a"]);
    expect(reapplyDescriptor(newSlice("s"), d({ status: "idle" })).treeStale).toBe(false);
    expect(applyTree(s, tree("b", "a", "b"))).toMatchObject({ treeStale: false, activeLeaf: "b", catchUps: 1, input: "draft" });
  });

  it("an answer from before the newest entries does not take them back; one from after them does not double them", () => {
    const since = [said("b", "a"), said("c", "b")];
    for (const t of [tree("a", "a"), tree("b", "a", "b"), tree("d", "a", "b", "c", "d")]) {
      const s = applyTree(held(), t, since);
      expect(ids(s).slice(0, 3)).toEqual(["a", "b", "c"]);
      expect(s.activeLeaf).toBe(ids(s).at(-1));
      expect(s.treeStale).toBe(false);
    }
  });

  it("a branch switch during the read is kept, and the tree read once more, since the answer may be from after it", () => {
    const moved = { type: "active-leaf", leaf: "a" } as WireEvent;
    expect(applyTree(held(), tree("b", "a", "b"), [moved])).toMatchObject({ activeLeaf: "a", treeStale: true });
    expect(applyTree(held(), tree("a", "a", "b"), [moved])).toMatchObject({ activeLeaf: "a", treeStale: false });
  });

  it("a reply being streamed is taken whole from the roster, goes on from there, and a tree does not end it", () => {
    let s = reduceEvent(reduceEvent(held(), { type: "assistant-start", parent: "a" }), { type: "text", delta: "one " });
    s = reapplyDescriptor(s, d({ status: "running" }, { parent: "a", text: "one two ", reasoning: "hm" }));
    s = applyTree(reduceEvent(s, { type: "text", delta: "three" }), tree("a", "a"));
    expect(s.live).toEqual({ text: "one two three", reasoning: "hm" });
    expect(s.liveParent).toBe("a");
    // Finished while away: nothing is left of it but the entry to come.
    expect(reapplyDescriptor(s, d({ status: "idle" }))).toMatchObject({ live: null, working: false });
  });

  it("a backoff that ended while away is no longer announced", () => {
    const s = reduceEvent(held(), { type: "retrying", message: "429", attempt: 1, of: 3, delayMs: 1000 });
    expect(reapplyDescriptor(s, d({ status: "idle" })).notice).toBeNull();
    expect(reapplyDescriptor(s, d({ status: "running" })).notice).toBe(s.notice);
  });
});

describe("persistence-fault events fold into the slice (D-46)", () => {
  const fault = { id: "p1", filePath: "/data/conv-1.jsonl", message: "ENOSPC: no space left", pending: 3 };

  it("awaiting-persistence stops the live view and raises the blocking banner", () => {
    const s = { ...newSlice("s1"), working: true, live: { text: "partial", reasoning: "" } };
    const next = reduceEvent(s, { type: "awaiting-persistence", fault } as unknown as WireEvent);
    expect(next.persistenceFault).toEqual(fault);
    // The turn was aborted via the hard-stop path, so the in-flight view clears.
    expect(next.working).toBe(false);
    expect(next.live).toBeNull();
  });

  it("persistence-recovered clears it", () => {
    const s = { ...newSlice("s1"), persistenceFault: fault };
    const next = reduceEvent(s, { type: "persistence-recovered", discarded: 0 } as unknown as WireEvent);
    expect(next.persistenceFault).toBeNull();
  });

  it("a settled state carrying a fault restores it (e.g. reconnect mid-fault)", () => {
    const next = applyState(newSlice("s1"), { status: "awaiting-persistence", persistenceFault: fault });
    expect(next.persistenceFault).toEqual(fault);
  });
});

describe("conversation label (X-09)", () => {
  it("folds a title event into the slice", () => {
    let s = newSlice("s1", "some/model");
    expect(s.title).toBeNull();
    s = reduceEvent(s, { type: "title", title: "Fix the SSE hang", source: "auto" } as unknown as WireEvent);
    expect(s.title).toBe("Fix the SSE hang");
    s = reduceEvent(s, { type: "title", title: "What I call it", source: "manual" } as unknown as WireEvent);
    expect(s.title).toBe("What I call it");
  });

  it("takes the title off a settled snapshot, and lets a rename clear back to unnamed", () => {
    let s = applyState(newSlice("s1"), { title: "Named" });
    expect(s.title).toBe("Named");
    s = applyState(s, { status: "idle" }); // a snapshot without the field leaves it alone
    expect(s.title).toBe("Named");
    s = applyState(s, { title: null }); // an untitled thread reports null, not absent
    expect(s.title).toBeNull();
  });
});

describe("isUnresumable (X-12)", () => {
  it("recognizes the pre-H-04 replay rejection in the provider's wording", () => {
    // The message is relayed through /chat's 409 body — there is no typed code
    // to match on, so the string is the contract.
    expect(isUnresumable("Invalid signature in thinking block")).toBe(true);
    expect(isUnresumable("provider error: invalid signature")).toBe(true);
  });

  it("does not condemn a thread over an ordinary failure", () => {
    // Offering "start a fresh thread" for a transient error would throw away a
    // perfectly good conversation, so this must not over-match.
    expect(isUnresumable("no model config selected for the server directory")).toBe(false);
    expect(isUnresumable("session is busy; queue the message instead")).toBe(false);
    expect(isUnresumable("request failed (500)")).toBe(false);
  });
});

describe("retry state (D-57)", () => {
  it("lights the Retry button only on a failure the button can fix", () => {
    let s = reduceEvent(newSlice("s1"), { type: "error", message: "402 Insufficient credits", retryable: true } as unknown as WireEvent);
    expect(s.retryable).toBe(true);
    expect(s.working).toBe(false);
    // An over-window wall or a failed compaction sends a bare error: offering a
    // button there would just fail twice and blame the user for clicking.
    s = reduceEvent(newSlice("s1"), { type: "error", message: "context length exceeded" } as unknown as WireEvent);
    expect(s.retryable).toBe(false);
  });

  it("keeps the button on a tripped breaker, and takes it away once a turn starts", () => {
    let s = reduceEvent(newSlice("s1"), { type: "halted", reason: "3 consecutive failures", retryable: true } as unknown as WireEvent);
    expect(s.retryable).toBe(true);
    s = reduceEvent(s, { type: "assistant-start", parent: null } as unknown as WireEvent);
    expect(s.retryable).toBe(false);
    expect(s.working).toBe(true);
  });

  it("reads an automatic retry as still-working, not as a stall", () => {
    // The user must not "helpfully" retry by hand on top of a retry already in
    // flight, so the backoff says what it is instead of going quiet.
    const s = reduceEvent(newSlice("s1"), {
      type: "retrying",
      attempt: 2,
      of: 3,
      delayMs: 4000,
      message: "503 upstream unavailable",
    } as unknown as WireEvent);
    expect(s.notice).toMatch(/retrying 2\/3 in 4s/);
    expect(s.retryable).toBe(false);
  });

  it("shows a rate-limit retry with no cap as a bare count — D-95", () => {
    const s = reduceEvent(newSlice("s1"), {
      type: "retrying",
      attempt: 7,
      of: null,
      delayMs: 30_000,
      message: "OpenRouter 429 (mid-stream): rate-limited upstream",
    } as unknown as WireEvent);
    expect(s.notice).toMatch(/retrying 7 in 30s/);
    expect(s.notice).not.toMatch(/7\//);
  });

  it("stamps a sign of life on every event, for the hung detector", () => {
    // Silence is the only symptom available: a wedged socket looks exactly like
    // a model thinking hard, so what's timed is "anything at all arriving".
    const before = newSlice("s1");
    before.lastEventAt = 0;
    const s = reduceEvent(before, { type: "text", delta: "hi" } as unknown as WireEvent);
    expect(s.lastEventAt).toBeGreaterThan(0);
  });

  it("takes `retryable` off a settled snapshot, so a reloaded tab still offers it", () => {
    expect(applyState(newSlice("s1"), { retryable: true }).retryable).toBe(true);
    expect(applyState(newSlice("s1"), { status: "idle" }).retryable).toBe(false);
  });
});

describe("the shared todo list in the slice (X-31)", () => {
  it("takes the list from a settled frame and from either writer's event", () => {
    const empty = newSlice("s1");
    expect(empty.todos).toEqual([]);
    const s = applyState(empty, { todos: [{ id: "td_1", text: "fold the ops", done: false }] });
    expect(s.todos).toEqual([{ id: "td_1", text: "fold the ops", done: false }]);
    const after = reduceEvent(s, {
      type: "todos",
      items: [
        { id: "td_1", text: "fold the ops", done: true },
        { id: "td_2", text: "draw the panel", done: false },
      ],
    } as WireEvent);
    expect(after.todos.map((t) => t.done)).toEqual([true, false]);
    // Not a settle: the list changing is not the session handing the turn back.
    expect(after.settleSeq).toBe(s.settleSeq);
  });

  it("keeps the list when a frame omits it, and empties it when one says so", () => {
    const s = applyState(newSlice("s1"), { todos: [{ id: "td_1", text: "one", done: false }] });
    expect(applyState(s, { status: "idle" }).todos).toHaveLength(1);
    expect(reduceEvent(s, { type: "todos", items: [] } as WireEvent).todos).toEqual([]);
  });
});

/**
 * X-50(2) — promoting a peek focused a session a beat before its `session-added`
 * frame arrived, so the focused id named no slice. The old rule read that gap as
 * "the session was closed" and fell back to `ids[0]`, which is how a promotion
 * landed the reader on *someone else's thread* and the pane repainted empty —
 * Joshua's "it looked like everything was hung".
 */
describe("nextFocus — a missing slice is not the same as a closed one", () => {
  it("keeps focus where it is while the slice exists", () => {
    expect(nextFocus("s1", ["s1", "s2"], null)).toEqual({ t: "keep" });
  });

  it("holds a promotion whose slice has not landed yet", () => {
    // The whole defect in one line: other sessions are live, so the old rule had
    // somewhere to fall back *to*, and took it.
    expect(nextFocus("s_new", ["s1", "s2"], "s_new")).toEqual({ t: "keep" });
  });

  it("falls back when the focused session really did close", () => {
    expect(nextFocus("s1", ["s2", "s3"], null)).toEqual({ t: "move", id: "s2" });
    // A promotion pending on a *different* session does not excuse this one.
    expect(nextFocus("s1", ["s2"], "s_new")).toEqual({ t: "move", id: "s2" });
  });

  it("falls back to nothing when the last session closes", () => {
    expect(nextFocus("s1", [], null)).toEqual({ t: "move", id: null });
  });

  it("leaves an empty focus alone — `session-added` is what claims it", () => {
    expect(nextFocus(null, [], "s_new")).toEqual({ t: "keep" });
    expect(nextFocus(null, ["s1"], null)).toEqual({ t: "keep" });
  });

  it("releases the hold the moment the slice arrives", () => {
    // Before the frame: held. After it: an ordinary focus, so the landing effect
    // can hand the pane over from the peek.
    expect(nextFocus("s_new", ["s1"], "s_new")).toEqual({ t: "keep" });
    expect(nextFocus("s_new", ["s1", "s_new"], "s_new")).toEqual({ t: "keep" });
    expect(nextFocus("s_new", ["s1", "s_new"], null)).toEqual({ t: "keep" });
  });

  it("the promotion sequence, start to finish, never leaves the right thread", () => {
    // Exactly the order the client sees: POST returns → pointer moves → the
    // reducer is still one frame behind → `session-added` lands.
    const live = ["s1", "s2"];
    let focused = "s1";
    let promoting: string | null = null;

    // Promotion: take the pointer on an id the reducer has never seen.
    promoting = "s_new";
    focused = "s_new";
    let step = nextFocus(focused, live, promoting);
    expect(step).toEqual({ t: "keep" }); // old rule: { t: "move", id: "s1" }

    // The frame lands.
    step = nextFocus(focused, [...live, "s_new"], promoting);
    expect(step).toEqual({ t: "keep" });
    expect(focused).toBe("s_new");
  });
});

/**
 * X-50 — the other half, found by forcing the race open in a real browser rather
 * than by reading: a turn's events can outrun its `session-added` descriptor, and
 * `reduceEvent`'s map conjures a bare `newSlice` for an id it has never seen. The
 * descriptor that follows used to fold *state* only, and `model` lives on the
 * descriptor alone — so the promoted pane kept the placeholder's empty model.
 */
describe("applyDescriptor — a descriptor carries identity, not just state", () => {
  const descriptor = (model: string): SessionDescriptor => ({
    id: "s_new",
    model,
    state: { status: "idle", mode: "plan", approval: "manual", triggerMode: "suggest", title: "The archived thread" },
  });

  it("gives a placeholder slice the model it never had", () => {
    // Exactly the shape the event reducer leaves behind: right id, nothing else.
    const placeholder = newSlice("s_new");
    expect(placeholder.model).toBe("");
    const s = applyDescriptor(placeholder, descriptor("peek/model"));
    expect(s.model).toBe("peek/model");
    expect(s.title).toBe("The archived thread");
    expect(s.mode).toBe("plan");
    expect(s.triggerMode).toBe("suggest"); // not newSlice's "cancelable"
  });

  it("never clobbers a real model with an empty one", () => {
    const known = sliceFromDescriptor(descriptor("peek/model"));
    expect(applyDescriptor(known, descriptor("")).model).toBe("peek/model");
  });

  it("keeps everything the slice already accumulated", () => {
    const placeholder = reduceEvent(newSlice("s_new"), { type: "spend", totalUsd: 0.5 } as WireEvent);
    const s = applyDescriptor(placeholder, descriptor("peek/model"));
    expect(s.model).toBe("peek/model");
    expect(s.spendUsd).toBe(0.5);
  });
});

describe("per-thread model state folds into the slice (X-56, P9b)", () => {
  const missing = {
    code: "model-config-missing" as const,
    configId: "sonnet",
    snapshot: { name: "Sonnet", model: "anthropic/claude-sonnet-5" },
    message: "gone",
  };

  it("a settled state names the config, the pending pick and a deleted config", () => {
    const s = applyState(newSlice("s1"), {
      configId: "opus",
      configName: "Opus",
      model: "anthropic/claude-opus-5",
      pendingModelSwitch: { configId: "sol", name: "Sol", model: "openai/gpt-5.6-sol" },
      modelMissing: missing,
    });
    expect(s).toMatchObject({ configId: "opus", configName: "Opus", model: "anthropic/claude-opus-5" });
    expect(s.pendingModelSwitch?.name).toBe("Sol");
    expect(s.modelMissing).toEqual(missing);
    // …and a later state with both cleared clears them.
    const cleared = applyState(s, { pendingModelSwitch: null, modelMissing: null });
    expect(cleared.pendingModelSwitch).toBeNull();
    expect(cleared.modelMissing).toBeNull();
  });

  it("a state without the fields leaves them alone (older server, partial frame)", () => {
    const s = { ...newSlice("s1"), modelMissing: missing, configId: "opus" };
    const next = applyState(s, { status: "idle" });
    expect(next.modelMissing).toEqual(missing);
    expect(next.configId).toBe("opus");
  });

  it("model-switch-pending sets and clears the chip's pending pick", () => {
    const pending = { configId: "sol", name: "Sol", model: "openai/gpt-5.6-sol" };
    const s = reduceEvent(newSlice("s1"), { type: "model-switch-pending", pending } as WireEvent);
    expect(s.pendingModelSwitch).toEqual(pending);
    expect(reduceEvent(s, { type: "model-switch-pending", pending: null } as WireEvent).pendingModelSwitch).toBeNull();
  });

  it("the `config` event carries the config id and name, so the picker marks the right row", () => {
    const s = reduceEvent(newSlice("s1", "anthropic/claude-opus-5"), {
      type: "config",
      configId: "sonnet",
      configName: "Sonnet",
      model: "anthropic/claude-sonnet-5",
      from: { name: "Opus", model: "anthropic/claude-opus-5" },
    } as WireEvent);
    expect(s).toMatchObject({ configId: "sonnet", configName: "Sonnet", model: "anthropic/claude-sonnet-5" });
  });

  it("a switch entry on the branch in view governs it and clears a deleted-config state", () => {
    const base = { ...newSlice("s1", "anthropic/claude-opus-5"), activeLeaf: "u1", modelMissing: missing };
    const s = reduceEvent(base, {
      type: "entry",
      entry: { id: "m1", parent: "u1", type: "model-switch", configId: "sol", snapshot: { name: "Sol", model: "openai/gpt-5.6-sol" } },
    } as unknown as WireEvent);
    expect(s.activeLeaf).toBe("m1");
    expect(s).toMatchObject({ configId: "sol", configName: "Sol", model: "openai/gpt-5.6-sol", modelMissing: null });
  });

  it("a switch entry on another branch changes nothing about the one in view", () => {
    const base = { ...newSlice("s1", "anthropic/claude-opus-5"), activeLeaf: "u2", configId: "opus", modelMissing: missing };
    const s = reduceEvent(base, {
      type: "entry",
      entry: { id: "m1", parent: "u1", type: "model-switch", configId: "sol", snapshot: { name: "Sol", model: "openai/gpt-5.6-sol" } },
    } as unknown as WireEvent);
    expect(s.activeLeaf).toBe("u2");
    expect(s).toMatchObject({ configId: "opus", model: "anthropic/claude-opus-5", modelMissing: missing });
  });
});

describe("the in-view config the picker marks current (P9b round 2)", () => {
  it("applyState folds `inViewConfigId` separately from the running `configId`", () => {
    const s = applyState(newSlice("s1"), { configId: "haiku", inViewConfigId: "opus" });
    expect(s.configId).toBe("haiku");
    expect(s.inViewConfigId).toBe("opus");
    expect(applyState(s, { inViewConfigId: null }).inViewConfigId).toBeNull();
    expect(applyState(s, { status: "idle" }).inViewConfigId).toBe("opus"); // absent → untouched
  });

  it("a switch landing on the branch in view becomes its in-view config", () => {
    const base = { ...newSlice("s1"), activeLeaf: "u1", inViewConfigId: "opus" };
    const s = reduceEvent(base, {
      type: "entry",
      entry: { id: "m1", parent: "u1", type: "model-switch", configId: "sol", snapshot: { name: "Sol", model: "x" } },
    } as unknown as WireEvent);
    expect(s.inViewConfigId).toBe("sol");
  });

  it("a rewind or a config adoption asks for a state re-read; ordinary traffic does not", () => {
    expect(needsViewResync({ type: "active-leaf", leaf: "a1" })).toBe(true);
    expect(needsViewResync({ type: "config", configId: "x" })).toBe(true);
    expect(needsViewResync({ type: "text", delta: "hi" })).toBe(false);
    expect(needsViewResync({ type: "entry" })).toBe(false);
  });
});

describe("the view re-read folds only view/model fields (P9b round 3)", () => {
  it("leaves status, cards and the queue to the bus", () => {
    const approval = { id: "a1", tool: "write_file", kind: "write", args: {}, reason: "policy" };
    const live = {
      ...newSlice("s1"),
      status: "awaiting-approval",
      pendingApproval: approval as never,
      queue: [{ id: "q1", text: "later" }] as never,
      spendUsd: 0.5,
    };
    // A slow snapshot taken before the approval arrived.
    const next = applyViewState(live, {
      status: "running",
      queue: [],
      spendUsd: 0.1,
      configId: "haiku",
      configName: "Haiku",
      model: "anthropic/claude-haiku-5",
      inViewConfigId: "opus",
      pendingModelSwitch: null,
      modelMissing: null,
    });
    expect(next.status).toBe("awaiting-approval");
    expect(next.pendingApproval).toEqual(approval);
    expect(next.queue).toEqual([{ id: "q1", text: "later" }]);
    expect(next.spendUsd).toBe(0.5);
    expect(next).toMatchObject({ configId: "haiku", configName: "Haiku", model: "anthropic/claude-haiku-5", inViewConfigId: "opus" });
  });
});
