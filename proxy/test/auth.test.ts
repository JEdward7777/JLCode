/**
 * Who gets in (settled design §3, §4, §9): `ALLOWED_GITHUB_IDS`, GitHub OAuth
 * (mocked with `@msw/cloudflare` — no network), `/auth/dev`, the `__Host-`
 * session cookie, sign-out, and the CSRF `Origin` rule.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { env } from "cloudflare:workers";
import { listDurableObjectIds } from "cloudflare:test";
import { http, HttpResponse } from "msw";
import { setupNetwork } from "@msw/cloudflare";
import { mintSession, nowSeconds, SESSION_TTL_S } from "../src/auth";
import { randomId } from "../../src/fleet/protocol";
import { githubBusyText } from "../src/index";
import {
  ORIGIN,
  call,
  connect,
  connectRequest,
  cookieFrom,
  get,
  inPerson,
  mintPass,
  openRoster,
  pair,
  post,
  signIn,
  type Roster,
} from "./helpers";
import { runDurableObjectAlarm } from "cloudflare:test";

const network = setupNetwork();
beforeAll(() => network.enable());
afterEach(() => network.resetHandlers());
afterAll(() => network.disable());

/** Whether a DO was ever created for an owner key. */
async function hasDo(ownerKey: string): Promise<boolean> {
  const id = env.PERSON.idFromName(ownerKey).toString();
  return (await listDurableObjectIds(env.PERSON)).some((x) => x.toString() === id);
}

const NAV = { "sec-fetch-mode": "navigate", accept: "text/html" };

