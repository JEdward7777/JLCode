/**
 * The relay (settled design §2, §3, §9, §11): `/i/<instanceId>/<pass>/…` →
 * Worker (pass check) → `Person` DO → frames down the instance's socket → the
 * fake connector → back. Every assertion here is about what a browser or a
 * machine can observe.
 *
 * DO timers (the head check, the no-pull backstop, the SSE expiry) run on real
 * time with intervals shrunk through `runInDurableObject`: vitest's fake
 * timers cannot drive them — a timer fired by the test runs in the test's I/O
 * context, and `workerd` refuses a Durable Object's I/O from there.
 */
import { describe, it, expect } from "vitest";
import { env } from "cloudflare:workers";
import { listDurableObjectIds } from "cloudflare:test";
import { PASS_TTL_S, mintPass as mintPassRaw, nowSeconds } from "../src/auth";
import { SANDBOX } from "../src/http";
import { CREDIT_WINDOW_BYTES, MAX_CHUNK_BYTES, MAX_MESSAGE_BYTES, MAX_REQUEST_BODY_BYTES, type ReqFrame } from "../../src/fleet/protocol";
import {
  ORIGIN,
  call,
  connect,
  get,
  inPerson,
  mintPass,
  openRoster,
  pair,
  post,
  signIn,
  sleep,
  type FakeMachine,
  type Roster,
} from "./helpers";

async function setup(id = "1001") {
  const who = await signIn(id);
  const paired = await pair(who);
  const machine = await connect(paired.token);
  const pass = await mintPass(who, machine.instanceId);
  return { who, paired, machine, pass, base: `/i/${machine.instanceId}/${pass}` };
}

/** The S1 headers (§2, §9) every response under `/i/` carries. */
function expectSandboxed(res: Response): void {
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp).toContain(`${SANDBOX}; frame-ancestors ${ORIGIN}`);
  expect(csp).not.toContain("allow-same-origin");
  expect(csp).not.toContain("allow-top-navigation");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("access-control-allow-credentials")).toBeNull();
}

const isFrame = (t: string, id?: number) => (r: { kind: string; frame?: unknown }) =>
  r.kind === "text" && typeof r.frame === "object" && r.frame !== null && (r.frame as { t: string }).t === t && (id === undefined || (r.frame as { id: number }).id === id);

const NAV = { "sec-fetch-mode": "navigate", accept: "text/html" };

describe("S1: instance content never runs on the proxy origin", () => {
  it("sandboxes a document, JSON, an SSE stream and a download alike", async () => {
    const { machine, base } = await setup();
    const cases: Array<[string, string, string]> = [
      ["/", "text/html; charset=utf-8", "<!doctype html><script>parent.document</script>"],
      ["/conversations", "application/json", "[]"],
      ["/conversation/x/file/a.txt", "text/plain", "file"],
    ];
    for (const [path, type, body] of cases) {
      const pending = get(base + path, undefined, NAV);
      const req = await machine.nextReq(machine.frames("req").length);
      machine.respond(req.id, 200, [["content-type", type], ["content-disposition", 'attachment; filename="a.txt"']], body);
      const res = await pending;
      expect(res.status).toBe(200);
      expectSandboxed(res);
      expect(await res.text()).toBe(body);
    }
    const sse = get(base + "/events", undefined, { accept: "text/event-stream" });
    const req = await machine.nextReq(machine.frames("req").length);
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "text/event-stream"]] });
    const res = await sse;
    expectSandboxed(res);
    await res.body!.cancel();
  });

  it("sandboxes the proxy's own answers under /i/ too (403, offline 502, the 308)", async () => {
    const { machine, base, pass } = await setup();
    for (const headers of [NAV, { accept: "application/json" }]) {
      const refused = await get(`/i/${machine.instanceId}/p1.bad/`, undefined, headers);
      expect(refused.status).toBe(403);
      expectSandboxed(refused);
    }
    const redirect = await get(`/i/${machine.instanceId}/${pass}?c=abc`);
    expect(redirect.status).toBe(308);
    expectSandboxed(redirect);
    machine.close();
    await sleep(50);
    const nav = await get(base + "/", undefined, NAV);
    expect(nav.status).toBe(502);
    expect(nav.headers.get("content-type")).toContain("text/html");
    expectSandboxed(nav);
    const api = await get(base + "/conversations", undefined, { accept: "application/json" });
    expect(api.status).toBe(502);
    expect(((await api.json()) as { error: string }).error).toBe("offline");
    expectSandboxed(api);
  });

  it("a machine's CSP passes through (it can only tighten) and ours is still there", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/");
    const req = await machine.nextReq();
    machine.respond(req.id, 200, [["content-type", "text/html"], ["content-security-policy", "img-src 'self'"]], "x");
    const res = await pending;
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("img-src 'self'");
    expect(csp).toContain(SANDBOX);
  });
});

