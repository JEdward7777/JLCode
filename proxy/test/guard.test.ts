/**
 * The in-flight guard (settled design §10): off by default; when
 * `GUARD_HOURS_PER_DAY` is set, wall time with any relayed request in flight —
 * a union, per UTC day — counted in memory, persisted on the alarm and when the
 * last relay ends (never per frame), and at the cap every new relay is `503`
 * before any `req` frame.
 *
 * The DO cases patch the DO's `env` through `runInDurableObject` (the guard
 * reads the var on every use), with tiny caps on real time.
 */
import { describe, it, expect } from "vitest";
import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { InFlightGuard, capFromEnv, nextUtcMidnight, utcDay } from "../src/guard";
import { CHUNK_RESPONSE } from "../../src/fleet/protocol";
import { call, connect, get, inPerson, mintPass, openRoster, pair, post, signIn, sleep, type Roster } from "./helpers";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);

function guard(cap: number | null, loaded = { day: null as string | null, ms: 0 }) {
  const saves: Array<[string, number]> = [];
  const g = new InFlightGuard(() => cap, loaded, (d, ms) => saves.push([d, ms]));
  return { g, saves };
}

describe("InFlightGuard (unit)", () => {
  it("reads the var: unset, blank, zero, junk → off", () => {
    expect([undefined, "", " ", "0", "-1", "abc"].map(capFromEnv)).toEqual([null, null, null, null, null, null]);
    expect(capFromEnv("14")).toBe(14 * H);
    expect(capFromEnv("0.5")).toBe(H / 2);
  });

  it("off: measures and persists nothing, never caps", () => {
    const { g, saves } = guard(null);
    g.begin(T0);
    g.end(T0 + H);
    g.persist();
    expect(saves).toEqual([]);
    expect(g.view(T0)).toEqual({ capped: false, resetsAt: null });
  });

  it("counts the union: overlapping relays count once", () => {
    const { g } = guard(10 * H);
    g.begin(T0);
    g.begin(T0 + 10_000);
    g.end(T0 + 20_000);
    g.end(T0 + 30_000);
    expect(g.ms).toBe(30_000);
    g.begin(T0 + 100_000);
    g.end(T0 + 101_000);
    expect(g.ms).toBe(31_000);
  });

  it("persists when the last relay ends — not per tick", () => {
    const { g, saves } = guard(10 * H);
    g.begin(T0);
    g.begin(T0);
    for (let i = 1; i < 100; i++) g.advance(T0 + i * 100);
    g.end(T0 + 10_000);
    expect(saves).toEqual([]);
    g.end(T0 + 20_000);
    expect(saves).toEqual([[utcDay(T0), 20_000]]);
  });

  it("persist writes only what changed (the alarm's idle minutes write nothing)", () => {
    const { g, saves } = guard(10 * H, { day: utcDay(T0), ms: 5_000 });
    g.persist();
    expect(saves).toEqual([]);
    g.begin(T0);
    g.advance(T0 + 1_000);
    g.persist();
    g.persist();
    expect(saves).toEqual([[utcDay(T0), 6_000]]);
  });

  it("a pending request counts as the clock is advanced (the alarm), before it ends", () => {
    const { g } = guard(H);
    g.begin(T0);
    g.advance(T0 + 30 * 60_000);
    expect(g.ms).toBe(30 * 60_000);
    expect(g.capped(T0 + 30 * 60_000)).toBe(false);
    g.advance(T0 + H);
    expect(g.capped(T0 + H)).toBe(true);
  });

  it("splits time across 00:00 UTC and resets for the new day", () => {
    const midnight = nextUtcMidnight(T0);
    const { g, saves } = guard(10 * H, { day: utcDay(T0), ms: 5 * H });
    g.begin(midnight - 60_000);
    g.end(midnight + 120_000);
    expect(g.day).toBe(utcDay(midnight));
    expect(g.ms).toBe(120_000);
    expect(saves.at(-1)).toEqual([utcDay(midnight), 120_000]);
  });

  it("a loaded count from an earlier day reads as not capped; today's does", () => {
    const yesterday = guard(H, { day: utcDay(T0 - 86_400_000), ms: 2 * H }).g;
    expect(yesterday.capped(T0)).toBe(false);
    const today = guard(H, { day: utcDay(T0), ms: 2 * H }).g;
    expect(today.view(T0)).toEqual({ capped: true, resetsAt: nextUtcMidnight(T0) });
  });
});

async function setGuard(ownerKey: string, hours: string | undefined): Promise<void> {
  await inPerson(ownerKey, (p) => {
    const holder = p as unknown as { env: Record<string, unknown> };
    holder.env = { ...holder.env, GUARD_HOURS_PER_DAY: hours };
  });
}

const profile = (ownerKey: string) =>
  inPerson(ownerKey, (_p, s) => Object.fromEntries(s.storage.sql.exec("SELECT k, v FROM profile").toArray().map((r) => [r.k, r.v])));

async function setup() {
  const who = await signIn("1001");
  const machine = await connect((await pair(who)).token);
  const pass = await mintPass(who, machine.instanceId);
  return { who, machine, base: `/i/${machine.instanceId}/${pass}` };
}

