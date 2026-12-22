/**
 * Machine sockets (settled design §2, §4, §5, §8): what `/machine/connect`
 * refuses (401/403/409/426 — the statuses the X-05b connector acts on), how a
 * reconnect replaces its own socket (4008), revoke and unpair (4001), and the
 * limits.
 */
import { describe, it, expect } from "vitest";
import { randomId } from "../../src/fleet/protocol";
import { MAX_INSTANCES } from "../src/person";
import { ORIGIN, call, connect, connectRequest, get, inPerson, mintPass, newInstanceId, pair, signIn, sleep } from "./helpers";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

async function refusal(token: string, o: Parameters<typeof connectRequest>[1] = {}) {
  const res = await call("/machine/connect", connectRequest(token, o));
  return { status: res.status, text: await res.text() };
}

describe("refusals before the upgrade", () => {
  it("401 for a malformed, unknown or wrong-secret token", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const [, owner, machineId] = paired.token.split(".");
    for (const token of [
      "",
      "garbage",
      `jlf1.${owner}.${machineId}`,
      `jlf2.${owner}.${machineId}.${paired.secret}`,
      `jlf1.gh-abc.${machineId}.${paired.secret}`,
      `jlf1.${owner}.${randomId(16)}.${paired.secret}`,
      `jlf1.${owner}.${machineId}.${randomId(32)}`,
      // The right secret, spelled non-canonically (the last character's spare bits set).
      `jlf1.${owner}.${machineId}.${paired.secret.slice(0, -1)}${B64[B64.indexOf(paired.secret.at(-1)!) ^ 1]}`,
      // A leading-zero owner key names no DO.
      `jlf1.gh-0${owner!.slice(3)}.${machineId}.${paired.secret}`,
    ]) {
      expect((await refusal(token)).status, token).toBe(401);
    }
    expect((await call("/machine/connect", { headers: { ...connectRequest(paired.token).headers, authorization: "" } })).status).toBe(401);
  });

  it("426 with the supported list for another protocol version", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    for (const v of ["2", "", "0"]) {
      const res = await call("/machine/connect", connectRequest(paired.token, { headers: { "x-jlcode-fleet": v } }));
      expect(res.status).toBe(426);
      expect(await res.json()).toEqual({ supported: [1] });
    }
  });

  it("403 for an instance id bound to another machine", async () => {
    const who = await signIn("1001");
    const first = await pair(who, "one");
    const second = await pair(who, "two");
    const m = await connect(first.token);
    m.close();
    await sleep(20);
    const r = await refusal(second.token, { instanceId: m.instanceId });
    expect(r.status).toBe(403);
    expect(r.text).toContain("another machine");
  });

  it("400 for malformed instance headers", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    expect((await refusal(paired.token, { instanceId: "short" })).status).toBe(400);
    expect((await refusal(paired.token, { process: "" })).status).toBe(400);
    expect((await refusal(paired.token, { kind: "evil" })).status).toBe(400);
    // Adapters (X-70) get their own endpoint; this one relays HTTP to a JLCode.
    expect((await refusal(paired.token, { kind: "adapter" })).status).toBe(400);
  });

  it("at the instance limit a new instance is refused", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    await inPerson(who.ownerKey, (_p, s) => {
      for (let i = 0; i < MAX_INSTANCES; i++) {
        s.storage.sql.exec("INSERT INTO instances (id, machine_id, default_name, first_seen) VALUES (?, ?, 'x', 0)", randomId(16), paired.machineId);
      }
    });
    expect((await refusal(paired.token)).status).toBe(403);
  });
});

