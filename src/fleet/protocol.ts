/**
 * The fleet wire protocol (X-05b, DECISIONS "X-05 — fleet proxy: settled
 * design" §2): what a `serve --fleet` connector and the proxy's `Person`
 * Durable Object say to each other over one WebSocket.
 *
 * **Dependency-free on purpose.** The proxy (`proxy/`, X-05c) imports this file
 * — D-122 (b): the proxy imports main code, never the reverse — so it uses only
 * what Node 20 and the Workers runtime both have: `Uint8Array`, `DataView`,
 * `TextEncoder`, `JSON`, `btoa`/`atob` and WebCrypto's `crypto.subtle`. No
 * `Buffer`, no `node:*`, no Workers globals.
 *
 * A small custom framing rather than a library (the §2 search): it keeps no
 * per-request state between requests, which is the property a hibernating DO
 * needs and the candidates lacked.
 *
 * - **Text** messages are JSON objects with a `t`, except the literal keepalive
 *   strings `"ping"` / `"pong"` (the DO answers those without waking).
 * - **Binary** messages are body chunks: byte 0 = {@link CHUNK_REQUEST} or
 *   {@link CHUNK_RESPONSE}, bytes 1–4 = the stream id (u32 big-endian), the
 *   rest = payload, at most {@link MAX_CHUNK_BYTES}.
 * - Unknown `t` values are **ignored** by both sides, so a later frame type is
 *   additive within v1 (§2 *Versioning*, §13 (c)).
 */

/** The framing version this file speaks, sent as {@link HEADER_VERSION}. */
export const FLEET_PROTOCOL_VERSION = 1;

/** Connection headers (§2 *Connection*). Lower-case: `ws` and the Workers
 *  runtime both read them case-insensitively, and the DO reads them by name. */
export const HEADER_VERSION = "x-jlcode-fleet";
export const HEADER_KIND = "x-jlcode-kind";
export const HEADER_INSTANCE = "x-jlcode-instance";
export const HEADER_PROCESS = "x-jlcode-process";
export const HEADER_NAME = "x-jlcode-name";
export const HEADER_APP_VERSION = "x-jlcode-version";

/** The route a machine connects to, relative to the proxy's origin. */
export const CONNECT_PATH = "/machine/connect";

/** What kind of instance is on the other end (§13 (a)): `jlcode` now, an
 *  `adapter` for other agents later (X-70). */
export type InstanceKind = "jlcode" | "adapter";
export const INSTANCE_KINDS: readonly InstanceKind[] = ["jlcode", "adapter"];

/** Byte 0 of a binary message: a request body chunk (DO → connector). */
export const CHUNK_REQUEST = 0x01;
/** Byte 0 of a binary message: a response body chunk (connector → DO). */
export const CHUNK_RESPONSE = 0x02;
/** Type byte + u32 stream id. */
export const CHUNK_HEADER_BYTES = 5;
/** Largest payload in one binary message — 128× under the runtime's 32 MiB
 *  received-message limit, and small next to the credit window. */
export const MAX_CHUNK_BYTES = 256 * 1024;
/** Largest message (text or binary) either side accepts: a full chunk plus
 *  room for a `req` head. A `req` whose JSON won't fit gets `431` from the
 *  DO rather than being sent — the connector would drop the socket (1009). */
export const MAX_MESSAGE_BYTES = MAX_CHUNK_BYTES + 64 * 1024;
/** Unacknowledged response bytes a connector may have out per stream. */
export const CREDIT_WINDOW_BYTES = 1024 * 1024;
/** Request bodies above this get `413` from the DO (and are refused by the
 *  connector too, should one get through). */
export const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
/** A response frame is flushed this long after its first unsent byte. */
export const COALESCE_MS = 50;

/** Close codes after accept (§2 *Close codes*). */
export const CLOSE_REVOKED = 4001; // the machine was revoked — stop retrying
export const CLOSE_REPLACED = 4008; // a newer socket of the same process took over
export const CLOSE_PROTOCOL_ERROR = 4000; // retry with backoff

/** The keepalive literals (§2): never JSON, so the DO's auto-response can match
 *  them byte for byte. */
export const PING = "ping";
export const PONG = "pong";

/** A header list as it crosses the wire: lower-case names, in order, repeats
 *  allowed (a `Headers` would fold `set-cookie`). */
export type HeaderList = [string, string][];

/** Why an instance wants a person (§6), highest rank first — the order of
 *  `attentionOf` in `web/src/attention.ts`, minus `idle`. */
