/**
 * Native, sandboxed file tools (D-03): read / write / delete / list / glob /
 * grep, plus the anchor-based `apply_edits` from `edit-tools.ts` (D-53). Every
 * path goes through the workspace fence. Writes are atomic (temp → rename), so
 * a bad/partial write never leaves a half file (D-30).
 */
import fs from "node:fs";
import path from "node:path";
import { editTools, renderDiff } from "./edit-tools.js";
import { MAX_IMAGE_BYTES, classifyFile, humanBytes, looksBinary, withoutCutChar } from "./media.js";
import { RE2JS } from "re2js";
import { readProcess, waitProcess, type WaitPattern } from "./process-read.js";
import { waitFile } from "./file-follow.js";
import { describeState, formatDuration, type ProcessStream, type TaskRegistry } from "./task-registry.js";
import type { FilePreview, StdinPreview, Tool, ToolContext, ToolPreview, ToolResult, WaitNotice, WaitStatus } from "./types.js";

const MAX_READ_CHARS = 100_000;
const MAX_GLOB = 500;
const MAX_GREP_MATCHES = 200;
const MAX_GREP_FILE_BYTES = 512 * 1024;
/**
 * Backstop against a pathological tree, not a search limit: grep reads every file it is asked
 * about, because a non-matching file costs no output. There is deliberately no cap on the *number*
 * of files searched — capping that made grep answer "no matches" for files it never opened.
 */
const MAX_GREP_SCAN_BYTES = 128 * 1024 * 1024;
/**
 * A single *matched line* is capped too, not just the match count (D-59). A generated
 * `.js.map` is one line holding the whole file, so 3 matches in `node_modules` once returned
 * 706KB — ~347k tokens that then rode every later request in the conversation.
 */
const MAX_GREP_LINE_CHARS = 500;
/** Total output budget, matching `read_file`: the transcript is the scarce resource. */
const MAX_GREP_OUTPUT_CHARS = MAX_READ_CHARS;
/** Dot-directories that are machine state rather than source, so grep never walks into them. */
const GREP_EXCLUDED_DIRS = new Set([".git"]);
/**
 * Dependency and build trees: not the user's code, enormous, and usually generated. Skipped by
 * default and **always reported** as skipped, so D-55's rule holds — grep may decline to look,
 * but it may never let that read as a verified absence. `include_ignored: true` searches them.
 */
const GREP_NOISE_DIRS = new Set(["node_modules", "dist", "build", ".venv", "__pycache__", ".next"]);
/** Generated/minified files: single-line, token-dense, and never worth reading as source. */
const GREP_NOISE_FILE = /\.(min\.(js|css)|map|bundle\.js|lock)$|^package-lock\.json$/;
/**
 * Lines of a **new file's** body shown on the approval card (X-23), matching the
 * per-file cap the diff card already uses. This is the whole of what you are
 * approving, so the cap is generous.
 */
const MAX_PREVIEW_LINES = 400;
/**
 * Lines of a **doomed file's** head shown on the delete card. Deliberately far
 * shorter: this preview exists to let you *recognize* the file, not to read it
 * one last time — the size beside it is what says how much is going.
 */
const MAX_DELETE_LINES = 40;
/** Char cap on any preview body — one "line" can be an entire minified file. */
const MAX_PREVIEW_CHARS = 20_000;

/**
 * Depth-first walk yielding every file under `root`, relative-path style.
 *
 * Hand-rolled rather than `fs.globSync`: `**` never descends into dot-directories (verified —
 * `**\/.*` and `**\/.*\/**` both return `[]`), which silently hid `.github/`, `.env` and friends
 * from every search. Symlinked directories are not followed, so a cycle cannot hang the walk.
 */
function* walkFiles(
  root: string,
  stats: { unreadableDirs: number; skippedNoiseDirs: number; skippedNoiseFiles: number },
  includeIgnored: boolean,
  rel = "",
): Generator<{ abs: string; display: string }> {
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    stats.unreadableDirs++;
    return;
  }
  for (const dirent of dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const childRel = rel ? path.join(rel, dirent.name) : dirent.name;
    if (dirent.isDirectory()) {
      if (GREP_EXCLUDED_DIRS.has(dirent.name)) continue;
      if (!includeIgnored && GREP_NOISE_DIRS.has(dirent.name)) {
        stats.skippedNoiseDirs++;
        continue;
      }
      yield* walkFiles(root, stats, includeIgnored, childRel);
    } else if (dirent.isFile()) {
      if (!includeIgnored && GREP_NOISE_FILE.test(dirent.name)) {
        stats.skippedNoiseFiles++;
        continue;
      }
      yield { abs: path.join(root, childRel), display: childRel };
    }
  }
}

