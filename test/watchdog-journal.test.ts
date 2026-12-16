/**
 * H-37 — the command watchdog leaves a journal trail.
 *
 * The watchdog's ask is an out-of-band model call whose only other trace is the
 * `llm` record written *after* it returns. A question that hung (a stalled
 * stream, a queued Flex endpoint) or threw left no sign the timer ever fired, so
 * "why didn't it break out at 30 min?" couldn't be answered from the log. Every
 * step now writes a `note`: armed → fired/asking → answered | failed | no
 * decision | skipped. These tests pin that trail for each outcome, on a tiny
 * interval and a fake driver (Tier 0/1, free).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { Sandbox } from "../src/tools/sandbox";
import { TaskRegistry } from "../src/tools/task-registry";
import { ProcessStore } from "../src/tools/process-store";
import { runCommandTool } from "../src/tools/shell-tool";
import { fileTools } from "../src/tools/file-tools";
import { ModeApprovalGate } from "../src/tools/mode-gate";
import { ToolRegistry } from "../src/tools/registry";
import { Session } from "../src/session/session";
import type { ChatRequest, LlmDriver, StreamEvent } from "../src/llm/types";
import type { ModelConfig } from "../src/config/types";
import type { SessionEvent } from "../src/session/types";

const posix = process.platform !== "win32";

let root: string;
let data: string;
let store: ProcessStore;
const opened: Session[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-wdj-ws-"));
  data = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-wdj-data-"));
  store = new ProcessStore(path.join(data, "processes"));
});
afterEach(() => {
  for (const s of opened.splice(0)) s.disposeProcesses();
  store.stop();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
});

const config: ModelConfig = {
  id: "cfg_x",
  name: "T",
  openRouterKey: "sk",
  model: "m",
  defaultMode: "code",
  defaultApproval: "full-auto",
  createdAt: "",
  updatedAt: "",
};

const toolCall = (name: string, args: unknown): StreamEvent[] => [
  { type: "tool_call", index: 0, id: `c_${Math.random().toString(16).slice(2)}`, name, argsDelta: JSON.stringify(args) },
  { type: "finish", reason: "tool_calls" },
];
const text = (t: string): StreamEvent[] => [
  { type: "text", delta: t },
  { type: "finish", reason: "stop" },
];
const lastContent = (req: ChatRequest): string => {
  const c = req.messages[req.messages.length - 1]?.content;
  return typeof c === "string" ? c : "";
};

/** A driver whose turns run `command`, then end on its result; the watchdog
 *  question is handed to `onAsk`. */
function driverFor(command: string, onAsk: () => AsyncGenerator<StreamEvent>): LlmDriver {
  return {
    async *streamChat(req): AsyncGenerator<StreamEvent> {
      const last = req.messages[req.messages.length - 1];
      if (lastContent(req).includes("[watchdog]")) yield* onAsk();
      else if (last?.role === "tool") yield* text("done");
      else yield* toolCall("run_command", { command });
    },
  };
}

function makeSession(driver: LlmDriver, watchdogMs: number): { session: Session; notes: string[] } {
  const session = new Session({
    config,
    driver,
    tools: new ToolRegistry([...fileTools(), runCommandTool()]),
    sandbox: new Sandbox([root]),
    processes: store,
    tasks: new TaskRegistry({ graceMs: 200 }),
    watchdogMs,
    mode: "code",
    approval: "full-auto",
    buildGate: (m, a) => new ModeApprovalGate(m, a, []),
  });
  opened.push(session);
  const notes: string[] = [];
  session.onEvent((e: SessionEvent) => {
    if (e.type === "debug" && e.record.kind === "note" && e.record.message.startsWith("[watchdog]")) notes.push(e.record.message);
  });
  return { session, notes };
}

