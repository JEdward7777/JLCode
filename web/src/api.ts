/**
 * Thin browser client for the JLCode server: POST up (create session, send
 * message, approve/deny, answer, switch mode), SSE down (live session events).
 * The event stream is the same one the session emits (session/types.ts) and
 * persistence projects (D-37) — the UI is just another subscriber (§11).
 *
 * **Every URL here is document-relative** (`"chat"`, never `"/chat"`, X-05a):
 * the page is always the app's root, `<prefix>/`, so a relative URL lands on
 * this JLCode whatever path it is mounted under — a reverse proxy's, or the
 * fleet relay's `/i/<instance>/<pass>/`. `test/prefix-mount.test.ts` scans for
 * a leading slash.
 */

/**
 * An image a tool produced (P8e, D-78j).
 *
 * The **bytes are not here**: `url` is a same-origin route the browser fetches
 * once and caches, so an entry frame stays small enough to ride the multiplexed
 * bus (D-43) to every open tab. `bytes` is the real size, so the block can say
 * what it is loading before it has loaded.
 */
export interface AttachmentView {
  mime: string;
  bytes: number;
  /** What the wire calls it too — the path read, or `<server>/<tool> image n`. */
  name?: string;
  url: string;
}

/** A conversation-tree node as the server ships it (server entryView). The
 *  browser walks these (tree.ts) to render the active branch + sibling arrows. */
export interface EntryView {
  id: string;
  parent: string | null;
  type: "user" | "assistant" | "tool" | "compaction" | "todo" | "model-switch";
  text?: string;
  reasoningText?: string;
  toolCalls?: { id?: string; name: string; arguments: string }[];
  truncated?: boolean;
  finishReason?: string;
  name?: string; // tool
  toolCallId?: string; // tool → the assistant toolCalls entry it answers (X-11)
  content?: string; // tool
  isError?: boolean; // tool
  attachments?: AttachmentView[]; // tool → images, by reference (P8e)
  summary?: string; // compaction
  by?: "agent" | "user"; // todo — who changed the list at this point (X-31)
  configId?: string; // model-switch — the config it names, resolved live (X-56, D-87)
  snapshot?: { name: string; model: string }; // model-switch — what it was at switch time
  inbound?: InboundMeta; // user — sent by another agent, not typed by the person (D-88)
}

/** Who sent a user-side entry, when an agent did (D-88) — mirrors the server's
 *  `InboundMeta`. The transcript draws these as agent cards (P9e). */
export interface InboundMeta {
  id: string;
  /** The sender's agent name (`root`, `agent-2`). */
  from: string;
  /** `process`: one of this thread's background processes ended (P10c) —
   *  `from` is the process id, not an agent. */
  kind: "task" | "message" | "finished" | "question" | "mode" | "process";
}

/** Where a session sits in its agent tree (D-88) — mirrors the server's
 *  `AgentInfo`. Every live thread is a root (`depth` 0); sub-agents hang below. */
export interface AgentInfo {
  name: string;
  depth: number;
  parentSessionId: string | null;
  rootSessionId: string;
}

/** The tree snapshot from GET /session/:id — entries + the viewed leaf. */
export interface LoadedTree {
  conversationId: string | null;
  activeLeaf: string | null;
  entries: EntryView[];
}

/** Token/cost usage carried on a journal llm record (mirrors llm/types Usage). */
export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
}

/** One verbose per-turn record from the debug journal (D-15) — mirrors the
 *  server's DebugRecord. `entryId` links it to the assistant turn that made it. */
export type JournalRecord =
  | {
      kind: "llm";
      ms: number;
      model: string;
      messages: number;
      tools: string[];
      finishReason?: string;
      truncated?: boolean;
      usage?: Usage;
      textPreview?: string;
      reasoningPreview?: string;
      error?: string;
      entryId?: string;
    }
  | {
      kind: "tool";
      ms: number;
      name: string;
      argsPreview: string;
      contentPreview: string;
      /** Named, not carried (P8b) — `shot.png (image/png)`. */
      attachments?: string[];
      isError: boolean;
      entryId?: string;
    }
  | {
      /** Something the loop did that was neither a call nor a tool (D-79) — a
       *  pause, a budget, a decision taken on the agent's behalf. */
      kind: "note";
      message: string;
      entryId?: string;
    };

export type Mode = "ask" | "plan" | "code";
export type ApprovalPolicy = "manual" | "auto-safe" | "full-auto" | "read-only";
/** Compaction trigger modes (D-27, P6c). */
export type TriggerMode = "auto" | "manual" | "suggest" | "cancelable" | "hard";

/** A pre-send compaction decision the loop is paused on (D-27, P6c): `cancelable`
 *  offers Compact/Skip, `hard` offers Compact only. */
export interface CompactionRequest {
  id: string;
  mode: TriggerMode;
  cancelable: boolean;
  prefixTokens: number;
  threshold: number;
  window: number;
}

/** The loop paused because one user message has used its whole budget of model
 *  turns (D-79). Not a failure: every tool call already ran, and Continue resumes
 *  the same turn on `nextBudget`. */
export interface StallRequest {
  id: string;
  rounds: number;
  budget: number;
  nextBudget: number;
}

/** A stalled persistence write the session is stopped on (D-46). Recoverable:
 *  free the disk, then Retry and the queued records land in order. */
export interface PersistenceFault {
  id: string;
  filePath: string;
  message: string;
  pending: number;
  retryFailed?: boolean;
}

/** Guesses this pause can settle, asked once and remembered (D-48). JLCode
 *  presumes an MCP tool writes and that a slashy arg is a path; those guesses
 *  are why it stopped, so it asks while the user is here anyway. */
