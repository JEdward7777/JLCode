/**
 * `jlcode fleet pair|unpair|<status>`, `Config.fleet` in the store, and
 * `serve`'s fleet decision (X-05b, settled design §7, §8, §11) — against a
 * fake pairing endpoint (a Hono app on localhost), never a real proxy.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Hono } from "hono";
import { startNodeServer } from "../src/server/node-adapter";
import { resolvePaths } from "../src/paths";
import { loadConfig, saveConfig, defaultConfig } from "../src/config/store";
import { runFleet, proxyOrigin, type FleetDeps } from "../src/fleet/commands";
import { defaultInstanceName, fleetForServe } from "../src/fleet/identity";
import { parseToken, secretHash } from "../src/fleet/protocol";
import type { FleetConfig } from "../src/config/types";

let dir: string;
let paths: ReturnType<typeof resolvePaths>;
let server: Server;
let url: string;
let out: string;
let err: string;
let slept: number[];
let clock: number;

/** What the fake proxy saw and will answer. */
let started: Array<Record<string, unknown>>;
let polls: Array<Record<string, unknown>>;
let pollScript: Array<{ status?: number; body: unknown }>;
let unpairs: string[];
let startAnswer: { status: number; body: unknown };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jlcode-pair-"));
  paths = resolvePaths({ JLCODE_CONFIG_DIR: path.join(dir, "cfg"), JLCODE_DATA_DIR: path.join(dir, "data") });
  started = [];
  polls = [];
  pollScript = [];
  unpairs = [];
  startAnswer = {
    status: 200,
    body: { device_code: "dev-123", user_code: "BCDF-GHJK", verification_uri: "", expires_in: 600, interval: 5 },
  };
  const app = new Hono();
  app.post("/pair/start", async (c) => {
    started.push(await c.req.json());
    return c.json(startAnswer.body as object, startAnswer.status as 200);
  });
  app.post("/pair/poll", async (c) => {
    polls.push(await c.req.json());
    const next = pollScript.shift() ?? { status: 400, body: { error: "authorization_pending" } };
    return c.json(next.body as object, (next.status ?? 200) as 200);
  });
  app.post("/machine/unpair", (c) => {
    unpairs.push(c.req.header("authorization") ?? "");
    return c.json({ ok: true });
  });
  server = await startNodeServer((req) => app.fetch(req), { host: "127.0.0.1", port: 0, fallback: false });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  (startAnswer.body as Record<string, unknown>).verification_uri = `${url}/pair`;
  out = "";
  err = "";
  slept = [];
  clock = 1_000_000;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

function deps(cwd = "/work/proj"): FleetDeps {
  return {
    paths,
    cwd,
    out: (t) => (out += t),
    err: (t) => (err += t),
    // Time passes only as the command sleeps, so expiry is deterministic.
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    now: () => clock,
    hostname: "devbox.example.lan",
    fetch: (input, init) => fetch(input, init),
  };
}

const approved = { status: 200, body: { ok: true, ownerKey: "gh-4242", login: "octojosh", machineId: "bWFjaGluZS0x" } };