describe("the guard in the Person DO", () => {
  it("unset: nothing measured or written, guard {capped:false, resetsAt:null}", async () => {
    const { who, machine, base } = await setup();
    const pending = get(base + "/x");
    const req = await machine.nextReq();
    await sleep(30);
    machine.respond(req.id, 200, [], "ok");
    await (await pending).text();
    await runDurableObjectAlarm(env.PERSON.get(env.PERSON.idFromName(who.ownerKey)));
    const p = await profile(who.ownerKey);
    expect(p).not.toHaveProperty("guard_day");
    expect(p).not.toHaveProperty("guard_ms");
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { guard: unknown };
    expect(state.guard).toEqual({ capped: false, resetsAt: null });
  });

  it("a pending POST /chat counts: the alarm advances and persists it; frames do not write", async () => {
    const { who, machine, base } = await setup();
    await setGuard(who.ownerKey, "10");
    const pending = call(base + "/chat", { method: "POST", body: "{}" });
    const req = await machine.nextReq();
    await sleep(120);
    await runDurableObjectAlarm(env.PERSON.get(env.PERSON.idFromName(who.ownerKey)));
    const atAlarm = Number((await profile(who.ownerKey)).guard_ms);
    expect(atAlarm).toBeGreaterThanOrEqual(100);
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "text/plain"]] });
    const res = await pending;
    const reader = res.body!.getReader();
    for (let i = 0; i < 5; i++) {
      machine.chunk(req.id, "x");
      await reader.read();
    }
    // Frames advanced the clock in memory only.
    expect(Number((await profile(who.ownerKey)).guard_ms)).toBe(atAlarm);
    await sleep(30);
    machine.send({ t: "end", id: req.id });
    expect((await reader.read()).done).toBe(true);
    await sleep(20);
    // The last relay ended: persisted.
    expect(Number((await profile(who.ownerKey)).guard_ms)).toBeGreaterThan(atAlarm);
  });

  it("two overlapping relays count once", async () => {
    const { who, machine, base } = await setup();
    await setGuard(who.ownerKey, "10");
    const a = get(base + "/a");
    const b = get(base + "/b");
    await machine.nextReq();
    await machine.nextReq(1);
    const t0 = Date.now();
    await sleep(300);
    for (const r of machine.frames("req")) machine.respond(r.id, 200, [], "ok");
    await (await a).text();
    await (await b).text();
    const elapsed = Date.now() - t0;
    await sleep(20);
    const ms = Number((await profile(who.ownerKey)).guard_ms);
    expect(ms).toBeGreaterThanOrEqual(280);
    expect(ms).toBeLessThan(elapsed + 200);
  });

  it("at the cap: open relays error, new relays get 503 with no req frame, the pass route 503, the roster learns capped", async () => {
    const { who, machine, base } = await setup();
    const roster = (await openRoster(who.cookie)) as Roster;
    await setGuard(who.ownerKey, String(0.2 / 3600)); // 200 ms
    const pending = get(base + "/events");
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "text/event-stream"]] });
    const res = await pending;
    await sleep(250);
    machine.chunk(req.id, ": keepalive\n\n"); // the tick that crosses the cap
    await expect(res.text()).rejects.toThrow();
    await machine.waitFor((r) => r.kind === "text" && typeof r.frame === "object" && (r.frame as { t: string }).t === "cancel");
    const snap = await roster.waitFor((m) => m.t === "fleet" && (m.guard as { capped: boolean }).capped === true);
    expect((snap.guard as { resetsAt: number }).resetsAt).toBe(nextUtcMidnight(Date.now()));
    const before = machine.frames("req").length;
    for (const headers of [{ "sec-fetch-mode": "navigate" }, { accept: "application/json" }] as Array<Record<string, string>>) {
      const refused = await get(base + "/", undefined, headers);
      expect(refused.status).toBe(503);
      expect(refused.headers.get("content-security-policy")).toContain("sandbox");
    }
    expect(machine.frames("req")).toHaveLength(before);
    const passRes = await post(`/fleet/instances/${machine.instanceId}/pass`, who.cookie);
    expect(passRes.status).toBe(503);
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { guard: { capped: boolean } };
    expect(state.guard.capped).toBe(true);
    void CHUNK_RESPONSE;
  });

  it("a lone pending turn with no frames still counts: the next relay advances the clock, crosses the cap and is refused", async () => {
    const { who, machine, base } = await setup();
    await setGuard(who.ownerKey, String(0.2 / 3600)); // 200 ms
    const pending = call(base + "/chat", { method: "POST", body: "{}", headers: { accept: "application/json" } });
    await machine.nextReq();
    await sleep(250);
    const next = await get(base + "/conversations", undefined, { accept: "application/json" });
    expect(next.status).toBe(503);
    expect(((await next.json()) as { error: string }).error).toBe("capped");
    // The pending turn was failed too (before its head: the capped answer).
    expect((await pending).status).toBe(503);
    expect(machine.frames("req")).toHaveLength(1);
  });

  it("the count is loaded by a fresh instance's constructor (capped stays capped); a new day resets it", async () => {
    const { who } = await setup();
    await inPerson(who.ownerKey, (_p, s) => {
      s.storage.sql.exec("INSERT OR REPLACE INTO profile (k, v) VALUES ('guard_day', ?), ('guard_ms', ?)", utcDay(Date.now()), String(2 * H));
    });
    await evictDurableObject(env.PERSON.get(env.PERSON.idFromName(who.ownerKey)));
    await setGuard(who.ownerKey, "1");
    expect(await inPerson(who.ownerKey, (p) => p.guard.ms)).toBe(2 * H);
    expect(((await (await get("/fleet/state", who.cookie)).json()) as { guard: { capped: boolean } }).guard.capped).toBe(true);
    await inPerson(who.ownerKey, (_p, s) => {
      s.storage.sql.exec("UPDATE profile SET v = ? WHERE k = 'guard_day'", utcDay(Date.now() - 86_400_000));
    });
    await evictDurableObject(env.PERSON.get(env.PERSON.idFromName(who.ownerKey)));
    await setGuard(who.ownerKey, "1");
    expect(((await (await get("/fleet/state", who.cookie)).json()) as { guard: { capped: boolean } }).guard.capped).toBe(false);
  });
});
