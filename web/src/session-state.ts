/**
 * Per-session UI state and its pure reducer (D-43). Multiple sessions arrive
 * multiplexed on one bus (api.openBus); each slice accumulates independently so
 * a background session's spend / status / streaming stay live even while another
 * is focused. `reduceEvent` folds one wire event; `applyState` folds a settled
 * snapshot (roster / added / action responses). Kept pure and framework-free so
 * it's trivially testable (web-tree-style Tier-0).
 */
import type {
  AgentInfo,
  CapHit,
  ClosedAgent,
  RestState,
  SubtreeSummary,
  ApprovalPolicy,
  ApprovalRequest,
  AskUserRequest,
  CompactionRequest,
  PersistenceFault,
  EntryView,
  Mode,
  ModelMissing,
  PendingModelSwitch,
  QueuedMessage,
  SessionDescriptor,
  SessionState,
  StallRequest,
  TaskView,
  TodoItem,
  TriggerMode,
  WaitView,
  WireEvent,
} from "./api";
import { activeWait, type ActiveWait } from "./wait-status";

/** The in-flight assistant turn, streamed token-by-token before it becomes an
 *  entry (which only appears at turn end). Rendered as an overlay after the
 *  active-branch entries, then dropped when the real entry arrives. */
export interface LiveAssistant {
  text: string;
  reasoning: string;
  truncated?: boolean;
}