export interface LearnRequest {
  askWrite?: boolean;
  fields?: { field: string; value: string; escapes?: boolean }[];
  /** Set when the pause exists *only* because the tool is presumed to write. */
  modeBlocked?: string;
}

export interface LearnAnswers {
  writes?: boolean;
  fields?: Record<string, boolean>;
}

/** A tool call paused for approval (D-16). Args are editable before running. */
export interface ApprovalRequest {
  id: string;
  tool: string;
  kind: "read" | "write" | "command" | "meta";
  args: Record<string, unknown>;
  reason: string;
  outOfFence?: { paths: string[]; fields: string[]; suggestedRoot?: string; requiresRoot?: boolean };
  learn?: LearnRequest;
  /** Richer rendering of the pending call — a unified diff for `apply_edits`
   *  and for overwriting a file, the file itself for a create/delete (D-53,
   *  X-23). Read-only: the raw args below it stay the editable truth. */
  preview?: ToolPreview;
}

/** A change to existing files, as a unified diff (D-53). */
export interface ToolPreviewDiff {
  kind: "diff";
  files: {
    path: string;
    patch: string;
    added: number;
    removed: number;
    /** `apply_edits` only — a whole-file write has no anchor sites. */
    sites?: number;
    error?: string;
  }[];
}

/** One whole file, shown as itself — nothing to diff against (X-23). */
export interface ToolPreviewFile {
  kind: "file";
  action: "create" | "overwrite" | "delete";
  path: string;
  body: string;
  /** Size of the whole file/content, not of the capped `body`. */
  lines: number;
  bytes: number;
  omitted?: number;
  note?: string;
  error?: string;
}

/** Bytes about to go to a running process's stdin (D-104) — gated, and shown,
 *  as input to a command rather than a file write (D-105d). */
export interface ToolPreviewStdin {
  kind: "stdin";
  process: string;
  command?: string;
  state?: string;
  body: string;
  bytes: number;
  omitted?: number;
  /** EOF follows the content. */
  close: boolean;
  error?: string;
}

/** A tool's own rendering of a pending call (D-53, X-23). */
export type ToolPreview = ToolPreviewDiff | ToolPreviewFile | ToolPreviewStdin;

/** One MCP server as `GET /mcp` reports it (P7b). */
export interface McpToolStatus {
  name: string;
  mcpName: string;
  description?: string;
  kind: string;
  presumed: boolean;
  alwaysAllow: boolean;
}
export interface McpServerStatus {
  name: string;
  scope: "global" | "workspace";
  state: "connected" | "disabled" | "failed";
  tools: string[];
  toolInfo: McpToolStatus[];
  learned: { pathFields: string[]; notPathFields: string[]; writeTools: string[]; readTools: string[] };
  error?: string;
}
export interface McpStatus {
  enabled: boolean;
  servers: McpServerStatus[];
  problems: string[];
  files: { global: string; workspace: string } | null;
}

/** One field of an ask_user form (D-18). `options` are suggestions only: a
 *  typed answer sits beside them on every question and cannot be withheld, and
 *  a question may be declined unless `required` (D-72). */
export interface AskQuestion {
  header?: string;
  question: string;
  options?: string[];
  multiSelect?: boolean;
  required?: boolean;
}
export interface AskUserRequest {
  id: string;
  questions: AskQuestion[];
  /** A sub-agent asked its parent agent (P9d): the parent's reply answers it,
   *  but the person may answer first. Absent = asked of the person. */
  to?: "parent";
}

/** One answer posted back (D-72). `answer` is the flat rendering; `chosen` /
 *  `typed` / `declined` keep the shape so the tool result can tell a picked
 *  option from a typed reply from "none of these". */
export interface AskAnswer {
  question: string;
  header?: string;
  answer: string;
  chosen?: string[];
  typed?: string;
  declined?: boolean;
}

/** A background command (D-34) — listed, killable, watchdog-watched. */
export interface TaskView {
  id: string;
  command: string;
  startedAt: number;
  status: "running" | "exited" | "killed";
  exitCode?: number | null;
  killReason?: "user" | "stop" | "watchdog" | "timeout" | "agent";
  /** A background process (D-104): it survives a plain Stop, and sends a
   *  notice when it ends (P10c). */
  background?: boolean;
}

/** A read_file wait in progress (X-69c), as the server sends it — mirrors
 *  the server's `WaitView`. `elapsedMs` is how long it had run when sent; the
 *  browser counts on from there with its own clock. */
export interface WaitView {
  /** `process` output, a `file` being appended to, or a file to `appear`. */
  kind: "process" | "file" | "appear";
  /** The process id, or the path as the agent gave it. */
  target: string;
  stream?: "stdout" | "stderr";
  /** `until` then `iuntil`; empty is "for new lines". */
  patterns: { source: string; caseless: boolean }[];
  startedAt: number;
  /** When it gives up (server epoch ms); null for "forever". */
  deadline: number | null;
  elapsedMs: number;
}

/** A message queued for the next turn boundary (D-34). */
export interface QueuedMessage {
  id: string;
  text: string;
  /** Sent by another agent, or a process notice (P10c) — not the person's. */
  inbound?: InboundMeta;
  /** Rides the next turn but opens none (P10c, R3) — what a Stop left. */
  parked?: boolean;
}

/** One row of the shared todo list (X-31). The `id` is stable across rewording,
 *  which is what lets the agent strike an item the user has since edited. */
export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  /** A short outcome hung under the item — "done — commit 6173b82" (D-77). */
  note?: string;
}

/** The settled-state snapshot carried on the SSE `ready` frame and returned by
 *  the action POSTs (see server stateOf). */