function ok(content: string): ToolResult {
  return { content };
}
function err(content: string): ToolResult {
  return { content, isError: true };
}
function reqStr(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === "string" ? v : undefined;
}
function reqInt(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (typeof v === "number" && Number.isInteger(v)) return v;
  // Models sometimes stringify numeric args; accept a clean integer string —
  // signed, since `offset` counts from the end when negative (D-104, R2 nit).
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

/** Lines the way `wc -l` and the transcript count them: a trailing newline
 *  terminates the last line, it does not start another. */
function countLines(text: string): number {
  if (text === "") return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

/** Cap a body for an approval card: whole lines only, so the tail is never half
 *  a line, and never more than `MAX_PREVIEW_CHARS` however few lines that is. */
function capBody(text: string, maxLines: number): { body: string; omitted: number } {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const kept: string[] = [];
  let size = 0;
  for (const line of lines.slice(0, maxLines)) {
    if (kept.length > 0 && size + line.length + 1 > MAX_PREVIEW_CHARS) break;
    kept.push(line);
    size += line.length + 1;
  }
  // A single line longer than the whole budget still shows its head — better a
  // clipped first line than an empty box.
  if (kept.length === 1 && kept[0]!.length > MAX_PREVIEW_CHARS) {
    kept[0] = `${kept[0]!.slice(0, MAX_PREVIEW_CHARS)}…`;
  }
  return { body: kept.join("\n"), omitted: lines.length - kept.length };
}

/** Read a file for a preview: never throws, and says why when it can't. */
function previewSource(abs: string): { text: string; bytes: number } | { error: string } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    return { error: "missing" };
  }
  if (!stat.isFile()) return { error: "not a regular file" };
  try {
    return { text: fs.readFileSync(abs, "utf8"), bytes: stat.size };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** A wait's arguments (X-69), or the refusal naming what was odd about them. */
interface WaitArgs {
  waitMs: number | "forever";
  patterns: WaitPattern[];
}

/** Is `key` given at all? `null` reads as absent: models send it for "unset",
 *  and a plain read with `wait: null` must stay a plain read. */
function given(args: Record<string, unknown>, key: string): boolean {
  return args[key] !== undefined && args[key] !== null;
}

/** A line no "match every line" pattern can miss, and few real ones hit. */
const NONEMPTY_PROBE = "\u0001jlcode-probe\u0001";

/** One `until`/`iuntil`, validated (X-69 *Matching*), or the refusal. */
function waitPattern(args: Record<string, unknown>, param: "until" | "iuntil"): WaitPattern | ToolResult | undefined {
  if (!given(args, param)) return undefined;
  const v = args[param];
  if (typeof v !== "string") return err(`read_file '${param}' must be a string: a regular expression, tested against each line`);
  if (v === "") return err(`read_file '${param}' is empty — give a regular expression to look for`);
  // Only a literal newline is refused: `[^\n]*x` is a fine per-line pattern,
  // and an escaped `\n` simply never matches (the description says so).
  if (v.includes("\n")) {
    return err(`read_file '${param}' contains a newline; it is tested against one line at a time, so it could never match`);
  }
  let re: RE2JS;
  try {
    // RE2 (D-45, re2js): linear time, so no pattern — however it backtracks
    // in a JS engine — can freeze the server, Stop included, while a wait
    // re-tests a growing line. Pure JS rather than the native `re2`, so an
    // `npx` install never needs a compiler.
    re = RE2JS.compile(v, param === "iuntil" ? RE2JS.CASE_INSENSITIVE : 0);
  } catch (e) {
    return err(
      `read_file '${param}' is not a regular expression this matcher accepts: ${(e as Error).message}. ` +
        `Lookaround and backreferences are not supported (matching runs in linear time)`,
    );
  }
  // Matching "" alone is fine (`^$` finds empty lines); matching "" *and* an
  // arbitrary line is matching every line.
  if (re.test("") && re.test(NONEMPTY_PROBE)) {
    return err(
      `read_file '${param}' (/${v}/) matches an empty string, so it would match every line — make it need at least one character`,
    );
  }
  return { param, source: v, re };
}

/** `wait` / `until` / `iuntil` (X-69): undefined when none is given — a plain read. */
function waitArgs(args: Record<string, unknown>): WaitArgs | ToolResult | undefined {
  if (!given(args, "wait") && !given(args, "until") && !given(args, "iuntil")) return undefined;
  const patterns: WaitPattern[] = [];
  for (const param of ["until", "iuntil"] as const) {
    const p = waitPattern(args, param);
    if (p && "content" in p) return p;
    if (p) patterns.push(p);
  }
  // A pattern without `wait` is one check (X-69): `wait: 0`.
  if (!given(args, "wait")) return { waitMs: 0, patterns };
  let w = args.wait;
  if (typeof w === "string") {
    const t = w.trim();
    w = t.toLowerCase() === "forever" ? "forever" : t !== "" && Number.isFinite(Number(t)) ? Number(t) : w;
  }
  if (w === "forever") return { waitMs: "forever", patterns };
  if (typeof w !== "number" || !Number.isFinite(w) || w < 0) {
    return err(`read_file 'wait' is seconds (0 or more; fractions are fine) or "forever"`);
  }
  return { waitMs: Math.round(w * 1000), patterns };
}

/**
 * The pane's word on a wait (X-69c). Nothing is said until the wait reports
 * that it is really waiting (`show`), so a wait the first check answers, a
 * refusal and a one-check search (`wait: 0`) never flash a status; `end` runs
 * however the call ends. The clock starts when the call began, so a file that
 * appears partway through keeps counting rather than starting over.
 */
function waitNotices(
  ctx: ToolContext,
  base: Pick<WaitStatus, "target" | "stream">,
  wait: WaitArgs,
): { show(kind: WaitStatus["kind"]): void; end(): void } {
  const startedAt = Date.now();
  const deadline = wait.waitMs === "forever" ? null : startedAt + wait.waitMs;
  const patterns = wait.patterns.map((p) => ({ source: p.source, caseless: p.param === "iuntil" }));
  let notice: WaitNotice | undefined;
  let ended = false;
  return {
    show(kind) {
      if (ended || wait.waitMs === 0 || !ctx.onWait) return;
      const status: WaitStatus = { kind, ...base, patterns, startedAt, deadline };
      try {
        if (notice) notice.update(status);
        else notice = ctx.onWait(status);
      } catch {
        /* the status line is a courtesy: it must not cost the wait */
      }
    },
    end() {
      ended = true;
      try {
        notice?.end();
      } catch {
        /* as above */
      }
    },
  };
}

/** How long `delete_file(process:)` waits for the killed tree to finish before
 *  answering anyway — the group kill is SIGKILL, so this is a backstop. */
const KILL_WAIT_MS = 5000;

/** The id a process call names, or an error result. */
function processId(args: Record<string, unknown>, tool: string): string | ToolResult {
  const id = reqStr(args, "process");
  if (id === undefined || id.trim() === "") return err(`${tool} 'process' must be a process id string`);
  return id.trim();
}

/** The unknown-id error (D-104, G14): names what this conversation can reach. */
function unknownProcess(tasks: TaskRegistry | undefined, id: string): ToolResult {
  const all = tasks?.all() ?? [];
  const known =
    all.length === 0
      ? "This conversation has no processes."
      : `Processes in this conversation:\n${all.map((v) => `  ${v.id} · ${describeState(v)} · ${v.command.slice(0, 80)}`).join("\n")}`;
  return err(`No process "${id}" in this conversation. ${known}`);
}

/** `write_file(process:, content, close?)` — stdin (D-104, G10). */
async function writeStdin(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const id = processId(args, "write_file");
  if (typeof id !== "string") return id;
  const close = args.close === true || args.close === "true";
  const content = args.content === undefined ? "" : reqStr(args, "content");
  if (content === undefined) return err("write_file 'content' must be a string");
  if (content === "" && !close) {
    return err("write_file with 'process' needs 'content' to send, or 'close: true' to send EOF");
  }
  const tasks = ctx.tasks;
  // Where its reply will start, taken before the write: a reply can land
  // before the next call, and a bare wait from "the end now" would miss it.
  // The line being written (a prompt) is that line — its reply finishes it.
  // One offset, from what the agent has seen (X-69 review R3): past a prompt
  // it was shown, the line after it — which starts with the rest of the
  // prompt's line, so a reply that finishes it is not lost; a prompt it has
  // not read, that line itself, so nothing is.
  const before = tasks?.log(id);
  let replyFrom = before ? before.lines + 1 : 1;
  let promptNote = "";
  if (tasks && before && !before.ended && before.partial) {
    const L = before.lines + 1;
    const seen = tasks.partialSeen(id, "combined");
    if (seen?.line === L && tasks.lastShown(id, "combined") < L) {
      replyFrom = L + 1;
      promptNote = ` Offset ${L + 1} starts with the rest of line ${L}, after the prompt you were shown.`;
    } else {
      promptNote = ` Line ${L} (still being written, not yet read) is included.`;
    }
  }
  const out = tasks ? await tasks.write(id, content, close) : ({ kind: "unknown" } as const);
  switch (out.kind) {
    case "unknown":
      return unknownProcess(tasks, id);
    case "ended":
      return err(
        `Process ${id} has ended (${describeState(out.view)}); nothing can be written to it. ` +
          `Its output is still readable: read_file(process: "${id}").`,
      );
    case "input-closed":
      return err(
        `Process ${id} has closed its input (it is ${describeState(out.view)}); nothing more can be written to it.`,
      );
    case "written": {
      const what = out.bytes > 0 ? `wrote ${out.bytes} byte${out.bytes === 1 ? "" : "s"} to the stdin of process ${id}` : `process ${id}`;
      const eof = out.closed ? (out.bytes > 0 ? ", then closed it (EOF)" : ": closed its stdin (EOF)") : "";
      const queued = out.pending ? " — it hasn't read them yet; they are queued in the pipe" : "";
      return ok(
        `${what}${eof}${queued}. Wait for its reply rather than poll: read_file(process: "${id}", ` +
          `offset: ${replyFrom}, wait: 30, until: "<what you expect>") — or without until for any new output ` +
          `(line numbers in the combined output).${promptNote}`,
      );
    }
  }
}

/** The approval card for a stdin write (D-105d): input to a command, not a file. */
function stdinPreview(args: Record<string, unknown>, ctx: ToolContext): StdinPreview {
  const id = reqStr(args, "process")?.trim() ?? String(args.process);
  const content = reqStr(args, "content") ?? "";
  const close = args.close === true || args.close === "true";
  const { body, omitted } = capBody(content, MAX_PREVIEW_LINES);
  const view = ctx.tasks?.get(id);
  // A child that has exited but is still in its drain grace (R4) reads
  // "running" until it finishes — and `write` refuses it all the same.
  const exited = view?.status === "running" && ctx.tasks?.childHasExited(id) === true;
  const ended = view && view.status !== "running";
  return {
    kind: "stdin",
    process: id,
    ...(view ? { command: view.command, state: describeState(view) } : {}),
    body,
    bytes: Buffer.byteLength(content),
    ...(omitted > 0 ? { omitted } : {}),
    close,
    ...(!view
      ? { error: `no process "${id}" in this conversation — this write will fail` }
      : ended
        ? { error: `process ${id} has ended (${describeState(view)}) — this write will fail` }
        : exited
          ? { error: `process ${id} has exited — this write will fail` }
          : {}),
  };
}

/** `delete_file(process:)` — kill the tree and say how it ended (D-104). */
async function killProcess(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const id = processId(args, "delete_file");
  if (typeof id !== "string") return id;
  const tasks = ctx.tasks;
  const before = tasks?.get(id);
  if (!tasks || !before) return unknownProcess(tasks, id);
  const readable = `Its output stays readable: read_file(process: "${id}").`;
  if (before.status === "killed" && before.endedAt === undefined) {
    return ok(`Process ${id} is already being killed (${describeState(before)}); nothing more to do. ${readable}`);
  }
  if (before.status !== "running") {
    return ok(`Process ${id} had already ended (${describeState(before)}); nothing to kill. ${readable}`);
  }
  tasks.kill(id, "agent");
  const end = await tasks.whenEnded(id, KILL_WAIT_MS);
  if (!end) {
    return ok(`Sent process ${id} and everything it started a kill; it hasn't finished ending yet. ${readable}`);
  }
  const runtime = formatDuration((end.endedAt ?? Date.now()) - end.startedAt);
  return ok(`Process ${id} ended (${describeState(end)}) after ${runtime}. ${readable}`);
}

/** `list_dir(processes: true)` (D-104, G8): background processes only. */
function listProcesses(ctx: ToolContext): ToolResult {
  const howTo =
    'read: read_file(process: ID) · write stdin: write_file(process: ID, content: "…") · kill: delete_file(process: ID)';
  const rows = ctx.tasks?.listBackground() ?? [];
  if (rows.length === 0) {
    return ok(`No background processes. Start one with run_command(background: true); then ${howTo}.`);
  }
  const now = Date.now();
  const lines = rows.map(({ view, ended, lines: n }) => {
    const state = ended ? `ended (${describeState(view)})` : view.status === "killed" ? "being killed" : "running";
    const runtime = formatDuration((view.endedAt ?? now) - view.startedAt);
    const cmd = view.command.length > 80 ? `${view.command.slice(0, 80)}…` : view.command;
    return `${view.id} · ${cmd} · ${state} · ${runtime} · stdout ${n.stdout.toLocaleString("en-US")} lines, stderr ${n.stderr.toLocaleString("en-US")} lines`;
  });
  const note = rows.some((r) => r.ended) ? "\n(an ended process is listed once, then drops off; it stays readable by id)" : "";
  return ok(`Background processes — ${howTo}\n${lines.join("\n")}${note}`);
}

/**
 * What the file tools need to know about the model on the other end (P8b).
 *
 * `acceptsImages` is settled once per session from the catalog's
 * `architecture.input_modalities` (D-78c) and reaches the tool in two places
 * that must agree: whether the description *advertises* images, and whether the
 * image branch actually runs. A model that cannot see images is never told it
 * can, so the failure is **absence** rather than a 400 mid-turn — the same rule
 * X-33 applied to the watchdog interval, for the same reason.
 */
export interface FileToolsOptions {
  acceptsImages?: boolean;
}

function readFileTool(options: FileToolsOptions): Tool {
  const acceptsImages = options.acceptsImages === true;
  return {
    name: "read_file",
    kind: "read",
    mutates: false,
    pathArgs: ["path"],
    processAware: true,
    def: {
      type: "function",
      function: {
        name: "read_file",
        description:
          "Read a UTF-8 text file within the workspace. Large files are capped, so use 'offset' and 'limit' " +
          "to page through one that doesn't fit — the reply says how many lines the file has and where the " +
          "returned window sits, so you can always reach the tail. A negative 'offset' counts from the end " +
          "('offset: -50' reads the last 50 lines). Set 'process' instead of 'path' to read a command's " +
          "output by its process id (the id a capped run_command result names), as lines like a file; the " +
          "reply says how far the output has got and whether the process is still running. To wait for " +
          "output rather than poll — a process's, or a file's such as a log being appended to — add 'wait' " +
          "(seconds, or \"forever\" — there is no cap) and/or 'until' (a " +
          "regular expression, case-sensitive) or 'iuntil' (the same, case-insensitive; '/…/i' slash syntax is " +
          "not understood). Patterns are RE2 syntax: no lookaround or backreferences, and \\s is ASCII " +
          "whitespace. They are tested per line, so " +
          "\\n never matches, with colour codes and a trailing \\r removed, including a line still " +
          "being written such as a prompt. A wait returns on a match, new output, the process ending, the time " +
          "running out, or a message arriving for you, and its footer says which and gives the offset to " +
          "continue from: follow output with that offset, not a negative one (after a line still being " +
          "written, such as a prompt, it is the line after it, and that read starts with " +
          "the rest of the prompt's line — the reply). Without 'offset', a pattern " +
          "searches from line 1 (existing output too) and a bare 'wait' waits for lines after the current end. " +
          "A bare wait counts only complete lines, so to wait for a prompt (text with no newline yet) use " +
          "'until' or 'iuntil'; " +
          "a pattern without 'wait' is one check. On a file, waits and searches count complete lines only, " +
          "as for a process; once a file has been waited on, its reads with 'offset' or 'limit' also pick up " +
          "the rest of a line shown in part and note skipped lines; a wait also ends if the file is truncated or " +
          "replaced (line numbers restart: continue with offset 1) or deleted, and a file never ends, so " +
          "\"forever\" on a file ends only on a match, new lines, a message, Stop or such a change. A wait on a " +
          "file that does not exist yet waits for it to appear." +
          (acceptsImages
            ? " PNG, JPEG, GIF and WebP files come back as pictures you can actually look at: this tool's " +
              "reply names the file, and the image itself is attached to the message right after it."
            : ""),
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Workspace-relative or absolute path" },
            offset: {
              type: "integer",
              description: "1-based line number to start at (default 1); negative counts from the end (-1 = last line)",
            },
            limit: { type: "integer", description: "How many lines to return (default: as many as fit)" },
            process: { type: "string", description: "A process id: read that command's output instead of a file" },
            stream: {
              type: "string",
              enum: ["stdout", "stderr"],
              description: "With 'process': one stream only. Default: both, interleaved as they arrived",
            },
            // A string, so "forever" fits one plain type every provider accepts
            // (a type array is not universally understood); a number is taken too.
            wait: {
              type: "string",
              description:
                "Seconds to wait for output (\"30\", \"0.5\"; 0 or more), or \"forever\". " +
                "Stop and an arriving message always end it",
            },
            until: {
              type: "string",
              description:
                "A regular expression (case-sensitive), tested per line; the wait ends at the " +
                "first matching line and the window ends there ('limit' = lines ending at the match). " +
                "'error|FAILED' looks for either",
            },
            iuntil: { type: "string", description: "As 'until', case-insensitive (after grep -i)" },
          },
          // No `required: ["path"]` (R2 nit): with `process` set it is not
          // needed, and a required one only teaches models to send junk paths.
        },
      },
    },
    async execute(args, ctx) {
      const offset = reqInt(args, "offset");
      const limit = reqInt(args, "limit");
      // Lines are 1-based; negative counts back from the end (D-104). Zero is
      // neither, so it is the one offset refused (R2 nit).
      if (offset === 0) return err("read_file 'offset' is a 1-based line number, or negative to count from the end; 0 is neither");
      if (limit !== undefined && limit < 1) return err("read_file 'limit' must be at least 1");

      // A process's output (D-104): `path` is ignored when `process` is set.
      if (args.process !== undefined) {
        const id = reqStr(args, "process");
        if (id === undefined || id.trim() === "") return err("read_file 'process' must be a process id string");
        const stream = args.stream ?? "combined";
        if (stream !== "combined" && stream !== "stdout" && stream !== "stderr") {
          return err("read_file 'stream' must be \"stdout\" or \"stderr\" (leave it out for both, interleaved)");
        }
        const wait = waitArgs(args);
        if (wait && "content" in wait) return wait;
        if (wait) {
          const notices = waitNotices(
            ctx,
            { target: id.trim(), ...(stream !== "combined" ? { stream: stream as "stdout" | "stderr" } : {}) },
            wait,
          );
          try {
            return await waitProcess(
              ctx.tasks,
              {
                id: id.trim(),
                stream: stream as ProcessStream,
                ...(offset !== undefined ? { offset } : {}),
                ...(limit !== undefined ? { limit } : {}),
                maxChars: MAX_READ_CHARS,
                waitMs: wait.waitMs,
                patterns: wait.patterns,
                onWatch: () => notices.show("process"),
              },
              ctx.interrupts,
            );
          } finally {
            notices.end();
          }
        }
        return readProcess(ctx.tasks, {
          id: id.trim(),
          stream: stream as ProcessStream,
          ...(offset !== undefined ? { offset } : {}),
          ...(limit !== undefined ? { limit } : {}),
          maxChars: MAX_READ_CHARS,
        });
      }

      const p = reqStr(args, "path");
      if (p === undefined) return err("read_file requires a string 'path' (or 'process' to read a command's output)");
      // Silently ignored before X-69; a file has one stream (X-69 refusals).
      // Empty, like null, reads as not given (as X-69a treats optional fields).
      if (given(args, "stream") && args.stream !== "") {
        return err("read_file 'stream' only applies to 'process' output; a file has no streams — leave it out");
      }
      // A wait on a file (X-69b): its own path, sharing the process machinery.
      const wait = waitArgs(args);
      if (wait && "content" in wait) return wait;
      const r = ctx.sandbox.resolve(p, "read");
      if (!r.ok) return err(r.reason);
      const windowed = offset !== undefined || limit !== undefined;
      if (wait) {
        const notices = waitNotices(ctx, { target: p }, wait);
        try {
          return await waitFile(
            ctx.files,
            {
              path: p,
              resolve: () => ctx.sandbox.resolve(p, "read"),
              ...(offset !== undefined ? { offset } : {}),
              ...(limit !== undefined ? { limit } : {}),
              maxChars: MAX_READ_CHARS,
              waitMs: wait.waitMs,
              patterns: wait.patterns,
              onAppearWait: () => notices.show("appear"),
              onWatch: () => notices.show("file"),
            },
            ctx.interrupts,
          );
        } finally {
          notices.end();
        }
      }
      try {
        // What is this, actually? Decided from a sample before any decode (P8a,
        // D-78b), because decoding first is how a `.png` used to come back as
        // U+FFFD mush through `ok()` — a successful read of nothing.
        const kind = await classifyFile(r.path);
        if (kind.kind === "image") {
          const bytes = fs.statSync(r.path).size;
          const what = `${kind.ext.toUpperCase()} image (${kind.mime}, ${humanBytes(bytes)})`;
          // Not advertised → not attempted. The refusal names the model rather
          // than blaming the file, because the file is fine (D-78c).
          if (!acceptsImages) {
            return err(
              `${p} is a ${what}, and this conversation's model does not accept images — so there is ` +
                `nothing useful to return rather than a page of replacement characters.`,
            );
          }
          if (bytes > MAX_IMAGE_BYTES) {
            return err(
              `${p} is a ${what}, over the ${humanBytes(MAX_IMAGE_BYTES)} an image may be to go to the ` +
                `model. Nothing was sent.`,
            );
          }
          // Text answers the tool_call_id; the bytes ride in the user message the
          // wire builder flushes after it, because the wire forbids image content
          // in a tool message (D-78a).
          return {
            content: `${p} is a ${what}. The image itself is attached to the message after this result.`,
            attachments: [{ mime: kind.mime, data: fs.readFileSync(r.path).toString("base64"), name: p }],
          };
        }
        if (kind.kind === "binary") {
          const named = kind.mime ? `a binary file (${kind.mime})` : "not UTF-8 text";
          const size = humanBytes(fs.statSync(r.path).size);
          return err(`${p} is ${named}, ${size} — read_file only reads text.`);
        }

        // A windowed read of a file this conversation has waited on keeps the
        // wait rules, in plain read's words, so an offset a wait offered keeps
        // its meaning (X-69b reviews R1/R2). One that changed since is read
        // as any file, saying so; an unwindowed read below stays verbatim.
        // Notes that lead the reply: the file changed under a followed read,
        // its last character is incomplete.
        let changed = "";
        if (windowed && ctx.files) {
          const f = await ctx.files.readFollowed(r.path, p, {
            ...(offset !== undefined ? { offset } : {}),
            ...(limit !== undefined ? { limit } : {}),
            maxChars: MAX_READ_CHARS,
          });
          if (f === "changed") changed = `[${p} changed since your last read — line numbers restarted]\n`;
          else if (f) return f;
        }
        // A last character still being written (half an emoji flushed) is
        // left for the next read rather than shown as U+FFFD — and said so,
        // since the file may simply not be UTF-8 (X-69b reviews R3/R4). A file
        // that ends whole reads exactly as on disk.
        const cutAtEnd = withoutCutChar(fs.readFileSync(r.path));
        const data = cutAtEnd.buf.toString("utf8");
        if (cutAtEnd.held > 0) {
          const k = cutAtEnd.held;
          changed +=
            `[the last ${k} byte${k === 1 ? " is" : "s are"} not shown: an incomplete UTF-8 character at the end — ` +
            `still being written, or the file is not UTF-8]\n`;
        }
        // Whole file, unwindowed, within the cap: hand back exactly what's on disk.
        if (offset === undefined && limit === undefined && data.length <= MAX_READ_CHARS) {
          ctx.files?.noteRead(r.path, Infinity, data); // a waited-on file only; the result is untouched
          return ok(changed + data);
        }

        // A trailing newline ends the last line rather than starting an empty
        // one (R1 G5), so `offset: -1` is the last real line.
        const lines = data === "" ? [] : data.replace(/\n$/, "").split("\n");
        const total = lines.length;
        if (total === 0) return ok(`${changed}[${p} is empty — 0 lines]`);
        // Negative counts from the end; past the start clamps to line 1 rather
        // than erroring — "the last 500 lines" of a 20-line file is all of it.
        const from = offset === undefined ? 0 : offset < 0 ? Math.max(0, total + offset) : offset - 1;
        if (from >= total) return err(`${changed}offset ${offset} is past the end of ${p} (${total} lines)`);
        const window = lines.slice(from, limit === undefined ? undefined : from + limit);

        // The char cap still applies to whatever window was asked for — a 'limit'
        // of 100000 lines must not blow the context (D-53: the old unpageable cap
        // is what left the agent anchoring into a file whose tail it never saw).
        let text = window.join("\n");
        let shownLines = window.length;
        if (text.length > MAX_READ_CHARS) {
          const kept: string[] = [];
          let size = 0;
          for (const line of window) {
            if (size + line.length + 1 > MAX_READ_CHARS) break;
            kept.push(line);
            size += line.length + 1;
          }
          text = kept.join("\n");
          shownLines = kept.length;
        }
        const last = from + shownLines;
        // An unwindowed read cut at the cap, of a followed file.
        if (shownLines > 0 && !windowed) ctx.files?.noteRead(r.path, last, data);
        const more = last < total ? ` — continue with offset ${last + 1}` : "";
        return ok(`${changed}${text}\n[lines ${from + 1}-${last} of ${total}${more}]`);
      } catch (e) {
        // A followed file that is gone: its memory goes with it.
        if ((e as NodeJS.ErrnoException).code === "ENOENT") ctx.files?.forget(r.path);
        return err(`read failed: ${(e as Error).message}`);
      }
    },
  };
}

