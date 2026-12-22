/**
 * The fleet proxy's Worker (settled design §3): it only authenticates and
 * routes. Everything stateful is in a Durable Object — `Person` per owner key,
 * `Pairing` for pending pairings — and relayed bodies stream through without
 * Worker CPU (`stub.fetch`).
 *
 * The order of checks is the security model:
 * 1. `ALLOWED_GITHUB_IDS` unset (or no `SESSION_SECRET`) → every route `503`.
 * 2. CSRF: a non-GET proxy route (and `/fleet/ws`) needs `Origin` = this
 *    origin, so a sandboxed instance page (`Origin: null`) can never drive one.
 * 3. The credential — session cookie, relay pass, machine token — is checked
 *    for shape and MAC, **and the owner against the allowlist**, before
 *    `idFromName`: garbage never names (or creates) a DO.
 * 4. The relay (`/i/<id>/<pass>/…`) is authorized by the pass alone; the
 *    person's cookie is neither required nor honoured there (§9).
 *
 * Static assets (`public/`: the fleet page, `/pair`) are served without
 * invoking this Worker; `public/_headers` gives them their headers.
 */
import { Hono, type Context } from "hono";
import { GitHub } from "arctic";
import {
  FLEET_PROTOCOL_VERSION,
  HEADER_VERSION,
  parseToken,
  randomId,
} from "../../src/fleet/protocol";
import {
  INSTANCE_ID,
  OAUTH_COOKIE,
  OAUTH_TTL_S,
  OWNER_KEY,
  SESSION_COOKIE,
  canonicalBase64Url,
  clearCookie,
  cookieValue,
  githubIdOf,
  isAllowed,
  mintSession,
  parseAllowlist,
  readPass,
  readSession,
  safeNext,
  sessionCookie,
  type Allowlist,
} from "./auth";
import type { Env, Reply, RpcOf, SessionClaims } from "./env";
import {
  INTERNAL_PREFIX,
  addProxyHeaders,
  addRelayHeaders,
  fixedResponse,
  jsonResponse,
  notConfigured,
  passRefused,
  privateProxy,
  relayPrivate,
  unauthorized,
} from "./http";
import { cleanText } from "./pairing";
import type { Pairing } from "./pairing";
import type { Person, RelayClaims } from "./person";

export { Person } from "./person";
export { Pairing } from "./pairing";

type Vars = { allow: Allowlist; secret: string };
type Ctx = Context<{ Bindings: Env; Variables: Vars }>;

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

/** Routes a CLI or a sandboxed page legitimately calls without our `Origin`:
 *  the relay (the pass is the authority) and the machine/pairing endpoints. */
function originExempt(path: string): boolean {
  return path.startsWith("/i/") || path === "/pair/start" || path === "/pair/poll" || path.startsWith("/machine/");
}

app.use("*", async (c, next) => {
  const request = c.req.raw;
  const allow = parseAllowlist(c.env.ALLOWED_GITHUB_IDS);
  const secret = c.env.SESSION_SECRET;
  if (allow.kind === "unset" || !secret) return notConfigured(request);
  c.set("allow", allow);
  c.set("secret", secret);
  // CSRF (§9). Decided on the path **as Hono routes it** (percent-decoded), so
  // `/fleet/w%73` cannot reach the `/fleet/ws` handler around this check; and
  // any upgrade counts as unsafe, whatever its path.
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(request.method) || request.headers.has("upgrade");
  if (unsafe && !originExempt(c.req.path) && !sameOrigin(request)) return badOrigin(request);
  await next();
});

function sameOrigin(request: Request): boolean {
  return request.headers.get("origin") === new URL(request.url).origin;
}

const badOrigin = (request: Request): Response =>
  fixedResponse(request, 403, "bad_origin", "Refused", "This request did not come from this proxy's own pages.");

app.onError((err, c) => {
  console.error("fleet proxy error:", err instanceof Error ? err.message : String(err));
  return fixedResponse(c.req.raw, 500, "internal", "Something went wrong", "The fleet proxy hit an error; try again.");
});

app.notFound((c) => fixedResponse(c.req.raw, 404, "not_found", "Not found", "There is nothing here."));

type PersonRpc = RpcOf<
  Person,
  "upsertProfile" | "state" | "signOutEverywhere" | "pairAttempt" | "addMachine" | "rename" | "forgetInstance" | "revokeMachine" | "unpair" | "mintPass"