export interface SessionState {
  status?: string;
  /** Which conversation this session holds. Present on every settled state, so
   *  the rail knows a session's conversation before its tree is loaded — which
   *  is what keeps LIVE and HISTORY disjoint (X-12). */
  conversationId?: string;
  title?: string | null; // the thread's label (X-09), null until it has one
  mode?: Mode;
  approval?: ApprovalPolicy; // the approval policy (D-08)
  approvalRequest?: ApprovalRequest; // the pending approval request, if any (D-16)
  question?: AskUserRequest; // the pending ask_user form, if any (D-18)
  spendUsd?: number; // this thread's own spend so far, every branch (D-33); agents under it are in subtree.spendUsd
  totalSpendUsd?: number; // own + every agent under it, closed ones included (X-64)
  treeSpendUsd?: number; // the whole tree's spend (D-33, X-64)
  spendCapUsd?: number | null; // this thread's own cap, if set: limits its total (D-33, X-64b)
  capReached?: boolean; // breach → the loop declined the next LLM call (D-33)
  capHit?: CapHit | null; // the cap holding the park — its own or an ancestor's (X-64b)
  ancestorCaps?: string[]; // ancestors whose caps bind it too, nearest first (X-64b)
  tasks?: TaskView[]; // running background commands (D-34)
  wait?: WaitView | null; // a read_file wait in progress (X-69c)
  terminalOpen?: boolean; // its terminal panel is open (X-63); absent when the server has no terminals
  queue?: QueuedMessage[]; // pending queued messages (D-34)
  todos?: TodoItem[]; // the shared todo list, folded from this branch's ops (X-31)
  triggerMode?: TriggerMode; // live compaction trigger mode (D-27, P6c)
  needsCompaction?: boolean; // budget crossed — drives the suggest banner (D-44)
  compactionRequest?: CompactionRequest; // pending pre-send compaction pause (D-27)
  stallRequest?: StallRequest; // the turn used its whole tool-round budget (D-79)
  /** The window compaction measures against and where the number came from
   *  (D-44c/H-06) — `"fallback"` means we are guessing and must say so. */
  contextWindow?: number | null;
  contextThreshold?: number | null; // where compaction fires: window − buffer (D-44)
  contextTokens?: number; // how full it is now; 0 = not measured yet (X-24)
  contextWindowSource?: "config" | "catalog" | "fallback" | null;
  persistenceFault?: PersistenceFault; // a write failed; session stopped on it (D-46)
  retryable?: boolean; // the last turn failed and can be re-sent as-is (D-57)
  // Per-thread model (X-56, D-87). `configId`/`configName`/`model` are what the
  // session holds; a pick made while busy waits in `pendingModelSwitch`; and
  // `modelMissing` is the refusal the branch's next send will hit because its
  // switch names a deleted config — the cue for the inline picker.
  configId?: string;
  configName?: string;
  model?: string;
  pendingModelSwitch?: PendingModelSwitch | null;
  modelMissing?: ModelMissing | null;
  /** The config governing the branch **in view** — what the picker marks
   *  current. Mid-turn `configId` is the running turn's, which may belong to a
   *  sibling the reader left (H-05). Null when that config was deleted. */
  inViewConfigId?: string | null;
  /** Where this session sits in its agent tree (D-88), null outside one. */
  agent?: AgentInfo | null;
  /** How the last turn came to rest, null mid-turn (P9e) — a sub-agent's
   *  "finished" dot. */
  restedAs?: "finished" | "failed" | "stopped" | null;
  /** How it stands at rest, read from its log (P9f): what Wake would do with
   *  it. Null when not at rest. */
  rest?: RestState | null;
  /** Its sub-agents, summed — of which the rail uses the closed list (P9f). */
  subtree?: SubtreeSummary | null;
}

/** P9f, X-56 Q14: cut off mid-turn / owed a reply by another agent / asleep on
 *  its own reply. */
export type RestState = "interrupted" | "owes-reply" | "quiescent";

/** A closed sub-agent, as its parent's rail lists it (P9f). Not loaded, so it
 *  has no session; a click reopens it by `agentId` under its parent. */
export interface ClosedAgent {
  agentId: string;
  name: string;
  conversationId: string;
  /** Agents recorded below it, folded away with it. */
  below: number;
}

/** The spend cap that stopped a thread (X-64b, mirrors the server's
 *  `CapHit`): its holder and that holder's total and cap. */
export interface CapHit {
  holder: string | null;
  holderSessionId: string;
  own: boolean;
  spendUsd: number;
  capUsd: number;
}

/** A session's descendants, summed (mirrors the server's `SubtreeSummary`). */
export interface SubtreeSummary {
  agents: number;
  running: number;
  queued: number;
  waiting: number;
  /** What the agents under it spent, closed ones included (X-64). */
  spendUsd: number;
  closed?: ClosedAgent[];
}

/** What a Wake did, by agent name (P9f). */
export interface WakeReport {
  woken: string[];
  queued: string[];
  asleep: string[];
  busy: string[];
  blocked: string[];
  closed: string[];
}

/** One agent of a tree as its file records it — what history nests (P9f). */
export interface TreeAgent {
  agentId: string;
  parentAgentId: string | null;
  name: string;
  depth: number;
  closed: boolean;
  conversationId: string;
}

/** A model switch picked while the session was busy, written at the next idle
 *  point (X-56 Q4). A second pick replaces it. */
export interface PendingModelSwitch {
  configId: string;
  name: string;
  model: string;
}

/** The thread's switch names a config that no longer exists (X-56 Q2): it
 *  refuses to send rather than substitute. `snapshot` is what it *was*. */
export interface ModelMissing {
  code: "model-config-missing";
  configId: string;
  snapshot: { name: string; model: string };
  message: string;
  /** `deleted`: the thread's own pick is gone. `unbound`: the thread follows
   *  the folder default and this folder has none (D-111). Absent = deleted. */
  reason?: "deleted" | "unbound";
}