describe("the response-header allowlist (§2)", () => {
  it("drops Clear-Site-Data, NEL, Report-To, Set-Cookie and friends; keeps the allowed ones", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/file");
    const req = await machine.nextReq();
    machine.respond(
      req.id,
      200,
      [
        ["content-type", "text/plain"],
        ["content-disposition", "attachment"],
        ["cache-control", "no-store"],
        ["etag", '"e1"'],
        ["clear-site-data", '"cookies"'],
        ["nel", '{"report_to":"x","max_age":1}'],
        ["report-to", '{"group":"x"}'],
        ["reporting-endpoints", 'x="https://evil.example/"'],
        ["set-cookie", "__Host-jlf_session=stolen; Path=/"],
        ["set-cookie", "b=c"],
        ["strict-transport-security", "max-age=1"],
        ["alt-svc", 'h3=":443"'],
        ["service-worker-allowed", "/"],
        ["access-control-allow-origin", "https://evil.example"],
        ["access-control-allow-credentials", "true"],
        ["x-frame-options", "ALLOWALL"],
        ["content-encoding", "gzip"],
        ["connection", "close"],
        ["transfer-encoding", "chunked"],
        ["location", "https://evil.example/"],
      ],
      "body",
    );
    const res = await pending;
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("content-disposition")).toBe("attachment");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("etag")).toBe('"e1"');
    for (const name of ["clear-site-data", "nel", "report-to", "reporting-endpoints", "set-cookie", "strict-transport-security", "alt-svc", "service-worker-allowed", "x-frame-options", "content-encoding", "location"]) {
      expect(res.headers.get(name), name).toBeNull();
    }
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.text()).toBe("body");
  });

  it("passes location on a 3xx only", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/old");
    const req = await machine.nextReq();
    machine.respond(req.id, 302, [["location", "./new"]]);
    const res = await pending;
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("./new");
  });
});