/** Everything the UI knows about one live session. */
export interface SessionSlice {
  id: string;
  model: string;
  /** The model config the thread runs under (X-56, D-87) — what the picker
   *  marks as current. Empty until a state frame names it. */
  configId: string;
  configName: string;
  /** A pick made while busy, written at the next idle point (Q4) — the chip
   *  says so rather than pretending the switch already happened. */
  pendingModelSwitch: PendingModelSwitch | null;
  /** The branch's switch names a deleted config, so its next send is refused
   *  (Q2): the composer is disabled and the picker opens inline. */
  modelMissing: ModelMissing | null;
  /** The config governing the branch **in view** (null: unknown, or deleted) —
   *  what the picker marks current. Not `configId`, which mid-turn is the
   *  running turn's and may be a sibling branch's (H-05). */
  inViewConfigId: string | null;
  /** The thread's label (X-09) — auto after the first exchange, or hand-edited.
   *  Null until it has one; the rail falls back to the model name. */
  title: string | null;
  /** Where this session sits in its agent tree (D-88): what the rail nests by
   *  (P9e). Null until a descriptor, state or `agent` event names it. */
  agent: AgentInfo | null;
  /** How the last turn came to rest — `finished` is a sub-agent's dimmed
   *  "finished" dot rather than "idle" (X-56 Q18). Null mid-turn. */
  restedAs: "finished" | "failed" | "stopped" | null;
  /** How it stands at rest, from its log (P9f): `interrupted` and
   *  `owes-reply` are what Wake resumes. Null when not at rest. */
  rest: RestState | null;
  /** Its own closed sub-agents (P9f): grey rows under it in the rail, a click
   *  reopens one. They are not loaded, so they have no slice of their own. */
  closedAgents: ClosedAgent[];
  status: string;
  mode: Mode;
  approval: ApprovalPolicy;
  /** This thread's own spend, every branch of it (D-33). */
  spendUsd: number;
  /** What the agents under it spent, closed ones included (X-64): its own
   *  plus this is its total. 0 with no agents below. */
  belowUsd: number;
  /** This thread's **own** cap (D-33): it limits its total, own plus every
   *  agent under it (X-64b). Never an ancestor's. */
  capUsd: number | null;
  capReached: boolean;
  /** The cap holding the park (X-64b) — this thread's own or an ancestor's,
   *  with that holder's total and cap. What the cap banner names and quotes,
   *  and where its raise buttons go. Null when not parked. */
  capHit: CapHit | null;
  /** Ancestors whose caps bind this thread too, nearest first (X-64b): the
   *  chip's hint. Names only. */
  ancestorCaps: string[];
  tasks: TaskView[];
  /** A read_file wait in progress (X-69c): the status line says what it
   *  waits on, for what, and for how long. Null when nothing waits. */
  wait: ActiveWait | null;
  /** The thread's terminal panel is open (X-63) — held by the server, so a
   *  reload brings it back. Null when the server has no terminals. */
  terminalOpen: boolean | null;
  queue: QueuedMessage[];
  /** The shared todo list (X-31), folded server-side from this branch's ops.
   *  The panel draws it; the user's edits are committed back as a whole list. */
  todos: TodoItem[];
  // Conversation tree (loaded lazily on first focus; grows via live events).
  entries: EntryView[];
  activeLeaf: string | null;
  conversationId: string | null;
  treeLoaded: boolean;
  /** The bus was away since the tree was read, so entries may be missing (X-63).
   *  The old tree stays on screen until it has been read again. */
  treeStale: boolean;
  /** How often a stale tree was brought up to date: what that adds was not just
   *  typed here, and must not scroll the reader away. */
  catchUps: number;
  // Live view state.
  live: LiveAssistant | null;
  /** The branch tip the streaming turn is pinned to (H-05). Read another branch
   *  mid-turn and the overlay stays on the branch it belongs to rather than
   *  trailing the reader onto a sibling. */
  liveParent: string | null;
  working: boolean;
  /** The turn is running its tool calls (X-69c R1): `working` stays true
   *  between a model reply that called tools and the next model call, so Stop
   *  and the composer's queue mode hold — but no model request is in flight,
   *  so a long quiet tool (a wait, a slow command) is not "it looks hung". */
  toolRound: boolean;
  pendingApproval: ApprovalRequest | null;
  pendingAsk: AskUserRequest | null;
  // Compaction (D-27, P6c): the live trigger mode, whether the budget is crossed
  // (drives the suggest banner + manual hint), and any pending pre-send pause.
  triggerMode: TriggerMode;
  needsCompaction: boolean;
  pendingCompaction: CompactionRequest | null;
  /** The turn used its whole tool-round budget and is waiting on Continue (D-79).
   *  Nothing is half-done behind it: the pause sits between a landed tool result
   *  and the next model call. */
  pendingStall: StallRequest | null;
  /** The window compaction is measured against, and where that number came from
   *  (D-44c). `"fallback"` means we could not look the model up and are guessing,
   *  which the UI must say out loud — H-06 hid for a month behind a window that
   *  was never stated at all. */
  contextWindow: number | null;
  contextWindowSource: "config" | "catalog" | "fallback" | null;
  /** Where compaction actually fires (`window − buffer`, D-44) — drawn as the
   *  mark on the meter rather than being what the percentage is *of* (X-24). */
  contextThreshold: number | null;
  /** How full the window is now, in tokens (X-24). Ground truth from the last
   *  turn's usage, so it steps at each round trip rather than creeping — and
   *  **0 means not measured yet** (fresh branch, or just compacted), which the
   *  meter must render as unknown rather than as an empty window. */
  contextTokens: number;
  /** A stalled persistence write the session is stopped on (D-46). Blocks the
   *  composer: nothing may proceed until it is retried or explicitly discarded. */
  persistenceFault: PersistenceFault | null;
  /** The last turn failed and left the branch untouched, so it can simply be
   *  sent again (D-57). Drives the Retry button beside the error notice. */
  retryable: boolean;
  /** When this session last showed any sign of life, as `Date.now()`. A running
   *  turn that has gone quiet for a long stretch is how "it looks hung" is
   *  actually detected — there is no other signal, since a wedged provider
   *  socket looks exactly like a model thinking hard. */
  lastEventAt: number;
  /** How many times this session has handed the turn back (X-26). A monotonic
   *  counter rather than a flag, because **the edge is the signal and a render
   *  is not**: React batches, and a background tab batches harder — a fast turn
   *  can go working→settled inside a single render, where a before/after
   *  comparison of the *level* sees no change at all and the blip never fires.
   *  Bumped by `reduceEvent` from the wire events that mean "your turn", so the
   *  count survives any amount of coalescing. */
  settleSeq: number;
  notice: string | null;
  /** What put the current notice up.
   *
   *  "retrying" was originally the only case distinguished, because it is the
   *  one notice that becomes a lie the moment the turn succeeds. X-13 needs the
   *  rest of the cause too: **a notice is the only thing auto-read has to go on
   *  when a turn fails**, and reading one aloud is only safe if "the provider
   *  refused the call" can be told from "you pressed Stop, and know it". The
   *  notice *text* cannot answer that; naming the event that raised it can. */
  noticeKind: "retrying" | "stopped" | "error" | "halted" | "cap" | "truncation" | "info" | null;
  input: string;
}