/** One key's worth of model configs, as the picker lists them (X-56 Q3). The
 *  key never reaches the browser — `fingerprint` (its last four) is all of it
 *  that does; `current` marks the group of the thread the list was asked for. */
export interface ConfigGroup {
  fingerprint: string;
  current: boolean;
  configs: { id: string; name: string; model: string }[];
}

/** A session event as it arrives over SSE (subset the UI acts on; see session/types.ts). */
export interface WireEvent {
  type: string;
  [k: string]: unknown;
}

/** A live session's roster entry on the multiplexed bus (D-43): identity + its
 *  current settled state, enough to draw a rail badge without loading the tree. */
export interface SessionDescriptor {
  id: string;
  model: string;
  /** Where it sits in its agent tree (D-88). Null on a sub-agent's `added`
   *  frame — it is linked a beat later, and an `agent` event says where. */
  agent?: AgentInfo | null;
  /** The reply being streamed, as far as it has got; null when none is. */
  live?: { parent: string | null; text: string; reasoning: string } | null;
  state: SessionState;
}

/** A frame on the multiplexed `/events` stream (D-43). */
export type BusFrame =
  | { type: "roster"; sessions: SessionDescriptor[] }
  | { type: "session-added"; session: SessionDescriptor }
  | { type: "session-removed"; sessionId: string }
  /** The person exited its shell (X-63): the terminal's panel closes. */
  | { type: "terminal-closed"; sessionId: string }
  | { type: "session-event"; sessionId: string; event: WireEvent };

/** A row in the persisted history (X-12). Rows come from `index.jsonl`, so this
 *  is everything known about a thread without opening it: no entry count, no
 *  spend. `title` is absent on threads whose first exchange predates X-09. */
export interface ConversationRow {
  id: string;
  workingDir: string;
  createdAt: string;
  title?: string;
  /** The thread has sub-agents, which history nests under it (P9f). */
  agents?: boolean;
}

/** A conversation read from disk (X-12) — the peek's source. Distinct from
 *  `loadTree`, which reads a *live* session; nothing here implies a session. */
export interface LoadedConversation {
  id: string;
  activeLeaf: string | null;
  entries: EntryView[];
  /** The thread's own name — a sub-agent's is its agent name (D-88). */
  title?: string;
  /** Its root's history row, and whether that root is deleted (X-12b) — what a
   *  pasted link builds a peek's header from (X-50(1), D-115). Absent on a
   *  thread with no index row. */
  row?: ConversationRow & { deleted: boolean };
}

/** History for a directory (D-09). Defaults to the server's workspace; `"all"`
 *  crosses projects. Newest first, by `createdAt`. */
export async function listConversations(dir?: "all"): Promise<ConversationRow[]> {
  const res = await fetch(dir === "all" ? "conversations?dir=all" : "conversations");
  if (!res.ok) return [];
  return ((await res.json()) as { conversations?: ConversationRow[] }).conversations ?? [];
}

/** Load a persisted conversation for a read-only peek (X-12). Creates nothing —
 *  no session, no rail card; the session is materialized by the first message. */
export async function loadConversation(id: string): Promise<LoadedConversation> {
  // Encoded: a pasted link (X-50(1)) puts a stranger's string here.
  const res = await fetch(`conversation/${encodeURIComponent(id)}`);
  if (!res.ok) {
    // An `ApiError`, so a linked peek can tell "no such conversation" (404, a
    // miss) from a failure worth retrying (X-50(1)).
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(err.error ?? `could not load conversation (${res.status})`, res.status, err);
  }
  const data = (await res.json()) as {
    id: string;
    activeLeaf?: string | null;
    entries?: EntryView[];
    title?: string;
    row?: ConversationRow & { deleted: boolean };
  };
  return {
    id: data.id,
    activeLeaf: data.activeLeaf ?? null,
    entries: data.entries ?? [],
    ...(data.title !== undefined ? { title: data.title } : {}),
    ...(data.row ? { row: data.row } : {}),
  };
}

/** Rename a thread from its history row (X-12b). Addressed by *conversation*, so
 *  a thread nobody has open can still be named; the server routes through a live
 *  session when one holds it, so the rail card can't go stale. */
export async function renameConversation(id: string, title: string): Promise<void> {
  await postJson(`conversation/${id}/title`, { title });
}

/** Remove a thread from the history list (X-12b). The server masks it with a
 *  reversible flag in the index rather than unlinking anything, so the files
 *  stay on disk and recovery by id keeps working. */