describe("the pass, never the cookie (§4, §9)", () => {
  it("refuses every pass failure with the fixed 403 and sends the machine nothing", async () => {
    const { who, machine, pass } = await setup();
    const other = await connect((await pair(who, "box2")).token);
    const secret = env.SESSION_SECRET!;
    const expired = (await mintPassRaw(secret, who.ownerKey, machine.instanceId, 0, nowSeconds() - PASS_TTL_S - 5)).pass;
    const badMac = pass.slice(0, -2) + (pass.endsWith("AA") ? "BB" : "AA");
    const paths = [
      `/i/${machine.instanceId}`,
      `/i/${machine.instanceId}/`,
      `/i/${machine.instanceId}/nonsense/`,
      `/i/${machine.instanceId}/p1.gh-1001.0.99999999999.${"A".repeat(43)}/`,
      `/i/${machine.instanceId}/${badMac}/`,
      `/i/${machine.instanceId}/${expired}/`,
      // A pass for instance A, on instance B.
      `/i/${other.instanceId}/${pass}/`,
      `/i/bad id!/${pass}/`,
    ];
    for (const path of paths) {
      const res = await get(path, undefined, { accept: "application/json" });
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { error: string }).error, path).toBe("pass_refused");
    }
    expect(machine.frames("req")).toHaveLength(0);
    expect(other.frames("req")).toHaveLength(0);
  });

  it("the person's cookie alone never relays", async () => {
    const { who, machine } = await setup();
    for (const path of [`/i/${machine.instanceId}/`, `/i/${machine.instanceId}/x/`, `/i/${machine.instanceId}/conversations`]) {
      const res = await get(path, who.cookie);
      expect(res.status).toBe(403);
    }
    expect(machine.frames("req")).toHaveLength(0);
  });

  it("never hands the cookie (or other dropped headers) to a machine", async () => {
    const { who, machine, base } = await setup();
    const pending = call(base + "/chat", {
      method: "POST",
      headers: {
        cookie: who.cookie,
        authorization: "Bearer x",
        "accept-encoding": "gzip, br",
        "cf-connecting-ip": "203.0.113.9",
        "x-forwarded-for": "203.0.113.9",
        "x-real-ip": "203.0.113.9",
        "x-jlf-op": "machine",
        "x-jlf-claims": "{}",
        "content-type": "application/json",
        origin: "null",
        "x-keep": "yes",
      },
      body: "{}",
    });
    const req = await machine.nextReq();
    const names = req.headers.map(([n]) => n);
    for (const dropped of ["cookie", "authorization", "accept-encoding", "cf-connecting-ip", "x-forwarded-for", "x-real-ip", "x-jlf-op", "x-jlf-claims", "host", "content-length"]) {
      expect(names, dropped).not.toContain(dropped);
    }
    expect(req.headers).toContainEqual(["x-keep", "yes"]);
    expect(JSON.stringify(req)).not.toContain(who.cookie.split("=")[1]);
    machine.respond(req.id, 200, [["content-type", "application/json"]], "{}");
    expect((await pending).status).toBe(200);
  });

  it("a pass from an old epoch is refused after sign-out-everywhere", async () => {
    const { who, machine, base } = await setup();
    expect((await post("/auth/signout", who.cookie, { everywhere: true })).status).toBe(200);
    const res = await get(base + "/", undefined, { accept: "application/json" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe("pass_refused");
    expect(machine.frames("req")).toHaveLength(0);
  });

  it("GET /i/:id/:pass redirects 308 to the trailing slash, query kept", async () => {
    const { machine, pass } = await setup();
    const res = await get(`/i/${machine.instanceId}/${pass}?c=conv_1&x=2`);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`/i/${machine.instanceId}/${pass}/?c=conv_1&x=2`);
  });

  it("relays the prefix-stripped path with the query", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/session/a%20b/events?since=3");
    const req = await machine.nextReq();
    expect(req.path).toBe("/session/a%20b/events?since=3");
    expect(req.method).toBe("GET");
    expect(req.body).toBe(false);
    machine.respond(req.id, 204, []);
    expect((await pending).status).toBe(204);
  });
});

describe("CORS for the opaque-origin page (§3)", () => {
  it("answers OPTIONS /i/* in the Worker, naming no DO", async () => {
    const before = (await listDurableObjectIds(env.PERSON)).length;
    const res = await call("/i/whatever/anything/chat", {
      method: "OPTIONS",
      headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, DELETE");
    expect(res.headers.get("access-control-allow-headers")).toBe("content-type");
    expect(res.headers.get("access-control-max-age")).toBe("7200");
    expect(res.headers.get("content-security-policy")).toContain(SANDBOX);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await listDurableObjectIds(env.PERSON)).toHaveLength(before);
  });

  it("a sandboxed page's POST (Origin: null) relays — the pass is the authority", async () => {
    const { machine, base } = await setup();
    const pending = call(base + "/chat", { method: "POST", headers: { origin: "null", "content-type": "application/json" }, body: '{"text":"hi"}' });
    const req = await machine.nextReq();
    expect(req.method).toBe("POST");
    expect(req.body).toBe(true);
    await machine.waitFor(isFrame("end", req.id));
    expect(new TextDecoder().decode(machine.bodies.get(req.id)![0])).toBe('{"text":"hi"}');
    machine.respond(req.id, 200, [["content-type", "application/json"]], '{"sessionId":"s1"}');
    const res = await pending;
    expect(await res.json()).toEqual({ sessionId: "s1" });
  });
});

describe("bodies (§2)", () => {
  it("sends a request body in ≤ 256 KiB chunks, then end", async () => {
    const { machine, base } = await setup();
    const body = new Uint8Array(600 * 1024).map((_, i) => i % 251);
    const pending = call(base + "/upload", { method: "PUT", body });
    const req = await machine.nextReq();
    await machine.waitFor(isFrame("end", req.id));
    const parts = machine.bodies.get(req.id)!;
    expect(parts.every((p) => p.byteLength <= MAX_CHUNK_BYTES)).toBe(true);
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      at += p.byteLength;
    }
    expect(joined).toEqual(body);
    machine.respond(req.id, 200, []);
    expect((await pending).status).toBe(200);
  });

  it("413 for a declared body over 32 MiB, before any frame", async () => {
    const { machine, base } = await setup();
    const res = await call(base + "/upload", { method: "POST", body: new Uint8Array(MAX_REQUEST_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    expectSandboxed(res);
    expect(machine.frames("req")).toHaveLength(0);
  });

  it("413 for a streamed body that grows past 32 MiB, and the machine is told to cancel", async () => {
    const { machine, base } = await setup();
    let sent = 0;
    const piece = new Uint8Array(1024 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent > MAX_REQUEST_BODY_BYTES + piece.byteLength) return c.close();
        sent += piece.byteLength;
        c.enqueue(piece);
      },
    });
    const res = await call(base + "/upload", { method: "POST", body: stream });
    expect(res.status).toBe(413);
    const req = machine.frames("req")[0]!;
    await machine.waitFor(isFrame("cancel", req.id));
  });

  it("431 for a request head that would not fit in one message, before any frame", async () => {
    const { machine, base } = await setup();
    const res = await call(base + "/x", { headers: { "x-big": "a".repeat(MAX_MESSAGE_BYTES) } });
    expect(res.status).toBe(431);
    expect(machine.frames("req")).toHaveLength(0);
  });
});

