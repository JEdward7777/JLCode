/**
 * Fake LLM drivers for offline development and tests — so the walking skeleton
 * and the loop can be exercised without a live (paid) OpenRouter call.
 */
import zlib from "node:zlib";
import type { ChatRequest, LlmDriver, StreamEvent } from "../llm/types.js";
import { HttpError } from "../llm/errors.js";
import { stripEnvironmentDetails } from "../conversation/wire.js";

/** Milliseconds to hold between fake stream events (`JLCODE_FAKE_LLM_DELAY_MS`).
 *  Zero — the default, and what every test runs at — streams the whole reply in
 *  one tick. A nonzero value is for **looking at** the browser: a turn that
 *  settles instantly can't be screenshotted mid-flight, so the streaming surfaces
 *  (the live overlay, its branch pinning under H-05) are otherwise unpeekable. */
function fakeDelayMs(): number {
  const raw = Number(process.env.JLCODE_FAKE_LLM_DELAY_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export function scriptedDriver(
  script: StreamEvent[] | ((req: ChatRequest) => StreamEvent[]),
): LlmDriver {
  return {
    async *streamChat(req) {
      const events = typeof script === "function" ? script(req) : script;
      const delay = fakeDelayMs();
      for (const ev of events) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        yield ev;
      }
    },
  };
}

export function throwingDriver(message = "simulated provider error"): LlmDriver {
  return {
    // eslint-disable-next-line require-yield
    async *streamChat(): AsyncGenerator<StreamEvent> {
      throw new Error(message);
    },
  };
}

/** Streams "You said: <last user message>" a token at a time. */
export function echoDriver(): LlmDriver {
  return scriptedDriver((req) => {
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
    // Echo the user's own words, not JLCode's per-turn framing (X-25).
    const said = typeof lastUser?.content === "string" ? stripEnvironmentDetails(lastUser.content) : "";
    const text = `You said: ${said}`;
    const events: StreamEvent[] = [{ type: "reasoning", delta: "(considering) " }];
    for (const token of text.split(/(\s+)/)) {
      if (token.length > 0) events.push({ type: "text", delta: token });
    }
    events.push({ type: "finish", reason: "stop" });
    events.push({ type: "usage", usage: { promptTokens: 8, completionTokens: text.length } });
    return events;
  });
}

function textReply(text: string): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const token of text.split(/(\s+)/)) if (token.length > 0) events.push({ type: "text", delta: token });
  events.push({ type: "finish", reason: "stop" });
  // A plausible token count so spend accounting (D-33) has something to price
  // when the config carries fallback pricing (the API cost is fake-driver-absent).
  events.push({ type: "usage", usage: { promptTokens: 1000, completionTokens: Math.max(1, text.length) } });
  return events;
}

/** Several calls in one assistant turn — one batch, as a real model sends a
 *  fan-out (`spawn: a ;; b`). */
function toolCalls(calls: { name: string; args: unknown }[]): StreamEvent[] {
  const stamp = Date.now();
  return [
    { type: "reasoning", delta: `I should call ${calls.map((c) => c.name).join(", ")} for this.` },
    ...calls.map(
      (c, index): StreamEvent => ({
        type: "tool_call",
        index,
        id: `fake_${stamp}_${index}`,
        name: c.name,
        argsDelta: JSON.stringify(c.args),
      }),
    ),
    { type: "finish", reason: "tool_calls" },
    { type: "usage", usage: { promptTokens: 1000, completionTokens: 20 } },
  ];
}

/** An agent message's attribution line (D-88), which the prefixes below must
 *  look past: a sub-agent's task *is* a driver command — `spawn: msg: parent |
 *  done` has the child report back — but it arrives under its header. */
const INBOUND_HEADER = /^\[(?:Task|Message|Question) from [\s\S]*?\]\n\n/;

function toolCall(name: string, args: unknown): StreamEvent[] {
  return [
    // Planning, then the call and **no text** — which is what a real turn looks
    // like, and the one shape the fake driver could not produce before. It is
    // also the turn that exposed a dead 🔊 (an entry rendered for its reasoning
    // alone, whose speak button read `entry.text`, i.e. nothing), so without
    // this the fix is unpeekable.
    { type: "reasoning", delta: `I should call ${name} for this.` },
    { type: "tool_call", index: 0, id: `fake_${Date.now()}`, name, argsDelta: JSON.stringify(args) },
    { type: "finish", reason: "tool_calls" },
    { type: "usage", usage: { promptTokens: 1000, completionTokens: 20 } },
  ];
}

