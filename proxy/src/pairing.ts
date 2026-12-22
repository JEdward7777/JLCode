/**
 * The `Pairing` registry DO (settled design §4, §5, §7): the proxy's only global
 * state — pending device-code pairings, each ≤ 10 minutes old, because when a
 * CLI starts pairing nobody knows yet whose machine it is.
 *
 * RFC 8628's shape: `/pair/start` → a device code (kept only as its SHA-256) and
 * a typed user code; the CLI polls; a signed-in person **types** the code on
 * `/pair` and approves or denies. The row holds the machine's secret **hash**
 * (never the secret), its hostname, the coarse place and the client IP — the
 * IP lives only here and is gone with the row.
 */
import { DurableObject } from "cloudflare:workers";
import { randomId, stripUnsafeText, toBase64Url } from "../../src/fleet/protocol";
import type { Env, Reply } from "./env";

/** RFC 8628 §6.1's consonant set (~34 bits in 8 characters). */
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
export const PAIRING_TTL_S = 600;
export const POLL_INTERVAL_S = 5;
/** `/pair/start` per client IP per minute (§3). */
export const STARTS_PER_MINUTE = 5;
/** A ceiling on pending rows, so many IPs cannot fill the registry. */
const MAX_PENDING = 1_000;
export const MAX_LABEL_CHARS = 80;
const SECRET_HASH = /^[A-Za-z0-9_-]{43}$/;

/** Machine-supplied text made safe (§9): control and bidi characters gone,
 *  trimmed, at most `max` characters. */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return [...stripUnsafeText(raw).trim()].slice(0, max).join("").trim();
}

/** What a person types, in the form it is stored: 8 letters, no dash. */
export function normalizeUserCode(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 32) return undefined;
  const code = raw.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== 8) return undefined;
  for (const c of code) if (!USER_CODE_ALPHABET.includes(c)) return undefined;
  return code;
}

function newUserCode(): string {
  let out = "";
  while (out.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      // 240 = 12 × 20: rejecting the rest keeps every letter equally likely.
      if (b < 240 && out.length < 8) out += USER_CODE_ALPHABET[b % 20];
    }
  }
  return out;
}

/** SHA-256 of a device code's text, base64url. */
async function deviceHash(deviceCode: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(deviceCode));
  return toBase64Url(new Uint8Array(digest));
}

/**
 * The rate-limit bucket for a client address: an IPv4 address as it is, an
 * IPv6 address by its /64 (one subscriber usually holds a whole /64, so
 * per-address limits would not limit anyone).
 */
