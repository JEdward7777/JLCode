/**
 * The fleet connector (X-05b, DECISIONS "X-05 — fleet proxy: settled design"
 * §2, §6, §8): `serve --fleet` opens one outbound WebSocket to the proxy and
 * answers the requests that come down it **in-process**, through the same Hono
 * app the local socket serves — `app.fetch(request, {[RELAYED]: true})`, no
 * socket hop. It also pushes the instance's status summary (§6).
 *
 * Nothing here runs without `--fleet`: `runServe` only calls
 * {@link startConnector} when asked to.
 *
 * Shape, per connection ("link"):
 * - `req` (+ body chunks + `end`) → a `Request` with its own abort signal →
 *   `app.fetch` → `res`, then the body coalesced into ≤256 KiB chunks (flushed
 *   when full, 50 ms after the first unsent byte, or at the end), never more
 *   than the 1 MiB credit window unacknowledged → `end` (or `error`).
 * - `cancel` cancels the body reader (Hono's `stream.onAbort` fires, exactly as
 *   with the Node adapter's `res.on("close")`) and aborts the signal. Losing
 *   the socket cancels everything in flight on it the same way.
 * - Keepalive: `"ping"` on open and every 30 s; no `"pong"` for two intervals
 *   drops the socket and reconnects — with the same per-process nonce, so the
 *   proxy replaces the old socket rather than refusing a duplicate.
 *
 * Reconnecting (§8): backoff 1 s doubling to 60 s, ±20 % jitter, reset once a
 * connection has stayed up 60 s. `401`/`403`/`426` and close `4001` stop it for
 * good (the instance keeps serving locally); `409` — another `serve` of this
 * workspace is on the fleet — is a slow retry every 60 s; anything else,
 * including the proxy's `503` "not configured", is transient.
 */
import WebSocket, { type RawData } from "ws";
import type { SessionManager } from "../session/manager.js";
import { RELAYED } from "../server/auth.js";
import {
  CHUNK_REQUEST,
  CHUNK_RESPONSE,
  CLOSE_REVOKED,
  COALESCE_MS,
  CONNECT_PATH,
  CREDIT_WINDOW_BYTES,
  FLEET_PROTOCOL_VERSION,
  HEADER_APP_VERSION,
  HEADER_INSTANCE,
  HEADER_KIND,
  HEADER_NAME,
  HEADER_PROCESS,
  HEADER_VERSION,
  MAX_CHUNK_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_REQUEST_BODY_BYTES,
  PING,
  PONG,
  decodeChunk,
  decodeText,
  encodeChunk,
  encodeText,
  isDroppedRequestHeader,
  randomId,
  stripUnsafeText,
  type HeaderList,
  type ReqFrame,
  type TextFrame,
} from "./protocol.js";
import { sameStatus, summarize, type StatusCore } from "./status.js";

/** Made once per process (§2 *Connection*): a reconnect after a blip carries the
 *  same one, so the proxy can tell "this process again" from "a second serve". */
const PROCESS_NONCE = randomId(16);

/** Every interval the connector keeps, overridable so tests need not wait a
 *  minute for a backoff. The defaults are the design's. */
export interface ConnectorTiming {
  backoffBaseMs: number;
  backoffCapMs: number;
  /** A connection up this long resets the backoff. */
  stableMs: number;
  /** The slow retry after `409`. */
  conflictRetryMs: number;
  pingMs: number;
  /** A status frame at most this often (leading and trailing edge). */
  statusMinGapMs: number;
  /** Recompute the status this long after a manager frame. */
  statusSettleMs: number;
  /** The "still not connected" reminder while down. */
  reminderMs: number;
  coalesceMs: number;
  /** How long `close()` waits for the proxy to acknowledge a clean close. */
  closeWaitMs: number;
  handshakeTimeoutMs: number;
}

export const DEFAULT_TIMING: ConnectorTiming = {
  backoffBaseMs: 1_000,
  backoffCapMs: 60_000,
  stableMs: 60_000,
  conflictRetryMs: 60_000,
  pingMs: 30_000,
  statusMinGapMs: 2_000,
  statusSettleMs: 250,
  reminderMs: 5 * 60_000,
  coalesceMs: COALESCE_MS,
  closeWaitMs: 1_000,
  handshakeTimeoutMs: 30_000,
};

/** The slice of a Hono app the connector needs. */
export interface FetchApp {
  fetch(request: Request, env?: unknown): Response | Promise<Response>;
}

