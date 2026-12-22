/**
 * Credentials the Worker checks before it names a Durable Object (settled
 * design §3, §4): the signed session cookie, the per-instance relay pass, and
 * the `ALLOWED_GITHUB_IDS` allowlist. Machine tokens are parsed with
 * `parseToken` from the shared codec and checked against their hash in the DO.
 *
 * WebCrypto only (HMAC-SHA256 via `crypto.subtle.sign`/`verify`, which is
 * constant-time), so it runs the same in the Worker and the DO.
 */
import { fromBase64Url, toBase64Url } from "../../src/fleet/protocol";

export const SESSION_COOKIE = "__Host-jlf_session";
export const OAUTH_COOKIE = "__Host-jlf_oauth";
/** 30 days (§4). */
export const SESSION_TTL_S = 30 * 86_400;
/** 12 hours (§4). */
export const PASS_TTL_S = 12 * 3_600;
/** The OAuth `state` cookie lives 10 minutes (§3). */
export const OAUTH_TTL_S = 600;

/** `gh-<GitHub numeric id>` — the only owner-key family v1 mints (§4). */
/** No leading zero: one id, one spelling, one DO (`gh-01001` would name a fresh one). */
export const OWNER_KEY = /^gh-[1-9][0-9]{0,19}$/;
/** An instance id as the connector makes it (16 bytes base64url = 22), with room. */
export const INSTANCE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const EPOCH = /^[0-9]{1,10}$/;
const EXP = /^[0-9]{1,12}$/;
/** HMAC-SHA256 base64url, no padding. */
const MAC = /^[A-Za-z0-9_-]{43}$/;

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, key);
  }
  return key;
}

export async function sign(secret: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(data));
  return toBase64Url(new Uint8Array(sig));
}

async function verify(secret: string, data: string, mac: string): Promise<boolean> {
  if (!MAC.test(mac)) return false;
  const bytes = fromBase64Url(mac);
  // Canonical only: the last character's two spare bits must be zero, so a
  // credential has exactly one spelling.
  if (toBase64Url(bytes) !== mac) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(secret), bytes as Uint8Array<ArrayBuffer>, encoder.encode(data));
}

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

// ── session cookie (§4) ───────────────────────────────────────────────────

export interface Session {
  ownerKey: string;
  epoch: number;
  exp: number;
}

/** `v1.<ownerKey>.<epoch>.<expSeconds>.<mac>`. */
export async function mintSession(secret: string, ownerKey: string, epoch: number, now = nowSeconds()): Promise<string> {
  const body = `v1.${ownerKey}.${epoch}.${now + SESSION_TTL_S}`;
  return `${body}.${await sign(secret, body)}`;
}

/** The cookie's claims if its shape, MAC and expiry hold — `undefined` for
 *  anything else, so garbage never names a DO. The epoch is the DO's to check. */
export async function readSession(secret: string, value: string | undefined, now = nowSeconds()): Promise<Session | undefined> {
  if (!value || value.length > 200) return undefined;
  const parts = value.split(".");
  if (parts.length !== 5) return undefined;
  const [v, ownerKey, epoch, exp, mac] = parts as [string, string, string, string, string];
  if (v !== "v1" || !OWNER_KEY.test(ownerKey) || !EPOCH.test(epoch) || !EXP.test(exp)) return undefined;
  if (!(await verify(secret, `v1.${ownerKey}.${epoch}.${exp}`, mac))) return undefined;
  if (Number(exp) <= now) return undefined;
  return { ownerKey, epoch: Number(epoch), exp: Number(exp) };
}

/** The `Set-Cookie` for a session (§4): the `__Host-` prefix forces `Secure`,
 *  `Path=/` and no `Domain`, so a sibling subdomain cannot plant one. */
export function sessionCookie(value: string): string {
  return `${SESSION_COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_S}`;
}

export function clearCookie(name: string): string {
  return `${name}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

/** One cookie from a `Cookie` header. */
export function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

// ── relay pass (§4) ───────────────────────────────────────────────────────

export interface Pass {
  ownerKey: string;
  epoch: number;
  exp: number;
}

const passData = (ownerKey: string, instanceId: string, epoch: number | string, exp: number | string): string =>
  `p1|${ownerKey}|${instanceId}|${epoch}|${exp}`;

/** `p1.<ownerKey>.<epoch>.<expSeconds>.<mac>`; the instance id is in the MAC,
 *  not the pass, so a pass for A fails on B. */
export async function mintPass(
  secret: string,
  ownerKey: string,
  instanceId: string,
  epoch: number,
  now = nowSeconds(),
): Promise<{ pass: string; exp: number }> {
  const exp = now + PASS_TTL_S;
  const mac = await sign(secret, passData(ownerKey, instanceId, epoch, exp));
  return { pass: `p1.${ownerKey}.${epoch}.${exp}.${mac}`, exp };
}

export async function readPass(secret: string, pass: string, instanceId: string, now = nowSeconds()): Promise<Pass | undefined> {
  if (pass.length > 200) return undefined;
  const parts = pass.split(".");
  if (parts.length !== 5) return undefined;
  const [v, ownerKey, epoch, exp, mac] = parts as [string, string, string, string, string];
  if (v !== "p1" || !OWNER_KEY.test(ownerKey) || !EPOCH.test(epoch) || !EXP.test(exp)) return undefined;
  if (!(await verify(secret, passData(ownerKey, instanceId, epoch, exp), mac))) return undefined;
  if (Number(exp) <= now) return undefined;
  return { ownerKey, epoch: Number(epoch), exp: Number(exp) };
}

// ── who may use this proxy (§4) ───────────────────────────────────────────

export type Allowlist = { kind: "unset" } | { kind: "open" } | { kind: "list"; ids: ReadonlySet<string> };

/** `ALLOWED_GITHUB_IDS`: unset or blank → closed (the Worker answers `503`);
 *  `*` → anyone; otherwise the numeric ids in a comma list (other entries are
 *  ignored, so a typo admits nobody rather than everybody). */
export function parseAllowlist(raw: string | undefined): Allowlist {
  const text = (raw ?? "").trim();
  if (!text) return { kind: "unset" };
  if (text === "*") return { kind: "open" };
  const ids = new Set<string>();
  for (const part of text.split(",")) {
    const id = part.trim();
    if (/^[0-9]{1,20}$/.test(id)) ids.add(String(BigInt(id)));
  }
  return { kind: "list", ids };
}

/** The numeric GitHub id in an owner key, normalised (no leading zeros). */
export function githubIdOf(ownerKey: string): string | undefined {
  if (!OWNER_KEY.test(ownerKey)) return undefined;
  return String(BigInt(ownerKey.slice(3)));
}

/** A base64url value with exactly one spelling: the last character's spare
 *  bits are zero (a re-encode gives it back). */
export function canonicalBase64Url(text: string): boolean {
  try {
    return toBase64Url(fromBase64Url(text)) === text;
  } catch {
    return false;
  }
}

export function isAllowed(list: Allowlist, ownerKey: string | undefined): boolean {
  if (!ownerKey) return false;
  const id = githubIdOf(ownerKey);
  if (id === undefined) return false;
  if (list.kind === "open") return true;
  if (list.kind === "list") return list.ids.has(id);
  return false;
}

/** An OAuth `next`: a same-origin path only — one leading `/`, never `//` or
 *  `/\` (another host to a browser), and no control characters. */
export function safeNext(next: string | null | undefined): string {
  if (!next || next.length > 512) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return "/";
  return next;
}