describe("the watchdog journals every step (H-37)", () => {
  it.skipIf(!posix)("armed → asking → answered kill, in order", async () => {
    const { session, notes } = makeSession(
      driverFor("sleep 30", async function* () {
        yield* toolCall("decide_kill", { action: "kill" });
      }),
      40,
    );
    await session.send("go");
    expect(notes[0]).toMatch(/^\[watchdog\] armed for task_[0-9a-f]+: asks at \d{4}-\d\d-\d\dT.*Z \(interval 40 ms\)\.$/);
    expect(notes[1]).toMatch(/^\[watchdog\] fired for task_[0-9a-f]+ after ~\d+ min; asking the model/);
    expect(notes[1]).toContain("no answer note after this means the call is still pending");
    expect(notes[2]).toMatch(/^\[watchdog\] model answered "kill" for task_[0-9a-f]+ after \d+ ms\.$/);
    expect(notes).toHaveLength(3); // killed: never re-armed
  });

  it.skipIf(!posix)("a failing question is journalled with its error, then re-armed", async () => {
    let asks = 0;
    const { session, notes } = makeSession(
      driverFor("sleep 30", async function* () {
        asks++;
        if (asks === 1) throw new Error("provider 503: flex queue full");
        yield* toolCall("decide_kill", { action: "kill" });
      }),
      40,
    );
    await session.send("go");
    const failed = notes.find((n) => n.includes("failed"));
    expect(failed).toMatch(/question about task_[0-9a-f]+ failed after \d+ ms: provider 503: flex queue full — keeping it\.$/);
    // keep → armed again → asked again → kill
    expect(notes.filter((n) => n.includes("armed for"))).toHaveLength(2);
    expect(notes.at(-1)).toMatch(/model answered "kill"/);
  });

  it.skipIf(!posix)("a reply with no decide_kill call says so, and keeps", async () => {
    let asks = 0;
    const { session, notes } = makeSession(
      driverFor("sleep 30", async function* () {
        asks++;
        if (asks === 1) yield* text("hmm, not sure");
        else yield* toolCall("decide_kill", { action: "kill" });
      }),
      40,
    );
    await session.send("go");
    expect(notes).toContainEqual(expect.stringMatching(/the model's reply had no decide_kill call \(finish: stop\); treating as "keep"\./));
    expect(notes).toContainEqual(expect.stringMatching(/model answered "keep"/));
  });

  it.skipIf(!posix)("over a spend cap it does not ask — it keeps the command and asks later (X-64b)", async () => {
    let asks = 0;
    const holder: { s?: Session } = {};
    const inner = driverFor("sleep 30", async function* () {
      asks++;
      yield* toolCall("decide_kill", { action: "kill" });
    });
    const driver: LlmDriver = {
      async *streamChat(req, opts) {
        // The turn's own call is made; then the cap is reached.
        if (!lastContent(req).includes("[watchdog]") && req.messages.at(-1)?.role !== "tool") holder.s!.spendCapUsd = 0;
        yield* inner.streamChat(req, opts);
      },
    };
    const { session, notes } = makeSession(driver, 40);
    holder.s = session;
    session.onEvent((e: SessionEvent) => {
      // A person raises the cap once the watchdog has declined to ask.
      if (e.type === "debug" && e.record.kind === "note" && e.record.message.includes("a spend cap binds")) session.spendCapUsd = undefined;
    });
    await session.send("go");
    expect(notes[1]).toMatch(/fired for task_[0-9a-f]+ after ~\d+ min, but a spend cap binds \(this thread's\); not asked — keeping it\.$/);
    expect(notes.filter((n) => n.includes("armed for"))).toHaveLength(2);
    expect(asks).toBe(1); // asked only once the cap was lifted
    expect(notes.at(-1)).toMatch(/model answered "kill"/);
  });

  it.skipIf(!posix)("a hung question leaves 'asking' as the last note — the signature of a pending call", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let asked!: () => void;
    const askedP = new Promise<void>((r) => (asked = r));
    const { session, notes } = makeSession(
      driverFor("sleep 30", async function* () {
        asked();
        await gate; // a stream that never answers (until the test lets go)
        yield* toolCall("decide_kill", { action: "kill" });
      }),
      40,
    );
    const turn = session.send("go");
    await askedP;
    expect(notes.at(-1)).toMatch(/fired for task_[0-9a-f]+ .*asking the model/);
    release();
    await turn;
    expect(notes.at(-1)).toMatch(/model answered "kill"/);
  });
});
