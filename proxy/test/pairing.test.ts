/**
 * Pairing (settled design §5, §7, §9): the device-code flow the X-05b CLI
 * speaks — `/pair/start`, polling with RFC 8628 answers, a code **typed** on
 * `/pair`, an atomic claim, deny, expiry, and the rate limits.
 */
import { describe, it, expect } from "vitest";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { randomId, secretHash } from "../../src/fleet/protocol";
import type { Pairing } from "../src/pairing";
import { MAX_MACHINES } from "../src/person";
import { ORIGIN, call, get, inPerson, post, signIn } from "./helpers";

const pairingStub = () => env.PAIRING.get(env.PAIRING.idFromName("pairing"));
const inPairing = <R>(fn: (p: Pairing, s: DurableObjectState) => R | Promise<R>) => runInDurableObject(pairingStub(), fn);

async function start(opts: { hostname?: string; ip?: string; cf?: Record<string, string>; protocol?: number } = {}) {
  const secret = randomId(32);
  const res = await call("/pair/start", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": opts.ip ?? "192.0.2.10" },
    body: JSON.stringify({ protocol: opts.protocol ?? 1, hostname: opts.hostname ?? "laptop.local", secretHash: await secretHash(secret) }),
    ...(opts.cf ? { cf: opts.cf } : {}),
  } as RequestInit);
  return { res, secret, body: res.status === 200 ? ((await res.clone().json()) as { device_code: string; user_code: string; expires_in: number; interval: number; verification_uri: string }) : undefined };
}

async function poll(deviceCode: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await call("/pair/poll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_code: deviceCode }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Let the next poll count as on time (instead of waiting 5 s). */
const forgetLastPoll = () => inPairing((_p, s) => s.storage.sql.exec("UPDATE pairings SET last_poll = NULL"));

describe("/pair/start", () => {
  it("answers the RFC 8628 shape with a typed-code-only page", async () => {
    const { res, body } = await start();
    expect(res.status).toBe(200);
    expect(body!.device_code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body!.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(body!.expires_in).toBe(600);
    expect(body!.interval).toBe(5);
    expect(body!.verification_uri).toBe(`${ORIGIN}/pair`);
    expect(body).not.toHaveProperty("verification_uri_complete");
    // Only the device code's hash is kept.
    const rows = await inPairing((_p, s) => s.storage.sql.exec("SELECT * FROM pairings").toArray());
    expect(JSON.stringify(rows)).not.toContain(body!.device_code);
  });

  it("refuses another protocol (426) and malformed input (400)", async () => {
    const r = await start({ protocol: 2 });
    expect(r.res.status).toBe(426);
    expect(await r.res.json()).toEqual({ supported: [1] });
    const bad = await call("/pair/start", { method: "POST", body: JSON.stringify({ protocol: 1, hostname: "h", secretHash: "short" }) });
    expect(bad.status).toBe(400);
    const noHost = await call("/pair/start", { method: "POST", body: JSON.stringify({ protocol: 1, hostname: "\u0007‮", secretHash: "A".repeat(43) }) });
    expect(noHost.status).toBe(400);
  });

  it("caps a JSON body by bytes even without a content-length", async () => {
    const big = JSON.stringify({ protocol: 1, hostname: "h", secretHash: "A".repeat(43), pad: "x".repeat(100 * 1024) });
    const bytes = new TextEncoder().encode(big);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let at = 0; at < bytes.byteLength; at += 8192) c.enqueue(bytes.subarray(at, at + 8192));
        c.close();
      },
    });
    const res = await call("/pair/start", { method: "POST", body });
    // Read as {} — so no protocol — and refused without parsing the rest.
    expect(res.status).toBe(426);
  });

  it("is rate-limited per client IP (5/min)", async () => {
    for (let i = 0; i < 5; i++) expect((await start({ ip: "198.51.100.1" })).res.status).toBe(200);
    const sixth = await start({ ip: "198.51.100.1" });
    expect(sixth.res.status).toBe(429);
    expect((await start({ ip: "198.51.100.2" })).res.status).toBe(200);
  });
});