const writeFile: Tool = {
  name: "write_file",
  kind: "write",
  mutates: true,
  pathArgs: ["path"],
  processAware: true,
  processGate: "stdin",
  def: {
    type: "function",
    function: {
      name: "write_file",
      description:
        "Create or overwrite a text file within the workspace (atomic). Or set 'process' (a process id from " +
        "run_command) instead of 'path' to write 'content' to that running process's stdin, exactly as given — " +
        "no newline is added, so end a line with \\n; add 'close: true' to send EOF. Writing to a process is " +
        "approved like running a command.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string", description: "Full file contents; with 'process', the bytes to send to its stdin" },
          process: { type: "string", description: "A running process's id: write to its stdin instead of a file" },
          close: { type: "boolean", description: "With 'process': close its stdin (EOF) after the content" },
        },
        // No `required` (R2 nit): with `process` set `path` is not needed, and
        // `close: true` may come with no content.
      },
    },
  },

  /**
   * What is about to be written, readably (X-23). Overwriting an existing file
   * is a **diff against what is on disk** — that is the honest framing, and it
   * is usually a small change the raw JSON buries. Creating one has nothing to
   * diff against, so it shows the body itself with its size.
   */
  preview(args, ctx): ToolPreview | undefined {
    // A stdin write ignores `path` (G9): the card shows the bytes and the process.
    if (args.process !== undefined) return stdinPreview(args, ctx);
    const p = reqStr(args, "path");
    const content = reqStr(args, "content");
    if (p === undefined || content === undefined) return undefined;
    const r = ctx.sandbox.resolve(p);
    // Out of fence: that is what the card is asking about, and reading the
    // target before the user allows it is exactly what the fence prevents.
    if (!r.ok) return undefined;

    const bytes = Buffer.byteLength(content);
    const asBody = (action: "create" | "overwrite", note?: string): FilePreview => {
      const { body, omitted } = capBody(content, MAX_PREVIEW_LINES);
      return {
        kind: "file",
        action,
        path: p,
        body,
        lines: countLines(content),
        bytes,
        ...(omitted > 0 ? { omitted } : {}),
        ...(note ? { note } : {}),
      };
    };

    const src = previewSource(r.path);
    if ("error" in src) {
      if (src.error === "missing") return asBody("create");
      if (src.error === "not a regular file") {
        return {
          kind: "file",
          action: "overwrite",
          path: p,
          body: "",
          lines: 0,
          bytes: 0,
          error: `${p} is not a regular file — this write will fail`,
        };
      }
      return asBody("overwrite", `couldn't read the existing ${p} to diff against (${src.error})`);
    }
    if (looksBinary(src.text)) {
      return asBody("overwrite", `the existing ${p} is not UTF-8 text, so there is nothing to diff against`);
    }
    const { patch, added, removed } = renderDiff(p, src.text, content);
    return { kind: "diff", files: [{ path: p, patch, added, removed }] };
  },

  async execute(args, ctx) {
    // Every other argument is ignored when `process` is set (D-104).
    if (args.process !== undefined) return writeStdin(args, ctx);
    const p = reqStr(args, "path");
    const content = reqStr(args, "content");
    if (p === undefined || content === undefined) return err("write_file requires string 'path' and 'content'");
    const r = ctx.sandbox.resolve(p);
    if (!r.ok) return err(r.reason);
    try {
      // A file the conversation waited on is forgotten first: the rename
      // gives it a new inode, and the agent's own write is not a rotation (X-69b R2).
      ctx.files?.forget(r.path);
      const tmp = path.join(path.dirname(r.path), `.${path.basename(r.path)}.${process.pid}.tmp`);
      fs.mkdirSync(path.dirname(r.path), { recursive: true });
      fs.writeFileSync(tmp, content);
      fs.renameSync(tmp, r.path);
      return ok(`wrote ${Buffer.byteLength(content)} bytes to ${p}`);
    } catch (e) {
      return err(`write failed: ${(e as Error).message}`);
    }
  },
};

