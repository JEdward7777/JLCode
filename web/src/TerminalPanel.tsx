/**
 * The pull-out terminal's panel (X-63, D-131). `TerminalDock` is all the page
 * loads up front; xterm and its stylesheet arrive in their own chunk when a
 * panel is first shown (as mermaid does, D-42).
 *
 * The server owns the screen and its size: a frame says what to draw and how
 * big, and this follows. A change of layout *here* asks for a new size; a
 * `size` frame never does, so two browsers cannot fight over it.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Terminal } from "@xterm/xterm";
import { sendTerminalInput, resizeTerminal, terminalUrl, whileOnPage } from "./api";
import { copyText } from "./clipboard";
import { EarlyKeys } from "./early-keys";
import { readNumberPref, writePref } from "./prefs";
import { clipboardKey, InputQueue, isToggleKey, KEY_ROW, keyRowData, latestOnly, openTerminal, perId, type TerminalSize } from "./terminal";

const MIN_HEIGHT = 120;
/** Kept for the rest of the pane however far the panel is dragged up. */
const PANE_REST = 320;
/** A tab in the background gives its stream back after this long: a browser
 *  allows six connections to one server, and every tab already holds one. */
const HIDDEN_MS = 5_000;
const RESIZE_SETTLE_MS = 80;

const inputFor = perId((id) => new InputQueue((data) => sendTerminalInput(id, data)));

const loadXterm = () =>
  Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css")]).then(
    ([x, f]) => ({ Terminal: x.Terminal, FitAddon: f.FitAddon }),
  );

type Link = "connecting" | "live" | "down" | "failed";

function theme(el: HTMLElement) {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: v("--bg"),
    foreground: v("--text"),
    cursor: v("--accent"),
    cursorAccent: v("--bg"),
    selectionBackground: v("--user"),
    black: v("--panel-2"),
    red: v("--danger"),
    green: "#5fd08a",
    yellow: "#e0b44a",
    blue: v("--accent"),
    magenta: "#c792ea",
    cyan: "#6cc7d6",
    white: "#c9ced8",
    brightBlack: v("--muted"),
    brightRed: "#ef9a8e",
    brightGreen: "#8be3ab",
    brightYellow: "#f0cd78",
    brightBlue: "#9cc4ff",
    brightMagenta: "#dcb3f5",
    brightCyan: "#98dfea",
    brightWhite: "#ffffff",
  };
}