describe("ALLOWED_GITHUB_IDS (§4)", () => {
  it("unset or blank refuses every route with 503 — a page for navigations, JSON otherwise", async () => {
    for (const value of [undefined, "", "  "]) {
      const override = { ALLOWED_GITHUB_IDS: value };
      for (const [path, init] of [
        ["/fleet/state", {}],
        ["/auth/github", {}],
        ["/auth/dev?id=1001", {}],
        ["/i/abcdefghijkl/p1.x/", {}],
        ["/pair/start", { method: "POST", body: "{}" }],
        ["/machine/connect", connectRequest("jlf1.gh-1001.x.y")],
        ["/i/abc/def/", { method: "OPTIONS" }],
      ] as Array<[string, RequestInit]>) {
        const res = await call(path, init, override);
        expect(res.status, `${path} with ${JSON.stringify(value)}`).toBe(503);
        expect(((await res.json()) as { error: string }).error).toBe("not_configured");
      }
      const page = await call("/", { headers: NAV }, override);
      expect(page.status).toBe(503);
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(await page.text()).toContain("not configured");
    }
  });

  it("an unlisted id gets the fixed 403 with its own id — and no DO is created", async () => {
    const res = await get("/auth/dev?id=4242&login=stranger", undefined, NAV);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("your GitHub id is 4242");
    expect(cookieFrom(res, "__Host-jlf_session")).toBeUndefined();
    expect(await hasDo("gh-4242")).toBe(false);
  });

  it("a validly signed cookie, pass or token for an unlisted owner is refused before any DO is named", async () => {
    const secret = env.SESSION_SECRET!;
    const cookie = `__Host-jlf_session=${await mintSession(secret, "gh-4242", 0)}`;
    expect((await get("/fleet/state", cookie)).status).toBe(403);
    expect((await post("/fleet/instances/abcdefghijklmnopqrstuv/pass", cookie)).status).toBe(403);
    const ws = await call("/fleet/ws", { headers: { upgrade: "websocket", cookie, origin: ORIGIN } });
    expect(ws.status).toBe(403);
    const token = `jlf1.gh-4242.${"A".repeat(22)}.${"C".repeat(42)}A`; // canonical base64url
    const conn = await call("/machine/connect", connectRequest(token));
    expect(conn.status).toBe(403);
    expect(await conn.text()).toContain("your GitHub id is 4242");
    const { mintPass: mint } = await import("../src/auth");
    const { pass } = await mint(secret, "gh-4242", "abcdefghijklmnopqrstuv", 0);
    expect((await get(`/i/abcdefghijklmnopqrstuv/${pass}/`)).status).toBe(403);
    expect(await hasDo("gh-4242")).toBe(false);
  });

  it("'*' admits any GitHub account", async () => {
    // The DO re-checks with its own env: patch it for this owner too.
    await inPerson("gh-77777", (p) => {
      (p as unknown as { env: object }).env = { ...(p as unknown as { env: object }).env, ALLOWED_GITHUB_IDS: "*" };
    });
    const res = await call("/auth/dev?id=77777&login=anyone", {}, { ALLOWED_GITHUB_IDS: "*" });
    expect(res.status).toBe(302);
    const cookie = cookieFrom(res, "__Host-jlf_session")!;
    const state = await call("/fleet/state", { headers: { cookie } }, { ALLOWED_GITHUB_IDS: "*" });
    expect(state.status).toBe(200);
    expect(((await state.json()) as { login: string }).login).toBe("anyone");
  });

  it("with '*', forged machine tokens store nothing — a refusal writes no schema, no row", async () => {
    // What a DO stores is the observable: the test runtime lists every object it
    // ever instantiated (even one that never touched storage), so
    // \`listDurableObjectIds\` cannot tell "named" from "stored" here. An object
    // that wrote nothing has no tables — and in production is not persisted.
    const open = { ALLOWED_GITHUB_IDS: "*" };
    for (const id of ["9100001", "9100002", "9100003"]) {
      const token = `jlf1.gh-${id}.${randomId(16)}.${randomId(32)}`;
      expect((await call("/machine/connect", connectRequest(token), open)).status).toBe(401);
      expect((await call("/machine/unpair", { method: "POST", headers: { authorization: `Bearer ${token}` } }, open)).status).toBe(401);
      const stored = await inPerson(`gh-${id}`, async (_p, st) => ({
        tables: st.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray(),
        keys: [...(await st.storage.list()).keys()],
        alarm: await st.storage.getAlarm(),
      }));
      expect(stored, id).toEqual({ tables: [], keys: [], alarm: null });
    }
  });

  it("removing an id cuts that person off: Worker routes, the DO's relay and addMachine, and the alarm closes what is open", async () => {
    const who = await signIn("1001");
    const paired = await pair(who);
    const machine = await connect(paired.token);
    const roster = (await openRoster(who.cookie)) as Roster;
    const pass = await mintPass(who, machine.instanceId);
    const removed = { ALLOWED_GITHUB_IDS: "1002" };
    // The Worker refuses before the DO.
    expect((await call("/fleet/state", { headers: { cookie: who.cookie } }, removed)).status).toBe(403);
    expect((await call(`/i/${machine.instanceId}/${pass}/`, {}, removed)).status).toBe(403);
    expect((await call("/machine/connect", connectRequest(paired.token, { instanceId: machine.instanceId, process: "other" }), removed)).status).toBe(403);
    // The DO's own check (defence in depth), with the Worker still admitting.
    await inPerson(who.ownerKey, (p) => {
      (p as unknown as { env: object }).env = { ...(p as unknown as { env: object }).env, ALLOWED_GITHUB_IDS: "1002" };
    });
    const relayed = await get(`/i/${machine.instanceId}/${pass}/`, undefined, { accept: "application/json" });
    expect(relayed.status).toBe(403);
    expect(((await relayed.json()) as { error: string }).error).toBe("not_allowed");
    expect(machine.frames("req")).toHaveLength(0);
    const start = await call("/pair/start", { method: "POST", body: JSON.stringify({ protocol: 1, hostname: "h", secretHash: "A".repeat(43) }) });
    const code = ((await start.json()) as { user_code: string }).user_code;
    expect((await post("/pair/approve", who.cookie, { userCode: code })).status).toBe(403);
    // What is already open dies at the next liveness alarm.
    expect(await runDurableObjectAlarm(env.PERSON.get(env.PERSON.idFromName(who.ownerKey)))).toBe(true);
    expect((await machine.waitClose()).code).toBe(1008);
    expect((await roster.waitClosed()).code).toBe(1008);
  });
});

describe("/auth/dev (local only)", () => {
  it("needs DEV_SIGNIN === '1' and a localhost host", async () => {
    expect((await call("/auth/dev?id=1001", {}, { DEV_SIGNIN: undefined })).status).toBe(404);
    expect((await call("/auth/dev?id=1001", {}, { DEV_SIGNIN: "true" })).status).toBe(404);
    expect((await call("/auth/dev?id=1001", {}, { DEV_SIGNIN: "0" })).status).toBe(404);
    expect((await call("https://fleet.example.com/auth/dev?id=1001")).status).toBe(404);
    expect((await call("http://localhost.evil.example/auth/dev?id=1001")).status).toBe(404);
    expect((await call("http://127.0.0.1/auth/dev?id=1001")).status).toBe(302);
    const ok = await call("/auth/dev?id=1001&next=/pair");
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("/pair");
    expect((await call("/auth/dev?id=abc")).status).toBe(400);
    expect((await call("/auth/dev?id=0")).status).toBe(400);
  });

  it("goes nowhere but a same-origin path", async () => {
    for (const next of ["//evil.example/", "/\\evil.example", "https://evil.example/", "javascript:alert(1)"]) {
      const res = await get(`/auth/dev?id=1001&next=${encodeURIComponent(next)}`);
      expect(res.headers.get("location"), next).toBe("/");
    }
  });
});