describe("flow control and disconnects (§2, §3)", () => {
  it("grants credit only as the browser side pulls, and a credit-following sender gets everything through", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/big");
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "application/octet-stream"]] });
    const total = 4 * CREDIT_WINDOW_BYTES;
    const credited = () => machine.frames("credit").filter((f) => f.id === req.id).reduce((n, f) => n + f.bytes, 0);
    let sent = 0;
    const sendWhatCreditAllows = () => {
      while (sent < total && sent - credited() + MAX_CHUNK_BYTES <= CREDIT_WINDOW_BYTES) {
        machine.chunk(req.id, new Uint8Array(MAX_CHUNK_BYTES));
        sent += MAX_CHUNK_BYTES;
      }
      if (sent === total && !machine.frames("end").length) machine.send({ t: "end", id: req.id });
    };
    sendWhatCreditAllows();
    const res = await pending;
    await sleep(200);
    // Nothing read yet: the runtime pulls a little ahead, but not the window.
    expect(sent).toBe(CREDIT_WINDOW_BYTES);
    expect(credited()).toBeLessThan(CREDIT_WINDOW_BYTES);
    const pump = setInterval(sendWhatCreditAllows, 5);
    try {
      expect((await res.arrayBuffer()).byteLength).toBe(total);
    } finally {
      clearInterval(pump);
    }
    await sleep(50);
    expect(credited()).toBe(total);
  });

  it("a machine that overruns the credit window has its relay failed (the DO's memory stays bounded)", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/big");
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "application/octet-stream"]] });
    for (let i = 0; i < 12; i++) machine.chunk(req.id, new Uint8Array(MAX_CHUNK_BYTES));
    const res = await pending;
    await machine.waitFor(isFrame("cancel", req.id));
    await expect(res.arrayBuffer()).rejects.toThrow();
    // The socket (and so this person's other relays) is untouched.
    expect(machine.closed).toBeUndefined();
  });

  it("a dropped browser cancels the relay", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/events", undefined, { accept: "text/event-stream" });
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "text/event-stream"]] });
    machine.chunk(req.id, "data: 1\n\n");
    const reader = (await pending).body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
    await reader.cancel();
    await machine.waitFor(isFrame("cancel", req.id));
  });

  it("the no-pull backstop cancels a stream nobody reads", async () => {
    const { who, machine, base } = await setup();
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, noPullMs: 200 };
    });
    const pending = get(base + "/big");
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "application/octet-stream"]] });
    // One window, as a connector sends it: the runtime pulls a chunk ahead,
    // the rest waits unread.
    for (let i = 0; i < 4; i++) machine.chunk(req.id, new Uint8Array(MAX_CHUNK_BYTES));
    const res = await pending;
    await machine.waitFor(isFrame("cancel", req.id), 3_000);
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it("a machine error before the head → 502; after it → the browser's stream errors", async () => {
    const { machine, base } = await setup();
    const first = get(base + "/a", undefined, { accept: "application/json" });
    const r1 = await machine.nextReq();
    machine.send({ t: "error", id: r1.id, message: "boom" });
    expect((await first).status).toBe(502);
    const second = get(base + "/b");
    const r2 = await machine.nextReq(1);
    machine.send({ t: "res", id: r2.id, status: 200, headers: [["content-type", "text/plain"]] });
    machine.chunk(r2.id, "part");
    const res = await second;
    machine.send({ t: "error", id: r2.id, message: "stream broke" });
    await expect(res.text()).rejects.toThrow();
  });

  it("a machine can only answer requests sent down its own socket", async () => {
    const { who, machine, base } = await setup();
    const intruder = await connect((await pair(who, "evil")).token);
    const pending = get(base + "/x");
    const req = await machine.nextReq();
    intruder.respond(req.id, 200, [["content-type", "text/plain"]], "forged");
    await sleep(50);
    machine.respond(req.id, 200, [["content-type", "text/plain"]], "real");
    expect(await (await pending).text()).toBe("real");
  });
});