export function TerminalDock({ sessionId, takeFocus, onHide }: { sessionId: string; takeFocus: () => boolean; onHide: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const [height, setHeight] = useState(() => readNumberPref("terminalHeight", 280, MIN_HEIGHT, 2000));
  const [link, setLink] = useState<Link>("connecting");
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const input = inputFor(sessionId);
  const [lost, setLost] = useState(input.lost);
  /** The terminal's size and what this panel has room for; they differ while
   *  another browser has sized it. */
  const [size, setSize] = useState<TerminalSize | null>(null);
  const [room, setRoom] = useState<TerminalSize | null>(null);
  const claimRef = useRef<() => void>(() => {});
  /** Until the first screen is there, a text box in its place takes the keys
   *  (`EarlyKeys`), and focus from the moment the panel opens. */
  const [ready, setReady] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const earlyRef = useRef<EarlyKeys | null>(null);
  const wantFocus = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    wantFocus.current ??= takeFocus(); // asked once, on mount
    if (ready || !wantFocus.current) return;
    wantFocus.current = false;
    boxRef.current!.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, attempt]);

  useEffect(() => {
    input.onChange = () => setLost(input.lost);
    setLost(input.lost);
    return () => void (input.onChange = () => {});
  }, [input]);

  useEffect(() => {
    const host = hostRef.current!;
    const undo: (() => void)[] = [];
    let gone = false;
    const early = (earlyRef.current = new EarlyKeys());
    undo.push(early.listen(boxRef.current!));
    /** It will not open: nothing typed so far may turn up later. */
    const failed = (why: string) => {
      early.drop((any) => setMessage(any ? `${why} — what you typed was not sent` : why));
      setLink("failed");
    };
    setLink("connecting");
    setMessage("");
    void loadXterm().then(
      ({ Terminal, FitAddon }) => {
        if (gone) return;
        const term = new Terminal({
          allowProposedApi: true,
          disableStdin: true, // until a screen is there to type at
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
          fontSize: 13,
          scrollback: 3000,
          theme: theme(host),
        });
        termRef.current = term;
        undo.push(() => {
          termRef.current = null;
          term.dispose();
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(host);

        // The server's copy of the screen answers programs' questions; a second
        // answer from here would be typed into the shell.
        const answered = () => true;
        for (const id of [{ final: "c" }, { prefix: ">", final: "c" }, { final: "n" }, { prefix: "?", final: "n" }])
          term.parser.registerCsiHandler(id, answered);
        term.parser.registerCsiHandler({ intermediates: "$", final: "p" }, answered);
        term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, answered);
        term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, answered);
        for (const osc of [4, 10, 11, 12]) term.parser.registerOscHandler(osc, (data) => data.includes("?"));

        term.attachCustomKeyEventHandler((e) => {
          if (isToggleKey(e)) return false;
          const clip = clipboardKey(e);
          if (!clip) return true;
          // Paste is left to the browser: its own paste event reaches xterm,
          // which needs no permission to read the clipboard.
          if (clip === "copy") {
            e.preventDefault(); // else Chrome opens its inspector
            if (e.type === "keydown" && !e.repeat && term.hasSelection())
              void copyText(term.getSelection()).then((ok) => !ok && setMessage("the browser refused to copy"));
          }
          return false;
        });
        // What is typed here is the shell's: Escape must not also shut a drawer.
        const keep = (e: Event) => e.stopPropagation();
        for (const type of ["keydown", "keypress", "keyup"]) {
          host.addEventListener(type, keep);
          undo.push(() => host.removeEventListener(type, keep));
        }
        /** The early keys while they are gone through, to be sent as one. */
        let replayed: string[] | null = null;
        term.onData((data) => {
          if (replayed) return void replayed.push(data);
          setMessage("");
          input.push(data);
        });
        let handedOver = false;
        const handOver = () => {
          if (gone || !live || handedOver) return; // lost again: the next screen
          handedOver = true;
          replayed = [];
          early.replay(term);
          const typed = replayed.join("");
          replayed = null;
          input.push(typed);
          if (document.activeElement === boxRef.current) term.focus();
          setReady(true);
        };

        // ---- size ----
        const same = (a: TerminalSize | null, b: TerminalSize | null) => a?.cols === b?.cols && a?.rows === b?.rows;
        const measure = (): TerminalSize | null => {
          const d = fit.proposeDimensions();
          return d && d.cols >= 2 && d.rows >= 1 ? { cols: d.cols, rows: d.rows } : null;
        };
        const ask = latestOnly((s: TerminalSize) => resizeTerminal(sessionId, s));
        let live = false;
        let fits = measure();
        // Now, not when the screen arrives: while the panel slides in, the
        // browser may call xterm not visible, and it then puts off learning a
        // new height. By the old one it takes the first line that scrolls for
        // a person scrolling up, and stays at the top.
        if (fits) term.resize(fits.cols, fits.rows);
        /** A size to ask for with the next connection. */
        let claim = fits;
        setRoom(fits);
        const want = (s: TerminalSize) => {
          if (live) ask(s);
          else claim = s;
        };
        claimRef.current = () => fits && want(fits);
        let settle: number | undefined;
        const layout = new ResizeObserver(() => {
          window.clearTimeout(settle);
          settle = window.setTimeout(() => {
            const now = measure();
            if (!now || same(now, fits)) return;
            fits = now;
            setRoom(now);
            want(now);
          }, RESIZE_SETTLE_MS);
        });
        layout.observe(host);
        undo.push(() => {
          window.clearTimeout(settle);
          layout.disconnect();
        });

        // ---- stream ----
        const setLive = (on: boolean) => {
          live = on;
          term.options.disableStdin = !on;
          setLink(on ? "live" : "down");
        };
        const resizeTo = (s: TerminalSize) => {
          term.resize(s.cols, s.rows);
          setSize(s);
        };
        let over = false;
        const connect = () =>
          openTerminal(() => terminalUrl(sessionId, claim ?? term), {
            down: () => setLive(false),
            frame: (f) => {
              switch (f.type) {
                case "screen": {
                  // In the write queue's order: output still unparsed from
                  // before must not land on the new screen.
                  const s = { cols: f.cols, rows: f.rows };
                  term.write("\x1bc", () => resizeTo(s));
                  setLive(true);
                  // Keys typed for a shell that has gone are not for the next.
                  if (!f.running && !handedOver) early.drop((any) => any && setMessage("the shell has ended — what you typed was not sent"));
                  term.write(f.data, () => early.whenWhole(handOver));
                  if (claim && !same(claim, s)) ask(claim);
                  claim = null;
                  break;
                }
                case "data":
                  term.write(f.data);
                  break;
                case "size":
                  term.write("", () => resizeTo({ cols: f.cols, rows: f.rows }));
                  break;
                case "error":
                  live = false;
                  over = true;
                  failed(f.message);
                  break;
              }
            },
          });
        let stream: { close(): void } | null = null;
        let idle: number | undefined;
        // Nor does a tab that starts in the background take one before it is seen.
        const onVisible = () => {
          window.clearTimeout(idle);
          if (over) return;
          if (document.visibilityState !== "hidden") stream ??= connect();
          else if (stream)
            idle = window.setTimeout(() => {
              stream?.close();
              stream = null;
              setLive(false);
            }, HIDDEN_MS);
        };
        document.addEventListener("visibilitychange", onVisible);
        const onPage = whileOnPage(() => {
          onVisible();
          return {
            close: () => {
              window.clearTimeout(idle);
              if (over) return;
              stream?.close();
              stream = null;
              setLive(false);
            },
          };
        });
        undo.push(() => {
          document.removeEventListener("visibilitychange", onVisible);
          onPage.close();
        });
      },
      () => {
        if (!gone) failed("the terminal did not load — reload the page if this server was updated");
      },
    );
    return () => {
      gone = true;
      for (const u of undo.reverse()) u();
    };
  }, [sessionId, attempt, input]);

  // The header is the handle: its top edge on a desktop, all of it for a thumb.
  const drag = (e: ReactPointerEvent<HTMLElement>) => {
    if ((e.target as Element).closest("button") || e.button !== 0) return;
    const el = e.currentTarget;
    const panel = panelRef.current!;
    const from = panel.offsetHeight;
    const y = e.clientY;
    let now = from;
    e.preventDefault(); // no text selection, and focus stays where it was
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const max = Math.max(MIN_HEIGHT, (panel.parentElement?.clientHeight ?? window.innerHeight) - PANE_REST);
      now = Math.min(max, Math.max(MIN_HEIGHT, from + y - m.clientY));
      setHeight(now);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      if (now !== from) writePref("terminalHeight", String(Math.round(now)));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", up, { once: true });
  };

  const elsewhere = link === "live" && size && room && (size.cols !== room.cols || size.rows !== room.rows);
  return (
    <section className="terminal-panel" aria-label="terminal" ref={panelRef} style={{ height }}>
      <div className="terminal-slide">
        <header className="terminal-head" onPointerDown={drag} title="drag to resize">
          <span className="terminal-title">terminal</span>
          {link === "connecting" && <span className="terminal-state">connecting…</span>}
          {link === "down" && <span className="terminal-state warn">disconnected — reconnecting…</span>}
          {message && <span className="terminal-state warn">{message}</span>}
          {link === "failed" && (
            <button className="ghost" onClick={() => {
                wantFocus.current = true;
                setReady(false);
                setAttempt((n) => n + 1);
              }}
            >
              try again
            </button>
          )}
          {elsewhere && (
            <button className="ghost" title="another browser sized this terminal — fit it to this one" onClick={() => claimRef.current()}>
              {size.cols}×{size.rows} · fit here
            </button>
          )}
          <button className="ghost terminal-hide" title="hide the terminal — what runs in it keeps running (F4)" onClick={onHide}>
            hide
          </button>
        </header>
        {lost > 0 && (
          <div className="terminal-lost" role="alert">
            <span>
              The last {lost === 1 ? "character" : `${lost} characters`} you typed may not have arrived. Typing is off until you have looked at the
              line.
            </span>
            <button
              className="ghost"
              onClick={() => {
                input.resume();
                termRef.current?.focus();
              }}
            >
              carry on
            </button>
          </div>
        )}
        <div className={`terminal-host${link === "live" ? "" : " off"}`} ref={hostRef}>
          {!ready && (
            <textarea
              ref={boxRef}
              className="terminal-early"
              aria-label="terminal input"
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          )}
        </div>
        <div className="terminal-keys">
          {KEY_ROW.map((k) => (
            <button
              key={k}
              // Focus, and with it the phone's keyboard, stays in the terminal.
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const code = () => keyRowData(k, termRef.current?.modes.applicationCursorKeysMode ?? false);
                if (!ready) earlyRef.current?.key(code);
                else if (link === "live") termRef.current?.input(code());
              }}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
