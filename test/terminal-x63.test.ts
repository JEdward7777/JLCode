/**
 * The pull-out terminal's server side (X-63, D-131): the store against real
 * PTYs running a plain `/bin/sh` with no startup files, and its routes over a
 * real socket. Every wait is on a condition — a marker the shell computes
 * (`$((40+2))`), so the echo of the typed command can never satisfy it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import headless from "@xterm/headless";
import { TerminalStore, defaultShell, inTerminal, parseSize, shellEnv, unfinished, type TerminalDeps, type TerminalFrame, type TerminalViewer } from "../src/terminal/terminal";
import { createServer } from "../src/server/server";
import { startNodeServer } from "../src/server/node-adapter";
import { ConversationStore } from "../src/persist/conversation-store";
import { echoDriver } from "../src/session/fake";
import { Session } from "../src/session/session";
import type { ModelConfig } from "../src/config/types";

const SIZE = { cols: 80, rows: 24 };
const PROMPT = "READY>";

let root: string;
let work: string;
let stores: TerminalStore[];

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-term-")));
  work = path.join(root, "work");
  fs.mkdirSync(work);
  stores = [];
});
afterEach(async () => {
  await Promise.all(stores.map((s) => s.closeAll()));
  fs.rmSync(root, { recursive: true, force: true });
});

function makeStore(patch: Partial<TerminalDeps> = {}): TerminalStore {
  const store = new TerminalStore({
    dir: path.join(root, "terminals"),
    cwd: work,
    env: { PATH: process.env.PATH, HOME: root, PS1: `${PROMPT} ` },
    shell: { file: "/bin/sh", args: [] },
    ...patch,
  });
  stores.push(store);
  return store;
}

async function until(what: string | (() => string), cond: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + 10_000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`never happened: ${typeof what === "string" ? what : what()}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A browser, as far as the store can tell: applies frames to its own screen. */
class Page {
  readonly term = new headless.Terminal({ ...SIZE, scrollback: 3000, allowProposedApi: true });
  readonly frames: TerminalFrame[] = [];
  constructor(readonly viewer: TerminalViewer) {
    void this.pump();
  }
  static async open(store: TerminalStore, thread: string, size = SIZE): Promise<Page> {
    return new Page((await store.open(thread, size))!);
  }
  private async pump(): Promise<void> {
    while (!this.viewer.closed) {
      const f = this.viewer.next();
      if (!f) {
        await this.viewer.wait(1000);
        continue;
      }
      this.frames.push(f);
      if (f.type === "screen") {
        await new Promise<void>((r) => this.term.write("\x1bc", r));
        this.term.resize(f.cols, f.rows);
      }
      if (f.type === "size") this.term.resize(f.cols, f.rows);
      if (f.type === "screen" || f.type === "data") await new Promise<void>((r) => this.term.write(f.data, r));
    }
  }
  text(): string {
    return screenText(this.term);
  }
  sees(text: string): Promise<void> {
    return until(() => `${JSON.stringify(text)} on screen; it shows:\n${this.text()}`, () => this.text().includes(text));
  }
}

function screenText(term: InstanceType<typeof headless.Terminal>): string {
  const b = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)!.translateToString(true));
  return lines.join("\n").trimEnd();
}