/**
 * An offline driver that can drive the *gated* flows (approvals, questions) end
 * to end for the browser — no spend, no key. It reacts to command prefixes in
 * the latest user message so a person can trigger each surface by hand:
 *
 *   write: <path> | <content>   → a write_file call (approval card, X-23 preview)
 *   delete: <path>              → a delete_file call (approval card, X-23 preview)
 *   edit: <path> | <a> => <b>   → an apply_edits batch (unified-diff card, D-53)
 *   run: <command>              → a run_command call (approval card, edit-approve)
 *   bg: <command>               → run_command(background: true) (D-104)
 *   stdin: [id |] <text>        → write_file(process:) — text plus a newline (stdin card)
 *   eof: [id]                   → write_file(process:, close: true)
 *   kill: [id]                  → delete_file(process:)
 *   procs:                      → list_dir(processes: true)
 *                                 (no id: the last process id the conversation named)
 *   read: <path>                → a read_file call
 *   wait: <json>                → read_file with these args verbatim (X-69c), e.g.
 *                                 `wait: {"until":"listening on","wait":120}` —
 *                                 no `process`/`path`: the last process named
 *   loop: [path]                → read_file, over and over, until the tool-round
 *                                 budget pauses the turn (D-79). The one surface
 *                                 that needs a model which will not stop.
 *   ask: <q> [| a, b, c]        → a single-question `ask` form (D-72 escape hatch)
 *   ask@<user|parent>: <q> [| a, b]
 *                               → the same, addressed (P9d); no options unless named
 *   form:                       → a multi-question `ask` form
 *   mcp: <tool> <json>          → a bridged MCP call, e.g. `mcp: srv__echo {"text":"hi"}`
 *   spawn: <task> [;; <task>…]  → spawn_agent, one call per task in one batch (X-56).
 *                                 The task is itself a command for the child:
 *                                 `spawn: msg: parent | done` has it report back.
 *   spawn@<model>: <task>       → spawn_agent on a named model config
 *   spawn#<mode>: <task>        → spawn_agent with a stricter `mode` (P9d);
 *                                 `spawn@<model>#<mode>:` combines the two
 *   msg: <to> | <text>          → send_message
 *   mode@<agent>#<mode>:        → set_agent_mode (P9f2), e.g. `mode@agent-1#code:`
 *   models:                     → list_models
 *
 * It also answers the ephemeral auto-title question (X-09) with a short label
 * taken from the opening message, so labels can be peeked at offline.
 *
 * Anything else echoes like {@link echoDriver}. Once a tool result comes back
 * (the latest message is no longer the user's), it gives a short final answer.
 */
export function fakeAgentDriver(): LlmDriver {
  // Failure shapes, so the Retry surfaces (D-57) are drivable offline: `fail:`
  // is a dead end a retry fixes, `flaky:` a blip it rides out on its own, and
  // `hang:` a request that never answers. Each misbehaves once and then works,
  // because what needs looking at is the *recovery*, not the failure.
  const spent = new Set<string>();
  const scripted = scriptedDriver(fakeAgentScript);
  return {
    async *streamChat(req, opts): AsyncGenerator<StreamEvent> {
      const last = req.messages[req.messages.length - 1];
      const msg =
        last?.role === "user" && typeof last.content === "string"
          ? stripEnvironmentDetails(last.content).trim()
          : "";
      const mode = /^(fail|flaky|hang):/.exec(msg)?.[1];
      if (mode && !spent.has(mode)) {
        if (mode !== "flaky") spent.add(mode); // flaky clears itself once its retries run out
        if (mode === "fail") throw new HttpError(402, "OpenRouter 402 Payment Required: Insufficient credits");
        if (mode === "flaky") {
          flakyLeft -= 1;
          if (flakyLeft <= 0) spent.add("flaky");
          throw new HttpError(503, "OpenRouter 503 Service Unavailable: upstream is busy");
        }
        yield { type: "text", delta: "Let me think about " };
        await new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      }
      yield* scripted.streamChat(req, opts);
    },
  };
}

/** Attempts `flaky:` fails before it settles down — two, so the "retrying 2/2"
 *  notice is reachable without a long wait. */
let flakyLeft = 2;

/** The most recent thing the *person* typed, stripped of JLCode's per-turn
 *  framing (X-25) — as opposed to the last message, which is usually a tool
 *  result. Only `loop:` needs this: every other prefix is answered on the turn
 *  it arrives, before any tool result can push it out of last place. */
function lastUserMessage(req: ChatRequest): string {
  const user = [...req.messages].reverse().find((m) => m.role === "user" && typeof m.content === "string");
  return typeof user?.content === "string" ? stripEnvironmentDetails(user.content).trim().replace(INBOUND_HEADER, "") : "";
}