/** A blank slice for a freshly-seen session id (before its descriptor lands). */
export function newSlice(id: string, model = ""): SessionSlice {
  return {
    id,
    model,
    configId: "",
    configName: "",
    pendingModelSwitch: null,
    modelMissing: null,
    inViewConfigId: null,
    title: null,
    agent: null,
    restedAs: null,
    rest: null,
    closedAgents: [],
    status: "idle",
    mode: "code",
    approval: "manual",
    spendUsd: 0,
    belowUsd: 0,
    capUsd: null,
    capReached: false,
    capHit: null,
    ancestorCaps: [],
    tasks: [],
    wait: null,
    terminalOpen: null,
    queue: [],
    todos: [],
    entries: [],
    activeLeaf: null,
    conversationId: null,
    treeLoaded: false,
    treeStale: false,
    catchUps: 0,
    live: null,
    liveParent: null,
    working: false,
    toolRound: false,
    pendingApproval: null,
    pendingAsk: null,
    triggerMode: "cancelable",
    needsCompaction: false,
    pendingCompaction: null,
    pendingStall: null,
    contextWindow: null,
    contextWindowSource: null,
    contextThreshold: null,
    contextTokens: 0,
    persistenceFault: null,
    retryable: false,
    lastEventAt: Date.now(),
    settleSeq: 0,
    notice: null,
    noticeKind: null,
    input: "",
  };
}

/** Build a slice from a roster/added descriptor (identity + settled state). */
export function sliceFromDescriptor(d: SessionDescriptor): SessionSlice {
  return applyDescriptor(newSlice(d.id), d);
}

/**
 * Fold a descriptor into a slice that **already exists** — an `added` or
 * `roster` frame for a session the client has heard from already.
 *
 * Identity comes from the descriptor and only from the descriptor: `SessionState`
 * has no `model` field, so folding state alone left `model` wherever it was. That
 * is harmless for a slice built from a descriptor in the first place and wrong
 * for the other kind — `reduceEvent`'s map conjures a bare `newSlice` for an id
 * it has never seen, which happens whenever a turn's events outrun its
 * descriptor, and that slice then carried `model: ""` for the rest of its life
 * (X-50). An empty descriptor model never clobbers a real one.
 */
export function applyDescriptor(s: SessionSlice, d: SessionDescriptor): SessionSlice {
  // The terminal's panel (X-63) follows the server only here, not on every
  // action's answer: another browser opening it must not pop it up in this one
  // the next time a mode is changed.
  const terminalOpen = d.state.terminalOpen ?? null;
  const next = applyState({ ...s, model: d.model || s.model, agent: d.agent ?? s.agent, terminalOpen }, d.state);
  // The reply being streamed, up to here; what this page had of it may have a gap.
  if (!d.live) return { ...next, live: null };
  const { parent, text, reasoning } = d.live;
  return { ...next, live: { text, reasoning }, liveParent: parent, toolRound: false };
}

/** A `roster` frame's descriptor on a slice from before it. The bus was away in
 *  between: whatever happened then was told to nobody. */
export function reapplyDescriptor(s: SessionSlice, d: SessionDescriptor): SessionSlice {
  const next = { ...applyDescriptor(s, d), treeStale: s.treeLoaded };
  // Nor was the end of a backoff.
  return next.noticeKind === "retrying" && !next.working ? { ...next, notice: null, noticeKind: null } : next;
}

/**
 * Put a tree just read on a slice. `since` are the bus events that arrived while
 * it was being read, which it may or may not contain: they are gone through
 * again, and one it does contain changes nothing. The exception is a move of the
 * leaf, which could undo a later one — if the leaf ends up elsewhere than the
 * answer has it, the tree stays stale and is read once more.
 *
 * `live` is left alone. The bus tells all of it, in order, and the overlay shows
 * only while its parent is the leaf — so never beside its finished entry.
 */
export function applyTree(
  s: SessionSlice,
  tree: { entries: EntryView[]; activeLeaf: string | null; conversationId: string | null },
  since: readonly WireEvent[] = [],
): SessionSlice {
  const read = { ...s, entries: tree.entries, activeLeaf: tree.activeLeaf };
  const now = since.filter((e) => TREE_EVENTS.has(e.type)).reduce(reduceEvent, read);
  const moved = since.some((e) => e.type === "active-leaf") && now.activeLeaf !== tree.activeLeaf;
  return {
    ...s,
    entries: now.entries,
    activeLeaf: now.activeLeaf,
    conversationId: tree.conversationId ?? s.conversationId,
    treeLoaded: true,
    treeStale: moved,
    catchUps: s.catchUps + (s.treeStale ? 1 : 0),
  };
}

/** The wire events that change the tree. */
export const TREE_EVENTS: ReadonlySet<string> = new Set(["entry", "active-leaf"]);

/** Fold a settled-state snapshot (SSE `ready`/roster/added, or an action
 *  response) into a slice. */