describe("dead sockets and slow turns (§2)", () => {
  it("a non-live socket is treated as absent: 502, closed 1011, roster told", async () => {
    const { who, machine, base } = await setup();
    const roster = (await openRoster(who.cookie)) as Roster;
    await roster.waitFor((m) => m.t === "fleet" && (m.instances as Array<{ online: boolean }>)[0]?.online === true);
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, livenessMs: 100 };
    });
    await sleep(150);
    const res = await get(base + "/", undefined, { accept: "application/json" });
    expect(res.status).toBe(502);
    expect((await machine.waitClose()).code).toBe(1011);
    await roster.waitFor((m) => m.t === "fleet" && (m.instances as Array<{ online: boolean }>)[0]?.online === false);
    expect(machine.frames("req")).toHaveLength(0);
  });

  it("the head check closes a socket that went non-live with no res (→ 502)", async () => {
    const { who, machine, base } = await setup();
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, livenessMs: 300, headCheckMs: 100 };
    });
    const pending = get(base + "/chat", undefined, { accept: "application/json" });
    await machine.nextReq();
    const res = await pending;
    expect(res.status).toBe(502);
    expect((await machine.waitClose()).code).toBe(1011);
  });

  it("a live socket's slow response (the 3-minute POST /chat, scaled) completes — no response timeout", async () => {
    const { who, machine, base } = await setup();
    // Scaled: liveness 300 ms, head check every 50 ms, the answer after 1.2 s —
    // 24 head checks and 4 liveness windows, kept alive by pings as a connector does.
    await inPerson(who.ownerKey, (p) => {
      p.timing = { ...p.timing, livenessMs: 300, headCheckMs: 50 };
    });
    const pinger = setInterval(() => machine.ping(), 50);
    try {
      const pending = call(base + "/chat", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const req = await machine.nextReq();
      await sleep(1_200);
      expect(machine.closed).toBeUndefined();
      machine.respond(req.id, 200, [["content-type", "application/json"]], '{"sessionId":"s1"}');
      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ sessionId: "s1" });
    } finally {
      clearInterval(pinger);
    }
  });

  it("a fresh socket counts as live before its first ping", async () => {
    const { machine, base } = await setup();
    const pending = get(base + "/x");
    const req = await machine.nextReq();
    machine.respond(req.id, 200, [], "ok");
    expect((await pending).status).toBe(200);
  });

  it("losing the socket fails what is in flight: pending → 502, streaming → error", async () => {
    const { machine, base } = await setup();
    const pendingHead = get(base + "/chat", undefined, { accept: "application/json" });
    const r1 = await machine.nextReq();
    const streaming = get(base + "/events");
    const r2 = await machine.nextReq(1);
    machine.send({ t: "res", id: r2.id, status: 200, headers: [["content-type", "text/event-stream"]] });
    const res2 = await streaming;
    void r1;
    machine.close(1001);
    expect((await pendingHead).status).toBe(502);
    await expect(res2.text()).rejects.toThrow();
  });
});

