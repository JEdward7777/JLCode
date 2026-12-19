/**
 * Tool abstraction. A Tool declares its JSON schema for the model, a capability
 * `kind` (for the mode gate, Phase 3b), whether it `mutates` state (for approval
 * policies), and an `execute` that runs against a sandboxed context.
 */
import type { Mode } from "../config/types.js";
import type { ToolDef } from "../llm/types.js";
import type { Sandbox } from "./sandbox.js";
import type { TaskRegistry } from "./task-registry.js";
import type { FileFollowMemory } from "./file-follow.js";
import type { TodoAccess } from "../conversation/todos.js";
import type { Attachment, SharedFile } from "../conversation/types.js";

/** Capability class, used by the Ask/Plan/Code mode gate. */
export type ToolKind = "read" | "write" | "command" | "meta";

export interface ToolResult {
  content: string;
  isError?: boolean;
  /** Bytes the tool produced that are not text — an image the model can look at
   *  (P8b). Additive: `content` still says everything a text-only consumer needs,
   *  because the wire forbids non-text in a tool message anyway (D-78a). */
  attachments?: Attachment[];
  /** Files the tool made viewable in the browser *without* sending their bytes
   *  to the model (X-43, D-83). Carried onto the entry, where the server's
   *  `/conversation/:id/file/:token/:index` route resolves them again. */
  files?: SharedFile[];
}

/**
 * What the agent tools may ask of the tree the calling session belongs to
 * (X-56, D-88). Supplied by the Session, which knows who is calling; a session
 * outside any coordinator has none, and the tools say so. Each call either
 * returns the text the model reads or throws an `Error` whose message is the
 * refusal — the depth limit, a model on another key, an unknown recipient.
 */
export interface AgentAccess {
  spawn(task: string, model?: string, mode?: Mode): Promise<string>;
  send(to: string, text: string): string;
  listModels(): string;
  /** The caller's own sub-agents and how each stands (P9f). */
  listAgents(showClosed: boolean): string;
  /** Close one of the caller's own sub-agents (P9f). */
  closeAgent(name: string): string;
  /** Wake the caller's tree — the root's alone (P9f). */
  wakeAgents(): string;
  /** Change one of the caller's own sub-agents' mode (P9f2, X-58). */
  setAgentMode(name: string, mode: Mode): string;
}

/**
 * What can cut a running tool call short (X-69). Built for `read_file`'s
 * waits, kept general so any tool that blocks — a later background wait, a
 * file wait — can take the same two signals. A tool that ignores them is
 * simply not interruptible, which is every tool that finishes on its own.
 */
export interface ToolInterrupts {
  /** Aborted when a Stop (either scope) reaches the session while the call
   *  runs: the turn is ending, so nothing should keep it waiting. */
  stop: AbortSignal;
  /** Who sent a message that is already queued for the next model call
   *  (D-52) — one that arrived earlier in this batch — or `undefined`. */
  inboundWaiting(): string | undefined;
  /** Hear of the next message to arrive for the session while the call runs:
   *  a person's queued text, a sub-agent's message (D-88), another process's
   *  completion notice. The listener gets the sender, in words ("the user",
   *  "agent-2", "process task_…"). Never called synchronously. Returns the
   *  unsubscribe. Machine-written notes (X-31's todo nudge) do not count. */
  onInbound(listener: (from: string) => void): () => void;
}

/**
 * A wait in progress, as the pane's status line shows it (X-69c): what is
 * waited on, for what, since when and until when. Plain data — the tool says
 * what it is doing; the Session decides who hears of it.
 */
export interface WaitStatus {
  /** `process`: a background process's output. `file`: a file being
   *  appended to. `appear`: a file that does not exist yet. */
  kind: "process" | "file" | "appear";
  /** The process id, or the path as the agent gave it. */
  target: string;
  /** A process stream other than the default interleaved one. */
  stream?: "stdout" | "stderr";
  /** `until` then `iuntil`, as given; empty is "for new lines". */
  patterns: { source: string; caseless: boolean }[];
  /** When the call began (epoch ms): a file that appears partway through
   *  keeps counting from here. */
  startedAt: number;
  /** When it gives up (epoch ms); null for `"forever"`. */
  deadline: number | null;
}