export function applyState(s: SessionSlice, state: SessionState): SessionSlice {
  const next = { ...s };
  // Known from the first roster frame, before any tree is loaded — the rail
  // needs it to keep a live thread out of the history list (X-12).
  if (state.conversationId) next.conversationId = state.conversationId;
  if (state.title !== undefined) next.title = state.title;
  if (state.mode) next.mode = state.mode;
  if (state.approval) next.approval = state.approval;
  if (state.status) next.status = state.status;
  // A null never unlinks: a sub-agent's `added` frame arrives before it is
  // linked, and must not erase an `agent` event that outran it.
  if (state.agent) next.agent = state.agent;
  if (state.restedAs !== undefined) next.restedAs = state.restedAs;
  if (state.rest !== undefined) next.rest = state.rest;
  if (state.subtree) {
    next.closedAgents = state.subtree.closed ?? [];
    next.belowUsd = state.subtree.spendUsd ?? 0;
  }
  next.working = state.status === "running";
  next.pendingApproval = state.approvalRequest ?? null;
  next.pendingAsk = state.question ?? null;
  if (typeof state.spendUsd === "number") next.spendUsd = state.spendUsd;
  if (state.spendCapUsd !== undefined) next.capUsd = state.spendCapUsd;
  // Parked but no cap holds it (X-64b): a resume waiting on recovery from a
  // fault, or on a slot. No cap banner for that — its buttons would act on a
  // cap that is no longer the reason.
  if (typeof state.capReached === "boolean") next.capReached = state.capReached && state.capHit !== null;
  // Which cap holds the park (X-64b) — named by the banner after a reload.
  if (state.capHit !== undefined) next.capHit = state.capHit ?? null;
  // Only from a linked frame: an `added` frame built before the link would
  // erase an `ancestor-caps` event that outran it (as with `agent` above).
  if (state.agent && Array.isArray(state.ancestorCaps)) next.ancestorCaps = state.ancestorCaps;
  if (state.tasks) next.tasks = state.tasks;
  // A page loaded mid-wait shows it too (X-69c). Absent (an older server)
  // leaves the bus's word alone.
  if (state.wait !== undefined) next.wait = state.wait ? activeWait(state.wait, Date.now()) : null;
  // A wait is a tool call: no model request is in flight to look hung. Not
  // running, there is no round at all; otherwise the bus's word stands.
  if (state.status !== "running") next.toolRound = false;
  else if (state.wait) next.toolRound = true;
  if (state.queue) next.queue = state.queue;
  if (state.todos) next.todos = state.todos;
  if (state.triggerMode) next.triggerMode = state.triggerMode;
  if (typeof state.needsCompaction === "boolean") next.needsCompaction = state.needsCompaction;
  next.pendingCompaction = state.compactionRequest ?? null;
  next.pendingStall = state.stallRequest ?? null;
  if (typeof state.contextWindow === "number") next.contextWindow = state.contextWindow;
  if (state.contextWindowSource) next.contextWindowSource = state.contextWindowSource as SessionSlice["contextWindowSource"];
  if (typeof state.contextThreshold === "number") next.contextThreshold = state.contextThreshold;
  if (typeof state.contextTokens === "number") next.contextTokens = state.contextTokens;
  next.persistenceFault = state.persistenceFault ?? null;
  if (typeof state.retryable === "boolean") next.retryable = state.retryable;
  // The view/model fields: one fold, shared with the partial re-read.
  return applyViewState(next, state);
}

/**
 * Put back a card cleared optimistically, when the POST failed **and** so did
 * the re-read (X-21). Only while the bus's last word is still that pause and
 * no other card is up; a decision that did land after all is refused by its
 * request id, so a card restored in error can do no harm.
 */
export function restorePause(
  s: SessionSlice,
  card: { approval: ApprovalRequest } | { ask: AskUserRequest },
): SessionSlice {
  if (s.pendingApproval || s.pendingAsk) return s;
  if ("approval" in card) {
    return s.status === "awaiting-approval" ? { ...s, working: false, pendingApproval: card.approval } : s;
  }
  return s.status === "awaiting-input" ? { ...s, working: false, pendingAsk: card.ask } : s;
}

/**
 * Fold **only** the view/model fields of a settled state (P9b): which config
 * governs the branch in view, the running config, a pending pick and a deleted
 * config. For the re-read an `active-leaf`/`config` event triggers — that read
 * can land after newer SSE events, so the rest of the frame (status, cards,
 * queue, spend) is the bus's to keep, not this snapshot's to roll back.
 */
export function applyViewState(s: SessionSlice, state: SessionState): SessionSlice {
  const next = { ...s };
  if (state.configId) next.configId = state.configId;
  if (state.configName) next.configName = state.configName;
  if (state.model) next.model = state.model;
  if (state.pendingModelSwitch !== undefined) next.pendingModelSwitch = state.pendingModelSwitch;
  if (state.modelMissing !== undefined) next.modelMissing = state.modelMissing;
  if (state.inViewConfigId !== undefined) next.inViewConfigId = state.inViewConfigId;
  return next;
}