export async function deleteConversation(id: string): Promise<void> {
  const res = await fetch(`conversation/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `could not delete conversation (${res.status})`);
  }
}

/** Create a fresh live session; returns its id. */
export async function createSession(): Promise<string> {
  const res = await fetch("session", { method: "POST" });
  if (!res.ok) throw new Error(`could not create session (${res.status})`);
  return (await res.json()).sessionId as string;
}

/** Close a session (D-43): the server hard-stops it and drops it from the bag,
 *  so it no longer appears in the roster. The conversation stays on disk. */
export async function closeSession(id: string): Promise<void> {
  await postJson(`session/${id}/close`, {});
}

/** The pull-out terminal (X-63): its stream, which starts the shell and carries
 *  the size to open it at, and what goes up. A POST that never answers would
 *  hold up every key behind it, so typing gives up after a while. */
export function terminalUrl(id: string, size: { cols: number; rows: number }): string {
  return `session/${id}/terminal?cols=${size.cols}&rows=${size.rows}`;
}
export async function sendTerminalInput(id: string, data: string): Promise<void> {
  await postJson(`session/${id}/terminal/input`, { data }, AbortSignal.timeout(15_000));
}
export async function resizeTerminal(id: string, size: { cols: number; rows: number }): Promise<void> {
  await postJson(`session/${id}/terminal/resize`, { cols: size.cols, rows: size.rows });
}
/** Have the server remember whether the thread's panel is open. */
export async function setTerminalShown(id: string, open: boolean): Promise<void> {
  await postJson(`session/${id}/terminal/shown`, { open });
}

/** Reopen a closed sub-agent under its live parent (P9f). Resolves to the
 *  reopened session's id. */
export async function reopenAgent(parentId: string, agentId: string): Promise<string> {
  const body = (await postJson(`session/${parentId}/agent/${encodeURIComponent(agentId)}/reopen`, {})) as { sessionId: string };
  return body.sessionId;
}

/** Wake this session's subtree (P9f): interrupted and owing agents resume. */
export async function wakeSession(id: string): Promise<WakeReport> {
  const body = (await postJson(`session/${id}/wake`, {})) as { wake: WakeReport };
  return body.wake;
}

/** Bring a history thread back live without sending anything (P9f) — its open
 *  sub-agents load with it, at rest. Resolves to the session id. */
export async function openConversation(id: string): Promise<string> {
  const body = (await postJson(`conversation/${encodeURIComponent(id)}/open`, {})) as { sessionId: string };
  return body.sessionId;
}

/** A history thread's agents (P9f), for nesting under its row. */
export async function listTreeAgents(id: string): Promise<TreeAgent[]> {
  const res = await fetch(`conversation/${encodeURIComponent(id)}/agents`);
  if (!res.ok) throw new Error(`agents: ${res.status}`);
  return ((await res.json()) as { agents: TreeAgent[] }).agents;
}

/** The bus's re-open backoff (X-05a): 1 s doubling to a 30 s cap, ±20 % jitter. */
export const BUS_RETRY = { firstMs: 1_000, capMs: 30_000, jitter: 0.2 } as const;

/** How long to wait before re-open attempt `attempt` (0 = the first after a
 *  failure). Jittered so a fleet of tabs that lost one instance together do not
 *  come back in lock-step. */
export function busRetryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(BUS_RETRY.capMs, BUS_RETRY.firstMs * 2 ** attempt);
  return Math.round(base * (1 + BUS_RETRY.jitter * (2 * random() - 1)));
}

/** `EventSource.CLOSED` — a literal, so the bus logic also runs where there is no
 *  global `EventSource` (the tests inject one). */
const ES_CLOSED = 2;

/** The slice of `EventSource` the bus uses; the browser's own satisfies it. */
export interface BusSource {
  readonly readyState: number;
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  close(): void;
}

export interface BusDeps {
  open: (url: string) => BusSource;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: any) => void;
  random: () => number;
}

const browserBusDeps = (): BusDeps => ({
  open: (url) => new EventSource(url),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h),
  random: Math.random,
});

/** Subscribe to the instance's multiplexed event stream (D-43): all sessions'
 *  events tagged with sessionId, plus roster/added/removed lifecycle frames.
 *
 *  **Re-opened when the browser gives up (X-05a).** An `EventSource` retries a
 *  stream that dropped mid-way, but one that got an HTTP error — the fleet
 *  relay's `502` while an instance is offline, a `403`, a restarting `serve`
 *  answering nothing — goes to `CLOSED` and is never retried, which used to leave
 *  the bus dead until a manual reload. So on `CLOSED` a fresh one is opened after
 *  `busRetryDelay`, reset by a successful `open`. `onDown` fires on every error;
 *  nothing here says "connected" — the caller learns that from the first
 *  `roster` frame, so the indication stays truthful while retries fail.
 *  Returns a handle whose `close` also cancels a pending re-open. */
export function openBus(
  onFrame: (f: BusFrame) => void,
  onDown: () => void = () => {},
  deps: BusDeps = browserBusDeps(),
): { close(): void } {
  let es: BusSource | null = null;
  let timer: unknown = null;
  let attempt = 0;
  let closed = false;
  const open = () => {
    timer = null;
    const src = deps.open("events");
    es = src;
    src.onopen = () => {
      attempt = 0;
    };
    src.onmessage = (ev) => {
      try {
        onFrame(JSON.parse(ev.data) as BusFrame);
      } catch {
        /* ignore malformed frame */
      }
    };
    src.onerror = () => {
      if (closed || es !== src) return;
      onDown();
      if (src.readyState !== ES_CLOSED) return; // the browser is retrying this one itself
      src.close();
      es = null;
      timer = deps.setTimeout(open, busRetryDelay(attempt++, deps.random));
    };
  };
  open();
  return {
    close() {
      closed = true;
      if (timer !== null) deps.clearTimeout(timer);
      timer = null;
      es?.close();
      es = null;
    },
  };
}

/**
 * `open` something that holds a connection, for as long as the page is the one
 * on show. A page that was left may be kept whole for the Back button, its
 * streams still connected; a browser allows six to one server, so a few such
 * pages and nothing gets through any more. Closed on leaving, then, and opened
 * again should the page come back.
 */
export function whileOnPage(open: () => { close(): void }, page: Pick<Window, "addEventListener" | "removeEventListener"> = window): { close(): void } {
  let it: { close(): void } | null = open();
  const leave = () => {
    it?.close();
    it = null;
  };
  const back = (e: PageTransitionEvent) => {
    if (e.persisted) it ??= open();
  };
  page.addEventListener("pagehide", leave);
  page.addEventListener("pageshow", back);
  return {
    close() {
      page.removeEventListener("pagehide", leave);
      page.removeEventListener("pageshow", back);
      leave();
    },
  };
}

/** Load a live session's tree (entries + active leaf + conversation id) so a
 *  reload/deep-link shows history and the branch arrows can be drawn (D-17). */
export async function loadTree(id: string): Promise<LoadedTree> {
  const res = await fetch(`session/${id}`);
  // Not "an empty thread": that would wipe the one on screen.
  if (!res.ok) throw new Error(`could not load the thread (${res.status})`);
  const data = (await res.json()) as {
    conversationId?: string;
    activeLeaf?: string | null;
    entries?: EntryView[];
  };
  return {
    conversationId: data.conversationId ?? null,
    activeLeaf: data.activeLeaf ?? null,
    entries: data.entries ?? [],
  };
}

/** A refused request, with the body it was refused with. The message is the
 *  server's `error` line, so callers that only ever showed `.message` see what
 *  they always did; `body` is for the refusals a caller acts on by `code` — a
 *  cross-key switch (the confirm needs both fingerprints) and a deleted model
 *  config (the inline picker), X-56. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The deleted-config refusal a send/retry/edit/compact came back with, if
 *  that is what this error is (X-56, D-87) — keyed off `code`, never the text. */
export function modelMissingOf(err: unknown): ModelMissing | null {
  if (!(err instanceof ApiError) || err.body.code !== "model-config-missing") return null;
  const b = err.body as Partial<ModelMissing> & { error?: string };
  if (typeof b.configId !== "string" || !b.snapshot) return null;
  return {
    code: "model-config-missing",
    configId: b.configId,
    snapshot: b.snapshot,
    message: b.message ?? b.error ?? err.message,
    ...(b.reason === "unbound" ? { reason: "unbound" as const } : {}),
  };
}

/** A send found the session busy and queueing the text failed too: nothing
 *  reached the server, so the caller gives the text back. */
export class QueueFallbackError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "QueueFallbackError";
  }
}

/** Did a send find the session busy (a 409 with `code: "busy"`)? */
export function isBusyRefusal(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.body.code === "busy";
}

/**
 * Send, or queue if the session turned busy in the meantime (P10c review R1).
 * A pane with only background processes offers Send, and a process's notice
 * can open a turn between the render and the POST. Then `/chat` refuses with
 * "busy", and the text — already cleared from the composer — is queued instead
 * of lost. A failed queue throws `QueueFallbackError` (the caller gives the
 * text back); any other error is rethrown as it was.
 */
export async function sendOrQueue(
  id: string,
  text: string,
  opts: { conversationId?: string } = {},
  deps: { send: typeof sendChat; queue: (id: string, text: string) => Promise<void> } = { send: sendChat, queue: queueMessage },
): Promise<{ sessionId: string; queued: boolean }> {
  try {
    return { ...(await deps.send(id, text, opts)), queued: false };
  } catch (err) {
    if (!isBusyRefusal(err)) throw err;
    // The refusal names the session that is busy: it can be a live one the
    // server attached to by conversation, not `id` (P10c review R2).
    const named = (err as ApiError).body.sessionId;
    const target = typeof named === "string" && named !== "" ? named : id;
    try {
      await deps.queue(target, text);
    } catch (qErr) {
      throw new QueueFallbackError(qErr);
    }
    return { sessionId: target, queued: true };
  }
}

async function postJson(url: string, body: unknown, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(err.error ?? `request failed (${res.status})`, res.status, err);
  }
  return res.json().catch(() => ({}));
}

/** Send a user message. Deltas arrive over SSE; this resolves at turn end.
 *
 *  `conversationId` is the revival fallback (X-12): when the session id misses —
 *  a peek being promoted, or a stale tab whose session died with a previous
 *  process — the server attaches to a live session on that conversation or
 *  resumes it from disk. `leaf` continues a chosen branch instead of the
 *  persisted one. Returns the session actually used, which is *not* necessarily
 *  the id passed in. */
export async function sendChat(
  id: string | null,
  text: string,
  opts: { conversationId?: string; leaf?: string | null } = {},
): Promise<{ sessionId: string }> {
  const body = await postJson("chat", {
    ...(id ? { sessionId: id } : {}),
    ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
    ...(opts.leaf ? { leaf: opts.leaf } : {}),
    text,
  });
  return { sessionId: body.sessionId as string };
}

/** Resolve a pending approval (D-16): approve/deny, optionally with edited args
 *  and an out-of-fence root decision (D-19). */
export async function approve(
  id: string,
  decision: {
    /** The request on the card that was clicked (X-21): the server refuses the
     *  decision if something else is pending by the time it arrives. */
    requestId: string;
    approve: boolean;
    editedArgs?: Record<string, unknown>;
    addRoot?: boolean | string;
    reason?: string;
    /** Composer text typed while the card was up (D-51) — appended to the
     *  transcript as a user message once the tool batch settles. */
    note?: string;
    /** Answers to the questions the pause carried (D-48) — kept even on a deny. */
    learned?: LearnAnswers;
  },
): Promise<void> {
  await postJson(`session/${id}/approve`, decision);
}

/** Per-instance identity from GET /config: which config is selected and, since
 *  X-10, which workspace this server was launched in. */
export interface InstanceConfig {
  /** False when this folder has no model config (D-111) — name/model are null. */
  configured?: boolean;
  name: string | null;
  model: string | null;
  workingDir?: string;
  homeDir?: string;
}

/** The instance's config + workspace. Fetched once on load; `serve` is pinned to
 *  the directory it was launched in, so this doesn't change under us. */
export async function fetchConfig(): Promise<InstanceConfig | null> {
  const res = await fetch("config");
  if (!res.ok) return null;
  return (await res.json()) as InstanceConfig;
}

/** MCP server status for the panel (P7b) — read-only; settings files are the
 *  source of truth and are edited by hand or via `jlcode mcp`. */
export async function fetchMcpStatus(): Promise<McpStatus> {
  const res = await fetch("mcp");
  if (!res.ok) throw new Error(`request failed (${res.status})`);
  return (await res.json()) as McpStatus;
}

/** Rename the thread (X-09). The auto-title runs once after the first exchange;
 *  this is the hand-edit, and it pins — auto never overwrites it. */
export async function setTitle(id: string, title: string): Promise<void> {
  await postJson(`session/${id}/title`, { title });
}

/** Answer a pending ask_user (D-18): a single string, or per-question answers.
 *  `requestId` names the question on the card, as in `approve` (X-21). */
export async function answer(id: string, requestId: string, payload: string | AskAnswer[]): Promise<void> {
  await postJson(`session/${id}/answer`, {
    requestId,
    ...(typeof payload === "string" ? { text: payload } : { answers: payload }),
  });
}

/** Switch capability mode and/or approval policy for the session (D-07/D-08). */
export async function setMode(id: string, patch: { mode?: Mode; approval?: ApprovalPolicy }): Promise<void> {
  await postJson(`session/${id}/mode`, patch);
}

/** Switch the live compaction trigger mode (D-27, P6c); persisted as the config
 *  default like mode/approval. */
export async function setTriggerMode(id: string, mode: TriggerMode): Promise<void> {
  await postJson(`session/${id}/trigger-mode`, { mode });
}

/** Compaction control (D-27, P6c): resolve a pending pre-send pause (`skip:true`
 *  skips a cancelable pause), or compact on demand (manual/suggest "Compact now"). */
export async function compact(id: string, opts: { skip?: boolean } = {}): Promise<void> {
  await postJson(`session/${id}/compact`, opts);
}

/** Resume a turn paused on the tool-round budget (D-79) — the Continue button.
 *  The budget doubles and the loop picks up where it paused. `dontAskAgain`
 *  (P9d, D-89) also switches the pause off for this thread and its sub-agents. */
export async function continueRun(id: string, opts: { dontAskAgain?: boolean } = {}): Promise<void> {
  await postJson(`session/${id}/continue`, opts.dontAskAgain ? { dontAskAgain: true } : {});
}

/** Recover from a stalled persistence write (D-46): retry the queued records, or
 *  `discard: true` to give up on them and accept the loss. Returns the settled
 *  state — `recovered: false` means it failed again and the session stays paused. */
export async function resolvePersistence(
  id: string,
  opts: { discard?: boolean } = {},
): Promise<SessionState & { recovered?: boolean; discarded?: number }> {
  return (await postJson(`session/${id}/persistence`, opts)) as SessionState & {
    recovered?: boolean;
    discarded?: number;
  };
}

/** Set / raise / clear a thread's own spend cap in USD (D-33): it limits that
 *  thread plus every agent under it (X-64b). null clears it. */
export async function setCap(id: string, capUsd: number | null): Promise<void> {
  await postJson(`session/${id}/cap`, { capUsd });
}

/** Global stop (D-34): "hard" aborts the LLM + kills foreground commands +
 *  clears the queue; "soft" lets running commands finish but takes no further
 *  LLM turn. Background processes survive both (D-104); `killProcesses` is
 *  "Stop and kill processes" (P10b/P10c) — the hard Stop on a working session,
 *  and on every session below it, plus every background process. */
export async function stopSession(id: string, scope: "hard" | "soft", opts: { killProcesses?: boolean } = {}): Promise<void> {
  await postJson(`session/${id}/stop`, opts.killProcesses ? { scope, killProcesses: true } : { scope });
}

/** The session's settled state, pauses included — what to believe when a POST
 *  failed and the local copy can no longer be trusted (X-21/D-57). Distinct from
 *  `loadTree`'s `GET /session/:id`, which answers with the tree and no pause. */
export async function fetchSessionState(id: string): Promise<SessionState> {
  const res = await fetch(`session/${id}/state`);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `request failed (${res.status})`);
  }
  return (await res.json()) as SessionState;
}

/** Re-attempt the current turn (D-57) — after a failure, after the breaker
 *  tripped, or against a request that has gone quiet. Appends nothing to the
 *  conversation: the same prefix is simply sent again. */
export async function retryTurn(id: string): Promise<SessionState> {
  return (await postJson(`session/${id}/retry`, {})) as SessionState;
}

/** Kill one background task (D-34). */
export async function killTask(id: string, taskId: string): Promise<void> {
  await postJson(`session/${id}/task/${taskId}/kill`, {});
}

/** Queue a message for the next turn boundary (D-34). */
export async function queueMessage(id: string, text: string): Promise<void> {
  await postJson(`session/${id}/queue`, { text });
}

/** Commit the todo list as the user left it (X-31). Sent when they leave edit
 *  mode, not per keystroke: the whole list is the unit, and the server turns an
 *  actual change into the queued nudge that tells the agent to re-read. */
export async function setTodos(
  id: string,
  // An omitted `note` keeps whatever note the item already carries, server-side.
  items: { id?: string; text: string; done: boolean; note?: string }[],
): Promise<void> {
  const res = await fetch(`session/${id}/todos`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `request failed (${res.status})`);
  }
}

/** Replace the whole pending queue — the edit/cancel affordance (D-34). */
export async function setQueue(id: string, queue: { text: string }[]): Promise<void> {
  await postJson(`session/${id}/queue`, { queue });
}

/** Switch the active branch: point the active leaf at an existing entry (D-10).
 *  Answers with the settled state, which now names the branch's model (D-87). */
export async function rewind(id: string, entryId: string): Promise<SessionState> {
  return (await postJson(`session/${id}/rewind`, { entryId })) as SessionState;
}

/** Every model config, grouped by key, the thread's own group first (X-56 Q3),
 *  plus the config the branch in view will run next — the picker's one source
 *  of truth for "current" (the binding read fresh, or the switch's id). */
export async function fetchConfigs(sessionId: string): Promise<{ groups: ConfigGroup[]; currentConfigId: string | null }> {
  const res = await fetch(`configs?session=${encodeURIComponent(sessionId)}`);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(err.error ?? `request failed (${res.status})`, res.status, err);
  }
  const body = (await res.json()) as { groups: ConfigGroup[]; currentConfigId?: string | null };
  return { groups: body.groups, currentConfigId: body.currentConfigId ?? null };
}

/** Switch the thread's model (X-56, D-87). `applied` = written now; `pending` =
 *  the session was busy and it lands at the next idle point. A pick under
 *  another key throws an {@link ApiError} with `code: "cross-key"` and both
 *  fingerprints unless `acknowledgeKeyChange` says the person confirmed it. */
export async function switchModel(
  id: string,
  configId: string,
  /** A confirmed key change, carrying the "from" fingerprint the confirm
   *  showed (null = unknown key). The server refuses it as `cross-key` again if
   *  the thread's key is no longer that one. */
  acknowledged?: { expectFrom: string | null },
): Promise<SessionState & { switch: "applied" | "pending" }> {
  return await postJson(`session/${id}/model`, {
    configId,
    ...(acknowledged ? { acknowledgeKeyChange: true, expectFrom: acknowledged.expectFrom } : {}),
  });
}

/** Cancel a pick made while busy (X-57). `cancelled` false is not an error:
 *  the pick may have landed or been dropped already — the state says which
 *  model the branch in view now runs. */
export async function cancelPendingModel(id: string): Promise<SessionState & { cancelled: boolean }> {
  const res = await fetch(`session/${id}/model/pending`, { method: "DELETE" });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(err.error ?? `request failed (${res.status})`, res.status, err);
  }
  return await res.json();
}

/** Pencil-edit a message: fork a sibling with new text and run a turn (D-17). */
export async function editFork(id: string, entryId: string, text: string): Promise<void> {
  await postJson(`session/${id}/edit`, { entryId, text });
}

/** The verbose debug journal for a conversation — the "Halp!" record (D-15). */
export async function fetchJournal(conversationId: string): Promise<JournalRecord[]> {
  const res = await fetch(`conversation/${conversationId}/journal`);
  if (!res.ok) return [];
  const data = (await res.json()) as { records?: JournalRecord[] };
  return data.records ?? [];
}

// ---- The model manager (X-62, D-110). Keys never come back from these; a key
// goes *out* only inside a write's `key: {mode: "new", value}`.

/** One editable field, as the server describes it (src/config/fields.ts). */
export interface FieldSpec {
  key: string;
  label: string;
  help: string;
  type: "text" | "textarea" | "model" | "int" | "number" | "bool" | "tristate" | "enum" | "multi" | "json";
  advanced: boolean;
  section?: string;
  options?: string[];
  required?: boolean;
  min?: number;
  defaultHint?: string;
}

export type FieldValue = string | number | boolean | string[] | Record<string, unknown> | null;

export interface ManagedConfig {
  id: string;
  values: Record<string, FieldValue>;
  fingerprint: string;
  keyGroup: number;
  sharedWith: number;
  folderDefault: boolean;
  pinned: boolean;
  updatedAt: string;
}

export type KeyChoice =
  | { mode: "keep" }
  | { mode: "copy"; fromId: string }
  | { mode: "new"; value: string; rotate?: boolean };

export interface CatalogModel {
  id: string;
  name?: string;
  contextLength?: number;
  promptPerMTok?: number;
  completionPerMTok?: number;
  images: "yes" | "no" | "unknown";
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(typeof body["error"] === "string" ? body["error"] : `request failed (${res.status})`, res.status, body);
  return body as T;
}

export async function fetchConfigFields(): Promise<FieldSpec[]> {
  return (await jsonOrThrow<{ fields: FieldSpec[] }>(await fetch("model-config-fields"))).fields;
}

export async function fetchManagedConfigs(): Promise<{ configs: ManagedConfig[]; workingDir: string }> {
  return await jsonOrThrow(await fetch("model-configs"));
}

export async function fetchModelCatalog(): Promise<{ models: CatalogModel[]; fetchedAt: string | null; error?: string }> {
  return await jsonOrThrow(await fetch("model-catalog"));
}

const sendJson = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
});

/** Create a config (blank or a clone). Field problems come back as an
 *  {@link ApiError} whose body has `fieldErrors`. */
export async function createManagedConfig(values: Record<string, FieldValue>, key: KeyChoice): Promise<ManagedConfig> {
  return (await jsonOrThrow<{ config: ManagedConfig }>(await fetch("model-configs", sendJson("POST", { values, key })))).config;
}

export async function updateManagedConfig(
  id: string,
  values: Record<string, FieldValue>,
  key: KeyChoice,
): Promise<{ config: ManagedConfig; rotated: number }> {
  return await jsonOrThrow(await fetch(`model-configs/${encodeURIComponent(id)}`, sendJson("PUT", { values, key })));
}

export async function deleteManagedConfig(id: string, newDefaultId?: string): Promise<void> {
  const q = newDefaultId ? `?newDefault=${encodeURIComponent(newDefaultId)}` : "";
  await jsonOrThrow(await fetch(`model-configs/${encodeURIComponent(id)}${q}`, sendJson("DELETE")));
}

export async function setManagedDefault(id: string): Promise<void> {
  await jsonOrThrow(await fetch(`model-configs/${encodeURIComponent(id)}/default`, sendJson("POST")));
}