describe("SSE ends at the pass's expiry (§10)", () => {
  it("closes the stream cleanly at exp and tells the machine; the reconnect gets 403", async () => {
    const { who, machine } = await setup();
    const { pass, exp } = await mintPassRaw(env.SESSION_SECRET!, who.ownerKey, machine.instanceId, 0, nowSeconds() - PASS_TTL_S + 2);
    expect(exp - nowSeconds()).toBeLessThanOrEqual(2);
    const base = `/i/${machine.instanceId}/${pass}`;
    const pending = get(base + "/events", undefined, { accept: "text/event-stream" });
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "text/event-stream"]] });
    machine.chunk(req.id, "data: hi\n\n");
    const reader = (await pending).body!.getReader();
    await reader.read();
    const end = await reader.read();
    expect(end.done).toBe(true);
    await machine.waitFor(isFrame("cancel", req.id));
    expect(machine.closed).toBeUndefined();
    await sleep(Math.max(0, exp * 1000 - Date.now()) + 50);
    expect((await get(base + "/events", undefined, { accept: "text/event-stream" })).status).toBe(403);
  });
});

describe("sign-out-everywhere cuts what is open (§3)", () => {
  it("closes browser sockets and errors older-epoch relay streams", async () => {
    const { who, machine, base } = await setup();
    const roster = (await openRoster(who.cookie)) as Roster;
    const pending = get(base + "/events");
    const req = await machine.nextReq();
    machine.send({ t: "res", id: req.id, status: 200, headers: [["content-type", "text/event-stream"]] });
    const res = await pending;
    expect((await post("/auth/signout", who.cookie, { everywhere: true })).status).toBe(200);
    await expect(res.text()).rejects.toThrow();
    await machine.waitFor(isFrame("cancel", req.id));
    await roster.waitClosed();
    expect((await get("/fleet/state", who.cookie)).status).toBe(401);
  });
});

describe("tenancy (§4)", () => {
  it("two people never see each other's machines — roster or relay", async () => {
    const a = await setup("1001");
    const b = await setup("1002");
    const stateA = (await (await get("/fleet/state", a.who.cookie)).json()) as { instances: Array<{ id: string }>; machines: Array<{ id: string }> };
    const stateB = (await (await get("/fleet/state", b.who.cookie)).json()) as { instances: Array<{ id: string }>; machines: Array<{ id: string }> };
    expect(stateA.instances.map((i) => i.id)).toEqual([a.machine.instanceId]);
    expect(stateB.instances.map((i) => i.id)).toEqual([b.machine.instanceId]);
    expect(stateA.machines.map((m) => m.id)).toEqual([a.paired.machineId]);
    // A's pass on B's instance: refused by the MAC.
    expect((await get(`/i/${b.machine.instanceId}/${a.pass}/`)).status).toBe(403);
    // A cannot mint a pass for, rename, forget or revoke B's things.
    expect((await post(`/fleet/instances/${b.machine.instanceId}/pass`, a.who.cookie)).status).toBe(404);
    expect((await post(`/fleet/instances/${b.machine.instanceId}/name`, a.who.cookie, { name: "x" })).status).toBe(404);
    expect((await call(`/fleet/machines/${b.paired.machineId}`, { method: "DELETE", headers: { origin: ORIGIN, cookie: a.who.cookie } })).status).toBe(404);
    // A's token cannot connect as B's instance (it is bound to B's machine, in B's DO — A's DO never sees it).
    const intruder = await connect(a.paired.token, { instanceId: b.machine.instanceId });
    const pending = get(`/i/${b.machine.instanceId}/${b.pass}/x`);
    const req = await b.machine.nextReq();
    b.machine.respond(req.id, 200, [], "b's");
    expect(await (await pending).text()).toBe("b's");
    expect(intruder.frames("req")).toHaveLength(0);
    // And B's roster lists none of A's (the intruder lives in A's DO).
    const after = (await (await get("/fleet/state", b.who.cookie)).json()) as { instances: Array<{ id: string; machineId: string }> };
    expect(after.instances.map((i) => i.machineId)).toEqual([b.paired.machineId]);
  });
});

void (null as unknown as FakeMachine | ReqFrame);