/** Running, and not a zombie nobody has reaped yet. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform !== "linux") return true;
    return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

async function pidIn(file: string): Promise<number> {
  const at = path.join(work, file);
  await until(`${file} written`, () => fs.existsSync(at) && /\d+\n/.test(fs.readFileSync(at, "utf8")));
  return Number(fs.readFileSync(at, "utf8"));
}

describe("small pieces", () => {
  it("parseSize takes whole sizes in range and nothing else", () => {
    expect(parseSize("120", "40")).toEqual({ cols: 120, rows: 40 });
    for (const [c, r] of [["", ""], [undefined, undefined], ["80.5", "24"], ["1", "24"], ["80", "0"], ["99999", "24"], ["x", "y"]])
      expect(parseSize(c, r), `${c}x${r}`).toBeUndefined();
  });

  it("the shell's environment loses npx's npm settings and the launching window, not the person's own", () => {
    const env = shellEnv({ PATH: "/bin", npm_config_cache: "/tmp/x", NPM_TOKEN: "mine", INIT_CWD: "/", TMUX: "1", COLUMNS: "9", A: undefined });
    expect(env).toEqual({ PATH: "/bin", NPM_TOKEN: "mine", TERM: "xterm-256color", COLORTERM: "truecolor" });
  });

  it("uses $SHELL when it exists, PowerShell on Windows, a login shell on a Mac", () => {
    expect(defaultShell({ SHELL: "/bin/sh" }, "linux")).toEqual({ file: "/bin/sh", args: [] });
    expect(defaultShell({ SHELL: "/bin/sh" }, "darwin").args).toEqual(["-l"]);
    expect(defaultShell({ SHELL: "/no/such" }, "linux").file).toMatch(/^\/bin\/(bash|sh)$/);
    expect(defaultShell({}, "win32").file).toBe("powershell.exe");
  });

  it("unfinished finds the half sequence output was cut in", () => {
    expect(unfinished("abc\x1b")).toBe("\x1b");
    expect(unfinished("abc\x1b[38;5;1")).toBe("\x1b[38;5;1");
    expect(unfinished("\x1b]0;tit")).toBe("\x1b]0;tit");
    expect(unfinished("\x1b]0;tit\x1b")).toBe("\x1b]0;tit\x1b");
    expect(unfinished("\x1b(")).toBe("\x1b(");
    for (const whole of ["", "abc", "\x1b[31m", "\x1b]0;t\x07", "\x1b]0;t\x1b\\", "\x1b]0;broken\x1b[0m and on"]) expect(unfinished(whole), JSON.stringify(whole)).toBe("");
    expect(unfinished(`\x1bP${"q".repeat(100_000)}`)).toBe("\x1bP");
  });
});

describe.skipIf(process.platform === "win32")("TerminalStore, with real shells", () => {
  it("runs commands in the workspace folder and shows what they print", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", "echo n$((40+2)); pwd\r");
    await page.sees("n42");
    await page.sees(work);
    expect(page.frames[0]).toMatchObject({ type: "screen", ...SIZE, running: true });
  });

  it("hidden and shown again: the program kept running, and nothing it said is missing", async () => {
    const store = makeStore();
    const first = await Page.open(store, "t1");
    await first.sees(PROMPT);
    store.input("t1", "echo go$((1+1)); while [ ! -f stop ]; do sleep 0.02; done; echo over$((1+1))\r");
    await first.sees("go2");
    store.leave("t1", first.viewer);
    expect(store.isRunning("t1")).toBe(true);
    fs.writeFileSync(path.join(work, "stop"), "");
    const again = await Page.open(store, "t1");
    await again.sees("over2");
    expect(again.text()).toContain("go2");
  });

  it("a page joining in the middle of a flood ends with the same screen as one there all along", async () => {
    const store = makeStore();
    const a = await Page.open(store, "t1");
    await a.sees(PROMPT);
    store.input("t1", `i=0; while [ $i -lt 4000 ]; do printf '\\033[3%dmline %d\\033[0m\\n' $((i%8)) $i; i=$((i+1)); done; echo end$((1+1))\r`);
    const joined: Page[] = [];
    for (const at of [300, 1500, 2600]) {
      await until(`line ${at}`, () => a.text().includes(`line ${at}`) || a.text().includes("end2"));
      joined.push(await Page.open(store, "t1"));
    }
    await until("the prompt after it", () => /end2\nREADY>$/.test(a.text()));
    for (const b of joined) await until("the same screen, line for line", () => b.text() === a.text());
  });

  it("two threads are separate", async () => {
    const store = makeStore();
    const [a, b] = [await Page.open(store, "a"), await Page.open(store, "b")];
    await a.sees(PROMPT);
    await b.sees(PROMPT);
    store.input("a", "X=only-a; echo a$((1+1))\r");
    store.input("b", 'echo "b[$X]$((1+1))"\r');
    await a.sees("a2");
    await b.sees("b[]2");
    expect(b.text()).not.toContain("only-a");
    await store.close("a");
    expect(store.isRunning("a")).toBe(false);
    expect(store.isRunning("b")).toBe(true);
  });

  it("closing kills the shell, what it runs in front, and what it left in the background — even ignoring the hangup", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    // Each stubborn: SIGHUP ignored, one in the background, one a grandchild in front.
    fs.writeFileSync(path.join(work, "deaf.sh"), `trap '' HUP TERM\necho $$ > $1\nwhile :; do sleep 0.05; done\n`);
    store.input("t1", "echo $$ > shell; sh deaf.sh back & sh -c 'sh deaf.sh front; :'\r");
    const pids = [await pidIn("shell"), await pidIn("back"), await pidIn("front")];
    expect(pids.map(alive)).toEqual([true, true, true]);
    const t0 = Date.now();
    await store.close("t1");
    expect(Date.now() - t0).toBeLessThan(2500);
    await until("all gone", () => !pids.some(alive));
  });

  it("a plain shell goes at once on closeAll, and nothing opens afterwards", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", "echo $$ > shell\r");
    const pid = await pidIn("shell");
    await store.closeAll();
    expect(alive(pid)).toBe(false);
    expect(await store.open("t1", SIZE)).toBeUndefined();
    expect(page.viewer.closed).toBe(true);
  });

  it("after a restart the old output is back, with a fresh prompt under it; unused restarts add nothing", async () => {
    const one = makeStore();
    const page = await Page.open(one, "t1");
    await page.sees(PROMPT);
    one.input("t1", "printf '\\033[31mred%d\\033[0m\\n' $((40+2))\r");
    await page.sees("red42");
    await one.closeAll();
    const file = path.join(root, "terminals", "t1.ansi");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const saved = fs.readFileSync(file, "utf8");
    expect(saved).toContain("\x1b[31mred42");

    for (let i = 0; i < 3; i++) {
      const next = makeStore();
      const p = await Page.open(next, "t1");
      await until("a prompt after the line", () => /earlier output; that shell has ended —\nREADY>$/.test(p.text()));
      expect(p.text()).toContain("red42");
      expect(p.text().split("earlier output")).toHaveLength(2);
      await next.closeAll();
      expect(fs.readFileSync(file, "utf8")).toBe(saved);
    }
  });

  it("exiting the shell closes the panel, wherever it is; the next open has a new shell under the old output", async () => {
    const store = makeStore();
    const done: string[] = [];
    store.onDone((t) => done.push(t));
    for (const [i, leave] of ["exit 3\r", "\x04"].entries()) {
      store.setShown("t1", true);
      const page = await Page.open(store, "t1");
      await until("a prompt", () => page.text().endsWith(PROMPT));
      store.input("t1", `echo was$((${i}+40))\r`);
      await page.sees(`was${i + 40}`);
      if (i === 1) store.leave("t1", page.viewer); // hidden at the time: just the same
      store.input("t1", leave);
      store.input("t1", "ls\r"); // typed on behind it: starts nothing
      await until("told", () => done.length === i + 1);
      expect(store.isShown("t1")).toBe(false);
      expect(store.isRunning("t1")).toBe(false);
      store.input("t1", "\r");
    }
    expect(done).toEqual(["t1", "t1"]);
    expect(store.isRunning("t1")).toBe(false);
    const [a, b] = await Promise.all([Page.open(store, "t1"), Page.open(store, "t1")]); // two at once: one shell
    await until("a fresh prompt", () => /was41[^]*earlier output; that shell has ended —\nREADY>$/.test(a.text()));
    expect(a.text()).toContain("was40");
    expect(a.text().split("earlier output")).toHaveLength(3);
    await until("the same", () => b.text() === a.text());
  });

  it("leaving a subshell is not exiting", async () => {
    const store = makeStore();
    store.setShown("t1", true);
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", "PS1='SUB> ' sh\r");
    await until("subshell", () => page.text().endsWith("SUB>"));
    store.input("t1", "\x04");
    await until("back", () => page.text().endsWith(PROMPT));
    store.input("t1", "echo still$((1+1))\r");
    await page.sees("still2");
    expect(store.isShown("t1")).toBe(true);
  });

  it("a shell that ends before it was used leaves the panel open to be read; Enter tries again", async () => {
    const store = makeStore({ shell: { file: "/bin/sh", args: ["-c", 'if [ -f good ]; then exec sh; else echo "broken rc"; fi'] } });
    store.setShown("t1", true);
    const page = await Page.open(store, "t1");
    await page.sees("press Enter to try again");
    expect(page.text()).toContain("broken rc");
    expect(store.isShown("t1")).toBe(true);
    store.input("t1", "x");
    expect(store.isRunning("t1")).toBe(false);
    fs.writeFileSync(path.join(work, "good"), "");
    store.input("t1", "\r");
    // The Enter is not for the new shell; what follows it is, from its first letter.
    store.input("t1", "\recho a$((40+2))b");
    store.input("t1", "c\r");
    await page.sees("a42bc");
    expect(page.text()).toContain(`${PROMPT} `);
  });

  it("a shell that cannot be started again runs nothing of what was typed for it", async () => {
    let broken = false;
    const { spawn } = await import("@lydell/node-pty");
    const store = makeStore({
      shell: { file: "/bin/sh", args: ["-c", "if [ -f good ]; then exec sh; fi"] },
      pty: async () => ({ spawn: ((...a: Parameters<typeof spawn>) => { if (broken) throw new Error("no more"); return spawn(...a); }) as typeof spawn }), // prettier-ignore
    });
    const page = await Page.open(store, "t1");
    await page.sees("press Enter to try again");
    broken = true;
    store.input("t1", "\rtouch one\r");
    store.input("t1", "touch two\r");
    await page.sees("could not start a shell: no more");
    broken = false;
    fs.writeFileSync(path.join(work, "good"), "");
    store.input("t1", "\recho a$((40+2))b\r");
    await page.sees("a42b");
    expect(fs.readdirSync(work)).toEqual(["good"]);
  });

  it("✕ and the server stopping leave the flag as it was", async () => {
    const store = makeStore();
    for (const t of ["x", "stop"]) {
      store.setShown(t, true);
      const page = await Page.open(store, t);
      await page.sees(PROMPT);
      store.input(t, "true\r");
    }
    await store.close("x");
    await store.closeAll();
    const next = makeStore();
    expect([next.isShown("x"), next.isShown("stop")]).toEqual([true, true]);
  });

  it("a shell that dies in the alternate screen leaves the next one a normal screen", async () => {
    const store = makeStore();
    const first = await Page.open(store, "t1");
    await first.sees(PROMPT);
    store.input("t1", "echo before$((1+1)); printf '\\033[?1049h\\033[?25l\\033[?1003h\\033[?2004h\\033[3;5r'; read x; kill -9 $$\r");
    // Seen first: what a shell prints in the instant it is killed can be lost.
    await until("in it", () => first.term.buffer.active.type === "alternate" && first.term.modes.bracketedPasteMode);
    store.input("t1", "\r");
    await until("ended", () => !store.isRunning("t1"));
    const page = await Page.open(store, "t1");
    await until("new prompt", () => /has ended —\nREADY>$/.test(page.text()));
    expect(page.term.buffer.active.type).toBe("normal");
    expect(page.text()).toContain("before2");
    expect(page.term.modes.mouseTrackingMode).toBe("none");
    expect(page.term.modes.bracketedPasteMode).toBe(false);
  });

  it.each(["✕", "server stop", "the shell dying", "a hangup"])("an unread paste is gone when the terminal ends by %s: nothing touches its fd again", async (how) => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    // Someone else's files, opened and appended to all the while, as the log is.
    const log = path.join(work, "log");
    let stop = false;
    const others = [0, 1].map(async (i) => {
      while (!stop) await fs.promises.appendFile(`${log}${i}`, "line\n");
    });
    const pty = (store as any).terminals.get("t1").pty as { fd: number; _socket: { destroyed: boolean }; _writeStream: { _writeQueue: unknown[] } };
    const late: number[] = [];
    let writes = 0;
    const real = fs.writeSync;
    const spy = vi.spyOn(fs, "writeSync").mockImplementation(((...a: Parameters<typeof fs.writeSync>) => {
      if (a[0] === pty.fd) {
        writes++;
        if (pty._socket.destroyed) late.push(writes);
      }
      return real(...a);
    }) as typeof fs.writeSync);
    try {
      store.input("t1", "echo $$ > shell; stty raw -echo; echo go > go; sleep 987\r");
      await until("not reading", () => fs.existsSync(path.join(work, "go")));
      const shell = await pidIn("shell");
      store.input("t1", "PASTE".repeat(1 << 17));
      const tried = writes;
      await until("still trying", () => writes > tried + 2);
      if (how === "✕") await store.close("t1");
      else if (how === "server stop") await store.closeAll();
      else if (how === "a hangup") process.kill(shell, "SIGHUP");
      else process.kill(shell, "SIGKILL");
      await until("closed", () => pty._socket.destroyed);
      const after = writes;
      await new Promise((r) => setTimeout(r, 250)); // longer than any retry waits
      expect(writes).toBe(after);
      expect(late).toEqual([]);
      expect(pty._writeStream._writeQueue).toEqual([]); // the library's own is never used
    } finally {
      stop = true;
      spy.mockRestore();
      await Promise.all(others);
    }
    for (const i of [0, 1]) expect(fs.readFileSync(`${log}${i}`, "utf8")).toMatch(/^(line\n)+$/);
  });

  /** Says "go" when it is in the foreground. Said by the shell, before it starts
   *  the sleep, a ^C can come while it is doing so and miss both, in any terminal. */
  const SLEEP = "sh -c 'echo go > go; exec sleep 987'\r";

  it("^C gets through a paste nobody is reading, and none of the paste is run", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", SLEEP);
    await until("sleeping", () => fs.existsSync(path.join(work, "go")));
    const spy = vi.spyOn(fs, "writeSync");
    store.input("t1", "echo x >> ran\r".repeat(15_000));
    await new Promise((r) => setTimeout(r, 300));
    expect(spy.mock.calls.length).toBeLessThan(40); // it waits between tries
    spy.mockRestore();
    store.input("t1", "\x03");
    store.input("t1", "echo free$((1+1))\r");
    await page.sees("free2");
    expect(fs.existsSync(path.join(work, "ran"))).toBe(false);
  });

  // 5 to 12 KB: the kernel takes all of it, and looks at the first 4 only.
  it.each([1, 5, 8, 12, 64, 100])("^C behind %i KB of unread paste: none of it is run, and what is typed after the ^C is", async (kb) => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", SLEEP);
    await until("sleeping", () => fs.existsSync(path.join(work, "go")));
    const line = "echo x >> ran\r";
    store.input("t1", line.repeat(Math.ceil((kb * 1024) / line.length)));
    store.input("t1", "\x03echo one$((1+1))\r"); // typed so fast that it came as one
    store.input("t1", "echo two$((1+1))\r");
    await page.sees("two2");
    expect(page.text()).toMatch(/one2[^]*two2/);
    expect(fs.existsSync(path.join(work, "ran"))).toBe(false);
  });

  /** A raw-mode program that reads `first` bytes into `a`, waits for the file
   *  `on`, then reads `rest` into `b`. */
  async function rawReader(store: TerminalStore, first: number, rest: number): Promise<void> {
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", `stty raw -echo; echo go > go; head -c ${first} > a; echo > a-done; while [ ! -f on ]; do sleep 0.02; done; head -c ${rest} > b; echo > b-done\r`);
    await until("raw", () => fs.existsSync(path.join(work, "go")));
  }
  const done = (f: string) => until(f, () => fs.existsSync(path.join(work, `${f}-done`)));
  /** All that was typed is with the kernel, or dropped. */
  const settledInput = (store: TerminalStore) => {
    const { keys } = (store as unknown as { terminals: Map<string, { keys: { queue: Buffer; interrupting: boolean } }> }).terminals.get("t1")!;
    return until("the input is settled", () => !keys.interrupting && keys.queue.length === 0);
  };
  const read = (f: string) => fs.readFileSync(path.join(work, f), "latin1");

  it("a ^C inside a bracketed paste is text: all of it arrives, however it was cut up", async () => {
    const store = makeStore();
    const text = `\x1b[200~${"a".repeat(90_000)}\x03\x1a${"b".repeat(3000)}\x1b[201~`;
    await rawReader(store, 1, text.length - 1);
    store.input("t1", text.slice(0, 4)); // half the marker
    store.input("t1", text.slice(4, 80_000));
    await done("a");
    store.input("t1", text.slice(80_000, 90_007)); // up to and with the ^C
    store.input("t1", text.slice(90_007, -3));
    store.input("t1", text.slice(-3));
    fs.writeFileSync(path.join(work, "on"), "");
    await done("b");
    expect(read("a") + read("b") === text).toBe(true);
  });

  it("a paste cut short by ^C is ended for a program that has seen its start, and only for one", async () => {
    const paste = `\x1b[200~${"a".repeat(90_000)}\x1b[201~`;
    // It has read the start: told that the paste is over, then given the key.
    const store = makeStore();
    await rawReader(store, 10, 7);
    store.input("t1", paste);
    await done("a");
    store.input("t1", "\x03");
    await settledInput(store); // or the program reads on in what is being dropped
    fs.writeFileSync(path.join(work, "on"), "");
    await done("b");
    expect(read("a")).toBe("\x1b[200~aaaa");
    expect(read("b")).toBe("\x1b[201~\x03");
    await store.close("t1");
    // It has read nothing of it: just the key.
    for (const f of fs.readdirSync(work)) fs.rmSync(path.join(work, f));
    await rawReader(store, 1, 2);
    store.input("t1", "x");
    await done("a");
    store.input("t1", paste);
    store.input("t1", "\x03y");
    await settledInput(store);
    fs.writeFileSync(path.join(work, "on"), "");
    await done("b");
    expect(read("b")).toBe("\x03y");
  });

  it("a paste that fits is all read by a raw-mode program before the ^C", async () => {
    const store = makeStore();
    const paste = `\x1b[200~${"a".repeat(8000)}\x1b[201~`;
    await rawReader(store, 1, paste.length + 1);
    store.input("t1", "x");
    await done("a");
    store.input("t1", paste);
    store.input("t1", "\x03");
    fs.writeFileSync(path.join(work, "on"), "");
    await done("b");
    expect(read("b") === `${paste}\x03`).toBe(true);
  });

  it("^C after ^C in a raw-mode program does not start a process each", async () => {
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    const real = (process.env.PATH ?? "").split(":").map((d) => path.join(d, "stty")).find((f) => fs.existsSync(f))!;
    fs.writeFileSync(path.join(bin, "stty"), `#!/bin/sh\necho x >> ${root}/asked\nexec ${real} "$@"\n`, { mode: 0o755 });
    const store = makeStore();
    await rawReader(store, 5000, 40);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    try {
      const from = Date.now();
      store.input("t1", "a".repeat(5000));
      await done("a");
      for (let i = 0; i < 40; i++) {
        store.input("t1", "\x03");
        await new Promise((r) => setTimeout(r, 5));
      }
      fs.writeFileSync(path.join(work, "on"), "");
      await done("b");
      expect(read("b")).toBe("\x03".repeat(40));
      const asked = fs.readFileSync(path.join(root, "asked"), "utf8").length / 2;
      expect(asked).toBeLessThanOrEqual(1 + Math.ceil((Date.now() - from) / 1000));
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it.skipIf(process.platform === "win32")("a terminal library it does not know is refused, in words, and its shell is not left running", async () => {
    const real = await import("@lydell/node-pty");
    for (const missing of ["fd", "ptsName", "_socket"]) {
      const kill = vi.fn();
      const spawn = ((...a: Parameters<typeof real.spawn>) => {
        const pty = real.spawn(...a);
        return new Proxy(pty, {
          get: (t, k) => {
            if (k === missing) return undefined;
            const v = Reflect.get(t, k, t);
            return typeof v === "function" ? (...args: unknown[]) => (k === "kill" && kill(t.pid), v.apply(t, args)) : v;
          },
        });
      }) as typeof real.spawn;
      const store = makeStore({ pty: async () => ({ spawn }) });
      await expect(store.open("t1", SIZE)).rejects.toThrow(/not the version JLCode works with/);
      await expect(store.open("t1", SIZE)).rejects.toThrow(/not the version/); // "try again"
      expect(store.isRunning("t1")).toBe(false);
      expect(kill).toHaveBeenCalledTimes(2);
      await until("dead", () => kill.mock.calls.every(([pid]) => !alive(pid as number)));
    }
  });

  it("ends the shell's session and what descends from it, and nothing else", () => {
    const p = (pid: number, ppid: number, group: number) => ({ pid, ppid, group, started: "1" });
    const shell = p(100, 1, 100);
    const job = p(101, 100, 100);
    const orphan = p(102, 1, 100); // its parent has gone; still in the session
    const detached = p(103, 101, 103); // setsid, but started from here
    const under = p(104, 103, 103);
    // Another container's: its terminal has the same number as this one.
    const stranger = p(200, 199, 200);
    const all = [stranger, p(199, 1, 199), shell, job, orphan, detached, under, p(1, 0, 1)];
    expect(inTerminal(all, 100).map((q) => q.pid).sort()).toEqual([100, 101, 102, 103, 104]);
    // The shell gone, its exit not yet reported.
    expect(inTerminal(all.filter((q) => q !== shell), 100).map((q) => q.pid).sort()).toEqual([101, 102, 103, 104]);
  });

  it("a large paste into a program that reads arrives whole and in order", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    const text = Array.from({ length: 30_000 }, (_, i) => `l${i}é\n`).join("");
    const bytes = Buffer.byteLength(text);
    store.input("t1", `stty raw -echo; echo go > go; head -c ${bytes} > got; stty sane; echo all$((1+1))\r`);
    await until("reading", () => fs.existsSync(path.join(work, "go")));
    store.input("t1", text);
    await page.sees("all2");
    expect(fs.readFileSync(path.join(work, "got"), "utf8") === text).toBe(true);
  });

  it("a snapshot carries what a full-screen program set: alternate screen, margins, cursor, mouse", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", "printf '\\033[?1049h\\033[H\\033[2Jtop%d\\033[4;9r\\033[?25l\\033[?1002h\\033[?1006h\\033[?1h\\033[7;3H' $((1+1)); cat\r");
    await page.sees("top2");
    const b = await Page.open(store, "t1");
    await b.sees("top2");
    const state = (t: Page["term"]) => {
      const core = (t as any)._core;
      return {
        type: t.buffer.active.type,
        at: [t.buffer.active.cursorX, t.buffer.active.cursorY],
        margins: [core.buffer.scrollTop, core.buffer.scrollBottom],
        hidden: core.coreService.isCursorHidden,
        mouse: [t.modes.mouseTrackingMode, core.coreMouseService.activeEncoding],
        keys: t.modes.applicationCursorKeysMode,
      };
    };
    expect(state(b.term)).toEqual({ type: "alternate", at: [2, 6], margins: [3, 8], hidden: true, mouse: ["drag", "SGR"], keys: true });
    expect(state(b.term)).toEqual(state(page.term));
  });

  it("a query is answered once, by the server, with nobody looking", async () => {
    const store = makeStore();
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", "stty raw -echo; while [ ! -f ask ]; do sleep 0.02; done; printf '\\033[c'; dd bs=1 count=7 2>/dev/null > reply; stty sane; echo done$((1+1))\r");
    store.leave("t1", page.viewer);
    fs.writeFileSync(path.join(work, "ask"), "");
    const back = await Page.open(store, "t1");
    await back.sees("done2");
    expect(fs.readFileSync(path.join(work, "reply"), "utf8")).toBe("\x1b[?1;2c");
  });

  it("two pages on one terminal: the last resize wins and both hear it", async () => {
    const store = makeStore();
    const a = await Page.open(store, "t1");
    const b = await Page.open(store, "t1", { cols: 100, rows: 30 });
    await until("a follows", () => a.term.cols === 100 && a.term.rows === 30);
    await a.sees(PROMPT);
    store.resize("t1", 60, 20);
    await until("both follow", () => a.term.cols === 60 && b.term.cols === 60);
    store.input("t1", "stty size\r");
    await b.sees("20 60");
  });

  it("a flood is held back at the program, not piled up for a page that stopped reading", async () => {
    const store = makeStore();
    const stuck = (await store.open("t1", SIZE))!; // never reads
    const live = await Page.open(store, "t1");
    await live.sees(PROMPT);
    store.input("t1", "yes 0123456789012345678901234567890123456789\r");
    const seen = () => live.frames.reduce((n, f) => n + (f.type === "data" || f.type === "screen" ? f.data.length : 0), 0);
    await until("over 4 MB printed", () => seen() > 4_000_000);
    let owed = 0;
    for (let f = stuck.next(); f; f = stuck.next()) if (f.type === "data" || f.type === "screen") owed += f.data.length;
    expect(owed).toBeLessThan(1_000_000);
    store.input("t1", "\x03");
    store.input("t1", "echo free$((1+1))\r");
    await live.sees("free2");
  });

  it("which panels are open is remembered by thread, across stores, and starts nothing", () => {
    const one = makeStore();
    expect(one.isShown("t1")).toBe(false);
    one.setShown("t1", true);
    one.setShown("t2", true);
    one.setShown("t2", false);
    const two = makeStore();
    expect([two.isShown("t1"), two.isShown("t2"), two.isShown("t3")]).toEqual([true, false, false]);
    expect(two.isRunning("t1")).toBe(false);
    expect(() => two.setShown("../x", true)).toThrow();
    expect(two.isShown("../x")).toBe(false);
  });

  it("finds what to kill without `ps`, and says so when it cannot look at all", async () => {
    const oldPath = process.env.PATH;
    const errors: string[] = [];
    const store = makeStore({ onError: (context) => errors.push(context) });
    const page = await Page.open(store, "t1");
    await page.sees(PROMPT);
    store.input("t1", `sh -c 'trap "" HUP; echo $$ > deaf; while :; do sleep 0.05; done'\r`);
    const pid = await pidIn("deaf");
    process.env.PATH = "/nonexistent";
    try {
      await store.close("t1");
      if (process.platform === "linux") {
        await until("gone", () => !alive(pid));
        expect(errors).toEqual([]);
        const p = await Page.open(store, "t2");
        await p.sees(PROMPT);
        const spy = vi.spyOn(fs, "readdirSync").mockReturnValue([] as never);
        await store.close("t2").finally(() => spy.mockRestore());
      }
      expect(errors[0]).toMatch(/could not list processes/);
    } finally {
      process.env.PATH = oldPath;
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("a machine with no PTY build: opening says so, the rest is untouched", async () => {
    const store = makeStore({ pty: () => Promise.reject(new Error("Cannot find module")) });
    await expect(store.open("t1", SIZE)).rejects.toThrow(/no terminal support for .* everything else works/);
    expect(store.input("t1", "x")).toBe(false);
    await store.close("t1");
  });
});

// ---------------------------------------------------------------------------

const config: ModelConfig = {
  id: "cfg",
  name: "T",
  openRouterKey: "sk",
  model: "m",
  defaultMode: "code",
  defaultApproval: "manual",
  createdAt: "",
  updatedAt: "",
};

describe.skipIf(process.platform === "win32")("the routes, over a socket", () => {
  let convs: ConversationStore;
  let server: Server;
  let base: string;
  let terminals: TerminalStore;
  let made: ReturnType<typeof createServer>;

  async function serve(patch: Partial<TerminalDeps> = {}): Promise<void> {
    convs = new ConversationStore(path.join(root, "conv"), { fsync: false } as never);
    terminals = makeStore(patch);
    made = createServer({
      resolveConfig: () => config,
      // The last two only so a session can spawn a sub-agent.
      newSession: (c, conversation) =>
        new Session({ config: c, driver: echoDriver(), conversation, lookupConfig: () => c, deriveRetarget: () => ({ driver: echoDriver() }) as never }),
      store: convs,
      workingDir: work,
      version: "0",
      terminals,
    });
    server = await startNodeServer((req) => made.app.fetch(req), { host: "127.0.0.1", port: 0 });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await convs.close();
  });

  const post = (url: string, body: unknown, type = "application/json") =>
    fetch(base + url, { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) });
  const newSession = async (): Promise<string> => ((await (await post("/session", {})).json()) as { sessionId: string }).sessionId;

  /** Read a stream's frames until `done`, then drop the connection. */
  async function frames(url: string, done: (all: any[]) => boolean): Promise<any[]> {
    const stop = new AbortController();
    const res = await fetch(base + url, { signal: stop.signal });
    const all: any[] = [];
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of res.body! as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      for (let at = buf.indexOf("\n\n"); at >= 0; at = buf.indexOf("\n\n")) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 2);
        if (line.startsWith("data:")) all.push(JSON.parse(line.slice(5)));
      }
      if (done(all)) break;
    }
    stop.abort();
    return all;
  }
  const textOf = (all: any[]) => all.map((f) => f.data ?? "").join("");

  it("stream down, keys up; the stream ending leaves the shell running; ✕ ends it", async () => {
    await serve();
    const id = await newSession();
    const thread = made.manager.get(id)!.conversation.id;
    expect(terminals.isRunning(thread)).toBe(false);
    expect((await post(`/session/${id}/terminal/input`, { data: "x" })).status).toBe(409); // nothing open yet
    const first = await frames(`/session/${id}/terminal?cols=90&rows=20`, (all) => textOf(all).includes(PROMPT));
    expect(first[0]).toMatchObject({ type: "screen", cols: 90, rows: 20 });
    expect((await post(`/session/${id}/terminal/input`, { data: "echo r$((40+2)) > out; echo r$((40+2))\r" })).status).toBe(200);
    await frames(`/session/${id}/terminal?cols=90&rows=20`, (all) => textOf(all).includes("r42"));
    expect((await post(`/session/${id}/terminal/resize`, { cols: 70, rows: 10 })).status).toBe(200);
    expect((await post(`/session/${id}/terminal/resize`, { cols: "wide", rows: 10 })).status).toBe(400);
    const resized = await frames(`/session/${id}/terminal?cols=70&rows=10`, (all) => all.length > 0);
    expect(resized[0]).toMatchObject({ cols: 70, rows: 10, running: true });
    expect(terminals.isRunning(thread)).toBe(true);
    await post(`/session/${id}/close`, {});
    await until("shell ended", () => !terminals.isRunning(thread));
    expect((await fetch(`${base}/session/${id}/terminal`)).status).toBe(404);
  });

  it("✕ on a root ends its sub-agents' shells with its own; ✕ on a sub-agent only that one's", async () => {
    await serve();
    const { manager, agents } = made;
    const root = manager.get(await newSession())!;
    const child = async () => {
      const before = new Set(manager.list());
      await agents.spawn(root, "hello");
      return manager.list().find((s) => !before.has(s))!;
    };
    const [a, b] = [await child(), await child()];
    const threads = [root, a, b].map((s) => s.conversation.id);
    for (const s of [root, a, b]) await frames(`/session/${s.id}/terminal`, (all) => textOf(all).includes(PROMPT));
    expect(threads.map((t) => terminals.isRunning(t))).toEqual([true, true, true]);
    await post(`/session/${a.id}/close`, {});
    await until("a's ended", () => !terminals.isRunning(threads[1]!));
    expect(terminals.isRunning(threads[2]!)).toBe(true);
    await post(`/session/${root.id}/close`, {});
    await until("all ended", () => !threads.some((t) => terminals.isRunning(t)));
  });

  it("refuses anything but JSON, a bad body, and an unknown session", async () => {
    await serve();
    const id = await newSession();
    await frames(`/session/${id}/terminal`, (all) => textOf(all).includes(PROMPT));
    for (const route of ["input", "resize", "shown"]) {
      expect((await post(`/session/${id}/terminal/${route}`, { data: "touch bad\r", cols: 9, rows: 9, open: true }, "text/plain")).status).toBe(415);
      expect((await post(`/session/nope/terminal/${route}`, {})).status).toBe(404);
      expect((await post(`/session/${id}/terminal/${route}`, {})).status).toBe(400);
      expect((await post(`/session/${id}/terminal/${route}`, null)).status).toBe(400);
    }
  });

  it("the panel's flag is in the first roster frame, starts no shell, and outlives the server", async () => {
    await serve();
    const id = await newSession();
    const other = await newSession();
    const thread = made.manager.get(id)!.conversation.id;
    expect(((await (await fetch(`${base}/session/${id}/state`)).json()) as any).terminalOpen).toBe(false);
    expect(await (await post(`/session/${id}/terminal/shown`, { open: true })).json()).toEqual({ open: true });
    const [roster] = await frames("/events", (all) => all.length > 0);
    expect(Object.fromEntries(roster.sessions.map((s: any) => [s.id, s.state.terminalOpen]))).toEqual({ [id]: true, [other]: false });
    expect(terminals.isRunning(thread)).toBe(false);
    expect(makeStore().isShown(thread)).toBe(true);
  });

  it("an exited shell is told to every page on the bus, by session, and the flag is closed", async () => {
    await serve();
    const id = await newSession();
    await post(`/session/${id}/terminal/shown`, { open: true });
    await frames(`/session/${id}/terminal`, (all) => textOf(all).includes(PROMPT));
    const pages = [1, 2].map(() => {
      let up!: () => void;
      const ready = new Promise<void>((r) => (up = r));
      return { ready, told: frames("/events", (all) => (all.length > 0 && up(), all.some((f) => f.type === "terminal-closed"))) };
    });
    await Promise.all(pages.map((p) => p.ready));
    await post(`/session/${id}/terminal/input`, { data: "exit\r" });
    for (const p of pages) expect((await p.told).at(-1)).toEqual({ type: "terminal-closed", sessionId: id });
    expect(((await (await fetch(`${base}/session/${id}/state`)).json()) as any).terminalOpen).toBe(false);
  });

  it("with no PTY build the stream says so and everything else answers", async () => {
    await serve({ pty: () => Promise.reject(new Error("no build")) });
    const id = await newSession();
    const all = await frames(`/session/${id}/terminal`, () => false); // it ends by itself
    expect(all).toEqual([{ type: "error", message: expect.stringMatching(/no terminal support/) }]);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("a client that stops reading a flood, then goes away, leaves no viewer behind", async () => {
    await serve();
    const id = await newSession();
    const thread = made.manager.get(id)!.conversation.id;
    const req = http.get(`${base}/session/${id}/terminal`);
    const res = await new Promise<http.IncomingMessage>((r) => req.on("response", r));
    res.pause();
    await until("open", () => terminals.isRunning(thread));
    await post(`/session/${id}/terminal/input`, { data: "yes\r" });
    const viewers = () => ((terminals as any).terminals.get(thread).viewers as Set<{ stale: boolean }>);
    await until("the write side backed up", () => [...viewers()].some((v) => v.stale));
    req.destroy();
    await until("viewer gone", () => viewers().size === 0);
    expect(terminals.isRunning(thread)).toBe(true);
  });
});