>;
type PairingRpc = RpcOf<Pairing, "start" | "poll" | "info" | "claim" | "release" | "markApproved" | "deny">;

const personStub = (env: Env, ownerKey: string): PersonRpc => env.PERSON.get(env.PERSON.idFromName(ownerKey)) as unknown as PersonRpc;
const pairingStub = (env: Env): PairingRpc => env.PAIRING.get(env.PAIRING.idFromName("pairing")) as unknown as PairingRpc;

const reply = (r: Reply): Response => jsonResponse(r.status, r.body);

/** A copy of the request for a DO, with the proxy's internal headers set by us
 *  alone — any a browser sent are dropped first. */
function forDo(request: Request, op: string, claims?: unknown): Request {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) if (name.toLowerCase().startsWith(INTERNAL_PREFIX)) headers.delete(name);
  headers.set("x-jlf-op", op);
  if (claims !== undefined) headers.set("x-jlf-claims", JSON.stringify(claims));
  // `manual`: a relayed 3xx is the browser's to follow, never the stub's.
  return new Request(request, { headers, redirect: "manual" });
}

/** A small JSON object body, read with a byte cap whether or not the client
 *  declared a length (a chunked body is cut off at the cap too). */
const MAX_JSON_BYTES = 64 * 1024;
async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.body || Number(request.headers.get("content-length") ?? 0) > MAX_JSON_BYTES) return {};
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) {
        void reader.cancel().catch(() => {});
        return {};
      }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.byteLength;
    }
    const value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The signed-in person behind a proxy route: cookie (shape, MAC, expiry),
 *  then the allowlist — both before any DO is named. */
async function signedIn(c: Ctx): Promise<{ s: SessionClaims; person: ReturnType<typeof personStub> } | Response> {
  const request = c.req.raw;
  const session = await readSession(c.get("secret"), cookieValue(request.headers.get("cookie"), SESSION_COOKIE));
  if (!session) return unauthorized(request);
  if (!isAllowed(c.get("allow"), session.ownerKey)) return privateProxy(request, githubIdOf(session.ownerKey) ?? "?");
  return { s: { ownerKey: session.ownerKey, epoch: session.epoch }, person: personStub(c.env, session.ownerKey) };
}

function redirect(location: string, cookies: string[] = [], status = 302): Response {
  const headers = addProxyHeaders(new Headers({ location, "cache-control": "no-store" }));
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status, headers });
}

/** Sign a person in (OAuth callback, `/auth/dev`): record them in their DO,
 *  set the session cookie at the DO's epoch, go to `next`. */
async function signIn(c: Ctx, githubId: string, login: string, avatar: string | null, next: string, extraCookies: string[] = []): Promise<Response> {
  const ownerKey = `gh-${githubId}`;
  if (!OWNER_KEY.test(ownerKey)) return fixedResponse(c.req.raw, 400, "bad_identity", "Sign-in failed", "GitHub returned an unusable account id.");
  // Unlisted → the fixed page, and no DO is created (§4).
  if (!isAllowed(c.get("allow"), ownerKey)) {
    const res = privateProxy(c.req.raw, githubIdOf(ownerKey) ?? githubId);
    const headers = new Headers(res.headers);
    for (const cookie of extraCookies) headers.append("set-cookie", cookie);
    return new Response(res.body, { status: res.status, headers });
  }
  const r = await personStub(c.env, ownerKey).upsertProfile({ ownerKey, login, avatar });
  if (r.status !== 200) return reply(r);
  const epoch = (r.body as { epoch: number }).epoch;
  const value = await mintSession(c.get("secret"), ownerKey, epoch);
  return redirect(safeNext(next), [...extraCookies, sessionCookie(value)]);
}

// ── sign-in (§3) ─────────────────────────────────────────────────────────────

/** Our own name on GitHub requests. arctic's token exchange sends the generic
 *  "arctic" from Cloudflare's shared egress addresses, and GitHub's token endpoint
 *  answered that with 429 on the live deploy (2026-12-22). */
export const GITHUB_USER_AGENT = "jlcode-fleet-proxy (+https://github.com/JEdward7777/JLCode)";

/** Seconds added to GitHub's Retry-After before the busy page retries by itself. */
const BUSY_RETRY_MARGIN_S = 20;

