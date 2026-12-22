/**
 * Response shapes and header rules (settled design §2 *Headers*, §3, §9).
 *
 * Two families of response leave this proxy:
 * - **Proxy responses** (sign-in, `/fleet/*`, `/pair/*`, `/machine/*`, the
 *   fixed pages): never framed (`frame-ancestors 'none'` + `X-Frame-Options:
 *   DENY`), `nosniff`, `Referrer-Policy: same-origin` — the same set
 *   `public/_headers` gives the static pages.
 * - **Relay responses** (everything under `/i/`, the proxy's own offline / 403 /
 *   capped pages there included): `CSP: sandbox …` without `allow-same-origin`
 *   so instance content never runs on the proxy origin, `frame-ancestors` the
 *   proxy itself (the fleet page frames them), CORS `*` for the opaque origin,
 *   `no-referrer` (passes are in URLs) and `nosniff`.
 */
import { isDroppedRequestHeader, type HeaderList } from "../../src/fleet/protocol";

/** The relay's sandbox (§2, §9): no `allow-same-origin`, no `allow-top-navigation`. */
export const SANDBOX =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";

export function relayCsp(origin: string): string {
  // The origin spelled out: `'self'` is ambiguous for a sandboxed response.
  return `${SANDBOX}; frame-ancestors ${origin}`;
}

/** Add the headers every relay response carries (§2) — appended, so a
 *  machine's own CSP (passed through) is enforced alongside and can only tighten. */
export function addRelayHeaders(headers: Headers, origin: string): Headers {
  headers.append("content-security-policy", relayCsp(origin));
  headers.set("access-control-allow-origin", "*");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

export function addProxyHeaders(headers: Headers): Headers {
  headers.set("content-security-policy", "frame-ancestors 'none'");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "same-origin");
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

/**
 * Machine → browser is an **allowlist** (§2): a blocklist let a machine-sent
 * `Clear-Site-Data` wipe every proxy cookie, and `NEL`/`Report-To` set up
 * origin-wide reporting. Everything not named here is dropped — `set-cookie`,
 * CORS, `x-frame-options`, hop-by-hop and `content-encoding` included.
 */
const RESPONSE_ALLOWLIST = new Set([
  "content-type",
  "content-disposition",
  "content-language",
  "cache-control",
  "etag",
  "last-modified",
  "expires",
  "vary",
  "retry-after",
  "content-security-policy",
]);

export function machineResponseHeaders(list: HeaderList, status: number): Headers {
  const out = new Headers();
  for (const [rawName, value] of list) {
    const name = rawName.toLowerCase();
    const keep = RESPONSE_ALLOWLIST.has(name) || (name === "location" && status >= 300 && status < 400);
    if (!keep) continue;
    try {
      out.append(name, value);
    } catch {
      // an invalid value from the machine: dropped, not fatal
    }
  }
  return out;
}

/** Headers internal to the proxy (Worker → DO); never relayed, and stripped
 *  from what a browser sends so none can be forged. */
export const INTERNAL_PREFIX = "x-jlf-";

/** Browser → machine (§2): the shared drop list (cookie, authorization,
 *  accept-encoding, host, `cf-*`, `x-forwarded-*`, hop-by-hop, content-length)
 *  plus the proxy's internal headers. */
export function machineRequestHeaders(headers: Headers): HeaderList {
  const out: HeaderList = [];
  headers.forEach((value, name) => {
    const n = name.toLowerCase();
    if (isDroppedRequestHeader(n) || n.startsWith(INTERNAL_PREFIX)) return;
    out.push([n, value]);
  });
  return out;
}

/** A navigation wants a page; anything else (fetch, EventSource, a CLI) JSON. */
export function wantsHtml(request: Request): boolean {
  const mode = request.headers.get("sec-fetch-mode");
  if (mode) return mode === "navigate";
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A fixed page: a title and a line of text, escaped — machine-supplied text
 *  never reaches one, and nothing on it is markup but ours. */
/** `countdownS`: with a `link`, the page counts down that many seconds and then
 *  follows the link by itself (public/busy.js; capped auto-retries). */
export function htmlPage(title: string, text: string, link?: { href: string; label: string }, countdownS?: number): string {
  const countdown =
    link && countdownS !== undefined
      ? `<p id="countdown" data-wait="${Math.max(0, Math.round(countdownS))}" data-href="${escapeHtml(link.href)}"></p><script src="/busy.js"></script>`
      : "";
  const action = (link ? `<p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>` : "") + countdown;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#222}h1{font-size:1.25rem}</style>
</head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${action}</body></html>
`;
}

export function jsonResponse(status: number, body: unknown, init: { headers?: HeadersInit } = {}): Response {
  const headers = addProxyHeaders(new Headers(init.headers));
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status, headers });
}

/** A fixed proxy-route answer: a page for a navigation, JSON otherwise. */
export function fixedResponse(request: Request, status: number, error: string, title: string, text: string, link?: { href: string; label: string }, countdownS?: number): Response {
  if (!wantsHtml(request)) return jsonResponse(status, { error, message: text });
  const headers = addProxyHeaders(new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }));
  return new Response(htmlPage(title, text, link, countdownS), { status, headers });
}

/** A fixed answer under `/i/`: the same shapes, with relay headers instead. */
export function relayFixedResponse(request: Request, status: number, error: string, title: string, text: string): Response {
  const origin = new URL(request.url).origin;
  const html = wantsHtml(request);
  const headers = addRelayHeaders(
    new Headers({ "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8", "cache-control": "no-store" }),
    origin,
  );
  return new Response(html ? htmlPage(title, text) : JSON.stringify({ error, message: text }), { status, headers });
}

// ── the fixed answers, worded once ──────────────────────────────────────────

export const notConfigured = (r: Request): Response =>
  fixedResponse(r, 503, "not_configured", "Fleet proxy not configured", "This proxy is not configured yet: its owner must set ALLOWED_GITHUB_IDS (and its secrets).");

export const privateProxy = (r: Request, githubId: string): Response =>
  fixedResponse(
    r,
    403,
    "not_allowed",
    "This proxy is private",
    `This proxy is private — your GitHub id is ${githubId}; ask the proxy's owner to add it.`,
  );

export const unauthorized = (r: Request): Response => fixedResponse(r, 401, "unauthorized", "Sign in", "Sign in on the fleet page first.");

export const passRefused = (r: Request): Response =>
  relayFixedResponse(r, 403, "pass_refused", "Open this instance from the fleet page", "Open this instance from the fleet page — this link's pass is missing, expired or for another instance.");

export const relayPrivate = (r: Request): Response =>
  relayFixedResponse(r, 403, "not_allowed", "This proxy is private", "This proxy no longer admits this account.");

export const offline = (r: Request): Response =>
  relayFixedResponse(r, 502, "offline", "This instance is offline", "This instance is offline — it reconnects by itself when its serve --fleet is back.");

export const capped = (r: Request, resetsAt: number | null): Response =>
  relayFixedResponse(
    r,
    503,
    "capped",
    "Fleet relay paused",
    `The fleet relay is paused until ${resetsAt ? new Date(resetsAt).toISOString().slice(11, 16) : "midnight"} UTC (daily free-plan budget).`,
  );