const deleteFile: Tool = {
  name: "delete_file",
  kind: "write",
  mutates: true,
  pathArgs: ["path"],
  processAware: true,
  processGate: "kill",
  def: {
    type: "function",
    function: {
      name: "delete_file",
      description:
        "Delete a file within the workspace. Or set 'process' (a process id from run_command) instead of 'path' " +
        "to kill that process and everything it started — no approval needed; the reply says how it ended, and " +
        "its output stays readable with read_file(process:).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          process: { type: "string", description: "A process id: kill it (and its children) instead of deleting a file" },
        },
        // No `required` (R2 nit): with `process` set `path` is not needed.
      },
    },
  },

  /**
   * What is about to be lost (X-23). A path alone is not enough to approve the
   * most destructive tool JLCode has — this shows the file's size and enough of
   * its head to *recognize* it, and says outright when the delete would fail.
   */
  preview(args, ctx): ToolPreview | undefined {
    if (args.process !== undefined) return undefined; // a kill asks nothing (G9)
    const p = reqStr(args, "path");
    if (p === undefined) return undefined;
    const r = ctx.sandbox.resolve(p);
    if (!r.ok) return undefined;
    const base: FilePreview = { kind: "file", action: "delete", path: p, body: "", lines: 0, bytes: 0 };

    const src = previewSource(r.path);
    if ("error" in src) {
      const why =
        src.error === "missing"
          ? "no such file — this delete will fail"
          : src.error === "not a regular file"
            ? `${p} is not a regular file — this delete will fail`
            : `couldn't read ${p} (${src.error})`;
      return { ...base, error: why };
    }
    if (looksBinary(src.text)) {
      return { ...base, bytes: src.bytes, note: "not UTF-8 text — showing its size only" };
    }
    const { body, omitted } = capBody(src.text, MAX_DELETE_LINES);
    return {
      ...base,
      body,
      lines: countLines(src.text),
      bytes: src.bytes,
      ...(omitted > 0 ? { omitted } : {}),
    };
  },

  async execute(args, ctx) {
    if (args.process !== undefined) return killProcess(args, ctx); // `path` ignored (D-104)
    const p = reqStr(args, "path");
    if (p === undefined) return err("delete_file requires a string 'path' (or 'process' to kill a process)");
    const r = ctx.sandbox.resolve(p);
    if (!r.ok) return err(r.reason);
    try {
      ctx.files?.forget(r.path); // a waited-on file's memory goes with it (X-69b R2)
      fs.unlinkSync(r.path);
      return ok(`deleted ${p}`);
    } catch (e) {
      return err(`delete failed: ${(e as Error).message}`);
    }
  },
};

