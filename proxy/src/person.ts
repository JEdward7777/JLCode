/**
 * The `Person` Durable Object — one per owner key (settled design §2–§6, §9,
 * §10). Tenancy is by construction: the Worker routes a cookie, a pass or a
 * machine token only to `idFromName(<its owner key>)`, so one person's machines
 * and another's never meet in the same object.
 *
 * What it holds:
 * - **SQLite** (`ctx.storage.sql`, §5): the profile (login, avatar, session
 *   epoch, the guard's day and count), machines (hashed token, label, where
 *   paired from — never an IP) and instances (names, last status, last seen).
 * - **Hibernatable sockets**: one per connected instance (tags `inst:<id>`,
 *   `mach:<machineId>`) and one per open fleet page (tag `browser`). Keepalive
 *   `"ping"` is auto-answered `"pong"` without waking the object, and the
 *   auto-response timestamp doubles as last-seen.
 * - **In memory only**: the relays in flight (a DO with a response in flight is
 *   awake by definition), the guard's running clock, rate-limit counters.
 *   Nothing else is kept between events, so eviction loses nothing that matters.
 *
 * The relay (§2): a request under `/i/<id>/<pass>/…` arrives from the Worker
 * with the pass already checked (MAC, expiry, instance); here the epoch is
 * checked, the request goes down the instance's socket as `req` (+ body chunks
 * + `end`), and the response streams back through a `ReadableStream` whose
 * `pull()` grants the connector credit — so the DO never buffers more than the
 * 1 MiB window — and whose `cancel()` tells the connector the browser left.
 */
import { DurableObject } from "cloudflare:workers";
import {
  AWAITING_KINDS,
  CHUNK_REQUEST,
  CHUNK_RESPONSE,
  CLOSE_REPLACED,
  CLOSE_REVOKED,
  HEADER_INSTANCE,
  HEADER_KIND,
  HEADER_NAME,
  HEADER_PROCESS,
  INSTANCE_KINDS,
  CREDIT_WINDOW_BYTES,
  MAX_AWAITING,
  MAX_CHUNK_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_REQUEST_BODY_BYTES,
  MAX_TITLE_CHARS,
  PING,
  PONG,
  decodeChunk,
  decodeText,
  encodeChunk,
  encodeText,
  fromBase64Url,
  parseToken,
  secretHash,
  splitChunks,
  type InstanceKind,
  type ReqFrame,
  type ResFrame,
  type StatusFrame,
  type TextFrame,
} from "../../src/fleet/protocol";
import { INSTANCE_ID, canonicalBase64Url, isAllowed, mintPass, parseAllowlist, githubIdOf } from "./auth";
import type { Env, Reply, SessionClaims } from "./env";
import { InFlightGuard, capFromEnv } from "./guard";
import {
  addRelayHeaders,
  capped,
  jsonResponse,
  machineRequestHeaders,
  machineResponseHeaders,
  offline,
  passRefused,
  relayFixedResponse,
  relayPrivate,
} from "./http";
import { MAX_LABEL_CHARS, cleanText } from "./pairing";

/** Every interval the DO keeps. Tests shrink them through `runInDurableObject`
 *  (an instance property, so it is gone with the instance). */
export interface PersonTiming {
  /** A socket is live while its last ping (or its connect) is younger (§2). */
  livenessMs: number;
  /** The liveness alarm's period. */
  alarmMs: number;
  /** A `req` with no `res` this long is checked against liveness (§2). */
  headCheckMs: number;
  /** Bytes waiting with no `pull()` this long → the stream is cancelled (§3). */
  noPullMs: number;
  /** At most one status write per instance this often; later ones coalesce. */
  statusFloorMs: number;
}

export const DEFAULT_TIMING: PersonTiming = {
  livenessMs: 75_000,
  alarmMs: 60_000,
  headCheckMs: 60_000,
  noPullMs: 60_000,
  statusFloorMs: 1_000,
};

export const MAX_MACHINES = 50;
export const MAX_INSTANCES = 500;
export const MAX_VERSION_CHARS = 32;
/** `/pair/info`, `/pair/approve` and `/pair/deny` per person per minute (§3). */
export const PAIR_ATTEMPTS_PER_MINUTE = 10;
const MACHINE_ID = /^[A-Za-z0-9_-]{16,64}$/;
const PROCESS_NONCE = /^[A-Za-z0-9_-]{8,64}$/;
const SECRET_HASH = /^[A-Za-z0-9_-]{43}$/;
const WS_OPEN = 1;

/** The relay claims the Worker hands over with a checked pass. */
export interface RelayClaims {
  ownerKey: string;
  instanceId: string;
  epoch: number;
  /** The pass's expiry, seconds. */
  exp: number;
  /** Prefix-stripped path + query, starting with `/`. */
  path: string;
}

interface InstAttachment {
  v: 1;
  role: "inst";
  instanceId: string;
  machineId: string;
  kind: InstanceKind;
  process: string;
  connectedAt: number;
}
interface BrowserAttachment {
  v: 1;
  role: "browser";
  epoch: number;
  connectedAt: number;
}
type Attachment = InstAttachment | BrowserAttachment;

/** The status the DO stores and shows: the frame, validated (§9). */
export type StoredStatus = Omit<StatusFrame, "t">;