export function rateKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  // An IPv4-mapped address is that IPv4 address.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1]!;
  const [head = "", tail = ""] = ip.toLowerCase().split("%")[0]!.split("::");
  const left = head ? head.split(":") : [];
  const right = ip.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups
    .slice(0, 4)
    .map((g) => (g || "0").replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

export interface StartInput {
  hostname: unknown;
  secretHash: unknown;
  /** "city, country", computed by the Worker from `request.cf`. */
  place: string | null;
  /** From `CF-Connecting-IP`; rate-limits `/pair/start` and is shown on approval. */
  ip: string;
}

export interface Claimed {
  secretHash: string;
  hostname: string;
  place: string | null;
}

type Row = Record<string, SqlStorageValue>;

export class Pairing extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  /** Recent `/pair/start` times per IP — in memory: a registry under attack
   *  does not hibernate, and a reset after eviction only restores a fresh minute. */
  private readonly starts = new Map<string, number[]>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pairings (
      device_hash TEXT PRIMARY KEY,
      user_code   TEXT UNIQUE NOT NULL,
      secret_hash TEXT NOT NULL,
      hostname    TEXT NOT NULL,
      place       TEXT,
      ip          TEXT,
      created     INTEGER NOT NULL,
      expires     INTEGER NOT NULL,
      last_poll   INTEGER,
      state       TEXT NOT NULL,
      owner_key   TEXT,
      login       TEXT,
      machine_id  TEXT
    )`);
  }

  /** Expired rows go on every call (no alarm). */
  private purge(now: number): void {
    this.sql.exec("DELETE FROM pairings WHERE expires <= ?", now);
  }

  private rateLimited(ip: string, now: number): boolean {
    const recent = (this.starts.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= STARTS_PER_MINUTE) {
      this.starts.set(ip, recent);
      return true;
    }
    recent.push(now);
    this.starts.set(ip, recent);
    if (this.starts.size > 10_000) {
      for (const [k, v] of this.starts) if (v.every((t) => now - t >= 60_000)) this.starts.delete(k);
    }
    return false;
  }

  async start(input: StartInput): Promise<Reply> {
    const now = Date.now();
    this.purge(now);
    if (this.rateLimited(rateKey(input.ip), now)) {
      return { status: 429, body: { error: "slow_down", message: "too many pairing attempts from this address — wait a minute" } };
    }
    const hostname = cleanText(input.hostname, MAX_LABEL_CHARS);
    if (!hostname) return { status: 400, body: { error: "invalid_request", message: "hostname is required" } };
    if (typeof input.secretHash !== "string" || !SECRET_HASH.test(input.secretHash)) {
      return { status: 400, body: { error: "invalid_request", message: "secretHash must be a base64url SHA-256" } };
    }
    const pending = this.sql.exec("SELECT COUNT(*) AS n FROM pairings").one().n as number;
    if (pending >= MAX_PENDING) return { status: 503, body: { error: "busy", message: "too many pairings pending — try again shortly" } };

    const deviceCode = randomId(32);
    let userCode = newUserCode();
    while (this.sql.exec("SELECT 1 FROM pairings WHERE user_code = ?", userCode).toArray().length) userCode = newUserCode();
    this.sql.exec(
      `INSERT INTO pairings (device_hash, user_code, secret_hash, hostname, place, ip, created, expires, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      await deviceHash(deviceCode),
      userCode,
      input.secretHash,
      hostname,
      input.place,
      input.ip,
      now,
      now + PAIRING_TTL_S * 1000,
    );
    return {
      status: 200,
      body: {
        device_code: deviceCode,
        user_code: `${userCode.slice(0, 4)}-${userCode.slice(4)}`,
        expires_in: PAIRING_TTL_S,
        interval: POLL_INTERVAL_S,
      },
    };
  }

  /** RFC 8628 §3.5 answers; an unknown or purged code is `expired_token`. */
  async poll(deviceCode: unknown): Promise<Reply> {
    const now = Date.now();
    this.purge(now);
    if (typeof deviceCode !== "string" || deviceCode.length > 128) return { status: 400, body: { error: "expired_token" } };
    const hash = await deviceHash(deviceCode);
    const row = this.sql.exec("SELECT * FROM pairings WHERE device_hash = ?", hash).toArray()[0] as Row | undefined;
    if (!row) return { status: 400, body: { error: "expired_token" } };
    const early = row.last_poll !== null && now - (row.last_poll as number) < POLL_INTERVAL_S * 1000;
    this.sql.exec("UPDATE pairings SET last_poll = ? WHERE device_hash = ?", now, hash);
    switch (row.state) {
      case "denied":
        this.sql.exec("DELETE FROM pairings WHERE device_hash = ?", hash);
        return { status: 400, body: { error: "access_denied" } };
      case "approved":
        this.sql.exec("DELETE FROM pairings WHERE device_hash = ?", hash);
        return { status: 200, body: { ok: true, ownerKey: row.owner_key, login: row.login, machineId: row.machine_id } };
      default:
        return { status: 400, body: { error: early ? "slow_down" : "authorization_pending" } };
    }
  }

  /** The pending pairing behind a typed code, for the approval page. */
  info(userCode: unknown): Reply {
    const now = Date.now();
    this.purge(now);
    const code = normalizeUserCode(userCode);
    const row = code
      ? (this.sql.exec("SELECT * FROM pairings WHERE user_code = ? AND state = 'pending'", code).toArray()[0] as Row | undefined)
      : undefined;
    if (!row) return { status: 404, body: { error: "not_found", message: "no pending pairing has that code" } };
    return {
      status: 200,
      body: {
        hostname: row.hostname,
        place: row.place,
        ip: row.ip,
        ageSeconds: Math.max(0, Math.round((now - (row.created as number)) / 1000)),
      },
    };
  }

  /** Atomically `pending → approving`: a second Approve, or one by someone
   *  else, finds it taken. One statement, so no interleaving is possible. */
  claim(userCode: unknown): Claimed | null {
    const now = Date.now();
    this.purge(now);
    const code = normalizeUserCode(userCode);
    if (!code) return null;
    const row = this.sql
      .exec(
        "UPDATE pairings SET state = 'approving' WHERE user_code = ? AND state = 'pending' AND expires > ? RETURNING secret_hash, hostname, place",
        code,
        now,
      )
      .toArray()[0] as Row | undefined;
    if (!row) return null;
    return { secretHash: row.secret_hash as string, hostname: row.hostname as string, place: (row.place as string | null) ?? null };
  }

  /** Back to `pending` when the approval could not finish (e.g. machine limit). */
  release(userCode: unknown): void {
    const code = normalizeUserCode(userCode);
    if (code) this.sql.exec("UPDATE pairings SET state = 'pending' WHERE user_code = ? AND state = 'approving'", code);
  }

  markApproved(userCode: unknown, ownerKey: string, login: string, machineId: string): boolean {
    const now = Date.now();
    this.purge(now);
    const code = normalizeUserCode(userCode);
    if (!code) return false;
    const done = this.sql.exec(
      "UPDATE pairings SET state = 'approved', owner_key = ?, login = ?, machine_id = ? WHERE user_code = ? AND state = 'approving' AND expires > ?",
      ownerKey,
      login,
      machineId,
      code,
      now,
    );
    return done.rowsWritten > 0;
  }

  /** `pending → denied`; the next poll answers `access_denied` and the row goes. */
  deny(userCode: unknown): boolean {
    const now = Date.now();
    this.purge(now);
    const code = normalizeUserCode(userCode);
    if (!code) return false;
    return this.sql.exec("UPDATE pairings SET state = 'denied' WHERE user_code = ? AND state = 'pending' AND expires > ?", code, now).rowsWritten > 0;
  }
}