const listDir: Tool = {
  name: "list_dir",
  kind: "read",
  mutates: false,
  pathArgs: ["path"],
  processAware: "processes",
  def: {
    type: "function",
    function: {
      name: "list_dir",
      description:
        "List entries of a directory within the workspace. Set 'processes: true' (no 'path' needed) to list " +
        "your background processes instead: id, command, running or ended, runtime and lines of output.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Default '.'" },
          processes: { type: "boolean", description: "List your background processes instead of a directory" },
        },
      },
    },
  },
  async execute(args, ctx) {
    if (args.processes === true || args.processes === "true") return listProcesses(ctx);
    const p = reqStr(args, "path") ?? ".";
    const r = ctx.sandbox.resolve(p, "read");
    if (!r.ok) return err(r.reason);
    try {
      const entries = fs.readdirSync(r.path, { withFileTypes: true });
      const lines = entries
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        .sort();
      return ok(lines.length > 0 ? lines.join("\n") : "(empty)");
    } catch (e) {
      return err(`list failed: ${(e as Error).message}`);
    }
  },
};

const glob: Tool = {
  name: "glob",
  kind: "read",
  mutates: false,
  def: {
    type: "function",
    function: {
      name: "glob",
      description: "Find files by glob pattern (e.g. 'src/**/*.ts') within the workspace.",
      parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
    },
  },
  async execute(args, ctx) {
    const pattern = reqStr(args, "pattern");
    if (pattern === undefined) return err("glob requires a string 'pattern'");
    try {
      const matches = fs.globSync(pattern, { cwd: ctx.sandbox.primary }).slice(0, MAX_GLOB);
      return ok(matches.length > 0 ? matches.join("\n") : "(no matches)");
    } catch (e) {
      return err(`glob failed: ${(e as Error).message}`);
    }
  },
};