/** The newest process — the last one a launch result started (`Started in the
 *  background as process …`, or the watchdog's `still running as process …`),
 *  for the background-process commands' default target. A listing or a notice
 *  names older ids after it, so the last id printed is not the newest (P10b
 *  review nit). With no launch in view, the last id anything named. */
function lastProcessId(req: ChatRequest): string {
  const LAUNCH = /(?:Started in the background as|still running as) process (task_[0-9a-f]{12})/g;
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const c = req.messages[i]!.content;
    const ids = typeof c === "string" ? [...c.matchAll(LAUNCH)].map((m) => m[1]!) : [];
    if (ids.length > 0) return ids[ids.length - 1]!;
  }
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const c = req.messages[i]!.content;
    const ids = typeof c === "string" ? c.match(/task_[0-9a-f]{12}/g) : null;
    if (ids) return ids[ids.length - 1]!;
  }
  return "task_unknown";
}

function fakeAgentScript(req: ChatRequest): StreamEvent[] {
    const last = req.messages[req.messages.length - 1];
    // `loop:` keeps calling read_file forever, so the tool-round pause (D-79) is
    // reachable offline. It has to be answered *before* the wrap-up below —
    // that line is what makes every other prefix a one-round affair, and a
    // budget can only be exhausted by a model that refuses to stop.
    if (lastUserMessage(req).startsWith("loop:")) {
      const path = lastUserMessage(req).slice("loop:".length).trim() || "README.md";
      return toolCall("read_file", { path });
    }
    // A `file_url` result just settled (X-43): put the minted URLs into markdown,
    // which is the only way to *see* offline that the browser resolves them. Has
    // to precede the generic wrap-up below, or the picture never gets written.
    if (last?.role === "tool" && typeof last.content === "string" && last.content.includes("/file/")) {
      // `- <path> → <url>  (<mime>, <size>)`, which is what `file_url` reports.
      // Only an image belongs in an `![]()`; a text file embedded that way is a
      // broken-image icon, which is exactly the mistake the tool's description
      // warns against — so the offline model must not make it either.
      const shown = [...last.content.matchAll(/- (\S+) → (\/conversation\/\S+)\s+\((\S+?),/g)].map(
        ([, name, url, mime]) => (mime!.startsWith("image/") ? `![${name}](${url})` : `[${name}](${url})`),
      );
      if (shown.length > 0) {
        return textReply(`Here ${shown.length === 1 ? "it is" : "they are"}:\n\n${shown.join("\n\n")}`);
      }
    }
    // A tool result (or anything non-user) just settled → wrap up the turn.
    if (!last || last.role !== "user") return textReply("Done — the tool ran and reported back.");

    // An attachment message (P8b): a `user` message JLCode wrote, not one the
    // person typed, so none of the `prefix:` commands below can match it. Say
    // what arrived — offline, that is the only way to *see* that the flush put
    // the images where the wire needs them, and it keeps a `read:` of a PNG from
    // falling through to "You said: ".
    if (Array.isArray(last.content)) {
      const images = last.content.filter((part) => part.type === "image_url").length;
      const names = last.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => /^\[\d+\] (.*) \(image\/\w+\)$/.exec(part.text)?.[1])
        .filter((name): name is string => name !== undefined);
      const what = names.length > 0 ? `: ${names.join(", ")}` : "";
      return textReply(`I can see ${images === 1 ? "the image" : `${images} images`}${what}.`);
    }

    // The prefixes below match on what the *user* typed, so the X-25
    // environment block comes off first — otherwise `write: a.txt | hi` would
    // write the timestamp into the file.
    const msg =
      typeof last.content === "string" ? stripEnvironmentDetails(last.content).trim().replace(INBOUND_HEADER, "") : "";
    const after = (p: string) => msg.slice(p.length).trim();

    // The ephemeral auto-title question (X-09) — offline, answer it the way a
    // model would: a few words off the opening message, not an echo of the ask.
    if (msg.startsWith("Ignore the task for one moment. Name this conversation.")) {
      const opening = req.messages.find((m) => m.role === "user");
      // The opening turn carries X-25's environment block too, and it must come
      // off *before* the words are counted — otherwise a short message (or a
      // bare driver prefix like `form:`, which leaves nothing behind) titles the
      // thread `<environment_details> # Current Time …`. Seen in a peek.
      const words = stripEnvironmentDetails(typeof opening?.content === "string" ? opening.content : "")
        .replace(/^\w+:\s*/, "") // drop a driver prefix like `run:` / `read:`
        .split(/\s+/)
        .filter((w) => w !== "")
        .slice(0, 5)
        .join(" ");
      return textReply(words === "" ? "A new conversation" : words[0]!.toUpperCase() + words.slice(1));
    }

    if (msg.startsWith("write:")) {
      const [rawPath, ...rest] = after("write:").split("|");
      const path = (rawPath ?? "note.txt").trim() || "note.txt";
      const content = rest.join("|").trim() || "hello from JLCode\n";
      return toolCall("write_file", { path, content });
    }
    // An apply_edits batch (D-53), so the unified-diff approval card is peekable
    // offline: `edit: a.txt | old => new ; older => newer | b.txt | x => y`
    if (msg.startsWith("edit:")) {
      const files = after("edit:")
        .split("|")
        .map((s) => s.trim())
        .filter((s) => s !== "");
      const out: { path: string; edits: { old_string: string; new_string: string }[] }[] = [];
      for (const part of files) {
        if (part.includes("=>")) {
          const edits = part.split(";").map((pair) => {
            const [o, n] = pair.split("=>");
            return { old_string: (o ?? "").trim(), new_string: (n ?? "").trim() };
          });
          if (out.length > 0) out[out.length - 1]!.edits.push(...edits);
        } else {
          out.push({ path: part, edits: [] });
        }
      }
      return toolCall("apply_edits", { files: out });
    }
    // `delete: <path>` — the delete_file approval card and its file preview (X-23).
    if (msg.startsWith("delete:")) return toolCall("delete_file", { path: after("delete:") || "note.txt" });
    if (msg.startsWith("run:")) return toolCall("run_command", { command: after("run:") || "echo hi" });
    // Background processes (D-104), so P10c's peek can drive them offline:
    //   `bg: <command>`        run_command(background: true)
    //   `stdin: [id |] text`   write_file(process:) — `text` plus a newline
    //   `eof: [id]`            write_file(process:, close: true)
    //   `kill: [id]`           delete_file(process:)
    //   `procs:`               list_dir(processes: true)
    // A missing id means the most recent process this conversation named.
    if (msg.startsWith("bg:")) {
      return toolCall("run_command", { command: after("bg:") || "sleep 60", background: true });
    }
    if (msg.startsWith("stdin:")) {
      const body = after("stdin:");
      const bar = body.indexOf("|");
      const named = bar >= 0 ? body.slice(0, bar).trim() : "";
      const id = /^task_\w+$/.test(named) ? named : lastProcessId(req);
      const text = /^task_\w+$/.test(named) ? body.slice(bar + 1).trim() : body;
      return toolCall("write_file", { process: id, content: `${text}\n` });
    }
    if (msg.startsWith("eof:")) return toolCall("write_file", { process: after("eof:") || lastProcessId(req), close: true });
    if (msg.startsWith("kill:")) return toolCall("delete_file", { process: after("kill:") || lastProcessId(req) });
    if (msg.startsWith("procs:")) return toolCall("list_dir", { processes: true });
    if (msg.startsWith("read:")) return toolCall("read_file", { path: after("read:") || "README.md" });
    // A wait (X-69): read_file's args verbatim, so the pane's status line
    // (X-69c) is peekable offline. Neither `process` nor `path` → the last
    // process this conversation named.
    if (msg.startsWith("wait:")) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(after("wait:") || "{}") as Record<string, unknown>;
      } catch {
        return textReply(`fake driver: \`wait:\` wants JSON args for read_file, got ${JSON.stringify(after("wait:"))}`);
      }
      if (args.process === undefined && args.path === undefined) args = { process: lastProcessId(req), ...args };
      return toolCall("read_file", args);
    }
    // `show:` is `read:`'s opposite number (X-43): the file goes to *Joshua*, not
    // to the model, so the peek can see a picture the fake driver never looked at.
    if (msg.startsWith("show:")) {
      const paths = after("show:")
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p !== "");
      return toolCall("file_url", { paths: paths.length > 0 ? paths : ["README.md"] });
    }
    // `todo:` reads the shared list; `todo: {"add":["one"]}` writes it, args
    // verbatim. The write is refused until a read has happened (the X-31
    // barrier), so a peek sends the bare form first — which is the barrier
    // working, not the fake misbehaving.
    if (msg.startsWith("todo:")) {
      const rest = after("todo:");
      if (rest === "") return toolCall("todo_read", {});
      try {
        return toolCall("todo_write", JSON.parse(rest) as Record<string, unknown>);
      } catch {
        return textReply(`fake driver: \`todo:\` wants JSON args for todo_write, got ${JSON.stringify(rest)}`);
      }
    }
    // `ask: <question>` — or `ask: <question> | a, b, c` to name the options,
    // which is what poses the D-72 card with something other than Yes/No.
    const ask = /^ask(?:@(\w+))?:/.exec(msg);
    if (ask) {
      const to = ask[1];
      const [q, opts] = msg.slice(ask[0].length).trim().split("|");
      const options = opts
        ? opts
            .split(",")
            .map((o) => o.trim())
            .filter(Boolean)
        : to
          ? []
          : ["Yes", "No"];
      return toolCall("ask", {
        ...(to ? { to } : {}),
        question: (q ?? "").trim() || "How should I proceed?",
        ...(options.length > 0 ? { options } : {}),
      });
    }
    // A bridged MCP tool by its namespaced name, args verbatim (P7b) — the only
    // way to drive an MCP call offline, and how the D-48 learn card is peeked.
    if (msg.startsWith("mcp:")) {
      const rest = after("mcp:");
      const space = rest.indexOf(" ");
      const name = space < 0 ? rest : rest.slice(0, space);
      let args: unknown = {};
      try {
        args = space < 0 ? {} : JSON.parse(rest.slice(space + 1));
      } catch {
        /* malformed JSON → call it with no args and let the tool complain */
      }
      return toolCall(name || "unknown_tool", args);
    }
    // Sub-agents (X-56): the three agent tools, so a whole tree is drivable
    // offline — and testable end to end without a model.
    const spawn = /^spawn(?:@([^:#]+))?(?:#(\w+))?:/.exec(msg);
    if (spawn) {
      const model = spawn[1]?.trim();
      const mode = spawn[2];
      const tasks = msg
        .slice(spawn[0].length)
        .split(" ;; ")
        .map((t) => t.trim())
        .filter((t) => t !== "");
      return toolCalls(
        (tasks.length > 0 ? tasks : ["say hello"]).map((task) => ({
          name: "spawn_agent",
          args: { task, ...(model ? { model } : {}), ...(mode ? { mode } : {}) },
        })),
      );
    }
    if (msg.startsWith("msg:")) {
      const [to, ...rest] = after("msg:").split("|");
      return toolCall("send_message", { to: (to ?? "").trim() || "parent", text: rest.join("|").trim() || "hello" });
    }
    const setMode = /^mode@([^:#]+)#(\w+):/.exec(msg);
    if (setMode) return toolCall("set_agent_mode", { to: setMode[1]!.trim(), mode: setMode[2] });
    if (msg.startsWith("models:")) return toolCall("list_models", {});
    if (msg.startsWith("demo")) return textReply(RICH_MD);
    if (msg.startsWith("form:")) {
      return toolCall("ask", {
        questions: [
          { header: "Store", question: "Which store should I use?", options: ["sqlite", "postgres"] },
          {
            header: "Targets",
            question: "Which environments?",
            options: ["dev", "staging", "prod"],
            multiSelect: true,
          },
          // One `required` field, so the peek can pose the case where the skip is
          // withheld — and see that typing still satisfies it (D-72).
          { header: "Ticket", question: "Which ticket is this for?", required: true },
          { header: "Notes", question: "Anything else I should know?" },
        ],
      });
    }
  return echoReply(msg);
}

/** A solid-colour PNG as a data URI — a clean, offline `<img src>` for the peek
 *  (base64, no spaces/parens, so marked parses it and DOMPurify keeps it). */
function solidPngDataUri(w: number, h: number, [r, g, b]: [number, number, number]): string {
  const crc32 = (buf: Buffer): number => {
    let c = ~0;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const off = y * (1 + w * 3);
    for (let x = 0; x < w; x++) {
      const p = off + 1 + x * 3;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
    }
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** A rich-markdown reply for the P5d browser peek: a heading, a list, an inline
 *  image (data URI — no network), and a mermaid diagram, so rendering can be
 *  eyeballed offline. Not used by tests; only the `demo` prefix reaches it. */
const RICH_MD = [
  "## Rich rendering check",
  "",
  "A few things at once:",
  "",
  "- **bold**, `inline code`, and a [link](https://example.com)",
  "- an inline image below, then a diagram",
  "",
  `![an inline image](${solidPngDataUri(150, 48, [0xe0, 0x79, 0x6b])})`,
  "",
  "```mermaid",
  "graph LR",
  "  A[User] --> B{JLCode}",
  "  B -->|tool| C[Sandbox]",
  "  B -->|reply| D[Browser]",
  "```",
  "",
  "That's the lot.",
].join("\n");

function echoReply(said: string): StreamEvent[] {
  const events: StreamEvent[] = [{ type: "reasoning", delta: "(considering) " }, ...textReply(`You said: ${said}`)];
  return events;
}