describe("the session cookie (§4)", () => {
  it("is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, 30 days", async () => {
    const res = await get("/auth/dev?id=1001");
    const set = res.headers.getSetCookie().find((c) => c.startsWith("__Host-jlf_session="))!;
    const attrs = set.split(";").slice(1).map((a) => a.trim());
    expect(attrs).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Lax", "Path=/", `Max-Age=${SESSION_TTL_S}`]));
    expect(set.toLowerCase()).not.toContain("domain=");
    expect(set).toMatch(/^__Host-jlf_session=v1\.gh-1001\.0\.[0-9]+\.[A-Za-z0-9_-]{43};/);
  });

  it("anything but a valid, unexpired, correctly signed cookie is 401 — naming no DO", async () => {
    const before = (await listDurableObjectIds(env.PERSON)).length;
    const secret = env.SESSION_SECRET!;
    const good = await mintSession(secret, "gh-1001", 0);
    const expired = await mintSession(secret, "gh-1001", 0, nowSeconds() - SESSION_TTL_S - 10);
    const wrongKey = await mintSession("another-secret", "gh-1001", 0);
    const bad = [
      undefined,
      "__Host-jlf_session=",
      "__Host-jlf_session=garbage",
      // The last character (only its spare bits differ for A↔B: non-canonical) and a middle one.
      `__Host-jlf_session=${good.slice(0, -1)}${good.endsWith("A") ? "B" : "A"}`,
      `__Host-jlf_session=${good.slice(0, -10)}${good.at(-10) === "x" ? "y" : "x"}${good.slice(-9)}`,
      `__Host-jlf_session=${good.replace("gh-1001", "gh-1002")}`,
      `__Host-jlf_session=${expired}`,
      `__Host-jlf_session=${wrongKey}`,
      `jlf_session=${good}`,
      `__Host-jlf_session=${good.replace("v1.", "v2.")}`,
    ];
    for (const cookie of bad) {
      const res = await get("/fleet/state", cookie, { accept: "application/json" });
      expect(res.status, String(cookie)).toBe(401);
    }
    expect((await listDurableObjectIds(env.PERSON)).length).toBe(before);
  });
});

describe("CSRF: Origin on proxy routes (§9)", () => {
  it("refuses a non-GET proxy route without this origin — Origin: null included", async () => {
    const who = await signIn("1001");
    for (const origin of [undefined, "null", "https://evil.example", "http://localhost:8787"]) {
      const res = await call("/pair/info", {
        method: "POST",
        headers: { cookie: who.cookie, "content-type": "application/json", ...(origin ? { origin } : {}) },
        body: JSON.stringify({ userCode: "BCDF-GHJK" }),
      });
      expect(res.status, String(origin)).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("bad_origin");
    }
    for (const path of ["/auth/signout", "/fleet/instances/abcdefghijklmnopqrstuv/pass", "/fleet/instances/abcdefghijklmnopqrstuv/name"]) {
      expect((await call(path, { method: "POST", headers: { cookie: who.cookie, origin: "null" } })).status).toBe(403);
    }
    expect((await call("/fleet/machines/abcdefghijklmnopqrstuv", { method: "DELETE", headers: { cookie: who.cookie, origin: "null" } })).status).toBe(403);
    // The roster socket carries cookie authority: same rule on its upgrade.
    const ws = await openRoster(who.cookie, "null");
    expect((ws as Response).status).toBe(403);
    expect(await openRoster(who.cookie)).not.toBeInstanceOf(Response);
  });

  it("cannot be dodged with a percent-encoded path or by any upgrade", async () => {
    const who = await signIn("1001");
    for (const path of ["/fleet/ws", "/fleet/w%73", "/%66leet/ws", "/fleet/%77s"]) {
      for (const origin of [undefined, "https://evil.example", "null"]) {
        const res = await call(path, { headers: { upgrade: "websocket", cookie: who.cookie, ...(origin ? { origin } : {}) } });
        expect(res.status, `${path} ${origin}`).toBe(403);
        expect(res.webSocket).toBeNull();
      }
    }
    const post = await call("/pair/inf%6F", {
      method: "POST",
      headers: { cookie: who.cookie, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ userCode: "BCDF-GHJK" }),
    });
    expect(post.status).toBe(403);
    // The encoded path really does reach the roster handler (so the check above is load-bearing).
    const routed = await call("/fleet/w%73", { headers: { upgrade: "websocket", cookie: who.cookie, origin: ORIGIN } });
    expect(routed.status).toBe(101);
    routed.webSocket!.accept();
    routed.webSocket!.close();
    // An upgrade to any other proxy route is held to the same rule.
    expect((await call("/fleet/state", { headers: { upgrade: "websocket", cookie: who.cookie, origin: "https://evil.example" } })).status).toBe(403);
  });

  it("exempts the CLI endpoints, the machine routes and GETs", async () => {
    expect((await call("/pair/start", { method: "POST", body: JSON.stringify({ protocol: 1, hostname: "h", secretHash: "A".repeat(43) }) })).status).toBe(200);
    expect((await call("/pair/poll", { method: "POST", body: JSON.stringify({ device_code: "x" }) })).status).toBe(400);
    expect((await call("/machine/unpair", { method: "POST" })).status).toBe(401);
    const who = await signIn("1001");
    expect((await get("/fleet/state", who.cookie)).status).toBe(200);
  });
});