const grep: Tool = {
  name: "grep",
  kind: "read",
  mutates: false,
  pathArgs: ["path"],
  def: {
    type: "function",
    function: {
      name: "grep",
      description:
        "Search files for a regular expression within the workspace. Dependency/build trees " +
        "(node_modules, dist, build, .venv) and generated files (*.min.js, *.map, lockfiles) " +
        "are skipped by default and reported as skipped; set include_ignored to search them.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string" },
          path: { type: "string", description: "File or directory to search; default '.'" },
          include_ignored: {
            type: "boolean",
            description:
              "Search dependency/build directories and generated files too. Default false. " +
              "These are large and token-dense, so only set this when the answer is genuinely " +
              "expected inside a dependency.",
          },
        },
        required: ["pattern"],
      },
    },
  },
  async execute(args, ctx) {
    const pattern = reqStr(args, "pattern");
    if (pattern === undefined) return err("grep requires a string 'pattern'");
    const searchPath = reqStr(args, "path") ?? ".";
    const includeIgnored = args.include_ignored === true || args.include_ignored === "true";
    const r = ctx.sandbox.resolve(searchPath, "read");
    if (!r.ok) return err(r.reason);
    let re: RegExp;
    try {
      re = new RegExp(pattern);
    } catch (e) {
      return err(`invalid regex: ${(e as Error).message}`);
    }
    try {
      // The target has to be classified before searching. `globSync` answers `[]` — never an
      // error — for a cwd that is a file or does not exist, and `sandbox.resolve` deliberately
      // admits not-yet-existing paths so `write_file` can create them. Without this check an
      // unsearched target comes back as "no matches", which reads as a *verified absence* and is
      // the one wrong answer grep must never give.
      let target: fs.Stats;
      try {
        target = fs.statSync(r.path);
      } catch {
        return err(`grep: path does not exist: ${searchPath}`);
      }

      let entries: Iterable<{ abs: string; display: string }>;
      const walk = { unreadableDirs: 0, skippedNoiseDirs: 0, skippedNoiseFiles: 0 };
      if (target.isFile()) {
        // An explicitly named file is always searched — the default ignores are about
        // not *wandering* into generated trees, never about refusing what was asked for.
        entries = [{ abs: r.path, display: searchPath }];
      } else if (target.isDirectory()) {
        entries = walkFiles(r.path, walk, includeIgnored);
      } else {
        return err(`grep: path is neither a file nor a directory: ${searchPath}`);
      }

      const out: string[] = [];
      let searched = 0;
      let skippedLarge = 0;
      let skippedUnreadable = 0;
      let hitMatchCap = false;
      let bytesRead = 0;
      let hitByteBudget = false;
      let truncatedLines = 0;
      let outputChars = 0;
      let hitOutputCap = false;

      for (const { abs, display } of entries) {
        // Only the *match* cap ends the scan early: matches cost output, and output is the
        // scarce resource. A file that does not match costs nothing, so there is no honest
        // reason to stop reading files — stopping there would report "no matches" for a corpus
        // the tool simply declined to look at.
        if (out.length >= MAX_GREP_MATCHES) {
          hitMatchCap = true;
          break;
        }
        if (bytesRead >= MAX_GREP_SCAN_BYTES) {
          hitByteBudget = true;
          break;
        }
        let stat: fs.Stats;
        try {
          stat = fs.statSync(abs);
        } catch {
          skippedUnreadable++;
          continue;
        }
        if (!stat.isFile()) continue;
        if (stat.size > MAX_GREP_FILE_BYTES) {
          skippedLarge++;
          continue;
        }
        let text: string;
        try {
          text = fs.readFileSync(abs, "utf8");
        } catch {
          skippedUnreadable++;
          continue;
        }
        searched++;
        bytesRead += stat.size;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i]!)) {
            // Cap the *line*, not just the match count. A generated one-line file
            // (`.js.map`, minified bundle) makes a single "match" hundreds of KB wide,
            // which is how 15 matches once became 706KB of transcript.
            let body = lines[i]!.trim();
            if (body.length > MAX_GREP_LINE_CHARS) {
              body = `${body.slice(0, MAX_GREP_LINE_CHARS)}… [line truncated, ${body.length} chars]`;
              truncatedLines++;
            }
            const line = `${display}:${i + 1}: ${body}`;
            if (outputChars + line.length > MAX_GREP_OUTPUT_CHARS) {
              hitOutputCap = true;
              break;
            }
            out.push(line);
            outputChars += line.length + 1;
            if (out.length >= MAX_GREP_MATCHES) {
              hitMatchCap = true;
              break;
            }
          }
        }
        if (hitOutputCap) break;
      }

      // Anything the search could not cover is stated outright. An unqualified "no matches" is
      // reserved for the case where every requested file really was read end to end.
      const notes: string[] = [];
      if (hitByteBudget) {
        notes.push(
          `stopped after reading ${MAX_GREP_SCAN_BYTES / (1024 * 1024)}MB — results are INCOMPLETE, ` +
            `narrow 'path' or search a subdirectory`,
        );
      }
      if (skippedLarge > 0) {
        notes.push(`${skippedLarge} file(s) skipped: larger than ${MAX_GREP_FILE_BYTES / 1024}KB`);
      }
      if (skippedUnreadable > 0) notes.push(`${skippedUnreadable} file(s) skipped: unreadable`);
      if (walk.unreadableDirs > 0) {
        notes.push(`${walk.unreadableDirs} director(ies) skipped: unreadable`);
      }
      // The default ignores are the one skip a caller might not expect, so they name
      // the flag that undoes them. D-55: grep may decline to look, but it may never
      // let that silence read as a verified absence.
      if (walk.skippedNoiseDirs > 0 || walk.skippedNoiseFiles > 0) {
        const parts: string[] = [];
        if (walk.skippedNoiseDirs > 0) parts.push(`${walk.skippedNoiseDirs} dependency/build dir(s)`);
        if (walk.skippedNoiseFiles > 0) parts.push(`${walk.skippedNoiseFiles} generated file(s)`);
        notes.push(`${parts.join(" and ")} NOT searched — set include_ignored:true to include them`);
      }
      if (truncatedLines > 0) {
        notes.push(`${truncatedLines} matched line(s) truncated at ${MAX_GREP_LINE_CHARS} chars`);
      }
      if (hitOutputCap) {
        notes.push(
          `stopped at ${MAX_GREP_OUTPUT_CHARS / 1000}k chars of output — results are INCOMPLETE, ` +
            `narrow 'pattern' or 'path'`,
        );
      }
      if (hitMatchCap) notes.push(`stopped at ${MAX_GREP_MATCHES} matches; more may exist`);
      const suffix = notes.length > 0 ? `\n[grep: ${notes.join("; ")}]` : "";

      if (out.length > 0) return ok(out.join("\n") + suffix);
      return ok(`(no matches; searched ${searched} file(s))${suffix}`);
    } catch (e) {
      return err(`grep failed: ${(e as Error).message}`);
    }
  },
};

export function fileTools(options: FileToolsOptions = {}): Tool[] {
  return [readFileTool(options), writeFile, deleteFile, listDir, glob, grep, ...editTools()];
}
