/**
 * `jlcode fleet …` (X-05b, settled design §7): pair this machine with a fleet
 * proxy, unpair it, or show the pairing.
 *
 * Pairing is the device-code shape (RFC 8628). The machine makes the token's
 * secret and sends only its hash; the person approves on the proxy's `/pair`
 * page by **typing** the code — this command prints the page and the code
 * separately and never a URL carrying the code, so a link cannot pre-fill an
 * approval (RFC 8628 §5.4). The account that approved is printed prominently,
 * because a phished Approve is the way a stranger's machine gets into your fleet.
 */
import os from "node:os";
import type { JlcodePaths } from "../paths.js";
import { resolvePaths } from "../paths.js";
import { loadConfig, saveConfig } from "../config/store.js";
import type { FleetConfig } from "../config/types.js";
import { FLEET_PROTOCOL_VERSION, formatToken, parseToken, randomId, secretHash, stripUnsafeText } from "./protocol.js";

export interface FleetDeps {
  paths: JlcodePaths;
  cwd: string;
  out: (text: string) => void;
  err: (text: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  hostname: string;
  fetch: typeof fetch;
}

function defaultDeps(): FleetDeps {
  return {
    paths: resolvePaths(),
    cwd: process.cwd(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    hostname: os.hostname(),
    fetch: (input, init) => fetch(input, init),
  };
}

const USAGE = `Usage:
  jlcode fleet                 show this machine's pairing and this workspace's instance
  jlcode fleet pair <url>      pair this machine with a fleet proxy (e.g. https://fleet.example.workers.dev)
  jlcode fleet unpair          leave the fleet (and forget the pairing here)
Then: jlcode serve --fleet [--name <text>]
`;

/** A request to the proxy shouldn't hang the terminal forever. */
const REQUEST_TIMEOUT_MS = 15_000;

export async function runFleet(args: string[], deps: FleetDeps = defaultDeps()): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case undefined:
    case "status":
      return fleetStatus(deps);
    case "pair":
      return fleetPair(rest[0], deps);
    case "unpair":
      return fleetUnpair(deps);
    case "help":
    case "-h":
    case "--help":
      deps.out(USAGE);
      return 0;
    default:
      deps.err(`Unknown fleet command: ${sub}\n\n${USAGE}`);
      return 2;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The proxy's origin from what was typed: `https://` assumed when no scheme is
 * given; plain `http://` only for a loopback host (`wrangler dev`), because the
 * token crosses this connection on every connect. Routes live at the origin's
 * root (§3), so any path is dropped.
 */
export function proxyOrigin(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return undefined;
  }
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
  return undefined;
}

async function postJson(
  deps: FleetDeps,
  url: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; text: string; json: Record<string, unknown> | undefined }> {
  const res = await deps.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let json: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
  } catch {
    // not JSON — the caller prints `text`
  }
  return { status: res.status, text, json };
}