describe("sign-out (§3)", () => {
  it("clears the cookie; 'everywhere' bumps the epoch so every older cookie fails", async () => {
    const who = await signIn("1001");
    const plain = await post("/auth/signout", who.cookie);
    expect(plain.status).toBe(200);
    const cleared = plain.headers.getSetCookie().find((c) => c.startsWith("__Host-jlf_session="))!;
    expect(cleared).toContain("Max-Age=0");
    // A plain sign-out only drops this browser's cookie.
    expect((await get("/fleet/state", who.cookie)).status).toBe(200);
    const other = await signIn("1001");
    expect((await post("/auth/signout", other.cookie, { everywhere: true })).status).toBe(200);
    expect((await get("/fleet/state", who.cookie)).status).toBe(401);
    expect((await get("/fleet/state", other.cookie)).status).toBe(401);
    const again = await signIn("1001");
    expect(again.cookie).toMatch(/v1\.gh-1001\.1\./);
    expect((await get("/fleet/state", again.cookie)).status).toBe(200);
  });
});

describe("GitHub OAuth (§3), mocked", () => {
  function mockGitHub(user: Record<string, unknown>, seen: { tokenBody?: string; userHeaders?: Headers } = {}) {
    network.use(
      http.post("https://github.com/login/oauth/access_token", async ({ request }) => {
        seen.tokenBody = await request.text();
        return HttpResponse.json({ access_token: "gho_test", token_type: "bearer", scope: "" });
      }),
      http.get("https://api.github.com/user", ({ request }) => {
        seen.userHeaders = new Headers(request.headers);
        return HttpResponse.json(user);
      }),
    );
    return seen;
  }

  async function start(next = "/pair") {
    const res = await get(`/auth/github?next=${encodeURIComponent(next)}`);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    const oauth = cookieFrom(res, "__Host-jlf_oauth")!;
    return { res, location, oauth, state: location.searchParams.get("state")! };
  }

  it("redirects to GitHub with a random state in a __Host- cookie, no scopes", async () => {
    const { res, location, state } = await start();
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("test-client-id");
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/github/callback`);
    expect(location.searchParams.has("scope")).toBe(false);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const set = res.headers.getSetCookie().find((c) => c.startsWith("__Host-jlf_oauth="))!;
    expect(set).toContain(`__Host-jlf_oauth=${state}.%2Fpair;`);
    expect(set).toMatch(/HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600/);
    // A second start gets a different state.
    expect((await start()).state).not.toBe(state);
  });

  it("signs a listed account in, discards the GitHub token, and lands on next", async () => {
    const seen = mockGitHub({ id: 1001, login: "joshua", avatar_url: "https://avatars.githubusercontent.com/u/1001" });
    const { oauth, state } = await start("/pair");
    const res = await get(`/auth/github/callback?code=c0de&state=${state}`, oauth);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/pair");
    const cookie = cookieFrom(res, "__Host-jlf_session")!;
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-jlf_oauth=;") && c.includes("Max-Age=0"))).toBe(true);
    expect(seen.userHeaders!.get("authorization")).toBe("Bearer gho_test");
    expect(seen.userHeaders!.get("user-agent")).toBeTruthy();
    expect(seen.tokenBody).toContain("code=c0de");
    const state2 = (await (await get("/fleet/state", cookie)).json()) as { login: string; avatar: string };
    expect(state2.login).toBe("joshua");
    expect(state2.avatar).toBe("https://avatars.githubusercontent.com/u/1001");
    const stored = await inPerson("gh-1001", (_p, st) => st.storage.sql.exec("SELECT k, v FROM profile").toArray());
    expect(JSON.stringify(stored)).not.toContain("gho_test");
  });

  it("refuses a state mismatch or a missing state cookie", async () => {
    // 1003 signs in nowhere else in this file (DO ids outlive \`reset()\`).
    mockGitHub({ id: 1003, login: "joshua" });
    const { oauth } = await start();
    expect((await get(`/auth/github/callback?code=c&state=other`, oauth)).status).toBe(400);
    const { state } = await start();
    expect((await get(`/auth/github/callback?code=c&state=${state}`)).status).toBe(400);
    expect(await hasDo("gh-1003")).toBe(false);
  });

  it("sends an unlisted account to the fixed 403 page without creating a DO", async () => {
    mockGitHub({ id: 5150, login: "stranger" });
    const { oauth, state } = await start();
    const res = await get(`/auth/github/callback?code=c&state=${state}`, oauth, NAV);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("your GitHub id is 5150");
    expect(cookieFrom(res, "__Host-jlf_session")).toBeUndefined();
    expect(await hasDo("gh-5150")).toBe(false);
  });

  it("keeps next same-origin (//x and /\\x become /)", async () => {
    mockGitHub({ id: 1001, login: "joshua" });
    for (const next of ["//evil.example", "/\\evil.example"]) {
      const { oauth, state } = await start(next);
      const res = await get(`/auth/github/callback?code=c&state=${state}`, oauth);
      expect(res.headers.get("location"), next).toBe("/");
    }
  });

  it("answers 502 when GitHub fails, with a sign-in link but no automatic retry", async () => {
    network.use(http.post("https://github.com/login/oauth/access_token", () => HttpResponse.json({ error: "bad_verification_code" })));
    const { oauth, state } = await start();
    const res = await get(`/auth/github/callback?code=c&state=${state}`, oauth, { accept: "text/html" });
    expect(res.status).toBe(502);
    const html = await res.text();
    expect(html).toContain("Try signing in again");
    expect(html).not.toContain("busy.js");
  });

  it("retries a 5xx from GitHub's token endpoint with its own User-Agent, then signs in", async () => {
    let calls = 0;
    const agents: string[] = [];
    network.use(
      http.post("https://github.com/login/oauth/access_token", ({ request }) => {
        calls++;
        agents.push(request.headers.get("user-agent") ?? "");
        if (calls === 1) return new HttpResponse(null, { status: 503, headers: { "retry-after": "0" } });
        return HttpResponse.json({ access_token: "gho_test", token_type: "bearer", scope: "" });
      }),
      http.get("https://api.github.com/user", () => HttpResponse.json({ id: 1001, login: "octo" })),
    );
    const { oauth, state } = await start();
    const res = await get(`/auth/github/callback?code=c&state=${state}`, oauth);
    expect(res.status).toBe(302);
    expect(calls).toBe(2);
    expect(agents.every((a) => a.startsWith("jlcode-fleet-proxy"))).toBe(true);
  });

  it("words GitHub's Retry-After as seconds or minutes, or a few minutes without one", () => {
    expect(githubBusyText(300)).toContain("about 5 minutes");
    expect(githubBusyText(30)).toContain("about 30 seconds");
    expect(githubBusyText(undefined)).toContain("a few minutes");
  });

  it("does not retry a 429: one call, a 503 page saying to wait, and a fresh sign-in link", async () => {
    let calls = 0;
    network.use(http.post("https://github.com/login/oauth/access_token", () => { calls++; return new HttpResponse("slow down", { status: 429, headers: { "retry-after": "60" } }); }));
    const { oauth, state } = await start("/?i=abc");
    const res = await get(`/auth/github/callback?code=c&state=${state}`, oauth, { accept: "text/html" });
    expect(res.status).toBe(503);
    expect(calls).toBe(1);
    const html = await res.text();
    expect(html).toContain("GitHub is limiting sign-ins");
    expect(html).toContain("about 60 seconds");
    // GitHub's 60 s plus the 20 s margin, then a fresh sign-in by itself.
    expect(html).toContain(`<p id="countdown" data-wait="80" data-href="/auth/github?next=%2F%3Fi%3Dabc"></p><script src="/busy.js"></script>`);
    expect(html).toContain(`href="/auth/github?next=%2F%3Fi%3Dabc"`);
  });

  it("answers 503 while the OAuth app is not configured", async () => {
    expect((await call("/auth/github", {}, { GITHUB_CLIENT_ID: undefined })).status).toBe(503);
  });
});