describe("jlcode fleet pair (§7)", () => {
  it("pairs: sends only the secret's hash, prints the page and the code apart, saves the token, names the account", async () => {
    pollScript = [{ status: 400, body: { error: "authorization_pending" } }, approved];
    expect(await runFleet(["pair", url], deps())).toBe(0);

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ protocol: 1, hostname: "devbox.example.lan" });
    expect(typeof started[0]!.secretHash).toBe("string");
    expect(Object.keys(started[0]!).sort()).toEqual(["hostname", "protocol", "secretHash"]);

    // The page and the code are printed — never a URL that carries the code.
    expect(out).toContain(`${url}/pair\n`);
    expect(out).toContain("BCDF-GHJK");
    expect(out).not.toMatch(/https?:\/\/\S*BCDF-GHJK/);
    expect(out).not.toMatch(/\?\S*code=/);

    const fleet = loadConfig(paths).fleet!;
    expect(fleet.url).toBe(url);
    expect(fleet.account).toBe("octojosh");
    expect(fleet.instances).toEqual({});
    const token = parseToken(fleet.token)!;
    expect(token).toMatchObject({ ownerKey: "gh-4242", machineId: "bWFjaGluZS0x" });
    // The proxy only ever saw the hash of the secret it never received.
    expect(await secretHash(token.secret)).toBe(started[0]!.secretHash);
    expect(JSON.stringify(started)).not.toContain(token.secret);

    expect(out).toContain(`Paired with ${url} as  octojosh`);
    expect(out).toContain("If that isn't you, run `jlcode fleet unpair` now.");
    expect(out).toContain("Start with `jlcode serve --fleet`.");
    expect(out + err).not.toContain(token.secret);
    expect(slept).toEqual([5000, 5000]);
    expect(polls.every((p) => p.device_code === "dev-123")).toBe(true);
  });

  it("strips terminal escapes from the proxy's login and code before printing or saving them", async () => {
    (startAnswer.body as Record<string, unknown>).user_code = "BCDF-\u001b[2KGHJK";
    pollScript = [{ status: 200, body: { ...approved.body, login: "octo\u001b]0;evil\u0007josh\u202e" } }];
    expect(await runFleet(["pair", url], deps())).toBe(0);
    expect(out).not.toMatch(/[\u001b\u0007\u202e]/);
    expect(out).toContain("BCDF-[2KGHJK");
    expect(loadConfig(paths).fleet!.account).toBe("octo]0;eviljosh");
  });

  it("slows down by 5 s on slow_down (RFC 8628 §3.5)", async () => {
    pollScript = [{ status: 400, body: { error: "slow_down" } }, { status: 400, body: { error: "slow_down" } }, approved];
    expect(await runFleet(["pair", url], deps())).toBe(0);
    expect(slept).toEqual([5000, 10000, 15000]);
  });

  it("stops on access_denied and saves nothing", async () => {
    pollScript = [{ status: 400, body: { error: "access_denied" } }];
    expect(await runFleet(["pair", url], deps())).toBe(1);
    expect(err).toContain("denied");
    expect(loadConfig(paths).fleet).toBeUndefined();
  });

  it("stops on expired_token", async () => {
    pollScript = [{ status: 400, body: { error: "expired_token" } }];
    expect(await runFleet(["pair", url], deps())).toBe(1);
    expect(err).toContain("expired");
    expect(loadConfig(paths).fleet).toBeUndefined();
  });

  it("gives up by its own clock when the code's lifetime runs out", async () => {
    (startAnswer.body as Record<string, unknown>).expires_in = 12; // 5 s polls: two fit
    expect(await runFleet(["pair", url], deps())).toBe(1);
    expect(polls).toHaveLength(2);
    expect(err).toContain("expired");
  });

  it("rides out a 5xx while polling, until approval", async () => {
    pollScript = [{ status: 503, body: { error: "unavailable" } }, approved];
    expect(await runFleet(["pair", url], deps())).toBe(0);
    expect(loadConfig(paths).fleet?.account).toBe("octojosh");
  });

  it("prints the proxy's refusal body when pairing cannot start (e.g. not configured)", async () => {
    startAnswer = { status: 503, body: { error: "proxy not configured" } };
    expect(await runFleet(["pair", url], deps())).toBe(1);
    expect(err).toContain("HTTP 503");
    expect(err).toContain("proxy not configured");
  });

  it("refuses plain http to a non-loopback host, and a garbage URL", async () => {
    expect(await runFleet(["pair", "http://fleet.example.com"], deps())).toBe(2);
    expect(await runFleet(["pair", "::::"], deps())).toBe(2);
    expect(started).toHaveLength(0);
    expect(proxyOrigin("fleet.example.com/some/path")).toBe("https://fleet.example.com");
    expect(proxyOrigin("http://localhost:8787/")).toBe("http://localhost:8787");
  });

  it("pairing again makes fresh instance ids and retires the old token on the same proxy", async () => {
    pollScript = [approved];
    await runFleet(["pair", url], deps());
    const first = loadConfig(paths);
    const withInstance = fleetForServe({ fleet: true }, paths, "/work/proj");
    const oldId = withInstance.fleet!.instanceId;
    expect(loadConfig(paths).fleet!.instances["/work/proj"]!.id).toBe(oldId);

    pollScript = [{ status: 200, body: { ...approved.body, machineId: "bWFjaGluZS0y" } }];
    expect(await runFleet(["pair", url], deps())).toBe(0);
    expect(unpairs).toEqual([`Bearer ${first.fleet!.token}`]);
    const second = loadConfig(paths).fleet!;
    expect(second.instances).toEqual({});
    expect(parseToken(second.token)!.machineId).toBe("bWFjaGluZS0y");
    expect(fleetForServe({ fleet: true }, paths, "/work/proj").fleet!.instanceId).not.toBe(oldId);
  });

  it("a denied re-pair leaves the working pairing alone", async () => {
    pollScript = [approved];
    await runFleet(["pair", url], deps());
    const before = loadConfig(paths).fleet;
    pollScript = [{ status: 400, body: { error: "access_denied" } }];
    expect(await runFleet(["pair", url], deps())).toBe(1);
    expect(loadConfig(paths).fleet).toEqual(before);
    expect(unpairs).toEqual([]);
  });

  it("pairing with a different proxy forgets the old one without calling it", async () => {
    const other: FleetConfig = { url: "https://old.example.dev", token: "jlf1.gh-1.b2xk.c2Vj", account: "x", pairedAt: "", instances: {} };
    saveConfig({ ...defaultConfig(), fleet: other }, paths);
    pollScript = [approved];
    expect(await runFleet(["pair", url], deps())).toBe(0);
    expect(unpairs).toEqual([]);
    expect(out).toContain("The pairing with https://old.example.dev is forgotten here");
    expect(loadConfig(paths).fleet!.url).toBe(url);
  });
});

