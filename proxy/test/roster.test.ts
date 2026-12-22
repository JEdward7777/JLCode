/**
 * The roster (settled design §5, §6, §9): `/fleet/state`, the `/fleet/ws`
 * snapshot and status deltas the X-05d page will draw from, status validation,
 * rename / forget, and the liveness alarm (§2).
 *
 * Hibernation itself is not simulated faithfully by the test runtime (open
 * question 3): these tests assert behaviour that holds with or without
 * eviction — status survives a fresh DO instance (`evictDurableObject`), and no
 * per-request state lives outside the in-flight map.
 */
import { describe, it, expect } from "vitest";
import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { MAX_AWAITING } from "../../src/fleet/protocol";
import { ORIGIN, call, connect, del, get, inPerson, openRoster, pair, post, signIn, sleep, type Roster } from "./helpers";

type Snapshot = {
  t: "fleet";
  login: string;
  guard: { capped: boolean; resetsAt: number | null };
  instances: Array<{ id: string; name: string; defaultName: string; online: boolean; lastSeen: number | null; status: Record<string, unknown> | null; kind: string; machineId: string }>;
  machines: Array<{ id: string; label: string; online: boolean; lastSeen: number | null; pairedAt: number }>;
};

const stub = (ownerKey: string) => env.PERSON.get(env.PERSON.idFromName(ownerKey));

async function state(cookie: string): Promise<Snapshot> {
  const res = await get("/fleet/state", cookie);
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  return (await res.json()) as Snapshot;
}

describe("/fleet/state and /fleet/ws", () => {
  it("snapshot on connect, a fresh snapshot on online/offline, deltas for status", async () => {
    const who = await signIn("1001", "joshua");
    const paired = await pair(who, "laptop");
    const roster = (await openRoster(who.cookie)) as Roster;
    const first = (await roster.waitFor((m) => m.t === "fleet")) as unknown as Snapshot;
    expect(first).toMatchObject({ login: "joshua", guard: { capped: false, resetsAt: null }, instances: [], machines: [{ label: "laptop", online: false }] });
    const m = await connect(paired.token, { name: "laptop · repo" });
    await roster.waitFor((x) => x.t === "fleet" && (x as unknown as Snapshot).instances[0]?.online === true);
    m.status({ busy: true, awaiting: ["approval", "input"] });
    const delta = (await roster.waitFor((x) => x.t === "instance")) as Record<string, unknown>;
    expect(delta).toMatchObject({ id: m.instanceId, name: "laptop · repo", online: true, status: { busy: true, awaiting: ["approval", "input"], kind: "jlcode" } });
    m.close();
    await roster.waitFor((x) => x.t === "fleet" && (x as unknown as Snapshot).instances[0]?.online === false);
    const s = await state(who.cookie);
    expect(s.instances[0]!.lastSeen).toBeGreaterThan(0);
    expect(s.machines[0]!.lastSeen).toBeGreaterThan(0);
  });

  it("a status survives a fresh DO instance", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token);
    m.status({ awaiting: ["input"] });
    await sleep(50);
    await evictDurableObject(stub(who.ownerKey));
    const s = await state(who.cookie);
    expect(s.instances[0]!.status).toMatchObject({ awaiting: ["input"] });
  });

  it("a fresh instance of a real DO finds its tables (the schema is made lazily, on first write)", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    await evictDurableObject(stub(who.ownerKey));
    const m = await connect(paired.token);
    expect(m.closed).toBeUndefined();
    expect((await state(who.cookie)).machines).toHaveLength(1);
  });

  it("drops a malformed status frame and keeps the socket", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token);
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, statusFloorMs: 0 };
    });
    m.status({ awaiting: ["input"] });
    await sleep(30);
    const bad: Array<Record<string, unknown>> = [
      { kind: "adapter" },
      { kind: "evil" },
      { awaiting: ["input", "pwned"] },
      { awaiting: Array(MAX_AWAITING + 1).fill("input") },
      { busy: "yes" },
      { title: 5 },
    ];
    for (const extra of bad) m.status(extra as never);
    m.ws.send('{"t":"status"');
    m.ws.send('{"t":"future-frame","x":1}');
    await sleep(50);
    expect(m.closed).toBeUndefined();
    expect((await state(who.cookie)).instances[0]!.status).toMatchObject({ awaiting: ["input"] });
  });

  it("cleans status text: title stripped and ≤ 120, version ≤ 32, counts clamped", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token);
    m.status({ title: "<b>x</b>‮\u0007" + "t".repeat(300), jlcode: { sessions: -3, agents: 2.7, version: "v".repeat(50) + "⁦" } });
    await sleep(50);
    const status = (await state(who.cookie)).instances[0]!.status as { title: string; jlcode: { sessions: number; agents: number; version: string } };
    expect(status.title.startsWith("<b>x</b>ttt")).toBe(true);
    expect([...status.title].length).toBe(120);
    expect(status.jlcode).toEqual({ sessions: 0, agents: 2, version: "v".repeat(32) });
  });

  it("coalesces status writes to one per floor per instance, keeping the latest", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token);
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, statusFloorMs: 200 };
    });
    m.status({ awaiting: [] });
    m.status({ awaiting: ["input"] });
    m.status({ awaiting: ["approval"] });
    await sleep(30);
    expect((await state(who.cookie)).instances[0]!.status).toMatchObject({ awaiting: [] });
    await sleep(250);
    expect((await state(who.cookie)).instances[0]!.status).toMatchObject({ awaiting: ["approval"] });
  });
});