export type AwaitingKind = "fault" | "approval" | "input" | "compaction" | "continue" | "cap";
export const AWAITING_KINDS: readonly AwaitingKind[] = ["fault", "approval", "input", "compaction", "continue", "cap"];
/** Caps the DO enforces on a status frame (§9 *Untrusted text*). */
export const MAX_AWAITING = 64;
export const MAX_TITLE_CHARS = 120;

/** The instance's status summary (§6). The core (`busy`, `awaiting`, `title`,
 *  `lastActivity`) is agent-neutral — fleet tabs and badges read only it
 *  (§13 (b)); JLCode's detail sits in the optional `jlcode` extension. */
export interface StatusFrame {
  t: "status";
  kind: InstanceKind;
  busy: boolean;
  /** One per human-facing demand, highest rank first; the badge is its length. */
  awaiting: AwaitingKind[];
  /** A one-line subtitle for the tab. JLCode sends null (no text leaves the machine). */
  title: string | null;
  /** ms epoch of the last change that altered this summary. */
  lastActivity: number;
  jlcode?: { sessions: number; agents: number; version: string };
}

export interface ReqFrame {
  t: "req";
  id: number;
  method: string;
  /** Prefix-stripped path + query; starts with `/`. */
  path: string;
  headers: HeaderList;
  /** Body chunks then `end` follow. */
  body: boolean;
}
export interface ResFrame {
  t: "res";
  id: number;
  status: number;
  headers: HeaderList;
}
export interface EndFrame {
  t: "end";
  id: number;
}
export interface ErrorFrame {
  t: "error";
  id: number;
  message: string;
}
export interface CancelFrame {
  t: "cancel";
  id: number;
}
export interface CreditFrame {
  t: "credit";
  id: number;
  bytes: number;
}

/** Every JSON frame of v1. */
export type TextFrame = ReqFrame | ResFrame | EndFrame | ErrorFrame | CancelFrame | CreditFrame | StatusFrame;

/** A decoded text message: a frame, a keepalive literal, or nothing — an
 *  unknown `t` or a malformed frame, which the receiver ignores (§2). */
export type DecodedText = TextFrame | typeof PING | typeof PONG | undefined;

export function encodeText(frame: TextFrame): string {
  return JSON.stringify(frame);
}

const isU32 = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const isStr = (v: unknown): v is string => typeof v === "string";

function isHeaderList(v: unknown): v is HeaderList {
  return Array.isArray(v) && v.every((h) => Array.isArray(h) && h.length === 2 && isStr(h[0]) && isStr(h[1]));
}

/**
 * Decode a text message. Strict about the frames it knows — a field of the
 * wrong type makes the whole frame `undefined`, so the receiver never acts on
 * half a request — and silent about the ones it doesn't (forward room, §13 (c)).
 * A status frame is checked for shape only; the DO's sanitizing of text and
 * enums (§9) is its own.
 */
export function decodeText(text: string): DecodedText {
  if (text === PING || text === PONG) return text;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  switch (r.t) {
    case "req":
      return isU32(r.id) && isStr(r.method) && isStr(r.path) && r.path.startsWith("/") && isHeaderList(r.headers) && typeof r.body === "boolean"
        ? (r as unknown as ReqFrame)
        : undefined;
    case "res":
      return isU32(r.id) && Number.isInteger(r.status) && (r.status as number) >= 100 && (r.status as number) <= 599 && isHeaderList(r.headers)
        ? (r as unknown as ResFrame)
        : undefined;
    case "end":
    case "cancel":
      return isU32(r.id) ? (r as unknown as EndFrame | CancelFrame) : undefined;
    case "error":
      return isU32(r.id) && isStr(r.message) ? (r as unknown as ErrorFrame) : undefined;
    case "credit":
      return isU32(r.id) && isU32(r.bytes) ? (r as unknown as CreditFrame) : undefined;
    case "status":
      return isStatusShape(r) ? (r as unknown as StatusFrame) : undefined;
    default:
      return undefined;
  }
}

function isStatusShape(r: Record<string, unknown>): boolean {
  if (!isStr(r.kind) || typeof r.busy !== "boolean" || typeof r.lastActivity !== "number") return false;
  if (!Array.isArray(r.awaiting) || !r.awaiting.every(isStr)) return false;
  if (r.title !== null && !isStr(r.title)) return false;
  if (r.jlcode !== undefined) {
    const j = r.jlcode as Record<string, unknown> | null;
    if (typeof j !== "object" || j === null || typeof j.sessions !== "number" || typeof j.agents !== "number" || !isStr(j.version)) return false;
  }
  return true;
}

/** A decoded binary message. */
export interface Chunk {
  type: typeof CHUNK_REQUEST | typeof CHUNK_RESPONSE;
  id: number;
  payload: Uint8Array;
}