/** How long a model request must go completely silent before the pane offers
 *  to abandon and re-send it (D-57). Long enough that a model thinking hard,
 *  or a slow first token on a cold route, never trips it. */
export const HUNG_AFTER_MS = 20_000;

/**
 * "It looks hung" (D-57): how long the model request in flight has been
 * silent, or null when it has not been silent long enough — or when no model
 * request is in flight at all: at rest, or while tools run (X-69c), when a
 * wait or a slow command is quiet by design and Retry would abort a healthy
 * request the moment the next one starts. Measured from the slice's last
 * event at the time of the call (X-69c R2), never from a figure ticked
 * earlier: the `assistant-start` that ends a tool round is itself an event,
 * so the first render of the next request starts its clock at zero.
 */
export function hungFor(s: SessionSlice, now: number): number | null {
  if (!s.working || s.toolRound) return null;
  const quiet = now - s.lastEventAt;
  return quiet > HUNG_AFTER_MS ? quiet : null;
}

/**
 * Is the turn under way, as far as Stop is concerned (X-69c R1)? The model
 * thinking, its tools running (a wait included), or a foreground command.
 * The pane adds its sub-agents' work (H-22a), which a slice cannot see.
 */
export function turnActive(s: SessionSlice): boolean {
  return s.working || s.wait !== null || s.tasks.some((t) => !t.background);
}

/**
 * "Busy" = the agent can't take a fresh Send right now (D-34): the turn is
 * under way (see {@link turnActive}) or a prompt or fault is open. While busy,
 * the composer queues instead of sending. A background process (D-104)
 * doesn't make it busy: the agent is free to talk while it runs.
 */
export function composerBusy(s: SessionSlice): boolean {
  return (
    turnActive(s) ||
    s.pendingApproval !== null ||
    s.pendingAsk !== null ||
    s.pendingCompaction !== null ||
    // A stalled write stops everything until it is retried or discarded (D-46).
    s.persistenceFault !== null
  );
}

/**
 * Is this status one where the session is **waiting on a person** (D-80)?
 *
 * Matched on the `awaiting-` prefix rather than against a list, deliberately. A
 * client is often older than the server it talks to — a tab left open across a
 * deploy, or a stale `index.html` — and the failure that costs most is a *new*
 * pause rendering as `idle`, because that is indistinguishable from "the agent
 * finished" and is the exact defect D-79 set out to kill. A pause this build has
 * never heard of still stops the turn, so it still has to look like one; what it
 * cannot do is draw the right card, and "waiting…" is the honest version of that.
 */
export function isAwaiting(status: string): boolean {
  return status.startsWith("awaiting-");
}

/**
 * Where focus belongs once the slice map changes.
 *
 * A `focusedId` naming no slice is **ambiguous**, and the two readings want
 * opposite answers: the session was *closed* (fall back to another, or none), or
 * its `session-added` frame has *not landed yet* (wait — it is on its way). Only
 * the first was ever considered, which is the X-50 defect: promoting a peek
 * focuses the id the POST returned a beat before the frame arrives, so the gap
 * read as "closed" and focus jumped to `ids[0]` — a **different thread**, and
 * permanently, because the frame's own auto-focus only claims an *empty* focus.
 *
 * `pending` is a session we know exists because we just created it, so it is
 * held rather than replaced, with no timeout here to get wrong. Its
 * `session-added` frame resolves it; so does a `roster` after a reconnect that
 * kept the server — but **not one after a restart**: the session died with the
 * old process, the reopened thread is a new id, and `relinkOnRoster` leaves a
 * pending promotion alone, so the hold has nothing left to end it (a known
 * gap, H-39).
 */
export function nextFocus(
  focusedId: string | null,
  ids: readonly string[],
  pending: string | null,
): { t: "keep" } | { t: "move"; id: string | null } {
  if (!focusedId) return { t: "keep" }; // nothing focused: `session-added` claims it
  if (ids.includes(focusedId)) return { t: "keep" };
  if (focusedId === pending) return { t: "keep" }; // not gone — not here yet
  return { t: "move", id: ids[0] ?? null };
}

/**
 * The wire events that mean **the session just handed the turn back to you**
 * (X-26). Every one of them ends the working state, whether by finishing, by
 * pausing for an answer, or by failing.
 *
 * `stopped` is deliberately absent: you pressed Stop, so you already know.
 */