/** The handle `onWait` returns: a change of phase (the file appeared), and
 *  the end. Both are safe to call late or twice. */
export interface WaitNotice {
  update(status: WaitStatus): void;
  end(): void;
}

export interface ToolContext {
  sandbox: Sandbox;
  /** Tell the person a wait is in progress (X-69c). Called once a wait has
   *  actually started blocking — never for a one-check search. Absent, waits
   *  work the same and nobody is told. */
  onWait?: (status: WaitStatus) => WaitNotice;
  /** Stop and inbound-message interrupts for a call that blocks (X-69). The
   *  Session supplies them per call; absent, a wait ends only on its own
   *  terms. */
  interrupts?: ToolInterrupts;
  /** The calling session's agent tree (D-88), for the agent tools. */
  agents?: AgentAccess;
  /** Background-task registry (D-34) — long-running commands register here so
   *  they can be listed, killed, and watchdog-watched. */
  tasks?: TaskRegistry;
  /** What reads have shown of the files this conversation has waited on
   *  (X-69b) — the skipped-lines note and the rest of a line shown in part.
   *  Absent, a file wait works but remembers nothing past itself. */
  files?: FileFollowMemory;
  /** The shared todo list (X-31). Supplied by the Session, which owns the branch
   *  the operations are appended to and the read barrier over writes. */
  todos?: TodoAccess;
  /** Whether this session's model accepts images (P8e). Native tools take the
   *  same answer at construction, because `read_file` states it in its own
   *  *description* and the two must not disagree (X-33) — but a bridged MCP tool
   *  is built once per instance and shared by every session, so for those the
   *  answer can only arrive with the call. */
  acceptsImages?: boolean;
  /** The conversation this call belongs to (X-43). `file_url` needs it because
   *  a URL is minted *during* execution, before the entry it will live on has an
   *  id — ids are assigned at append time, so a tool cannot address its own
   *  result the way `entryView` addresses an attachment. */
  conversationId?: string;
}

/** A flattened argument field and its value (jq-style name — D-47d). */
export interface PathCandidate {
  field: string;
  value: string;
}

/** Which args of a call to fence, and which the user has never classified. */
export interface ClassifiedPaths {
  paths: PathCandidate[];
  unknown: PathCandidate[];
}

/**
 * A change to existing files, shown as a unified diff (D-53). Computed from the
 * *pending* call, so a batch that cannot apply reports its reason on the card
 * rather than after the user approves it.
 */
export interface DiffPreview {
  kind: "diff";
  files: {
    path: string;
    /** Unified-diff body (`@@` hunks), already trimmed for display. */
    patch: string;
    added: number;
    removed: number;
    /** How many anchor sites this file's edits touch — `apply_edits` only; a
     *  whole-file write has no such notion, so it omits the field. */
    sites?: number;
    /** Why this file couldn't be planned — shown instead of a diff. */
    error?: string;
  }[];
}

/**
 * One whole file, shown as itself (X-23). A diff is the honest framing only when
 * there is something to diff *against*: creating a file has no left-hand side
 * (a full-body `+` wall marks every line as changed, which is decoration, not
 * information) and deleting one has no right-hand side.
 */
export interface FilePreview {
  kind: "file";
  /** What is about to happen to it — the card's framing. */
  action: "create" | "overwrite" | "delete";
  path: string;
  /** The text to show, already capped. Empty when there is nothing to show. */
  body: string;
  /** Size of the **whole** file/content, not of the capped `body`. */
  lines: number;
  bytes: number;
  /** Lines of `lines` the cap withheld, if any. */
  omitted?: number;
  /** A caveat about the preview itself — why it isn't a diff, say. */
  note?: string;
  /** Why there is no body at all (missing, unreadable, not a regular file). */
  error?: string;
}