/** Frame one body chunk. Throws on a payload over {@link MAX_CHUNK_BYTES} —
 *  splitting is the sender's job ({@link splitChunks}), never silent here. */
export function encodeChunk(type: Chunk["type"], id: number, payload: Uint8Array): Uint8Array {
  if (payload.byteLength > MAX_CHUNK_BYTES) throw new RangeError(`chunk of ${payload.byteLength} bytes exceeds ${MAX_CHUNK_BYTES}`);
  if (!isU32(id)) throw new RangeError(`stream id ${id} is not a u32`);
  const out = new Uint8Array(CHUNK_HEADER_BYTES + payload.byteLength);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id, false);
  out.set(payload, CHUNK_HEADER_BYTES);
  return out;
}

/** Read a binary message; `undefined` for a short one, an unknown type byte or
 *  an oversized payload — ignored by the receiver, like an unknown `t`. The
 *  payload is a view into `data`, not a copy. */
export function decodeChunk(data: Uint8Array): Chunk | undefined {
  if (data.byteLength < CHUNK_HEADER_BYTES) return undefined;
  const type = data[0];
  if (type !== CHUNK_REQUEST && type !== CHUNK_RESPONSE) return undefined;
  if (data.byteLength - CHUNK_HEADER_BYTES > MAX_CHUNK_BYTES) return undefined;
  const id = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, false);
  return { type, id, payload: data.subarray(CHUNK_HEADER_BYTES) };
}

/** Cut a body into payloads of at most `max` bytes (views, not copies). An
 *  empty body is no chunks — the `end` frame alone says so. */
export function splitChunks(body: Uint8Array, max = MAX_CHUNK_BYTES): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < body.byteLength; at += max) out.push(body.subarray(at, Math.min(at + max, body.byteLength)));
  return out;
}

/**
 * Request headers that never cross the relay (§2 *Headers*). The DO strips
 * them on the way down; the connector drops them again before `app.fetch`, so
 * a proxy that forgets one still cannot hand JLCode a cookie or ask it to
 * compress (the DO's response allowlist drops `content-encoding`, so a
 * compressed relayed body would arrive garbled).
 */
const DROPPED_REQUEST_HEADERS = new Set([
  "accept-encoding",
  "cookie",
  "authorization",
  "host",
  "x-real-ip",
  "connection",
  "upgrade",
  "keep-alive",
  "te",
  "transfer-encoding",
  "content-length",
]);
export function isDroppedRequestHeader(name: string): boolean {
  const n = name.toLowerCase();
  return DROPPED_REQUEST_HEADERS.has(n) || n.startsWith("cf-") || n.startsWith("x-forwarded-");
}

/**
 * Text from the other side, made safe to show (§9 *Untrusted text*): control
 * characters (C0, DEL, C1) and bidi overrides (U+202A–202E, U+2066–2069)
 * removed. The DO runs machine-supplied names through it; the CLI runs
 * proxy-supplied text through it before it reaches a terminal, where an escape
 * sequence could rewrite what the person reads (e.g. the approving login).
 */
export function stripUnsafeText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}

// ── machine tokens (§4) ───────────────────────────────────────────────────

/** `jlf1.<ownerKey>.<machineId>.<secret>`: the proxy routes by `ownerKey`
 *  with no lookup and compares {@link secretHash} of `secret` with the
 *  machine row. The secret is made on the machine (§7). */
export interface MachineToken {
  ownerKey: string;
  machineId: string;
  secret: string;
}
const TOKEN_PREFIX = "jlf1";
const B64URL = /^[A-Za-z0-9_-]+$/;

export function formatToken(t: MachineToken): string {
  return `${TOKEN_PREFIX}.${t.ownerKey}.${t.machineId}.${t.secret}`;
}

/** Split a machine token; `undefined` unless it has the v1 shape. */
export function parseToken(token: string): MachineToken | undefined {
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) return undefined;
  const [, ownerKey, machineId, secret] = parts as [string, string, string, string];
  if (!/^[a-z]{2}-[A-Za-z0-9_-]{1,64}$/.test(ownerKey) || !B64URL.test(machineId) || !B64URL.test(secret)) return undefined;
  return { ownerKey, machineId, secret };
}

/** base64url without padding, from bytes — `btoa` exists in both runtimes. */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The token secret as the proxy stores it: SHA-256 over the secret's **raw
 *  bytes** (the base64url text decoded), base64url. One definition, shared by
 *  the CLI that sends it at pairing and the DO that checks it at connect. */
export async function secretHash(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", fromBase64Url(secret) as Uint8Array<ArrayBuffer>);
  return toBase64Url(new Uint8Array(digest));
}

/** A fresh base64url random value of `bytes` bytes (ids, secrets, nonces). */
export function randomId(bytes = 16): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}