export interface ConnectorOptions {
  app: FetchApp;
  manager: SessionManager;
  fleet: { url: string; token: string; instanceId: string };
  /** The default name the fleet page shows (`host · folder`, or `--name`). */
  name: string;
  version: string;
  /** One console line (stderr) — state changes only, never per request. */
  log: (line: string) => void;
  timing?: Partial<ConnectorTiming>;
  /** Jitter source; tests pin it. */
  random?: () => number;
  /** Overrides the per-process nonce — tests that play two processes. */
  processNonce?: string;
}

export type ConnectorState = "connecting" | "connected" | "waiting" | "stopped";

export interface Connector {
  readonly state: ConnectorState;
  /** Stop for good: cancel what is in flight, close the socket cleanly. */
  close(): Promise<void>;
}

/** One request being answered on a link. */
interface Inflight {
  frame: ReqFrame;
  body: Uint8Array[];
  bodyBytes: number;
  controller: AbortController;
  /** Handed to the app already — a stray second `end` must not run it twice. */
  dispatched: boolean;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  /** Response body bytes sent and not yet granted back by `credit`. */
  unacked: number;
  wakeCredit?: () => void;
  cancelled: boolean;
}

/** One WebSocket and what is in flight on it. */
interface Link {
  ws: WebSocket;
  inflight: Map<number, Inflight>;
  openedAt: number;
  lastPong: number;
  pingTimer?: ReturnType<typeof setInterval>;
  /** A refusal read from the upgrade response, before the socket closed. */
  refused?: { status: number; body: string };
  error?: string;
}

/** Start the connector. Returns at once; it connects (and reconnects) in the
 *  background and never throws into the caller. */
export function startConnector(opts: ConnectorOptions): Connector {
  return new FleetConnector(opts);
}

