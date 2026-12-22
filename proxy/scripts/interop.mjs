#!/usr/bin/env node
/**
 * The X-05c interop check (optional, local, free): the real X-05b connector
 * and CLI against this proxy under `wrangler dev` (local mode — no Cloudflare
 * account, no deploy), with the fake LLM and temporary config/data dirs.
 * Pairs a real `jlcode fleet pair` through `/auth/dev` + `/pair/approve`, runs
 * `jlcode serve --fleet`, and checks the static assets, the roster and status,
 * the relay (page, asset, JSON, preflight, SSE + a `POST /chat` whose events
 * stream back), offline → 502, and `fleet unpair`.
 *
 *   npm run build                      # the root dist/ it drives
 *   node proxy/scripts/interop.mjs     # SHOW_LOGS=1 to print every process's output
 *
 * Everything — wrangler's state, logs and config (XDG_CONFIG_HOME) — lands in
 * a temp dir that is removed afterwards. `CLOUDFLARE_CF_FETCH_ENABLED=false`
 * keeps `wrangler dev` from fetching real geolocation for `request.cf`
 * (Miniflare's fixed stand-in is used instead).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { default: WebSocket } = await import(pathToFileURL(path.join(REPO, "node_modules/ws/wrapper.mjs")).href);
const PORT = Number(process.env.INTEROP_PORT ?? 8799);
const URL0 = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-fleet-interop-"));
const cfgDir = path.join(tmp, "config"), dataDir = path.join(tmp, "data"), work = path.join(tmp, "workspace");
for (const d of [cfgDir, dataDir, work]) fs.mkdirSync(d, { recursive: true });
const env = { ...process.env, JLCODE_CONFIG_DIR: cfgDir, JLCODE_DATA_DIR: dataDir, JLCODE_FAKE_LLM: "1", JLCODE_FAKE_LLM_DELAY_MS: "100" };
const children = [];
const log = (...a) => console.log("[interop]", ...a);
let failures = 0;
const check = (ok, what) => { console.log(ok ? "  PASS" : "  FAIL", what); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(cmd, args, opts, name) {
  // detached: its own process group, so wrangler's workerd children die with it.
  const p = spawn(cmd, args, { ...opts, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  p.out = "";
  p.stdout.on("data", (d) => { p.out += d; });
  p.stderr.on("data", (d) => { p.out += d; });
  p.name = name;
  children.push(p);
  return p;
}
async function waitFor(p, re, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const m = re.exec(p.out); if (m) return m; if (p.exitCode !== null) break; await sleep(100); }
  throw new Error(`${p.name}: no ${re} in:\n${p.out}`);
}

async function main() {
  log("wrangler dev on", PORT);
  const wr = start("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", path.join(tmp, "wrangler-state"),
    "--var", "SESSION_SECRET:interop-secret", "--var", "ALLOWED_GITHUB_IDS:1001", "--var", "DEV_SIGNIN:1",
    "--var", "GITHUB_CLIENT_ID:unused", "--var", "GITHUB_CLIENT_SECRET:unused"],
    { cwd: path.join(REPO, "proxy"), env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1", CLOUDFLARE_CF_FETCH_ENABLED: "false", WRANGLER_LOG_PATH: path.join(tmp, "wrangler-logs"), XDG_CONFIG_HOME: path.join(tmp, "xdg") } }, "wrangler");
  await waitFor(wr, /Ready on/i, 90000);

  // Static assets: served without the Worker, with _headers; no SPA fallback.
  const root = await fetch(`${URL0}/`);
  check(root.status === 200 && (await root.text()).includes("JLCode fleet"), "GET / serves the fleet page's index.html");
  const rootCsp = root.headers.get("content-security-policy") ?? "";
  check(rootCsp.includes("frame-ancestors 'none'") && rootCsp.includes("script-src 'self'") && root.headers.get("x-frame-options") === "DENY", `static _headers applied (${rootCsp}, ${root.headers.get("x-frame-options")})`);
  const pairPage = await fetch(`${URL0}/pair`);
  check(pairPage.status === 200 && (await pairPage.text()).includes("Pair a machine"), "GET /pair serves pair.html");
  const miss = await fetch(`${URL0}/no/such/page`, { headers: { accept: "application/json" } });
  check(miss.status === 404 && (await miss.json()).error === "not_found", "an unknown path reaches the Worker's 404 (no SPA fallback)");

  // Sign in (local only).
  const si = await fetch(`${URL0}/auth/dev?id=1001&login=interop`, { redirect: "manual" });
  const cookie = si.headers.getSetCookie().find((c) => c.startsWith("__Host-jlf_session=")).split(";")[0];
  check(si.status === 302 && !!cookie, "/auth/dev signs in on localhost");

  // Roster socket (as the fleet page will open it).
  const roster = [];
  const rws = new WebSocket(`ws://localhost:${PORT}/fleet/ws`, { headers: { cookie, origin: URL0 } });
  rws.on("message", (d) => roster.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { rws.on("open", res); rws.on("error", rej); });
  check(true, "roster socket open");

  // Pair through the real CLI: it prints the code; approve it as the page would.
  const pairCli = start("node", [path.join(REPO, "dist/cli.js"), "fleet", "pair", URL0], { cwd: work, env }, "fleet pair");
  const code = (await waitFor(pairCli, /\n\s+([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})\s*\n/))[1];
  log("code", code);
  const info = await fetch(`${URL0}/pair/info`, { method: "POST", headers: { cookie, origin: URL0, "content-type": "application/json" }, body: JSON.stringify({ userCode: code }) });
  const infoBody = await info.json();
  check(info.status === 200 && infoBody.hostname === os.hostname(), `pair/info shows the hostname (${JSON.stringify(infoBody)})`);
  const ap = await fetch(`${URL0}/pair/approve`, { method: "POST", headers: { cookie, origin: URL0, "content-type": "application/json" }, body: JSON.stringify({ userCode: code }) });
  check(ap.status === 200, "approved");
  await waitFor(pairCli, /Paired with .* as\s+interop/, 30000);
  await new Promise((r) => pairCli.exitCode !== null ? r() : pairCli.on("exit", r));
  check(pairCli.exitCode === 0, "jlcode fleet pair exits 0 and names the account");

  // A model config for the fake LLM (no real key; nothing is called).
  const add = start("node", [path.join(REPO, "dist/cli.js"), "config", "add", "--name", "fake", "--model", "fake/model", "--use"], { cwd: work, env: { ...env, JLCODE_ADD_KEY: "sk-fake-not-a-key" } }, "config add");
  await new Promise((r) => add.on("exit", r));
  check(add.exitCode === 0, "config add (fake key)");

  // serve --fleet
  const serve = start("node", [path.join(REPO, "dist/cli.js"), "serve", "--fleet", "--name", "interop · ws", "--port", "0"], { cwd: work, env }, "serve");
  await waitFor(serve, /fleet: connected/, 30000);
  check(true, "serve --fleet: connected");
  const st = await (await fetch(`${URL0}/fleet/state`, { headers: { cookie } })).json();
  const inst = st.instances[0];
  check(st.instances.length === 1 && inst.online && inst.name === "interop · ws", `roster lists the instance online (${JSON.stringify(inst)})`);
  await sleep(500);
  const st2 = await (await fetch(`${URL0}/fleet/state`, { headers: { cookie } })).json();
  check(st2.instances[0].status && st2.instances[0].status.kind === "jlcode" && Array.isArray(st2.instances[0].status.awaiting), `status reached the roster (${JSON.stringify(st2.instances[0].status)})`);
  check(roster.some((m) => m.t === "fleet" && m.instances.some((i) => i.online)) , "roster socket got an online snapshot");

  // Pass + relay
  const passRes = await fetch(`${URL0}/fleet/instances/${inst.id}/pass`, { method: "POST", headers: { cookie, origin: URL0 } });
  const { pass } = await passRes.json();
  const base = `${URL0}/i/${inst.id}/${pass}`;
  const redirect = await fetch(base + "?c=x", { redirect: "manual" });
  check(redirect.status === 308 && redirect.headers.get("location") === `/i/${inst.id}/${pass}/?c=x`, "bare prefix → 308 keeping the query");
  const page = await fetch(base + "/", { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } });
  const html = await page.text();
  check(page.status === 200 && html.includes("<html") && page.headers.get("content-security-policy").includes("sandbox allow-scripts") && !page.headers.get("content-security-policy").includes("allow-same-origin"), `GET / relayed, sandboxed (${page.status}, CSP: ${page.headers.get("content-security-policy")})`);
  const asset = /src="\.\/(assets\/[^"]+\.js)"/.exec(html);
  if (asset) {
    const a = await fetch(`${base}/${asset[1]}`);
    const body = await a.arrayBuffer();
    check(a.status === 200 && body.byteLength > 1000 && a.headers.get("access-control-allow-origin") === "*", `a JS asset relays (${body.byteLength} B, ACAO ${a.headers.get("access-control-allow-origin")})`);
  }
  const convs = await fetch(base + "/conversations", { headers: { cookie } });
  check(convs.status === 200 && (convs.headers.get("content-type") || "").includes("json"), `GET /conversations relayed as JSON (cookie sent, not needed)`);
  const pre = await fetch(base + "/chat", { method: "OPTIONS", headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  check(pre.status === 204 && pre.headers.get("access-control-allow-origin") === "*", "preflight answered");

  // SSE through the relay, then a POST /chat whose events stream back.
  const ac = new AbortController();
  const sse = await fetch(base + "/events", { headers: { accept: "text/event-stream", origin: "null" }, signal: ac.signal });
  check(sse.status === 200 && sse.headers.get("content-type").startsWith("text/event-stream"), "SSE /events relayed");
  const reader = sse.body.getReader();
  let text = "";
  const readUntil = async (re, ms) => { const end = Date.now() + ms; while (!re.test(text) && Date.now() < end) { const r = await Promise.race([reader.read(), sleep(end - Date.now()).then(() => ({ timeout: true }))]); if (r.timeout || r.done) break; text += new TextDecoder().decode(r.value); } return re.test(text); };
  check(await readUntil(/"type":"roster"/, 10000), "the bus's first roster frame arrived");
  const chat = await fetch(base + "/chat", { method: "POST", headers: { "content-type": "application/json", origin: "null" }, body: JSON.stringify({ text: "hello through the fleet" }) });
  const chatBody = await chat.json().catch(() => ({}));
  check(chat.status === 200 && typeof chatBody.sessionId === "string", `POST /chat relayed (${chat.status} ${JSON.stringify(chatBody).slice(0, 120)})`);
  check(await readUntil(/hello through the fleet/, 15000), "the turn's events streamed back over the relayed SSE");
  ac.abort();
  await sleep(500);
  const st3 = await (await fetch(`${URL0}/fleet/state`, { headers: { cookie } })).json();
  check(st3.instances[0].online, "instance still online after the browser dropped the SSE");

  // Machine-sent headers: the allowlist (JLCode itself sends none of the dangerous ones; check what passed).
  const forbidden = ["set-cookie", "clear-site-data", "nel", "report-to"].filter((h) => page.headers.get(h));
  check(forbidden.length === 0, "no forbidden response headers reached the browser");

  // Stop serve → offline in the roster.
  serve.kill("SIGINT");
  await new Promise((r) => serve.exitCode !== null ? r() : serve.on("exit", r));
  await sleep(1000);
  const st4 = await (await fetch(`${URL0}/fleet/state`, { headers: { cookie } })).json();
  check(!st4.instances[0].online && st4.instances[0].lastSeen > 0, "serve stopped → offline with lastSeen");
  const off = await fetch(base + "/conversations", { headers: { accept: "application/json" } });
  check(off.status === 502, "relay to the stopped instance → 502");
  check(roster.some((m) => m.t === "fleet" && m.instances.length && !m.instances[0].online), "roster socket got the offline snapshot");

  // Unpair through the CLI → machine gone.
  const unpair = start("node", [path.join(REPO, "dist/cli.js"), "fleet", "unpair"], { cwd: work, env }, "unpair");
  await new Promise((r) => unpair.on("exit", r));
  const st5 = await (await fetch(`${URL0}/fleet/state`, { headers: { cookie } })).json();
  check(unpair.exitCode === 0 && /left the fleet/.test(unpair.out) && st5.machines.length === 0, `fleet unpair removes the machine (${unpair.out.trim()})`);
  rws.close();
}

main().catch((e) => { console.error(e); failures++; }).finally(async () => {
  const killGroup = (c, sig) => { try { process.kill(-c.pid, sig); } catch {} };
  for (const c of children) killGroup(c, "SIGTERM");
  await sleep(1000);
  for (const c of children) killGroup(c, "SIGKILL");
  console.log(failures ? `INTEROP: ${failures} FAILED` : "INTEROP: ALL PASSED");
  if (process.env.SHOW_LOGS) for (const c of children) console.log(`--- ${c.name}\n${c.out}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
});