/** One relayed request, from `req` to the end of its body. */
interface Relay {
  id: number;
  ws: WebSocket;
  instanceId: string;
  epoch: number;
  exp: number;
  method: string;
  /** For the fixed answers' shapes (page or JSON) and `frame-ancestors`. */
  request: Request;
  resolve: (response: Response) => void;
  headSent: boolean;
  done: boolean;
  /** HEAD, 204, 205, 304: the head is the answer; body chunks are discarded. */
  nullBody: boolean;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  /** Response chunks received and not yet pulled by the browser. */
  queue: Uint8Array[];
  /** Bytes in `queue`. */
  queued: number;
  ended: boolean;
  /** A pending `pull()`, waiting for the next chunk. */
  waiter?: () => void;
  headTimer?: ReturnType<typeof setTimeout>;
  noPullTimer?: ReturnType<typeof setTimeout>;
  expTimer?: ReturnType<typeof setTimeout>;
}

type FailKind = "offline" | "capped" | "signed-out" | "revoked" | "machine-error" | "too-large";

type Row = Record<string, SqlStorageValue>;

export class Person extends DurableObject<Env> {
  timing: PersonTiming = { ...DEFAULT_TIMING };
  private readonly sql: SqlStorage;
  private readonly relays = new Map<number, Relay>();
  private nextId: number;
  readonly guard: InFlightGuard;
  /** The cap's crossing has been acted on (relays errored, snapshot pushed). */
  private capNoticed = false;
  private pairAttempts: number[] = [];
  /** Status writes coalesced per instance (§6 frames are ≤ 1 per 2 s anyway). */
  private readonly statusAt = new Map<string, number>();
  private readonly statusPending = new Map<string, { ws: WebSocket; status: StoredStatus; timer: ReturnType<typeof setTimeout> }>();
  /** Sockets already cleaned up (a close we started is reported again). */
  private readonly cleaned = new WeakSet<WebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // The schema is made on the first legitimate write, not here: creating it
    // would persist the object, and with open sign-up a forged machine token
    // (`jlf1.gh-<any id>.…`) would then store a new DO per made-up id. Until
    // then every read sees empty tables. Reading `sqlite_master` writes nothing.
    this.schemaReady = this.sql.exec("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'instances'").one().n === 1;
    // Answered by the runtime without waking the object; survives every wake
    // because the constructor runs on every wake (§2 *Messages*).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    this.nextId = crypto.getRandomValues(new Uint32Array(1))[0]!;
    // Loaded synchronously, so a freshly woken object knows its guard state
    // before any request (§10). Reading writes nothing.
    const day = this.getProfile("guard_day");
    this.guard = new InFlightGuard(
      () => capFromEnv(this.env.GUARD_HOURS_PER_DAY),
      { day: day ?? null, ms: Number(this.getProfile("guard_ms") ?? 0) || 0 },
      (d, ms) => {
        this.setProfile("guard_day", d);
        this.setProfile("guard_ms", String(ms));
      },
    );
  }

  // ── profile ─────────────────────────────────────────────────────────────

  private schemaReady: boolean;

  /** Create the tables — called before every write, never on a refusal path. */
  private ensureSchema(): void {
    if (this.schemaReady) return;
    this.sql.exec("CREATE TABLE IF NOT EXISTS profile (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS machines (
      id TEXT PRIMARY KEY, token_hash BLOB NOT NULL, label TEXT NOT NULL,
      paired_at INTEGER NOT NULL, paired_from TEXT, last_seen INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS instances (
      id TEXT PRIMARY KEY, machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'jlcode', default_name TEXT NOT NULL, name_override TEXT,
      first_seen INTEGER NOT NULL, last_seen INTEGER, status_json TEXT, status_at INTEGER)`);
    this.schemaReady = true;
  }

  private getProfile(k: string): string | undefined {
    if (!this.schemaReady) return undefined;
    const row = this.sql.exec("SELECT v FROM profile WHERE k = ?", k).toArray()[0];
    return row ? (row.v as string) : undefined;
  }

  private setProfile(k: string, v: string): void {
    this.ensureSchema();
    this.sql.exec("INSERT INTO profile (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);
  }

  private epoch(): number {
    return Number(this.getProfile("epoch") ?? 0) || 0;
  }

  /** This object's owner, learnt on first contact (the DO does not know the
   *  name it was addressed by). False when a caller claims another owner. */
  private claimOwner(ownerKey: string): boolean {
    const known = this.getProfile("owner_key");
    if (known === undefined) {
      this.setProfile("owner_key", ownerKey);
      return true;
    }
    return known === ownerKey;
  }

  /** The defence-in-depth allowlist check (§4): the Worker checked first. */
  private allowed(): boolean {
    return isAllowed(parseAllowlist(this.env.ALLOWED_GITHUB_IDS), this.getProfile("owner_key"));
  }

  /** A proxy route's session check: owner, allowlist, then epoch. */
  private session(s: SessionClaims): Reply | null {
    if (!this.claimOwner(s.ownerKey)) return { status: 401, body: { error: "unauthorized" } };
    if (!this.allowed()) return { status: 403, body: { error: "not_allowed", githubId: githubIdOf(s.ownerKey) } };
    if (s.epoch !== this.epoch()) return { status: 401, body: { error: "unauthorized", message: "signed out — sign in again" } };
    return null;
  }

  // ── RPC from the Worker ─────────────────────────────────────────────────

  /** After OAuth (or `/auth/dev`): record who this is; returns the epoch the
   *  new session cookie carries. */
  upsertProfile(p: { ownerKey: string; login: string; avatar: string | null }): Reply {
    if (!this.claimOwner(p.ownerKey)) return { status: 401, body: { error: "unauthorized" } };
    if (!this.allowed()) return { status: 403, body: { error: "not_allowed" } };
    this.setProfile("login", cleanText(p.login, 64) || p.ownerKey);
    if (p.avatar) this.setProfile("avatar", p.avatar);
    if (this.getProfile("epoch") === undefined) this.setProfile("epoch", "0");
    return { status: 200, body: { epoch: this.epoch() } };
  }

  state(s: SessionClaims): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    this.guardTick();
    this.sweep();
    return { status: 200, body: this.snapshot() };
  }

  /** Sign out everywhere (§3): bump the epoch — every cookie and pass minted
   *  before dies — then cut what is already open. */
  signOutEverywhere(s: SessionClaims): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    const epoch = this.epoch() + 1;
    this.setProfile("epoch", String(epoch));
    for (const ws of this.ctx.getWebSockets("browser")) {
      try {
        ws.close(1008, "signed out");
      } catch {
        // already closing
      }
    }
    for (const r of [...this.relays.values()]) if (r.epoch < epoch) this.failRelay(r, "signed-out", true);
    return { status: 200, body: { ok: true } };
  }

  /** The `/pair/info`, `/approve`, `/deny` gate: session, then 10/min per
   *  person, counted in memory (a DO under attack does not hibernate). */
  pairAttempt(s: SessionClaims): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    const now = Date.now();
    this.pairAttempts = this.pairAttempts.filter((t) => now - t < 60_000);
    if (this.pairAttempts.length >= PAIR_ATTEMPTS_PER_MINUTE) {
      return { status: 429, body: { error: "rate_limited", message: "too many pairing attempts — wait a minute" } };
    }
    this.pairAttempts.push(now);
    return { status: 200, body: { ok: true, login: this.getProfile("login") ?? s.ownerKey } };
  }

  /** A machine approved on `/pair` (§7 step 4). Idempotent on `machineId`. */
  addMachine(
    s: SessionClaims,
    m: { machineId: string; secretHash: string; label: string; pairedFrom: string | null },
  ): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    if (!MACHINE_ID.test(m.machineId) || !SECRET_HASH.test(m.secretHash)) return { status: 400, body: { error: "invalid_request" } };
    const login = this.getProfile("login") ?? s.ownerKey;
    if (this.sql.exec("SELECT 1 FROM machines WHERE id = ?", m.machineId).toArray().length) return { status: 200, body: { login } };
    const count = this.sql.exec("SELECT COUNT(*) AS n FROM machines").one().n as number;
    if (count >= MAX_MACHINES) {
      return { status: 409, body: { error: "machine_limit", message: `at most ${MAX_MACHINES} machines — revoke one on the fleet page first` } };
    }
    const hash = fromBase64Url(m.secretHash);
    this.sql.exec(
      "INSERT INTO machines (id, token_hash, label, paired_at, paired_from) VALUES (?, ?, ?, ?, ?)",
      m.machineId,
      hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength),
      cleanText(m.label, MAX_LABEL_CHARS) || "machine",
      Date.now(),
      m.pairedFrom === null ? null : cleanText(m.pairedFrom, MAX_LABEL_CHARS) || null,
    );
    this.pushSnapshot();
    return { status: 200, body: { login } };
  }

  rename(s: SessionClaims, instanceId: string, name: unknown): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    if (!this.instanceRow(instanceId)) return { status: 404, body: { error: "not_found" } };
    let override: string | null = null;
    if (typeof name === "string") {
      const cleaned = cleanText(name, Number.MAX_SAFE_INTEGER);
      if ([...cleaned].length > MAX_LABEL_CHARS) return { status: 400, body: { error: "too_long", message: `a name is at most ${MAX_LABEL_CHARS} characters` } };
      override = cleaned || null;
    } else if (name !== null) {
      return { status: 400, body: { error: "invalid_request", message: "name must be a string or null" } };
    }
    this.sql.exec("UPDATE instances SET name_override = ? WHERE id = ?", override, instanceId);
    this.pushSnapshot();
    return { status: 200, body: { ok: true } };
  }

  /** Forget an **offline** instance; an online one is refused `409`. */
  forgetInstance(s: SessionClaims, instanceId: string): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    if (!this.instanceRow(instanceId)) return { status: 404, body: { error: "not_found" } };
    this.sweep();
    if (this.instSockets().some((ws) => this.att<InstAttachment>(ws)?.instanceId === instanceId)) {
      return { status: 409, body: { error: "online", message: "this instance is online — stop its serve first" } };
    }
    this.sql.exec("DELETE FROM instances WHERE id = ?", instanceId);
    this.pushSnapshot();
    return { status: 200, body: { ok: true } };
  }

  /** Revoke a machine: delete it and its instances, close its sockets `4001`. */
  revokeMachine(s: SessionClaims, machineId: string): Reply {
    const refused = this.session(s);
    if (refused) return refused;
    if (!this.sql.exec("SELECT 1 FROM machines WHERE id = ?", machineId).toArray().length) return { status: 404, body: { error: "not_found" } };
    this.removeMachine(machineId, "revoked on the fleet page");
    return { status: 200, body: { ok: true } };
  }

  /** `POST /machine/unpair`: the machine deletes itself (`jlcode fleet unpair`). */
  async unpair(token: string): Promise<Reply> {
    const machineId = await this.verifyToken(token);
    if (!machineId) return { status: 401, body: { error: "unauthorized" } };
    this.removeMachine(machineId, "unpaired");
    return { status: 200, body: { ok: true } };
  }

  /** A relay pass for one instance (§4); `503` while the guard is capped. */
  async mintPass(s: SessionClaims, instanceId: string): Promise<Reply> {
    const refused = this.session(s);
    if (refused) return refused;
    if (!this.instanceRow(instanceId)) return { status: 404, body: { error: "not_found" } };
    const now = Date.now();
    this.guardTick();
    if (this.guard.capped(now)) return { status: 503, body: { error: "capped", guard: this.guard.view(now) } };
    const secret = this.env.SESSION_SECRET;
    if (!secret) return { status: 503, body: { error: "not_configured" } };
    return { status: 200, body: await mintPass(secret, s.ownerKey, instanceId, this.epoch()) };
  }

  // ── fetch: sockets and the relay ────────────────────────────────────────

  override async fetch(request: Request): Promise<Response> {
    switch (request.headers.get("x-jlf-op")) {
      case "machine":
        return this.connectMachine(request);
      case "browser":
        return this.connectBrowser(request, JSON.parse(request.headers.get("x-jlf-claims") ?? "{}") as SessionClaims);
      case "relay":
        return this.relay(request, JSON.parse(request.headers.get("x-jlf-claims") ?? "{}") as RelayClaims);
      default:
        return new Response("not found", { status: 404 });
    }
  }

  /** The machine id a token belongs to, or undefined: the row's
   *  `token_hash` against SHA-256 of the token's secret, compared in constant time. */
  private async verifyToken(text: string): Promise<string | undefined> {
    const token = parseToken(text);
    // One spelling per secret: a re-encoding of the same bytes is not this token.
    if (!token || !canonicalBase64Url(token.secret) || !canonicalBase64Url(token.machineId)) return undefined;
    const owner = this.getProfile("owner_key");
    if (owner !== undefined && owner !== token.ownerKey) return undefined;
    // No tables yet: no machine was ever added here — and nothing is written.
    if (!this.schemaReady) return undefined;
    const hash = fromBase64Url(await secretHash(token.secret));
    const row = this.sql.exec("SELECT token_hash FROM machines WHERE id = ?", token.machineId).toArray()[0];
    if (!row) return undefined;
    const stored = new Uint8Array(row.token_hash as ArrayBuffer);
    if (stored.byteLength !== hash.byteLength) return undefined;
    if (!crypto.subtle.timingSafeEqual(stored, hash)) return undefined;
    return token.machineId;
  }

  private async connectMachine(request: Request): Promise<Response> {
    const text = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
    const auth = request.headers.get("authorization") ?? "";
    const machineId = await this.verifyToken(auth.startsWith("Bearer ") ? auth.slice(7) : "");
    if (!machineId) return text(401, "unknown or revoked machine token");
    if (!this.allowed()) return text(403, "this proxy no longer admits the account this machine is paired with");

    const instanceId = request.headers.get(HEADER_INSTANCE) ?? "";
    const processNonce = request.headers.get(HEADER_PROCESS) ?? "";
    // `adapter` instances (X-70) will have their own endpoint and framing
    // (§13 (c)); this one relays HTTP to a JLCode.
    const kind = (request.headers.get(HEADER_KIND) ?? "jlcode") as InstanceKind;
    if (!INSTANCE_ID.test(instanceId) || !PROCESS_NONCE.test(processNonce) || kind !== "jlcode") {
      return text(400, "malformed instance headers");
    }
    let rawName = request.headers.get(HEADER_NAME) ?? "";
    try {
      rawName = decodeURIComponent(rawName);
    } catch {
      // not percent-encoded: take it as it is (still cleaned below)
    }
    const name = cleanText(rawName, MAX_LABEL_CHARS) || "instance";

    const existing = this.instanceRow(instanceId);
    if (existing && existing.machine_id !== machineId) return text(403, "this instance id belongs to another machine — pair again");
    if (!existing) {
      const count = this.sql.exec("SELECT COUNT(*) AS n FROM instances").one().n as number;
      if (count >= MAX_INSTANCES) return text(403, `at most ${MAX_INSTANCES} instances — forget some on the fleet page`);
    }

    // One socket per instance (§2, §8): the same process reconnecting after a
    // blip replaces its old socket whatever that one's liveness says; another
    // process is refused while the holder is live; a dead holder is closed.
    for (const ws of this.ctx.getWebSockets(`inst:${instanceId}`)) {
      if (ws.readyState !== WS_OPEN) continue;
      const att = this.att<InstAttachment>(ws);
      if (att?.process === processNonce) {
        this.drop(ws, CLOSE_REPLACED, "replaced by a newer connection", false);
      } else if (this.live(ws)) {
        return text(409, "another process is connected as this instance");
      } else {
        this.drop(ws, 1011, "no keepalive", false);
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [`inst:${instanceId}`, `mach:${machineId}`]);
    const now = Date.now();
    const att: InstAttachment = { v: 1, role: "inst", instanceId, machineId, kind, process: processNonce, connectedAt: now };
    server.serializeAttachment(att);
    this.sql.exec(
      `INSERT INTO instances (id, machine_id, kind, default_name, first_seen) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET default_name = excluded.default_name, kind = excluded.kind`,
      instanceId,
      machineId,
      kind,
      name,
      now,
    );
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + this.timing.alarmMs);
    this.pushSnapshot();
    return new Response(null, { status: 101, webSocket: client });
  }

  private connectBrowser(_request: Request, claims: SessionClaims): Response {
    const refused = this.session(claims);
    if (refused) return jsonResponse(refused.status, refused.body);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, ["browser"]);
    const att: BrowserAttachment = { v: 1, role: "browser", epoch: claims.epoch, connectedAt: Date.now() };
    server.serializeAttachment(att);
    this.guardTick();
    this.sweep();
    server.send(JSON.stringify(this.snapshot()));
    return new Response(null, { status: 101, webSocket: client });
  }

  private async relay(request: Request, claims: RelayClaims): Promise<Response> {
    const now = Date.now();
    if (!this.claimOwner(claims.ownerKey) || claims.epoch !== this.epoch()) return passRefused(request);
    if (!this.allowed()) return relayPrivate(request);
    // Count what is already in flight up to now before reading the cap.
    this.guardTick();
    if (this.guard.capped(now)) return capped(request, this.guard.view(now).resetsAt);
    const ws = this.liveSocketFor(claims.instanceId);
    if (!ws) return offline(request);

    const method = request.method.toUpperCase();
    const hasBody = request.body !== null && method !== "GET" && method !== "HEAD";
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (hasBody && declared > MAX_REQUEST_BODY_BYTES) return tooLarge(request);

    const id = this.allocId();
    const frame: ReqFrame = { t: "req", id, method, path: claims.path, headers: machineRequestHeaders(request.headers), body: hasBody };
    const head = encodeText(frame);
    // The connector's `maxPayload`: a head that won't fit would drop the socket.
    if (new TextEncoder().encode(head).byteLength > MAX_MESSAGE_BYTES) {
      return relayFixedResponse(request, 431, "headers_too_large", "Request too large", "This request's headers are too large to relay.");
    }

    let resolve!: (r: Response) => void;
    const answered = new Promise<Response>((r) => (resolve = r));
    const r: Relay = {
      id,
      ws,
      instanceId: claims.instanceId,
      epoch: claims.epoch,
      exp: claims.exp,
      method,
      request,
      resolve,
      headSent: false,
      done: false,
      nullBody: false,
      queue: [],
      queued: 0,
      ended: false,
    };
    this.relays.set(id, r);
    this.guard.begin(now);
    try {
      ws.send(head);
    } catch {
      this.failRelay(r, "offline", false);
      return answered;
    }
    this.armHeadCheck(r);
    if (hasBody) void this.sendBody(r, request.body!);
    return answered;
  }

  /** Request body → `0x01` chunks (≤ 256 KiB) → `end`; over 32 MiB → `cancel` + 413. */
  private async sendBody(r: Relay, body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (r.done) {
          void reader.cancel().catch(() => {});
          return;
        }
        if (done) break;
        total += value.byteLength;
        if (total > MAX_REQUEST_BODY_BYTES) {
          void reader.cancel().catch(() => {});
          this.failRelay(r, "too-large", true);
          return;
        }
        for (const part of splitChunks(value)) r.ws.send(encodeChunk(CHUNK_REQUEST, r.id, part));
      }
      r.ws.send(encodeText({ t: "end", id: r.id }));
    } catch {
      if (!r.done) this.failRelay(r, "offline", true);
    }
  }

  // ── machine frames ──────────────────────────────────────────────────────

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = this.att(ws);
    if (!att || att.role !== "inst") return; // a fleet page sends nothing but pings
    if (typeof message !== "string") {
      const chunk = decodeChunk(new Uint8Array(message));
      if (chunk && chunk.type === CHUNK_RESPONSE) this.onChunk(ws, chunk.id, chunk.payload);
      return;
    }
    if (message.length > MAX_MESSAGE_BYTES) return;
    const msg = decodeText(message);
    if (msg === undefined || msg === PING || msg === PONG) return; // unknown `t`: ignored (§2)
    const frame = msg as TextFrame;
    switch (frame.t) {
      case "res":
        return this.onRes(ws, frame);
      case "end":
        return this.onEnd(ws, frame.id);
      case "error":
        return this.onMachineError(ws, frame.id);
      case "status":
        return this.onStatus(ws, att, frame);
      default:
        return; // req/cancel/credit are ours to send
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.cleanup(ws);
    try {
      // Reserved codes (1005/1006/1015) cannot be sent back.
      ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason);
    } catch {
      // already closed
    }
    if (this.att(ws)?.role === "inst") this.pushSnapshot();
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.cleanup(ws);
    if (this.att(ws)?.role === "inst") this.pushSnapshot();
  }

  /** The relay this machine socket may answer: a socket only ever answers
   *  requests sent down **it** — another machine cannot inject a response. */
  private relayFor(ws: WebSocket, id: number): Relay | undefined {
    const r = this.relays.get(id);
    return r && r.ws === ws && !r.done ? r : undefined;
  }

  private onRes(ws: WebSocket, f: ResFrame): void {
    const r = this.relayFor(ws, f.id);
    if (!r || r.headSent) return;
    r.headSent = true;
    clearTimeout(r.headTimer);
    if (f.status < 200) {
      r.headSent = false;
      this.failRelay(r, "machine-error", true);
      return;
    }
    const headers = addRelayHeaders(machineResponseHeaders(f.headers, f.status), new URL(r.request.url).origin);
    if (r.method === "HEAD" || f.status === 204 || f.status === 205 || f.status === 304) {
      r.nullBody = true;
      r.resolve(new Response(null, { status: f.status, headers }));
      return;
    }
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          r.controller = controller;
        },
        pull: () => this.onPull(r),
        cancel: () => this.onBrowserGone(r),
      },
      { highWaterMark: 0 },
    );
    // Every relayed SSE stream ends at its pass's expiry (§10): the reconnect
    // then meets the fixed 403 and the fleet page offers a Reload.
    if ((headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream")) {
      r.expTimer = setTimeout(() => this.expire(r), Math.max(0, r.exp * 1000 - Date.now()));
    }
    r.resolve(new Response(stream, { status: f.status, headers }));
  }

  private onChunk(ws: WebSocket, id: number, payload: Uint8Array): void {
    const r = this.relayFor(ws, id);
    if (!r || !r.headSent || r.ended) return;
    this.guardTick();
    if (r.done) return; // the tick may have crossed the cap
    if (r.nullBody) {
      this.sendCredit(r, payload.byteLength);
      return;
    }
    // A connector stops at the credit window; one that does not is cut off
    // before it can grow this object's memory (128 MB holds every machine of
    // this person — §9: one machine must not take the others down).
    if (r.queued + payload.byteLength > CREDIT_WINDOW_BYTES + MAX_CHUNK_BYTES) {
      this.failRelay(r, "machine-error", true);
      return;
    }
    r.queue.push(payload.slice());
    r.queued += payload.byteLength;
    if (r.waiter) this.deliver(r);
    else this.armNoPull(r);
  }

  private onEnd(ws: WebSocket, id: number): void {
    const r = this.relayFor(ws, id);
    if (!r) return;
    if (!r.headSent) {
      this.failRelay(r, "machine-error", false);
      return;
    }
    if (r.nullBody) {
      this.finish(r);
      return;
    }
    r.ended = true;
    if (r.queue.length === 0) this.close(r);
  }

  private onMachineError(ws: WebSocket, id: number): void {
    const r = this.relayFor(ws, id);
    if (r) this.failRelay(r, "machine-error", false);
  }

  // ── the browser side of a relayed body ──────────────────────────────────

  private onPull(r: Relay): Promise<void> | void {
    clearTimeout(r.noPullTimer);
    r.noPullTimer = undefined;
    if (r.done) return;
    if (r.queue.length) {
      this.deliver(r);
      return;
    }
    if (r.ended) {
      this.close(r);
      return;
    }
    return new Promise<void>((resolve) => (r.waiter = resolve));
  }

  /** Hand one chunk to the browser and grant its bytes back as credit — the
   *  window refills only as fast as the browser reads (§2 *Flow control*). */
  private deliver(r: Relay): void {
    const chunk = r.queue.shift();
    if (!chunk || !r.controller) return;
    r.queued -= chunk.byteLength;
    try {
      r.controller.enqueue(chunk);
    } catch {
      this.finish(r);
      return;
    }
    this.sendCredit(r, chunk.byteLength);
    const waiter = r.waiter;
    r.waiter = undefined;
    waiter?.();
    if (r.queue.length === 0 && r.ended) this.close(r);
    else if (r.queue.length) this.armNoPull(r);
  }

  private close(r: Relay): void {
    try {
      r.controller?.close();
    } catch {
      // already closed or errored
    }
    this.finish(r);
  }

  /** The browser went away (§3 *Disconnects*): the runtime cancelled the stream. */
  private onBrowserGone(r: Relay): void {
    if (r.done) return;
    this.sendFrame(r.ws, { t: "cancel", id: r.id });
    this.finish(r);
  }

  /** The no-pull backstop (§3): bytes waiting and no reader for too long.
   *  It does **not** fire for a vanished browser on an idle SSE stream: the
   *  runtime keeps pulling the small keepalives into its own buffer, so nothing
   *  waits here. There the bound is the stream's close at the pass's `exp`. */
  private armNoPull(r: Relay): void {
    if (r.noPullTimer || r.done) return;
    r.noPullTimer = setTimeout(() => {
      r.noPullTimer = undefined;
      if (r.done || !r.queue.length || r.waiter) return;
      this.sendFrame(r.ws, { t: "cancel", id: r.id });
      try {
        r.controller?.error(new Error("relay stalled: nothing read for too long"));
      } catch {
        // already errored
      }
      this.finish(r);
    }, this.timing.noPullMs);
  }

  /** The pass behind an SSE relay expired: end the stream cleanly. */
  private expire(r: Relay): void {
    if (r.done) return;
    this.sendFrame(r.ws, { t: "cancel", id: r.id });
    this.close(r);
  }

  /** No `res` yet: a dead socket is closed `1011` (→ 502); a live one is
   *  waited on however long — turns take minutes (§2 *Ids*). */
  private armHeadCheck(r: Relay): void {
    r.headTimer = setTimeout(() => {
      if (r.done || r.headSent) return;
      if (!this.live(r.ws)) this.drop(r.ws, 1011, "no keepalive", true);
      else this.armHeadCheck(r);
    }, this.timing.headCheckMs);
  }

  /** End a relay that failed: before the head, a fixed answer; after it, the
   *  browser's stream errors. `cancel` tells the machine when it is still there. */
  private failRelay(r: Relay, kind: FailKind, cancel: boolean): void {
    if (r.done) return;
    if (cancel) this.sendFrame(r.ws, { t: "cancel", id: r.id });
    if (!r.headSent) {
      r.headSent = true;
      r.resolve(this.failure(r.request, kind));
    } else {
      try {
        r.controller?.error(new Error(`relay ended: ${kind}`));
      } catch {
        // already errored
      }
    }
    this.finish(r);
  }

  private failure(request: Request, kind: FailKind): Response {
    switch (kind) {
      case "capped":
        return capped(request, this.guard.view(Date.now()).resetsAt);
      case "signed-out":
      case "revoked":
        return passRefused(request);
      case "too-large":
        return tooLarge(request);
      case "machine-error":
        return relayFixedResponse(request, 502, "machine_error", "The instance could not answer", "The instance failed to answer this request.");
      default:
        return offline(request);
    }
  }

  private finish(r: Relay): void {
    if (r.done) return;
    r.done = true;
    clearTimeout(r.headTimer);
    clearTimeout(r.noPullTimer);
    clearTimeout(r.expTimer);
    const waiter = r.waiter;
    r.waiter = undefined;
    waiter?.();
    r.queue = [];
    r.queued = 0;
    this.relays.delete(r.id);
    this.guard.end(Date.now());
  }

  private sendCredit(r: Relay, bytes: number): void {
    if (bytes > 0) this.sendFrame(r.ws, { t: "credit", id: r.id, bytes });
  }

  private sendFrame(ws: WebSocket, frame: TextFrame): void {
    try {
      if (ws.readyState === WS_OPEN) ws.send(encodeText(frame));
    } catch {
      // the socket is going; its close cleans up
    }
  }

  private allocId(): number {
    for (;;) {
      const id = this.nextId;
      this.nextId = (this.nextId + 1) >>> 0;
      if (!this.relays.has(id)) return id;
    }
  }

  // ── the in-flight guard (§10) ───────────────────────────────────────────

  private guardTick(): void {
    if (!this.guard.active) return;
    const now = Date.now();
    this.guard.advance(now);
    this.checkCap(now);
  }

  /** At the cap: every open relay errors, the count is persisted, and the
   *  roster learns `capped` — once per crossing. */
  private checkCap(now: number): void {
    if (!this.guard.capped(now)) {
      this.capNoticed = false;
      return;
    }
    if (this.capNoticed) return;
    this.capNoticed = true;
    for (const r of [...this.relays.values()]) this.failRelay(r, "capped", true);
    this.guard.persist();
    this.pushSnapshot();
  }

  // ── liveness (§2) ───────────────────────────────────────────────────────

  private att<T extends Attachment = Attachment>(ws: WebSocket): T | undefined {
    try {
      return (ws.deserializeAttachment() as T | null) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** `max(auto-response timestamp, connectedAt)`: null until the first ping,
   *  so a fresh socket counts from its connect. */
  private liveAt(ws: WebSocket): number {
    const ts = this.ctx.getWebSocketAutoResponseTimestamp(ws);
    return Math.max(ts ? ts.getTime() : 0, this.att(ws)?.connectedAt ?? 0);
  }

  private live(ws: WebSocket, now = Date.now()): boolean {
    return ws.readyState === WS_OPEN && now - this.liveAt(ws) < this.timing.livenessMs;
  }

  private instSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WS_OPEN && this.att(ws)?.role === "inst");
  }

  /** The live socket for an instance; a non-live one is closed `1011` on the
   *  way (§2: a non-live socket is absent everywhere). */
  private liveSocketFor(instanceId: string): WebSocket | undefined {
    let found: WebSocket | undefined;
    for (const ws of this.ctx.getWebSockets(`inst:${instanceId}`)) {
      if (ws.readyState !== WS_OPEN) continue;
      if (this.live(ws)) found = ws;
      else this.drop(ws, 1011, "no keepalive", true);
    }
    return found;
  }

  /** Close every non-live machine socket (one snapshot for all of them). */
  private sweep(): void {
    let dropped = false;
    for (const ws of this.instSockets()) {
      if (!this.live(ws)) {
        this.drop(ws, 1011, "no keepalive", false);
        dropped = true;
      }
    }
    if (dropped) this.pushSnapshot();
  }

  /** What a socket leaves behind: `last_seen`, and its relays failed. Runs once
   *  per socket per wake — a close we start is reported to us again. */
  private cleanup(ws: WebSocket): void {
    if (this.cleaned.has(ws)) return;
    this.cleaned.add(ws);
    const att = this.att(ws);
    if (att?.role !== "inst") return;
    const seen = this.liveAt(ws);
    this.sql.exec("UPDATE instances SET last_seen = ? WHERE id = ?", seen, att.instanceId);
    this.sql.exec("UPDATE machines SET last_seen = ? WHERE id = ?", seen, att.machineId);
    for (const r of [...this.relays.values()]) if (r.ws === ws) this.failRelay(r, "offline", false);
    const pending = this.statusPending.get(att.instanceId);
    if (pending?.ws === ws) {
      clearTimeout(pending.timer);
      this.statusPending.delete(att.instanceId);
    }
  }

  /** Close a socket ourselves, cleaning up first. */
  private drop(ws: WebSocket, code: number, reason: string, push: boolean): void {
    this.cleanup(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closing
    }
    if (push) this.pushSnapshot();
  }

  /** Every relay, socket and row of a machine — gone. */
  private removeMachine(machineId: string, reason: string): void {
    for (const ws of this.ctx.getWebSockets(`mach:${machineId}`)) {
      if (ws.readyState === WS_OPEN) this.drop(ws, CLOSE_REVOKED, reason, false);
    }
    this.sql.exec("DELETE FROM instances WHERE machine_id = ?", machineId);
    this.sql.exec("DELETE FROM machines WHERE id = ?", machineId);
    this.pushSnapshot();
  }

  /** The liveness alarm (§2): every 60 s while any machine socket is connected. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const allowed = this.allowed();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WS_OPEN) continue;
      const att = this.att(ws);
      // Removed from ALLOWED_GITHUB_IDS: what is open dies here (§4).
      if (!allowed) this.drop(ws, 1008, "this proxy no longer admits this account", false);
      else if (att?.role === "inst" && !this.live(ws, now)) this.drop(ws, 1011, "no keepalive", false);
    }
    if (this.guard.active) {
      this.guard.advance(now);
      this.guard.persist();
      this.checkCap(now);
    }
    this.pushSnapshot();
    // Re-armed only while a machine socket is open **and** live (one just
    // closed may still be listed while closing).
    if (this.instSockets().some((ws) => this.live(ws, now))) await this.ctx.storage.setAlarm(now + this.timing.alarmMs);
  }

  // ── status (§6) and the roster ──────────────────────────────────────────

  private onStatus(ws: WebSocket, att: InstAttachment, frame: StatusFrame): void {
    const status = cleanStatus(frame, att.kind);
    if (!status) return; // malformed: dropped, the socket stays (§9)
    const now = Date.now();
    const last = this.statusAt.get(att.instanceId) ?? 0;
    const pending = this.statusPending.get(att.instanceId);
    if (pending) clearTimeout(pending.timer);
    const wait = last + this.timing.statusFloorMs - now;
    if (wait > 0) {
      const timer = setTimeout(() => {
        this.statusPending.delete(att.instanceId);
        this.storeStatus(ws, att, status);
      }, wait);
      this.statusPending.set(att.instanceId, { ws, status, timer });
      return;
    }
    this.statusPending.delete(att.instanceId);
    this.storeStatus(ws, att, status);
  }

  private storeStatus(ws: WebSocket, att: InstAttachment, status: StoredStatus): void {
    if (ws.readyState !== WS_OPEN) return;
    const now = Date.now();
    this.statusAt.set(att.instanceId, now);
    const seen = this.liveAt(ws);
    this.sql.exec("UPDATE instances SET status_json = ?, status_at = ?, last_seen = ? WHERE id = ?", JSON.stringify(status), now, seen, att.instanceId);
    this.sql.exec("UPDATE machines SET last_seen = ? WHERE id = ?", seen, att.machineId);
    const row = this.instanceRow(att.instanceId);
    if (row) this.broadcast({ t: "instance", ...this.instanceView(row, this.onlineMap()) });
  }

  private instanceRow(id: string): Row | undefined {
    if (!this.schemaReady) return undefined;
    return this.sql.exec("SELECT * FROM instances WHERE id = ?", id).toArray()[0];
  }

  /** Instance id → liveness time, for every live machine socket. */
  private onlineMap(): Map<string, number> {
    const now = Date.now();
    const out = new Map<string, number>();
    for (const ws of this.instSockets()) {
      const att = this.att<InstAttachment>(ws);
      if (att && this.live(ws, now)) out.set(att.instanceId, this.liveAt(ws));
    }
    return out;
  }

  private instanceView(row: Row, online: Map<string, number>) {
    const id = row.id as string;
    let status: StoredStatus | null = null;
    try {
      status = row.status_json ? (JSON.parse(row.status_json as string) as StoredStatus) : null;
    } catch {
      status = null;
    }
    return {
      id,
      name: (row.name_override as string | null) ?? (row.default_name as string),
      defaultName: row.default_name as string,
      kind: row.kind as InstanceKind,
      machineId: row.machine_id as string,
      online: online.has(id),
      lastSeen: online.get(id) ?? ((row.last_seen as number | null) ?? null),
      status,
    };
  }

  /** The roster (§6): sent on connect, and in full on any set change. */
  snapshot() {
    const online = this.onlineMap();
    // No tables yet (nothing ever written here): an empty roster.
    const rows = (sql: string): Row[] => (this.schemaReady ? this.sql.exec(sql).toArray() : []);
    const instances = rows("SELECT * FROM instances ORDER BY first_seen").map((row) => this.instanceView(row, online));
    const machineOnline = new Map<string, number>();
    for (const i of instances) if (i.online && i.lastSeen !== null) machineOnline.set(i.machineId, Math.max(machineOnline.get(i.machineId) ?? 0, i.lastSeen));
    const machines = rows("SELECT id, label, paired_at, paired_from, last_seen FROM machines ORDER BY paired_at").map((m) => ({
        id: m.id as string,
        label: m.label as string,
        pairedAt: m.paired_at as number,
        pairedFrom: (m.paired_from as string | null) ?? null,
        lastSeen: machineOnline.get(m.id as string) ?? ((m.last_seen as number | null) ?? null),
        online: machineOnline.has(m.id as string),
      }));
    return {
      t: "fleet" as const,
      login: this.getProfile("login") ?? null,
      avatar: this.getProfile("avatar") ?? null,
      guard: this.guard.view(Date.now()),
      instances,
      machines,
    };
  }

  private pushSnapshot(): void {
    if (this.ctx.getWebSockets("browser").length === 0) return;
    this.broadcast(this.snapshot());
  }

  private broadcast(message: unknown): void {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets("browser")) {
      try {
        if (ws.readyState === WS_OPEN) ws.send(text);
      } catch {
        // closing
      }
    }
  }
}

function tooLarge(request: Request): Response {
  return relayFixedResponse(request, 413, "too_large", "Request too large", "Request bodies through the fleet are limited to 32 MiB.");
}

/**
 * A status frame as the DO keeps it (§9 *Untrusted text*): `kind` and every
 * `awaiting` entry from closed enums (and `kind` must be the socket's), at most
 * 64 entries, `title` ≤ 120 characters and `version` ≤ 32 with control and
 * bidi characters stripped, counts as non-negative integers. Anything else
 * makes the frame malformed — dropped whole.
 */
export function cleanStatus(f: StatusFrame, socketKind: InstanceKind): StoredStatus | undefined {
  if (f.kind !== socketKind || !INSTANCE_KINDS.includes(f.kind)) return undefined;
  if (f.awaiting.length > MAX_AWAITING || !f.awaiting.every((a) => AWAITING_KINDS.includes(a))) return undefined;
  if (!Number.isFinite(f.lastActivity)) return undefined;
  const out: StoredStatus = {
    kind: f.kind,
    busy: f.busy,
    awaiting: [...f.awaiting],
    title: f.title === null ? null : cleanText(f.title, MAX_TITLE_CHARS) || null,
    lastActivity: f.lastActivity,
  };
  if (f.jlcode) {
    const count = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(1_000_000, Math.floor(n))) : 0);
    out.jlcode = { sessions: count(f.jlcode.sessions), agents: count(f.jlcode.agents), version: cleanText(f.jlcode.version, MAX_VERSION_CHARS) };
  }
  return out;
}