/** The `ws://`/`wss://` URL of the proxy's connect route. */
export function connectUrl(proxyUrl: string): string {
  const base = proxyUrl.replace(/\/+$/, "");
  return base.replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`) + CONNECT_PATH;
}

class FleetConnector implements Connector {
  private readonly timing: ConnectorTiming;
  private readonly random: () => number;
  private readonly nonce: string;
  private link: Link | undefined;
  private current: ConnectorState = "connecting";
  private stopped = false;
  private attempt = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  /** Down since the last connect: the outage line has been printed. */
  private down = false;
  private reminderTimer?: ReturnType<typeof setInterval>;
  private lastError = "";
  /** The `409` line was printed for this stretch of refusals. */
  private conflictPrinted = false;

  // Status summary (§6).
  private readonly unsubscribe: () => void;
  private status: StatusCore;
  private lastActivity = Date.now();
  private sentStatus: StatusCore | undefined;
  private lastStatusAt = 0;
  private settleTimer?: ReturnType<typeof setTimeout>;
  private trailTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly opts: ConnectorOptions) {
    this.timing = { ...DEFAULT_TIMING, ...opts.timing };
    this.random = opts.random ?? Math.random;
    this.nonce = opts.processNonce ?? PROCESS_NONCE;
    this.status = summarize(opts.manager, opts.version);
    this.unsubscribe = opts.manager.subscribe(() => this.statusSoon());
    this.connect();
  }

  get state(): ConnectorState {
    return this.current;
  }

  async close(): Promise<void> {
    if (this.stopped && !this.link) return;
    this.stop();
    const link = this.link;
    this.link = undefined;
    if (!link) return;
    this.endLink(link);
    const ws = link.ws;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        ws.terminate();
        resolve();
      }, this.timing.closeWaitMs);
      ws.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      if (ws.readyState === WebSocket.OPEN) ws.close(1000, "serve stopping");
      else ws.terminate();
    });
  }

  /** No more connecting, status, or reminders — the instance stays local. */
  private stop(): void {
    this.stopped = true;
    this.current = "stopped";
    this.unsubscribe();
    clearTimeout(this.retryTimer);
    clearInterval(this.reminderTimer);
    clearTimeout(this.settleTimer);
    clearTimeout(this.trailTimer);
  }

  // ── connecting ──────────────────────────────────────────────────────────

  private connect(): void {
    if (this.stopped) return;
    this.current = "connecting";
    const { fleet, name, version } = this.opts;
    let ws: WebSocket;
    try {
      ws = new WebSocket(connectUrl(fleet.url), {
        headers: {
          authorization: `Bearer ${fleet.token}`,
          [HEADER_VERSION]: String(FLEET_PROTOCOL_VERSION),
          [HEADER_KIND]: "jlcode",
          [HEADER_INSTANCE]: fleet.instanceId,
          [HEADER_PROCESS]: this.nonce,
          [HEADER_NAME]: encodeURIComponent(name),
          [HEADER_APP_VERSION]: version,
        },
        handshakeTimeout: this.timing.handshakeTimeoutMs,
        // A relay frame is ≤ 256 KiB plus a header; nothing legitimate is bigger.
        maxPayload: MAX_MESSAGE_BYTES,
        perMessageDeflate: false,
      });
    } catch (err) {
      // A hand-edited `fleet.url` that isn't a URL: `ws` throws synchronously.
      // Retrying cannot fix it, so stay local and say what to do.
      this.opts.log(
        `fleet: cannot connect to ${JSON.stringify(fleet.url)} (${(err as Error).message}) — serving locally; pair again with \`jlcode fleet pair <url>\``,
      );
      this.stop();
      return;
    }
    const link: Link = { ws, inflight: new Map(), openedAt: 0, lastPong: 0 };
    this.link = link;

    // A refusal arrives as an HTTP status before the upgrade (§2). Read its
    // (short) body for the console, then drop the attempt; `close` follows.
    ws.on("unexpected-response", (_req, res) => {
      const parts: Buffer[] = [];
      let size = 0;
      // eslint-disable-next-line prefer-const
      let done: () => void;
      res.on("data", (chunk: Buffer) => {
        if (size < 4096) parts.push(chunk);
        size += chunk.length;
        // Enough for the console; an endless body must not hold the link in
        // "connecting" forever.
        if (size >= 4096) done();
      });
      done = () => {
        if (link.refused) return;
        link.refused = { status: res.statusCode ?? 0, body: Buffer.concat(parts).toString("utf8").slice(0, 4096) };
        ws.terminate();
      };
      res.on("end", done);
      res.on("close", done);
      res.on("error", done);
    });
    ws.on("error", (err) => {
      link.error = err.message;
    });
    ws.on("open", () => this.opened(link));
    ws.on("message", (data, isBinary) => this.received(link, data, isBinary));
    ws.on("close", (code) => this.closed(link, code));
  }

  private opened(link: Link): void {
    if (link !== this.link || this.stopped) return;
    const now = Date.now();
    link.openedAt = now;
    link.lastPong = now;
    this.current = "connected";
    this.conflictPrinted = false;
    if (this.down) clearInterval(this.reminderTimer);
    this.down = false;
    this.opts.log("fleet: connected");
    link.ws.send(PING);
    link.pingTimer = setInterval(() => {
      if (Date.now() - link.lastPong > 2 * this.timing.pingMs) {
        // Half-open TCP, a lid closed, a Wi-Fi change: no close event will
        // come, so give up on this socket ourselves (§2 *Keepalive*).
        link.error = "no reply to keepalive";
        link.ws.terminate();
        return;
      }
      if (link.ws.readyState === WebSocket.OPEN) link.ws.send(PING);
    }, this.timing.pingMs);
    // Pushed on every connect: the proxy may have nothing, or something stale.
    this.status = this.recomputed();
    this.pushStatus(true);
  }

  private closed(link: Link, code: number): void {
    this.endLink(link);
    // A socket this process already replaced (e.g. closed 4008 by the proxy
    // after a reconnect) just ends.
    if (link !== this.link || this.stopped) return;
    this.link = undefined;
    const upFor = link.openedAt ? Date.now() - link.openedAt : 0;
    if (upFor >= this.timing.stableMs) this.attempt = 0;

    const refused = link.refused;
    if (refused) return this.refusedBy(refused.status, refused.body);
    if (link.openedAt && code === CLOSE_REVOKED) return this.revoked();
    this.lastError = link.openedAt ? `${link.error ? `${link.error}; ` : ""}closed ${code}` : (link.error ?? `closed ${code}`);
    this.lostConnection();
    this.retryAfter(this.backoff());
  }

  /** The proxy answered the upgrade with an HTTP status (§2). */
  private refusedBy(status: number, body: string): void {
    const { url } = this.opts.fleet;
    switch (status) {
      case 401:
        return this.revoked();
      case 403:
        // Also the answer when the account was removed from the proxy's
        // allowlist — the proxy's own text says which.
        this.opts.log(
          `fleet: the proxy refused this instance (HTTP 403${body.trim() ? `: ${oneLine(body)}` : ""}) — usually its id belongs to another machine; serving locally; pair again with \`jlcode fleet pair ${url}\``,
        );
        return this.stop();
      case 426: {
        let list = "?";
        try {
          const supported = (JSON.parse(body) as { supported?: unknown }).supported;
          if (Array.isArray(supported)) list = supported.join(", ");
        } catch {
          // keep "?"
        }
        this.opts.log(
          `fleet: the proxy speaks fleet protocol ${list}, this JLCode speaks ${FLEET_PROTOCOL_VERSION} — update JLCode or the proxy; serving locally`,
        );
        return this.stop();
      }
      case 409:
        // Another serve of this workspace holds the instance (§8). Not an
        // outage: this one is local by design until the other goes away.
        this.current = "waiting";
        if (this.down) clearInterval(this.reminderTimer);
        this.down = false;
        if (!this.conflictPrinted) {
          this.conflictPrinted = true;
          this.opts.log("fleet: another serve of this workspace is on the fleet — this one is local for now");
        }
        return this.retryAfter(this.jitter(this.timing.conflictRetryMs));
      default:
        this.lastError = `HTTP ${status}${body.trim() ? `: ${oneLine(body)}` : ""}`;
        this.lostConnection();
        return this.retryAfter(this.backoff());
    }
  }

  private revoked(): void {
    this.opts.log(
      `fleet: this machine was revoked on the fleet page — serving locally; pair again with \`jlcode fleet pair ${this.opts.fleet.url}\``,
    );
    this.stop();
  }

  /** Once per outage, plus a reminder with the last error every 5 min. */
  private lostConnection(): void {
    this.current = "waiting";
    if (this.down) return;
    this.down = true;
    this.opts.log(`fleet: connection lost — retrying (${this.lastError})`);
    this.reminderTimer = setInterval(
      () => this.opts.log(`fleet: still not connected — last error: ${this.lastError}`),
      this.timing.reminderMs,
    );
  }

  private backoff(): number {
    const { backoffBaseMs, backoffCapMs } = this.timing;
    const delay = Math.min(backoffBaseMs * 2 ** this.attempt, backoffCapMs);
    if (backoffBaseMs * 2 ** this.attempt < backoffCapMs) this.attempt++;
    return this.jitter(delay);
  }

  private jitter(ms: number): number {
    return Math.round(ms * (0.8 + 0.4 * this.random()));
  }

  private retryAfter(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), ms);
  }

  /** Tear down a link's timers and everything in flight on it. */
  private endLink(link: Link): void {
    clearInterval(link.pingTimer);
    for (const entry of link.inflight.values()) this.cancel(entry);
    link.inflight.clear();
  }

  // ── frames ──────────────────────────────────────────────────────────────

  private send(link: Link, data: string | Uint8Array): void {
    if (link.ws.readyState === WebSocket.OPEN) link.ws.send(data);
  }

  private sendFrame(link: Link, frame: TextFrame): void {
    this.send(link, encodeText(frame));
  }

  private received(link: Link, data: RawData, isBinary: boolean): void {
    if (link !== this.link) return;
    if (isBinary) {
      const chunk = decodeChunk(toBytes(data));
      if (!chunk || chunk.type !== CHUNK_REQUEST) return;
      const entry = link.inflight.get(chunk.id);
      if (!entry || !entry.frame.body) return;
      entry.bodyBytes += chunk.payload.byteLength;
      if (entry.bodyBytes > MAX_REQUEST_BODY_BYTES) {
        link.inflight.delete(chunk.id);
        this.sendFrame(link, { t: "res", id: chunk.id, status: 413, headers: [["content-type", "application/json"]] });
        this.send(link, encodeChunk(CHUNK_RESPONSE, chunk.id, new TextEncoder().encode('{"error":"request body too large"}')));
        this.sendFrame(link, { t: "end", id: chunk.id });
        return;
      }
      entry.body.push(chunk.payload);
      return;
    }
    const msg = decodeText(new TextDecoder().decode(toBytes(data)));
    if (msg === undefined) return; // unknown or malformed: ignored (§2)
    if (msg === PONG) {
      link.lastPong = Date.now();
      return;
    }
    if (msg === PING) return;
    switch (msg.t) {
      case "req": {
        if (link.inflight.has(msg.id)) return; // the proxy never reuses a live id
        const entry: Inflight = {
          frame: msg,
          body: [],
          bodyBytes: 0,
          controller: new AbortController(),
          dispatched: false,
          unacked: 0,
          cancelled: false,
        };
        link.inflight.set(msg.id, entry);
        if (!msg.body) void this.dispatch(link, entry);
        return;
      }
      case "end": {
        const entry = link.inflight.get(msg.id);
        if (entry && entry.frame.body && !entry.dispatched) void this.dispatch(link, entry);
        return;
      }
      case "cancel": {
        const entry = link.inflight.get(msg.id);
        if (!entry) return;
        link.inflight.delete(msg.id);
        this.cancel(entry);
        return;
      }
      case "credit": {
        const entry = link.inflight.get(msg.id);
        if (!entry) return;
        entry.unacked = Math.max(0, entry.unacked - msg.bytes);
        const wake = entry.wakeCredit;
        entry.wakeCredit = undefined;
        wake?.();
        return;
      }
      default:
        return; // res/error/status are ours to send, not to receive
    }
  }

  private cancel(entry: Inflight): void {
    if (entry.cancelled) return;
    entry.cancelled = true;
    entry.controller.abort();
    void entry.reader?.cancel().catch(() => {});
    const wake = entry.wakeCredit;
    entry.wakeCredit = undefined;
    wake?.();
  }

  /** Answer one relayed request through the app, in-process (§8 *Dispatch*). */
  private async dispatch(link: Link, entry: Inflight): Promise<void> {
    const { frame } = entry;
    const id = frame.id;
    entry.dispatched = true;
    const headers = new Headers();
    for (const [name, value] of frame.headers) {
      if (isDroppedRequestHeader(name)) continue;
      try {
        headers.append(name, value);
      } catch {
        // an invalid header name/value from the relay: drop it, not the request
      }
    }
    const method = frame.method.toUpperCase();
    const hasBody = frame.body && method !== "GET" && method !== "HEAD";
    let response: Response;
    try {
      const request = new Request(`http://fleet.local${frame.path}`, {
        method,
        headers,
        body: hasBody ? concat(entry.body, entry.bodyBytes) : undefined,
        signal: entry.controller.signal,
      });
      entry.body = [];
      response = await this.opts.app.fetch(request, { [RELAYED]: true });
    } catch (err) {
      if (!entry.cancelled) {
        link.inflight.delete(id);
        this.sendFrame(link, { t: "error", id, message: (err as Error).message ?? String(err) });
      }
      return;
    }
    if (entry.cancelled) {
      void response.body?.cancel().catch(() => {});
      return;
    }
    const head: HeaderList = [];
    response.headers.forEach((value, name) => head.push([name, value]));
    // `Headers.forEach` folds repeated `set-cookie`; carry them one per entry.
    const cookies = response.headers.getSetCookie?.() ?? [];
    if (cookies.length > 1) {
      const rest = head.filter(([n]) => n !== "set-cookie");
      head.length = 0;
      head.push(...rest, ...cookies.map((c): [string, string] => ["set-cookie", c]));
    }
    this.sendFrame(link, { t: "res", id, status: response.status, headers: head });
    if (!response.body) {
      link.inflight.delete(id);
      this.sendFrame(link, { t: "end", id });
      return;
    }
    await this.pump(link, entry, response.body);
  }

  /** Stream a response body down the link: coalesced, chunked, credit-bound.
   *  Never more than the 1 MiB window plus one chunk unacknowledged — however
   *  big a single read is (JLCode's file routes answer with one whole buffer,
   *  which Node hands back in one read). */
  private async pump(link: Link, entry: Inflight, body: ReadableStream<Uint8Array>): Promise<void> {
    const id = entry.frame.id;
    const reader = body.getReader();
    entry.reader = reader;
    if (entry.cancelled) {
      void reader.cancel().catch(() => {});
      return;
    }
    let pending: Uint8Array[] = [];
    let pendingBytes = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** The first `n` buffered bytes, removed from the buffer (no whole-buffer copy). */
    const take = (n: number): Uint8Array => {
      const out = new Uint8Array(n);
      let at = 0;
      while (at < n) {
        const head = pending[0]!;
        const want = n - at;
        if (head.byteLength <= want) {
          out.set(head, at);
          at += head.byteLength;
          pending.shift();
        } else {
          out.set(head.subarray(0, want), at);
          pending[0] = head.subarray(want);
          at += want;
        }
      }
      pendingBytes -= n;
      return out;
    };

    /** Send buffered bytes one chunk at a time, waiting for credit whenever the
     *  window is spent — all of them, or only whole 256 KiB chunks. */
    const sendSome = async (wholeChunksOnly: boolean): Promise<void> => {
      for (;;) {
        if (entry.cancelled) return;
        if (pendingBytes === 0 || (wholeChunksOnly && pendingBytes < MAX_CHUNK_BYTES)) break;
        while (!entry.cancelled && entry.unacked >= CREDIT_WINDOW_BYTES) {
          await new Promise<void>((resolve) => (entry.wakeCredit = resolve));
        }
        if (entry.cancelled) return;
        const part = take(Math.min(MAX_CHUNK_BYTES, pendingBytes));
        this.send(link, encodeChunk(CHUNK_RESPONSE, id, part));
        entry.unacked += part.byteLength;
      }
      if (pendingBytes === 0) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    // One sender at a time: the coalescing timer and the read loop share it.
    let sending: Promise<void> = Promise.resolve();
    const flush = (wholeChunksOnly = false): Promise<void> => (sending = sending.then(() => sendSome(wholeChunksOnly)));

    try {
      for (;;) {
        // Flow control (§2): stop reading while the window is spent. Whatever
        // is buffered goes first, so the reader on the far side has it.
        if (entry.unacked + pendingBytes >= CREDIT_WINDOW_BYTES) {
          await flush();
          while (!entry.cancelled && entry.unacked >= CREDIT_WINDOW_BYTES) {
            await new Promise<void>((resolve) => (entry.wakeCredit = resolve));
          }
        }
        if (entry.cancelled) return;
        const { done, value } = await reader.read();
        if (entry.cancelled) return;
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        pending.push(value);
        pendingBytes += value.byteLength;
        if (pendingBytes >= MAX_CHUNK_BYTES) await flush(true);
        if (entry.cancelled) return;
        if (pendingBytes > 0 && !timer) {
          timer = setTimeout(() => {
            timer = undefined;
            if (!entry.cancelled) void flush();
          }, this.timing.coalesceMs);
        }
      }
      await flush();
      if (entry.cancelled) return;
      link.inflight.delete(id);
      this.sendFrame(link, { t: "end", id });
    } catch (err) {
      if (entry.cancelled) return;
      await flush().catch(() => {});
      link.inflight.delete(id);
      // After the head: the proxy aborts the browser's stream (§2 `error`).
      this.sendFrame(link, { t: "error", id, message: (err as Error).message ?? String(err) });
    } finally {
      clearTimeout(timer);
      pending = [];
    }
  }

  // ── status summary (§6) ─────────────────────────────────────────────────

  /** A manager frame arrived: recompute shortly (a burst becomes one look). */
  private statusSoon(): void {
    if (this.stopped || this.settleTimer) return;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined;
      this.status = this.recomputed();
      this.pushStatus(false);
    }, this.timing.statusSettleMs);
  }

  private recomputed(): StatusCore {
    const next = summarize(this.opts.manager, this.opts.version);
    if (sameStatus(this.status, next)) return this.status;
    this.lastActivity = Date.now();
    return next;
  }

  /** Send the summary if it changed — at most one per `statusMinGapMs`, on the
   *  leading edge and again on the trailing one. `force` on connect. */
  private pushStatus(force: boolean): void {
    const link = this.link;
    if (!link || this.current !== "connected") return;
    if (!force && sameStatus(this.sentStatus, this.status)) return;
    const wait = this.lastStatusAt + this.timing.statusMinGapMs - Date.now();
    if (!force && wait > 0) {
      this.trailTimer ??= setTimeout(() => {
        this.trailTimer = undefined;
        this.pushStatus(false);
      }, wait);
      return;
    }
    this.sentStatus = this.status;
    this.lastStatusAt = Date.now();
    this.sendFrame(link, { ...this.status, lastActivity: this.lastActivity });
  }
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return concat(data, data.reduce((n, b) => n + b.byteLength, 0));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}

function concat(parts: Uint8Array[], total: number): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

function oneLine(text: string): string {
  const flat = stripUnsafeText(text.replace(/\s+/g, " ")).trim();
  return flat.length > 160 ? `${flat.slice(0, 157)}…` : flat;
}