describe("polling and approval", () => {
  it("pending → slow_down when early → approved with the typed code → the row is gone", async () => {
    const who = await signIn("1001", "joshua");
    const { body } = await start();
    expect(await poll(body!.device_code)).toEqual({ status: 400, body: { error: "authorization_pending" } });
    expect((await poll(body!.device_code)).body).toEqual({ error: "slow_down" });
    // Typed loosely: lower case, no dash.
    const typed = body!.user_code.replace("-", "").toLowerCase();
    const info = await post("/pair/info", who.cookie, { userCode: typed });
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ hostname: "laptop.local", ip: "192.0.2.10" });
    expect((await post("/pair/approve", who.cookie, { userCode: typed })).status).toBe(200);
    await forgetLastPoll();
    const done = await poll(body!.device_code);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ ok: true, ownerKey: "gh-1001", login: "joshua" });
    expect(done.body.machineId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    await forgetLastPoll();
    expect((await poll(body!.device_code)).body).toEqual({ error: "expired_token" });
  });

  it("deny → the poll's access_denied, then the row is gone", async () => {
    const who = await signIn("1001");
    const { body } = await start();
    expect((await post("/pair/deny", who.cookie, { userCode: body!.user_code })).status).toBe(200);
    expect((await poll(body!.device_code)).body).toEqual({ error: "access_denied" });
    await forgetLastPoll();
    expect((await poll(body!.device_code)).body).toEqual({ error: "expired_token" });
    expect((await post("/pair/approve", who.cookie, { userCode: body!.user_code })).status).toBe(404);
  });

  it("an unknown device code, and an expired pairing, are expired_token; expired codes cannot be approved", async () => {
    const who = await signIn("1001");
    expect((await poll("nope")).body).toEqual({ error: "expired_token" });
    const { body } = await start();
    await inPairing((_p, s) => s.storage.sql.exec("UPDATE pairings SET expires = ?", Date.now() - 1));
    expect((await post("/pair/info", who.cookie, { userCode: body!.user_code })).status).toBe(404);
    expect((await post("/pair/approve", who.cookie, { userCode: body!.user_code })).status).toBe(404);
    expect((await poll(body!.device_code)).body).toEqual({ error: "expired_token" });
  });

  it("the claim is atomic: of two Approves (even by two people) exactly one wins", async () => {
    const a = await signIn("1001");
    const b = await signIn("1002");
    const { body } = await start();
    const results = await Promise.all([
      post("/pair/approve", a.cookie, { userCode: body!.user_code }),
      post("/pair/approve", b.cookie, { userCode: body!.user_code }),
      post("/pair/approve", a.cookie, { userCode: body!.user_code }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    const machines = async (who: typeof a) => ((await (await get("/fleet/state", who.cookie)).json()) as { machines: unknown[] }).machines.length;
    expect((await machines(a)) + (await machines(b))).toBe(1);
  });

  it("only a typed code approves: nothing is taken from the URL", async () => {
    const who = await signIn("1001");
    const { body } = await start();
    const code = body!.user_code;
    expect((await call(`/pair/approve?userCode=${code}`, { method: "POST", headers: { origin: ORIGIN, cookie: who.cookie } })).status).toBe(404);
    expect((await call(`/pair/approve?userCode=${code}&code=${code}`, { method: "GET", headers: { cookie: who.cookie } })).status).toBe(404);
    expect((await post("/pair/info", who.cookie, {})).status).toBe(404);
    // Still pending.
    expect((await post("/pair/info", who.cookie, { userCode: code })).status).toBe(200);
  });

  it("needs a signed-in person (401) from this origin (403)", async () => {
    const who = await signIn("1001");
    const { body } = await start();
    expect((await post("/pair/approve", undefined, { userCode: body!.user_code })).status).toBe(401);
    expect((await call("/pair/approve", { method: "POST", headers: { cookie: who.cookie, origin: "null" }, body: JSON.stringify({ userCode: body!.user_code }) })).status).toBe(403);
  });

  it("rate-limits /pair/info (and approve/deny) per person: 10/min", async () => {
    const who = await signIn("1001");
    const other = await signIn("1002");
    for (let i = 0; i < 10; i++) expect((await post("/pair/info", who.cookie, { userCode: "BCDF-GHJK" })).status).toBe(404);
    expect((await post("/pair/info", who.cookie, { userCode: "BCDF-GHJK" })).status).toBe(429);
    expect((await post("/pair/approve", who.cookie, { userCode: "BCDF-GHJK" })).status).toBe(429);
    expect((await post("/pair/info", other.cookie, { userCode: "BCDF-GHJK" })).status).toBe(404);
  });

  it("at the machine limit an approval is refused and the pairing stays pending", async () => {
    const who = await signIn("1001");
    await get("/fleet/state", who.cookie);
    await inPerson(who.ownerKey, (_p, s) => {
      for (let i = 0; i < MAX_MACHINES; i++) {
        s.storage.sql.exec("INSERT INTO machines (id, token_hash, label, paired_at) VALUES (?, ?, 'm', 0)", randomId(16), new Uint8Array(32).buffer);
      }
    });
    const { body } = await start();
    const res = await post("/pair/approve", who.cookie, { userCode: body!.user_code });
    expect(res.status).toBe(409);
    expect((await post("/pair/info", who.cookie, { userCode: body!.user_code })).status).toBe(200);
  });
});

describe("what pairing stores and shows (§5, §9)", () => {
  it("machines.paired_from holds city and country only — the IP lives only in the pairing row", async () => {
    const who = await signIn("1001");
    const { body } = await start({ ip: "203.0.113.77", cf: { city: "Austin", country: "US" } });
    const info = (await (await post("/pair/info", who.cookie, { userCode: body!.user_code })).json()) as { place: string; ip: string };
    expect(info).toMatchObject({ place: "Austin, US", ip: "203.0.113.77" });
    await post("/pair/approve", who.cookie, { userCode: body!.user_code });
    const rows = await inPerson(who.ownerKey, (_p, s) => ({
      machines: s.storage.sql.exec("SELECT id, label, paired_at, paired_from, last_seen FROM machines").toArray(),
      profile: s.storage.sql.exec("SELECT * FROM profile").toArray(),
    }));
    expect(rows.machines[0]).toMatchObject({ paired_from: "Austin, US", label: "laptop.local" });
    expect(JSON.stringify(rows)).not.toContain("203.0.113.77");
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { machines: Array<{ pairedFrom: string }> };
    expect(state.machines[0]!.pairedFrom).toBe("Austin, US");
    // Approved and polled: the pairing row (and its IP) is gone.
    await forgetLastPoll();
    await poll(body!.device_code);
    const left = await inPairing((_p, s) => s.storage.sql.exec("SELECT * FROM pairings").toArray());
    expect(left).toHaveLength(0);
  });

  it("a hostile hostname comes back stripped, as JSON with nosniff — never markup", async () => {
    const who = await signIn("1001");
    const evil = "<script>alert(1)</script>‮gpj.exe\u0007⁦x⁩" + "y".repeat(200);
    const { body } = await start({ hostname: evil });
    const res = await post("/pair/info", who.cookie, { userCode: body!.user_code });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const { hostname } = (await res.json()) as { hostname: string };
    expect(hostname.startsWith("<script>alert(1)</script>gpj.exex")).toBe(true);
    expect(hostname).not.toMatch(/[\u0000-\u001f‪-‮⁦-⁩]/);
    expect([...hostname].length).toBe(80);
    await post("/pair/approve", who.cookie, { userCode: body!.user_code });
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { machines: Array<{ label: string }> };
    expect(state.machines[0]!.label).toBe(hostname);
  });
});

describe("rate-limit buckets", () => {
  it("keys IPv4 by address and IPv6 by /64", async () => {
    const { rateKey } = await import("../src/pairing");
    expect(rateKey("198.51.100.7")).toBe("198.51.100.7");
    expect(rateKey("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(rateKey("::FFFF:198.51.100.7")).toBe("198.51.100.7");
    expect(rateKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(rateKey("2001:0db8:0001:0002:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(rateKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(rateKey("::1")).toBe("0:0:0:0::/64");
  });

  it("a /64 shares one /pair/start budget", async () => {
    for (let i = 1; i <= 5; i++) expect((await start({ ip: `2001:db8:1:2::${i}` })).res.status).toBe(200);
    expect((await start({ ip: "2001:db8:1:2:ffff::9" })).res.status).toBe(429);
    expect((await start({ ip: "2001:db8:1:3::1" })).res.status).toBe(200);
  });
});