/** The 429 page's sentence, with GitHub's own Retry-After when it sent one. */
export function githubBusyText(retryAfterS?: number): string {
  const wait =
    retryAfterS === undefined
      ? "a few minutes"
      : retryAfterS < 90
        ? `about ${Math.max(1, Math.round(retryAfterS))} seconds`
        : `about ${Math.round(retryAfterS / 60)} minutes`;
  return `GitHub asked this proxy to slow down sign-ins and to wait ${wait}. This page tries again by itself when the wait is over — an attempt in the meantime can extend it.`;
}

/** Attempts at the token exchange, and the longest wait honoured between them. */
const TOKEN_ATTEMPTS = 3;
const TOKEN_RETRY_MAX_MS = 2_000;

/** Codes for an access token at GitHub's endpoint. Retries a 5xx briefly
 *  (honouring Retry-After up to TOKEN_RETRY_MAX_MS); a 429 is not retried —
 *  it is GitHub's own back-off request, and retries only prolong it. Throws with `status` /
 *  `code` set for the callback's log line. */
export async function exchangeGitHubCode(id: string, secret: string, code: string, redirectUri: string, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<string> {
  const body = new URLSearchParams({ client_id: id, client_secret: secret, code, redirect_uri: redirectUri });
  let last: Error & { status?: number; code?: string } = new Error("no attempt");
  for (let attempt = 1; attempt <= TOKEN_ATTEMPTS; attempt++) {
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": GITHUB_USER_AGENT },
      body,
    });
    if (res.status === 429 || res.status >= 500) {
      const why = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
      const hdr = ["retry-after", "cf-mitigated", "x-ratelimit-remaining", "x-ratelimit-reset"]
        .map((h) => (res.headers.get(h) ? `${h}=${res.headers.get(h)}` : ""))
        .filter(Boolean)
        .join(" ");
      const after = Number(res.headers.get("retry-after"));
      last = Object.assign(new Error(`GitHub token endpoint busy ${hdr} body=${JSON.stringify(why)}`), {
        status: res.status,
        retryAfterS: Number.isFinite(after) && after > 0 ? after : undefined,
      });
      // A 429 is GitHub asking us to back off: hammering it with retries only extends the block.
      if (res.status === 429 || attempt === TOKEN_ATTEMPTS) break;
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, TOKEN_RETRY_MAX_MS) : 500 * attempt);
      continue;
    }
    const data = (await res.json().catch(() => ({}))) as { access_token?: unknown; error?: unknown };
    if (res.ok && typeof data.access_token === "string" && data.access_token) return data.access_token;
    throw Object.assign(new Error("GitHub refused the code"), { status: res.status, code: typeof data.error === "string" ? data.error : undefined });
  }
  throw last;
}

function github(c: Ctx): GitHub | undefined {
  const { GITHUB_CLIENT_ID: id, GITHUB_CLIENT_SECRET: secret } = c.env;
  if (!id || !secret) return undefined;
  return new GitHub(id, secret, `${new URL(c.req.url).origin}/auth/github/callback`);
}

app.get("/auth/github", (c) => {
  const gh = github(c);
  if (!gh) return fixedResponse(c.req.raw, 503, "not_configured", "GitHub sign-in not configured", "This proxy's owner has not set its GitHub OAuth app yet.");
  const state = randomId(32);
  const next = safeNext(c.req.query("next"));
  // No scopes: the public profile is all we read.
  const url = gh.createAuthorizationURL(state, []);
  return redirect(url.toString(), [
    `${OAUTH_COOKIE}=${state}.${encodeURIComponent(next)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${OAUTH_TTL_S}`,
  ]);
});