/** Best-effort `POST /machine/unpair` with a token; true when the proxy took it. */
async function unpairRemote(deps: FleetDeps, fleet: FleetConfig): Promise<boolean> {
  try {
    const res = await postJson(deps, `${fleet.url}/machine/unpair`, {}, fleet.token);
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

/** Proxy-supplied text on one line, with nothing a terminal would act on. */
function oneLine(text: string): string {
  const flat = stripUnsafeText(text.replace(/\s+/g, " ")).trim();
  return flat.length > 300 ? `${flat.slice(0, 297)}…` : flat;
}

async function fleetPair(raw: string | undefined, deps: FleetDeps): Promise<number> {
  if (!raw) {
    deps.err(`jlcode fleet pair needs the proxy's URL.\n\n${USAGE}`);
    return 2;
  }
  const url = proxyOrigin(raw);
  if (!url) {
    deps.err(`${raw} is not a usable proxy URL — it must be https:// (plain http:// only for localhost).\n`);
    return 2;
  }

  // The secret is made here and never leaves this machine before pairing
  // completes — only its hash does (§4).
  const secret = randomId(32);
  let start;
  try {
    start = await postJson(deps, `${url}/pair/start`, {
      protocol: FLEET_PROTOCOL_VERSION,
      hostname: deps.hostname,
      secretHash: await secretHash(secret),
    });
  } catch (err) {
    deps.err(`Could not reach ${url} — ${(err as Error).message}\n`);
    return 1;
  }
  const s = start.json;
  if (start.status < 200 || start.status >= 300 || !s || typeof s.device_code !== "string" || typeof s.user_code !== "string") {
    deps.err(`The proxy refused to start pairing (HTTP ${start.status})${start.text.trim() ? `: ${oneLine(start.text)}` : ""}\n`);
    return 1;
  }
  const deviceCode = s.device_code;
  const userCode = oneLine(s.user_code);
  const expiresIn = typeof s.expires_in === "number" && s.expires_in > 0 ? s.expires_in : 600;
  let interval = typeof s.interval === "number" && s.interval > 0 ? s.interval : 5;
  // The page, never with the code in it: the code is typed there (§7 step 3).
  const page = `${url}/pair`;

  deps.out(
    [
      ``,
      `To pair this machine (${deps.hostname}), open`,
      ``,
      `    ${page}`,
      ``,
      `sign in, and type this code:`,
      ``,
      `    ${userCode}`,
      ``,
      `The code expires in ${Math.round(expiresIn / 60)} minutes. Waiting for approval… (Ctrl-C to give up)`,
      ``,
    ].join("\n"),
  );

  const deadline = deps.now() + expiresIn * 1000;
  let unreachableSaid = false;
  for (;;) {
    await deps.sleep(interval * 1000);
    if (deps.now() > deadline) {
      deps.err(`The code expired before it was approved — run \`jlcode fleet pair ${url}\` again.\n`);
      return 1;
    }
    let poll;
    try {
      poll = await postJson(deps, `${url}/pair/poll`, { device_code: deviceCode });
    } catch (err) {
      if (!unreachableSaid) deps.err(`(the proxy did not answer — still waiting: ${(err as Error).message})\n`);
      unreachableSaid = true;
      continue;
    }
    const p = poll.json ?? {};
    if (p.ok === true && typeof p.ownerKey === "string" && typeof p.machineId === "string" && typeof p.login === "string") {
      const token = formatToken({ ownerKey: p.ownerKey, machineId: p.machineId, secret });
      if (!parseToken(token)) {
        deps.err(`The proxy approved the pairing but sent an unusable identity — not saved.\n`);
        return 1;
      }
      return finishPair(deps, url, token, oneLine(p.login));
    }
    switch (p.error) {
      case "authorization_pending":
        continue;
      case "slow_down":
        interval += 5; // RFC 8628 §3.5
        continue;
      case "access_denied":
        deps.err(`Pairing was denied on the fleet page. Nothing was saved.\n`);
        return 1;
      case "expired_token":
        deps.err(`The code expired before it was approved — run \`jlcode fleet pair ${url}\` again.\n`);
        return 1;
      default:
        // A 5xx or an answer we don't know: transient until the code expires.
        if (!unreachableSaid) deps.err(`(the proxy answered HTTP ${poll.status} — still waiting)\n`);
        unreachableSaid = true;
        continue;
    }
  }
}

async function finishPair(deps: FleetDeps, url: string, token: string, login: string): Promise<number> {
  const current = loadConfig(deps.paths);
  const old = current.fleet;
  // Pairing again (§7 step 6): the old token is retired on the same proxy —
  // best-effort, and only now, so a re-pair that was denied or abandoned leaves
  // the working pairing alone. Another proxy's token is just forgotten here.
  if (old && old.url === url) await unpairRemote(deps, old);
  // Fresh instance ids, always: a new machine never inherits an old one's.
  const fleet: FleetConfig = { url, token, account: login, pairedAt: new Date().toISOString(), instances: {} };
  saveConfig({ ...loadConfig(deps.paths), fleet }, deps.paths);
  deps.out(
    [
      ``,
      `  ════════════════════════════════════════════════════════════`,
      `    Paired with ${url} as  ${login}`,
      `    If that isn't you, run \`jlcode fleet unpair\` now.`,
      `  ════════════════════════════════════════════════════════════`,
      ``,
      ...(old && old.url !== url
        ? [`The pairing with ${old.url} is forgotten here — revoke it on that fleet page too.`, ``]
        : []),
      `Start with \`jlcode serve --fleet\`.`,
      ``,
    ].join("\n"),
  );
  return 0;
}

async function fleetUnpair(deps: FleetDeps): Promise<number> {
  const config = loadConfig(deps.paths);
  const fleet = config.fleet;
  if (!fleet) {
    deps.out(`This machine is not paired with a fleet — nothing to do.\n`);
    return 0;
  }
  const left = await unpairRemote(deps, fleet);
  const { fleet: _dropped, ...rest } = loadConfig(deps.paths);
  saveConfig(rest, deps.paths);
  deps.out(
    left
      ? `Unpaired: this machine left the fleet at ${fleet.url}.\n`
      : `Removed here, but ${fleet.url} could not be told — revoke this machine on the fleet page too.\n`,
  );
  return 0;
}

function fleetStatus(deps: FleetDeps): number {
  const fleet = loadConfig(deps.paths).fleet;
  if (!fleet) {
    deps.out(`Not paired with a fleet — run \`jlcode fleet pair <url>\`.\n`);
    return 0;
  }
  const instance = fleet.instances[deps.cwd];
  const rows: Array<[string, string]> = [
    ["proxy", fleet.url],
    ["account", fleet.account || "(unknown)"],
    ["paired", fleet.pairedAt || "(unknown)"],
    ["machine", parseToken(fleet.token)?.machineId ?? "(the stored token is malformed — pair again)"],
    ["this workspace", instance ? instance.id : "(no instance yet — made at the first `jlcode serve --fleet` here)"],
  ];
  const width = Math.max(...rows.map(([k]) => k.length));
  deps.out(rows.map(([k, v]) => `${k.padEnd(width)}  ${v}`).join("\n") + "\n");
  return 0;
}