const SETTLE_EVENTS: ReadonlySet<string> = new Set([
  "assistant-end",
  "awaiting-approval",
  "awaiting-input",
  "awaiting-compaction",
  "awaiting-continue",
  "awaiting-persistence",
  "cap-reached",
  "error",
  "halted",
]);

/** Fold one live wire event into a slice (the per-session bus reducer). */
export function reduceEvent(s: SessionSlice, e: WireEvent): SessionSlice {
  // Any event at all is a sign of life, and that is exactly what the hung
  // detector wants: silence is the symptom, not any particular event's absence.
  s = { ...s, lastEventAt: Date.now(), settleSeq: s.settleSeq + (SETTLE_EVENTS.has(e.type) ? 1 : 0) };
  switch (e.type) {
    case "entry": {
      // Live tree growth (D-37): append new nodes, advance the active leaf along
      // the branch being built, retire the streaming overlay when the assistant
      // node materializes.
      const entry = e.entry as EntryView;
      const entries = s.entries.some((x) => x.id === entry.id) ? s.entries : [...s.entries, entry];
      const activeLeaf = entry.parent === s.activeLeaf ? entry.id : s.activeLeaf;
      const next = { ...s, entries, activeLeaf, live: entry.type === "assistant" ? null : s.live };
      // A switch written on the branch in view now governs it (X-56, D-87). It
      // is only ever written naming a config that exists, so whatever deleted
      // config this branch was stuck on is behind it. A switch to the config the
      // session already held emits no `config` event, so this is also the only
      // signal another tab gets that the thread is now pinned to it.
      if (entry.type === "model-switch" && entry.parent === s.activeLeaf && entry.configId && entry.snapshot) {
        return {
          ...next,
          configId: entry.configId,
          configName: entry.snapshot.name,
          model: entry.snapshot.model,
          modelMissing: null,
          inViewConfigId: entry.configId,
        };
      }
      return next;
    }
    case "active-leaf":
      return { ...s, activeLeaf: (e.leaf as string | null) ?? null };
    case "mode":
      return { ...s, mode: e.mode as Mode, approval: e.approval as ApprovalPolicy };
    case "config":
      // `jlcode config model` moved this folder to another model, and the server
      // adopted it at the top of this user turn (X-40, D-82a). The chip has to
      // follow: a pane labelled with the model the thread *started* on is the
      // kind of quiet lie that costs an hour of debugging the wrong model.
      // The config id rides along so the picker marks the right row (X-56).
      return {
        ...s,
        model: e.model as string,
        configName: (e.configName as string | undefined) ?? s.configName,
        configId: (e.configId as string | undefined) ?? s.configId,
      };
    case "model-switch-pending":
      // A pick made while busy, held until the next idle point — or `null` once
      // it was written or dropped (X-56 Q4).
      return { ...s, pendingModelSwitch: (e.pending as PendingModelSwitch | null) ?? null };
    case "title":
      // Auto-titled after the first exchange, or renamed by hand (X-09).
      return { ...s, title: e.title as string };
    case "spend":
      return { ...s, spendUsd: e.totalUsd as number };
    case "cap":
      // Its own cap moved. A park another cap still holds is re-announced by
      // a `cap-reached` right after (X-64b).
      return { ...s, capUsd: (e.capUsd as number | null) ?? null, capReached: false, capHit: null };
    case "cap-released":
      // A raise above it let it go on (X-64b): no `cap` event of its own came.
      return { ...s, capReached: false, capHit: null, ...(s.noticeKind === "cap" ? { notice: null, noticeKind: null } : {}) };
    case "ancestor-caps":
      return { ...s, ancestorCaps: (e.holders as string[] | undefined) ?? [] };
    case "cap-reached": {
      const hit: CapHit = {
        holder: (e.holder as string | null | undefined) ?? null,
        holderSessionId: (e.holderSessionId as string | undefined) ?? s.id,
        own: (e.own as boolean | undefined) ?? true,
        spendUsd: e.spendUsd as number,
        capUsd: e.capUsd as number,
      };
      const whose = hit.own ? "" : ` on ${hit.holder ?? "an ancestor"}`;
      return {
        ...s,
        capReached: true,
        capHit: hit,
        working: false,
        notice: `Spend cap${whose} reached ($${hit.spendUsd.toFixed(4)} / $${hit.capUsd.toFixed(2)}). Raise it to continue.`,
        noticeKind: "cap",
      };
    }
    case "stopped":
      return {
        ...s,
        working: false,
        notice:
          e.scope === "hard"
            ? "Stopped — aborted the turn and killed its foreground commands."
            : "Stopping after the current work — no further turn.",
        noticeKind: "stopped",
      };
    case "queue":
      return { ...s, queue: (e.queue as QueuedMessage[]) ?? [] };
    case "todos":
      // Either writer changed the list (X-31) — the event carries the folded
      // result, so the panel never has to replay ops of its own.
      return { ...s, todos: (e.items as TodoItem[]) ?? [] };
    case "task-start":
    case "task-update": {
      const t = e.task as TaskView;
      const rest = s.tasks.filter((x) => x.id !== t.id);
      return { ...s, tasks: t.status === "running" ? [...rest, t] : rest };
    }
    case "task-end":
      return { ...s, tasks: s.tasks.filter((x) => x.id !== (e.task as TaskView).id) };
    case "wait":
      // A wait started, changed phase (the file appeared) or ended (X-69c).
      return { ...s, wait: e.wait ? activeWait(e.wait as WaitView, Date.now()) : null, ...(e.wait ? { toolRound: true } : {}) };
    case "assistant-start":
      // The held turn begins → any pre-send compaction pause is resolved (a Skip
      // emits no `compacted`, so clear it here too). `parent` is the branch the
      // turn is pinned to (H-05) — what decides whether the overlay is ours.
      return {
        ...s,
        working: true,
        toolRound: false,
        live: { text: "", reasoning: "" },
        liveParent: (e.parent as string | null) ?? null,
        pendingCompaction: null,
        pendingStall: null, // the turn resumed — whatever paused it is spent

        retryable: false, // an attempt is under way; there is nothing to re-send
      };
    case "reasoning":
      return { ...s, live: { ...(s.live ?? { text: "", reasoning: "" }), reasoning: (s.live?.reasoning ?? "") + (e.delta as string) } };
    case "text":
      return { ...s, live: { ...(s.live ?? { text: "", reasoning: "" }), text: (s.live?.text ?? "") + (e.delta as string) } };
    case "assistant-end": {
      // The model's reply landed. If it called tools the turn goes on — they
      // run next, then the model is asked again — so the session is still
      // working (X-69c R1): Stop stays live and the composer queues. Whatever
      // ends the round says so itself (a pause, a Stop, an error, `idle`).
      // If a backoff notice is still up it has been overtaken by events —
      // retiring it is the difference between "that resolved" and a warning
      // left hanging over a perfectly good answer.
      const ended = s.entries.find((x) => x.id === e.entryId);
      const tools = (ended?.toolCalls?.length ?? 0) > 0 || e.finishReason === "tool_calls";
      return {
        ...s,
        working: tools,
        toolRound: tools,
        live: null,
        notice: s.noticeKind === "retrying" ? null : s.notice,
        noticeKind: s.noticeKind === "retrying" ? null : s.noticeKind,
      };
    }
    case "context": {
      // The meter's live reading (X-24), announced per round trip. Window and
      // threshold ride along when known so a tab that joined mid-thread can draw
      // the bar without waiting for the next settled state frame.
      const next = { ...s, contextTokens: e.tokens as number };
      if (typeof e.threshold === "number") next.contextThreshold = e.threshold;
      if (typeof e.window === "number") next.contextWindow = e.window;
      return next;
    }
    case "trigger-mode":
      return { ...s, triggerMode: e.mode as TriggerMode };
    case "needs-compaction":
      // Budget crossed (D-44) — light up the suggest banner / manual hint. The
      // pre-send pause (cancelable/hard) arrives as its own awaiting event.
      return { ...s, needsCompaction: true };
    case "awaiting-compaction":
      return { ...s, working: false, live: null, pendingCompaction: e.request as CompactionRequest };
    case "awaiting-continue":
      // The budget ran out (D-79). Not an error and not a stop — the turn is
      // intact and one click resumes it, so it gets a card rather than a notice.
      return { ...s, working: false, live: null, pendingStall: e.request as StallRequest };
    case "compacted":
      // A compaction landed — clear the crossed flag + any pending pause. The
      // fresh compaction entry arrives via the normal `entry` event.
      return { ...s, needsCompaction: false, pendingCompaction: null };
    case "awaiting-persistence":
      // A record could not be written (D-46) — stop everything and show the
      // blocking banner. The turn was aborted via the hard-stop path, so clear
      // any in-flight live view too.
      return { ...s, working: false, live: null, persistenceFault: e.fault as PersistenceFault };
    case "persistence-recovered":
      return { ...s, persistenceFault: null };
    case "awaiting-approval":
      return { ...s, working: false, live: null, pendingApproval: e.request as ApprovalRequest };
    case "awaiting-input":
      return { ...s, working: false, live: null, pendingAsk: e.question as AskUserRequest };
    case "status": {
      // Every status move is folded (P9e): a sub-agent's rail dot has nothing
      // else to go on — its tab is rarely the one in view, and `queued` has no
      // event of its own. A turn starting (or waiting for a slot) is no longer
      // at rest.
      const status = e.status as string;
      const next = { ...s, status, restedAs: status === "running" || status === "queued" ? null : s.restedAs };
      // A card can be ended from outside this tab: a question by the parent
      // agent a sub-agent asked (P9d), and any card by a Stop fanned down the
      // tree (D-34), which emits no event of the card's own. Working or at
      // rest, the session holds no card — every one of these statuses is set
      // only after the session consumed or ended it — so all four retire.
      // (A persistence fault is a pause over a card, not an end to it, so that
      // one keeps them; recovery restores the card's own status.)
      // At rest nothing is working and no wait is up (X-69c): whatever this
      // tab missed — the end of a wait, a tool round that ended the turn with
      // no event of its own — the status settles it. `running` is the
      // snapshot's rule too (a turn resumed after an approval runs its tools).
      const rested =
        status === "idle" || status === "halted"
          ? { wait: null, working: false, toolRound: false }
          : status === "running"
            ? { working: true }
            : {};
      return ["running", "queued", "idle", "halted"].includes(status)
        ? { ...next, ...rested, pendingAsk: null, pendingApproval: null, pendingStall: null, pendingCompaction: null }
        : { ...next, ...rested };
    }
    case "settled":
      // The turn came to rest (P9c) — `finished` dims a sub-agent's dot.
      return { ...s, restedAs: e.outcome as SessionSlice["restedAs"] };
    case "agent":
      // Linked into its tree (P9e): sent just after a sub-agent's `added` frame.
      return { ...s, agent: e.info as AgentInfo };
    case "rest":
      // How it stands at rest, read from its log (P9f).
      return { ...s, rest: (e.rest as RestState | null) ?? null };
    case "subtree":
      // Its sub-agents moved (P9e/P9f) — of which the rail keeps the closed list.
      // And what the agents under it spent (X-64): the second figure on the
      // spend chip, re-announced whenever any of them spends.
      return {
        ...s,
        closedAgents: (e.summary as SubtreeSummary).closed ?? [],
        belowUsd: (e.summary as SubtreeSummary).spendUsd ?? 0,
      };
    case "truncation":
      return { ...s, notice: e.message as string, noticeKind: "truncation" };
    case "retrying": {
      // Still working — the session is mid-backoff, not stalled. Saying so keeps
      // an automatic retry from reading as a hang and getting "helpfully" retried
      // by hand on top of the retry already in flight (D-57).
      const secs = Math.max(1, Math.round((e.delayMs as number) / 1000));
      return {
        ...s,
        // No cap on a rate limit (D-95): "retrying 7" rather than "7/3".
        notice: `Provider failed (${e.message as string}) — retrying ${e.attempt as number}${
          typeof e.of === "number" ? `/${e.of}` : ""
        } in ${secs}s…`,
        noticeKind: "retrying",
      };
    }
    case "error":
      return { ...s, notice: e.message as string, noticeKind: "error", working: false, live: null, retryable: Boolean(e.retryable) };
    case "halted":
      return {
        ...s,
        notice: `halted: ${e.reason as string}`,
        noticeKind: "halted",
        working: false,
        live: null,
        retryable: Boolean(e.retryable),
      };
    default:
      return s;
  }
}

/**
 * Does this failure mean the conversation can never be resumed? (X-12)
 *
 * A log recorded before the H-04 fix (2026-07-28) stored streamed
 * `reasoning_details` as several partial blocks plus an orphan signature, and
 * the provider rejects the replayed window with `Invalid signature in thinking
 * block`. The log is append-only and is never rewritten, so no retry and no
 * repair-on-read can help — the history UI has to say so and offer a fresh
 * thread rather than surfacing a raw provider error the user can only re-trigger.
 *
 * Matched on the provider's wording because that is all that reaches the client:
 * the message is relayed through `/chat`'s 409 body, not a typed error code.
 */
export function isUnresumable(message: string): boolean {
  return /invalid signature/i.test(message);
}

/**
 * Does this event mean the branch in view — or what governs it — may have
 * moved without the event saying where (P9b)? `active-leaf` is a rewind from
 * any tab (allowed mid-turn, H-05); `config` is the session adopting a config.
 * Neither carries the **in-view** config id the picker marks as current, so the
 * client re-reads the settled state, which does.
 */
export function needsViewResync(e: WireEvent): boolean {
  return e.type === "active-leaf" || e.type === "config";
}