app.get("/auth/github/callback", async (c) => {
  const request = c.req.raw;
  const clear = clearCookie(OAUTH_COOKIE);
  const gh = github(c);
  if (!gh) return fixedResponse(request, 503, "not_configured", "GitHub sign-in not configured", "This proxy's owner has not set its GitHub OAuth app yet.");
  const stored = cookieValue(request.headers.get("cookie"), OAUTH_COOKIE) ?? "";
  const dot = stored.indexOf(".");
  const state = dot > 0 ? stored.slice(0, dot) : "";
  let next = "/";
  try {
    next = safeNext(decodeURIComponent(dot > 0 ? stored.slice(dot + 1) : "/"));
  } catch {
    next = "/";
  }
  // Every failure page offers a fresh start: reloading the callback URL replays a spent code.
  const retry = { href: `/auth/github?next=${encodeURIComponent(next)}`, label: "Try signing in again" };
  const code = c.req.query("code");
  if (!code || !state || c.req.query("state") !== state) {
    const res = fixedResponse(request, 400, "bad_state", "Sign-in failed", "The sign-in link expired or did not match — try signing in again.", retry);
    res.headers.append("set-cookie", clear);
    return res;
  }
  let user: { id?: unknown; login?: unknown; avatar_url?: unknown };
  try {
    const accessToken = await exchangeGitHubCode(c.env.GITHUB_CLIENT_ID!, c.env.GITHUB_CLIENT_SECRET!, code, `${new URL(c.req.url).origin}/auth/github/callback`);
    const res = await fetch("https://api.github.com/user", {
      headers: { authorization: `Bearer ${accessToken}`, "user-agent": GITHUB_USER_AGENT, accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`GitHub /user answered ${res.status}`);
    user = (await res.json()) as typeof user;
  } catch (err) {
    // The status and OAuth error code say which half failed (e.g. a 404 / incorrect_client_credentials
    // is a wrong client id or secret); never the code, token or secret themselves.
    const e = err as { message?: unknown; status?: unknown; code?: unknown; description?: unknown };
    console.error(
      "GitHub sign-in failed:",
      err instanceof Error ? err.message : String(err),
      typeof e.status === "number" ? `status=${e.status}` : "",
      typeof e.code === "string" ? `code=${e.code}` : "",
      typeof e.description === "string" ? `description=${e.description.slice(0, 200)}` : "",
    );
    const busy = (err as { status?: unknown }).status === 429;
    const res = busy
      ? fixedResponse(
          request,
          503,
          "github_busy",
          "GitHub is limiting sign-ins",
          githubBusyText((err as { retryAfterS?: number }).retryAfterS),
          retry,
          // GitHub's wait plus a margin; without a Retry-After, five minutes.
          ((err as { retryAfterS?: number }).retryAfterS ?? 300) + BUSY_RETRY_MARGIN_S,
        )
      : fixedResponse(request, 502, "github_failed", "Sign-in failed", "GitHub did not confirm the sign-in — try again.", retry);
    res.headers.append("set-cookie", clear);
    return res;
  }
  // The GitHub access token is discarded here, never stored.
  if (typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) {
    const res = fixedResponse(request, 502, "github_failed", "Sign-in failed", "GitHub returned an unusable account.");
    res.headers.append("set-cookie", clear);
    return res;
  }
  const login = typeof user.login === "string" ? user.login : `gh-${user.id}`;
  const avatar = typeof user.avatar_url === "string" && user.avatar_url.startsWith("https://") && user.avatar_url.length <= 512 ? user.avatar_url : null;
  return signIn(c, String(user.id), login, avatar, next, [clear]);
});

/** Local runs only (X-05c tests, the X-05d peek): `DEV_SIGNIN === "1"` **and**
 *  a localhost host **and** the allowlist. Anywhere else it does not exist. */
app.get("/auth/dev", async (c) => {
  const host = new URL(c.req.url).hostname;
  if (c.env.DEV_SIGNIN !== "1" || (host !== "localhost" && host !== "127.0.0.1")) {
    return fixedResponse(c.req.raw, 404, "not_found", "Not found", "There is nothing here.");
  }
  const id = c.req.query("id") ?? "";
  if (!/^[0-9]{1,20}$/.test(id) || BigInt(id) === 0n) return fixedResponse(c.req.raw, 400, "bad_request", "Bad request", "id must be a numeric GitHub id.");
  const login = cleanText(c.req.query("login") ?? `dev-${id}`, 64) || `dev-${id}`;
  return signIn(c, String(BigInt(id)), login, null, c.req.query("next") ?? "/");
});

app.post("/auth/signout", async (c) => {
  const request = c.req.raw;
  const body = await readJson(request);
  if (body.everywhere === true) {
    const who = await signedIn(c);
    if (who instanceof Response) return who;
    const r = await who.person.signOutEverywhere(who.s);
    if (r.status !== 200) return reply(r);
  }
  return jsonResponse(200, { ok: true }, { headers: { "set-cookie": clearCookie(SESSION_COOKIE) } });
});

// ── pairing (§7) ─────────────────────────────────────────────────────────────

app.post("/pair/start", async (c) => {
  const request = c.req.raw;
  const body = await readJson(request);
  if (body.protocol !== FLEET_PROTOCOL_VERSION) return jsonResponse(426, { supported: [FLEET_PROTOCOL_VERSION] });
  // The place is computed here, from `request.cf`, never sent by the machine.
  const cf = (request as { cf?: { city?: unknown; country?: unknown } }).cf;
  const place = cleanText([cf?.city, cf?.country].filter((v) => typeof v === "string" && v).join(", "), 80) || null;
  const ip = cleanText(request.headers.get("cf-connecting-ip") ?? "", 64) || "unknown";
  const r = await pairingStub(c.env).start({ hostname: body.hostname, secretHash: body.secretHash, place, ip });
  if (r.status === 200) (r.body as Record<string, unknown>).verification_uri = `${new URL(request.url).origin}/pair`;
  return reply(r);
});

app.post("/pair/poll", async (c) => {
  const body = await readJson(c.req.raw);
  return reply(await pairingStub(c.env).poll(body.device_code));
});

/** The approval page's three calls share the per-person gate (session +
 *  10/min), so codes cannot be enumerated by any of them. */
async function pairGate(c: Ctx): Promise<{ s: SessionClaims; person: ReturnType<typeof personStub>; login: string; userCode: unknown } | Response> {
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  const body = await readJson(c.req.raw);
  const gate = await who.person.pairAttempt(who.s);
  if (gate.status !== 200) return reply(gate);
  return { ...who, login: (gate.body as { login: string }).login, userCode: body.userCode };
}

app.post("/pair/info", async (c) => {
  const g = await pairGate(c);
  if (g instanceof Response) return g;
  return reply(await pairingStub(c.env).info(g.userCode));
});

app.post("/pair/approve", async (c) => {
  const g = await pairGate(c);
  if (g instanceof Response) return g;
  const pairing = pairingStub(c.env);
  const claimed = await pairing.claim(g.userCode);
  if (!claimed) return jsonResponse(404, { error: "not_found", message: "no pending pairing has that code (it may have expired or been approved)" });
  const machineId = randomId(16);
  const added = await g.person.addMachine(g.s, { machineId, secretHash: claimed.secretHash, label: claimed.hostname, pairedFrom: claimed.place });
  if (added.status !== 200) {
    await pairing.release(g.userCode);
    return reply(added);
  }
  const login = (added.body as { login: string }).login;
  if (!(await pairing.markApproved(g.userCode, g.s.ownerKey, login, machineId))) {
    // Expired meanwhile: the machine shows as one that never connected, revocable.
    return jsonResponse(410, { error: "expired", message: "the code expired while approving — revoke the new machine and pair again" });
  }
  return jsonResponse(200, { ok: true, hostname: claimed.hostname });
});

app.post("/pair/deny", async (c) => {
  const g = await pairGate(c);
  if (g instanceof Response) return g;
  if (!(await pairingStub(c.env).deny(g.userCode))) return jsonResponse(404, { error: "not_found", message: "no pending pairing has that code" });
  return jsonResponse(200, { ok: true });
});

// ── the fleet page's data (§3, §6) ──────────────────────────────────────────

app.get("/fleet/state", async (c) => {
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  return reply(await who.person.state(who.s));
});

app.get("/fleet/ws", async (c) => {
  const request = c.req.raw;
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return jsonResponse(400, { error: "expected a WebSocket upgrade" });
  // Again here, so this handler never depends on the middleware's path test.
  if (!sameOrigin(request)) return badOrigin(request);
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  return who.person.fetch(forDo(request, "browser", who.s));
});

const validInstance = (id: string): boolean => INSTANCE_ID.test(id);
const validMachine = (id: string): boolean => /^[A-Za-z0-9_-]{16,64}$/.test(id);

app.post("/fleet/instances/:id/name", async (c) => {
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  const id = c.req.param("id");
  if (!validInstance(id)) return jsonResponse(404, { error: "not_found" });
  const body = await readJson(c.req.raw);
  return reply(await who.person.rename(who.s, id, body.name));
});

app.delete("/fleet/instances/:id", async (c) => {
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  const id = c.req.param("id");
  if (!validInstance(id)) return jsonResponse(404, { error: "not_found" });
  return reply(await who.person.forgetInstance(who.s, id));
});

app.delete("/fleet/machines/:id", async (c) => {
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  const id = c.req.param("id");
  if (!validMachine(id)) return jsonResponse(404, { error: "not_found" });
  return reply(await who.person.revokeMachine(who.s, id));
});

app.post("/fleet/instances/:id/pass", async (c) => {
  const who = await signedIn(c);
  if (who instanceof Response) return who;
  const id = c.req.param("id");
  if (!validInstance(id)) return jsonResponse(404, { error: "not_found" });
  return reply(await who.person.mintPass(who.s, id));
});

// ── machines (§2) ────────────────────────────────────────────────────────────

/** A machine token's shape, owner and allowlist — before any DO is named. */
function machineOwner(c: Ctx): { token: string; ownerKey: string } | Response {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const parsed = parseToken(token);
  const text = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (
    !parsed ||
    !OWNER_KEY.test(parsed.ownerKey) ||
    !/^[A-Za-z0-9_-]{22}$/.test(parsed.machineId) ||
    !/^[A-Za-z0-9_-]{43}$/.test(parsed.secret) ||
    !canonicalBase64Url(parsed.machineId) ||
    !canonicalBase64Url(parsed.secret)
  ) {
    return text(401, "unknown or malformed machine token");
  }
  if (!isAllowed(c.get("allow"), parsed.ownerKey)) {
    return text(403, `this proxy is private — your GitHub id is ${githubIdOf(parsed.ownerKey)}; ask the proxy's owner to add it`);
  }
  return { token, ownerKey: parsed.ownerKey };
}

app.get("/machine/connect", async (c) => {
  const request = c.req.raw;
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return new Response("expected a WebSocket upgrade", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (request.headers.get(HEADER_VERSION) !== String(FLEET_PROTOCOL_VERSION)) {
    return new Response(JSON.stringify({ supported: [FLEET_PROTOCOL_VERSION] }), { status: 426, headers: { "content-type": "application/json" } });
  }
  const m = machineOwner(c);
  if (m instanceof Response) return m;
  return personStub(c.env, m.ownerKey).fetch(forDo(request, "machine"));
});

app.post("/machine/unpair", async (c) => {
  const m = machineOwner(c);
  if (m instanceof Response) return m;
  return reply(await personStub(c.env, m.ownerKey).unpair(m.token));
});

// ── the relay (§2, §3, §9) ──────────────────────────────────────────────────

/** CORS preflight for the sandboxed (opaque-origin) page — answered here,
 *  no DO. */
app.options("/i/*", (c) => {
  // The relay headers too: everything under /i/ is sandboxed (§2).
  const headers = addRelayHeaders(
    new Headers({
      "access-control-allow-methods": "GET, POST, PUT, DELETE",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "7200",
    }),
    new URL(c.req.url).origin,
  );
  return new Response(null, { status: 204, headers });
});

app.all("/i/*", async (c) => {
  const request = c.req.raw;
  const url = new URL(request.url);
  // Raw (still percent-encoded) path, so what the machine sees is what was asked.
  const m = /^\/i\/([^/]+)(?:\/([^/]+))?(\/.*)?$/.exec(url.pathname);
  if (!m || !m[2] || !INSTANCE_ID.test(m[1]!)) return passRefused(request);
  const [, instanceId, pass, rest] = m as unknown as [string, string, string, string | undefined];
  const p = await readPass(c.get("secret"), pass, instanceId);
  if (!p) return passRefused(request);
  if (!isAllowed(c.get("allow"), p.ownerKey)) return relayPrivate(request);
  // `/i/<id>/<pass>` → `…/` with the query kept (D-115's `?c=`): relative URLs
  // in JLCode's page resolve against the trailing slash.
  if (rest === undefined) {
    const headers = addRelayHeaders(new Headers({ location: `/i/${instanceId}/${pass}/${url.search}` }), url.origin);
    return new Response(null, { status: 308, headers });
  }
  const claims: RelayClaims = { ownerKey: p.ownerKey, instanceId, epoch: p.epoch, exp: p.exp, path: rest + url.search };
  return personStub(c.env, p.ownerKey).fetch(forDo(request, "relay", claims));
});

export default app;