/**
 * Bytes about to go to a running process's stdin (D-104): `write_file(process:)`
 * on the approval card. It must read as input to a command — which is how it is
 * gated (D-105d) — not as a file write.
 */
export interface StdinPreview {
  kind: "stdin";
  process: string;
  /** The command the process is running, when the id is known. */
  command?: string;
  /** "running", "exited 0", … — when the id is known. */
  state?: string;
  /** Exactly what will be written, already capped for display. */
  body: string;
  bytes: number;
  /** Lines of the content the cap withheld, if any. */
  omitted?: number;
  /** `close: true` — EOF follows the content. */
  close: boolean;
  /** Why this write will fail (unknown id, ended process). */
  error?: string;
}

/** What a tool can show at an approval pause beyond its raw args (D-53, X-23). */
export type ToolPreview = DiffPreview | FilePreview | StdinPreview;

export interface Tool {
  name: string;
  kind: ToolKind;
  /** Does this change state (→ subject to approval policies)? */
  mutates: boolean;
  /** Names of args that are file paths, fence-checked before execution (D-19). */
  pathArgs?: string[];
  /** When `args.process` is set the tool works on a process and ignores its
   *  path args (D-104), so the fence skips them — no approval prompt for a path
   *  nothing will touch (R1 G9: `read_file`, `write_file`, `delete_file`).
   *  `"processes"` is `list_dir`'s form: `processes: true` lists processes and
   *  ignores `path`. See `onProcess`. */
  processAware?: boolean | "processes";
  /**
   * How the mode gate treats a call on a process (D-105d, R1 must-fix 3,
   * G9), checked **first** so arguments the call ignores (`path`, `command`)
   * can't steer it: `"stdin"` is gated as running a command (deny in Ask/Plan;
   * `manual` and `auto-safe` prompt — auto-safe never consults its allowlist;
   * `full-auto` allows; `read-only` denies); `"kill"` is allowed in every mode
   * and under every policy, with no approval — it can only reach the thread's
   * own processes.
   */
  processGate?: "stdin" | "kill";
  /** The function schema advertised to the model. */
  def: ToolDef;
  /**
   * Tools whose args are arbitrary JSON (MCP — D-47d) find their path args this
   * way instead of by `pathArgs`: string leaves are flattened to jq-style field
   * names and looked up in the server's learned lists. Unclassified slashy
   * values come back as `unknown` — fenced anyway, and asked about once.
   */
  classifyPaths?(args: Record<string, unknown>): ClassifiedPaths;
  /** Persist the user's answer to that question, so it is asked only once. */
  rememberPathField?(field: string, isPath: boolean): void;
  /**
   * MCP tools (D-48) are presumed to write until the server's `readOnlyHint` or
   * the user says otherwise. `true` means *presumed* — the strict class is a
   * guess, so a pause that is happening anyway may ask about it. `kind`/`mutates`
   * are live on such a tool: answering flips them for the next call.
   */
  writeUnknown?(): boolean;
  /** Persist the user's answer to *does this tool write?*, asked only once. */
  rememberWrite?(writes: boolean): void;
  /** Pre-approved by the user in config (MCP `alwaysAllow`, D-47b) — skips the
   *  approval prompt, but never the mode gate or the `read-only` policy. */
  autoApprove?: boolean;
  /** Optional richer rendering of a pending call for the approval card (D-53).
   *  Must be side-effect free — it runs while the call is still unapproved. */
  preview?(args: Record<string, unknown>, ctx: ToolContext): ToolPreview | undefined;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** Does this call work on a process rather than a path (D-104)? Then the
 *  fence and the preview skip its path args (G9) and `processGate` applies. */
export function onProcess(tool: Tool, args: Record<string, unknown>): boolean {
  if (tool.processAware === "processes") return args.processes === true || args.processes === "true";
  return tool.processAware === true && args.process !== undefined;
}

/** Decision an approval/mode gate returns for a tool call (Phase 3b fills 'prompt'). */
export type GateDecision = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "prompt" };

export interface ToolGate {
  check(tool: Tool, args: Record<string, unknown>): GateDecision;
}