describe("one socket per instance (§2, §8)", () => {
  it("the same process reconnecting replaces its old socket (4008)", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const old = await connect(paired.token, { process: "same-process" });
    const fresh = await connect(paired.token, { instanceId: old.instanceId, process: "same-process" });
    expect((await old.waitClose()).code).toBe(4008);
    const pass = await mintPass(who, old.instanceId);
    const pending = get(`/i/${old.instanceId}/${pass}/x`);
    const req = await fresh.nextReq();
    fresh.respond(req.id, 200, [], "new");
    expect(await (await pending).text()).toBe("new");
  });

  it("another process gets 409 while the holder is live, and gets on once it is not", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const holder = await connect(paired.token, { process: "first-process" });
    const r = await refusal(paired.token, { instanceId: holder.instanceId, process: "second-process" });
    expect(r.status).toBe(409);
    expect(holder.closed).toBeUndefined();
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, livenessMs: 100 };
    });
    await sleep(150);
    const second = await connect(paired.token, { instanceId: holder.instanceId, process: "second-process" });
    expect((await holder.waitClose()).code).toBe(1011);
    expect(second.closed).toBeUndefined();
  });

  it("a live holder that keeps pinging still wins over another process", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, livenessMs: 200 };
    });
    const holder = await connect(paired.token, { process: "first-process" });
    const pinger = setInterval(() => holder.ping(), 40);
    try {
      await sleep(400);
      expect((await refusal(paired.token, { instanceId: holder.instanceId, process: "second-process" })).status).toBe(409);
    } finally {
      clearInterval(pinger);
    }
  });
});

describe("revoke and unpair (§3)", () => {
  it("revoking a machine closes its sockets 4001, forgets its instances, and refuses its token", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const m = await connect(paired.token);
    const res = await call(`/fleet/machines/${paired.machineId}`, { method: "DELETE", headers: { origin: ORIGIN, cookie: who.cookie } });
    expect(res.status).toBe(200);
    expect((await m.waitClose()).code).toBe(4001);
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { machines: unknown[]; instances: unknown[] };
    expect(state.machines).toHaveLength(0);
    expect(state.instances).toHaveLength(0);
    expect((await refusal(paired.token)).status).toBe(401);
    expect((await call(`/fleet/machines/${paired.machineId}`, { method: "DELETE", headers: { origin: ORIGIN, cookie: who.cookie } })).status).toBe(404);
  });

  it("POST /machine/unpair deletes the machine with its own token", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const m = await connect(paired.token);
    expect((await call("/machine/unpair", { method: "POST", headers: { authorization: `Bearer ${paired.token}` } })).status).toBe(200);
    expect((await m.waitClose()).code).toBe(4001);
    expect((await call("/machine/unpair", { method: "POST", headers: { authorization: `Bearer ${paired.token}` } })).status).toBe(401);
    expect((await refusal(paired.token)).status).toBe(401);
  });
});

describe("machine-supplied text (§9)", () => {
  it("cleans the instance name: percent-decoded, no control or bidi characters, ≤ 80", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    await connect(paired.token, { name: "<script>x</script>‮\u0000" + "n".repeat(100) });
    await connect(paired.token, { name: "box · repo", process: "p2-process" });
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { instances: Array<{ name: string; defaultName: string }> };
    const names = state.instances.map((i) => i.defaultName);
    expect(names[0]!.startsWith("<script>x</script>nnn")).toBe(true);
    expect([...names[0]!].length).toBe(80);
    expect(names[0]).not.toMatch(/[\u0000‮]/);
    expect(names[1]).toBe("box · repo");
    const raw = await call("/machine/connect", { headers: { ...connectRequest(paired.token, { process: "p3-process" }).headers, "x-jlcode-name": "%E0%A4%A" } });
    expect(raw.status).toBe(101);
    raw.webSocket!.accept();
  });

  it("the instance id is bound once: re-registering keeps it on its machine", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const id = newInstanceId();
    const a = await connect(paired.token, { instanceId: id, name: "first" });
    a.close();
    await sleep(20);
    await connect(paired.token, { instanceId: id, name: "second", process: "other-proc" });
    const state = (await (await get("/fleet/state", who.cookie)).json()) as { instances: Array<{ id: string; defaultName: string; machineId: string }> };
    expect(state.instances).toEqual([expect.objectContaining({ id, defaultName: "second", machineId: paired.machineId })]);
  });
});