describe("jlcode fleet unpair / jlcode fleet", () => {
  it("unpairs: tells the proxy with the token, then forgets the pairing", async () => {
    pollScript = [approved];
    await runFleet(["pair", url], deps());
    const token = loadConfig(paths).fleet!.token;
    out = "";
    expect(await runFleet(["unpair"], deps())).toBe(0);
    expect(unpairs).toEqual([`Bearer ${token}`]);
    expect(loadConfig(paths).fleet).toBeUndefined();
    expect(out).toContain("left the fleet");
  });

  it("offline, it still forgets the pairing here and says to revoke on the fleet page", async () => {
    const dead: FleetConfig = { url: "http://127.0.0.1:1", token: "jlf1.gh-1.b2xk.c2Vj", account: "x", pairedAt: "", instances: {} };
    saveConfig({ ...defaultConfig(), fleet: dead }, paths);
    expect(await runFleet(["unpair"], deps())).toBe(0);
    expect(loadConfig(paths).fleet).toBeUndefined();
    expect(out).toContain("revoke this machine on the fleet page too");
  });

  it("status prints url, account, machine id and this workspace's instance — never the token", async () => {
    expect(await runFleet([], deps())).toBe(0);
    expect(out).toContain("Not paired");
    pollScript = [approved];
    await runFleet(["pair", url], deps());
    const token = loadConfig(paths).fleet!.token;
    out = "";
    await runFleet([], deps());
    expect(out).toContain(url);
    expect(out).toContain("octojosh");
    expect(out).toContain("bWFjaGluZS0x");
    expect(out).toContain("no instance yet");
    expect(out).not.toContain(parseToken(token)!.secret);
    const { fleet } = fleetForServe({ fleet: true }, paths, "/work/proj");
    out = "";
    await runFleet([], deps());
    expect(out).toContain(fleet!.instanceId);
  });
});

describe("Config.fleet in the store (the D-68 trap)", () => {
  const fleet: FleetConfig = {
    url: "https://fleet.example.dev",
    token: "jlf1.gh-1.bWFj.c2Vj",
    account: "octojosh",
    pairedAt: "2026-12-22T00:00:00.000Z",
    instances: { "/work/a": { id: "aaa", createdAt: "2026-12-22T00:00:00.000Z" } },
  };

  it("survives normalize and a disk round trip, chmod 600", () => {
    saveConfig({ ...defaultConfig(), fleet }, paths);
    expect(loadConfig(paths).fleet).toEqual(fleet);
    // A second save of what was loaded (what every other writer does) keeps it.
    saveConfig(loadConfig(paths), paths);
    expect(loadConfig(paths).fleet).toEqual(fleet);
    if (process.platform !== "win32") expect(fs.statSync(paths.configFile).mode & 0o777).toBe(0o600);
  });

  it("carries unknown fields through, drops a block without essentials and an instance without an id", () => {
    fs.mkdirSync(paths.configDir, { recursive: true });
    fs.writeFileSync(
      paths.configFile,
      JSON.stringify({ ...defaultConfig(), fleet: { ...fleet, futureField: 7, instances: { "/a": { id: "x" }, "/b": { createdAt: "" } } } }),
    );
    const loaded = loadConfig(paths).fleet as FleetConfig & { futureField?: number };
    expect(loaded.futureField).toBe(7);
    expect(Object.keys(loaded.instances)).toEqual(["/a"]);
    fs.writeFileSync(paths.configFile, JSON.stringify({ ...defaultConfig(), fleet: { url: "https://x" } }));
    expect(loadConfig(paths).fleet).toBeUndefined();
  });
});

describe("serve's fleet decision (§8 Flags, Identity)", () => {
  it("without --fleet: nothing — no connector, no config read or written", () => {
    expect(fleetForServe({}, paths, "/work/a")).toEqual({});
    expect(fleetForServe({ name: "x", port: "5" }, paths, "/work/a")).toEqual({});
    expect(fs.existsSync(paths.configFile)).toBe(false);
  });

  it("--fleet without a pairing is an error (serve exits 1)", () => {
    expect(fleetForServe({ fleet: true }, paths, "/work/a").error).toContain("not paired — run `jlcode fleet pair <url>`");
  });

  it("makes one instance id per workspace, keeps it, and names the instance host · folder unless --name", () => {
    saveConfig({ ...defaultConfig(), fleet: { url: "https://f.dev", token: "jlf1.gh-1.bWFj.c2Vj", account: "a", pairedAt: "", instances: {} } }, paths);
    const a = fleetForServe({ fleet: true }, paths, "/work/alpha").fleet!;
    expect(a.instanceId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(fleetForServe({ fleet: true }, paths, "/work/alpha").fleet!.instanceId).toBe(a.instanceId);
    const b = fleetForServe({ fleet: true }, paths, "/work/beta").fleet!;
    expect(b.instanceId).not.toBe(a.instanceId);
    expect(Object.keys(loadConfig(paths).fleet!.instances).sort()).toEqual(["/work/alpha", "/work/beta"]);
    expect(a.name).toBe(defaultInstanceName("/work/alpha"));
    expect(defaultInstanceName("/work/alpha", "devbox.example.lan")).toBe("devbox · alpha");
    expect(fleetForServe({ fleet: true, name: "Joshua's laptop" }, paths, "/work/alpha").fleet!.name).toBe("Joshua's laptop");
  });
});