describe("rename and forget (§3)", () => {
  it("sets and clears a name override (≤ 80, cleaned)", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token, { name: "default" });
    const roster = (await openRoster(who.cookie)) as Roster;
    expect((await post(`/fleet/instances/${m.instanceId}/name`, who.cookie, { name: "  Work‮  " })).status).toBe(200);
    await roster.waitFor((x) => x.t === "fleet" && (x as unknown as Snapshot).instances[0]?.name === "Work");
    expect((await state(who.cookie)).instances[0]).toMatchObject({ name: "Work", defaultName: "default" });
    expect((await post(`/fleet/instances/${m.instanceId}/name`, who.cookie, { name: "x".repeat(81) })).status).toBe(400);
    expect((await post(`/fleet/instances/${m.instanceId}/name`, who.cookie, { name: 5 })).status).toBe(400);
    expect((await post(`/fleet/instances/${m.instanceId}/name`, who.cookie, { name: null })).status).toBe(200);
    expect((await state(who.cookie)).instances[0]!.name).toBe("default");
    expect((await post(`/fleet/instances/unknownunknownunknown1/name`, who.cookie, { name: "x" })).status).toBe(404);
  });

  it("forgets an offline instance; refuses an online one (409)", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token);
    expect((await del(`/fleet/instances/${m.instanceId}`, who.cookie)).status).toBe(409);
    m.close();
    await sleep(30);
    expect((await del(`/fleet/instances/${m.instanceId}`, who.cookie)).status).toBe(200);
    expect((await state(who.cookie)).instances).toHaveLength(0);
    expect((await del(`/fleet/instances/${m.instanceId}`, who.cookie)).status).toBe(404);
  });

  it("needs the cookie and this origin", async () => {
    const who = await signIn("1001");
    const m = await connect((await pair(who)).token);
    expect((await call(`/fleet/instances/${m.instanceId}/name`, { method: "POST", headers: { origin: ORIGIN }, body: "{}" })).status).toBe(401);
    expect((await call(`/fleet/instances/${m.instanceId}`, { method: "DELETE", headers: { cookie: who.cookie } })).status).toBe(403);
  });
});

describe("the liveness alarm (§2)", () => {
  it("is armed on accept; closes a silent socket 1011, writes last_seen, pushes the snapshot; is not re-armed with nothing live", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const m = await connect(paired.token);
    const roster = (await openRoster(who.cookie)) as Roster;
    expect(await inPerson(who.ownerKey, (_p, s) => s.storage.getAlarm())).not.toBeNull();
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, livenessMs: 100 };
    });
    await sleep(150);
    expect(await runDurableObjectAlarm(stub(who.ownerKey))).toBe(true);
    expect((await m.waitClose()).code).toBe(1011);
    await roster.waitFor((x) => x.t === "fleet" && (x as unknown as Snapshot).instances[0]?.online === false);
    const rows = await inPerson(who.ownerKey, (_p, s) => s.storage.sql.exec("SELECT last_seen FROM instances").one());
    expect(rows.last_seen).toBeGreaterThan(0);
    expect(await inPerson(who.ownerKey, (_p, s) => s.storage.getAlarm())).toBeNull();
  });

  it("is re-armed while a live socket remains", async () => {
    const who = await signIn("1001");
    await connect((await pair(who)).token);
    expect(await runDurableObjectAlarm(stub(who.ownerKey))).toBe(true);
    expect(await inPerson(who.ownerKey, (_p, s) => s.storage.getAlarm())).not.toBeNull();
  });
});
