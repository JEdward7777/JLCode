/**
 * X-50(1) — the URL names the conversation; a pasted link opens it (D-115).
 *
 * `web/src/conversation-link.ts` is the pure core: what a page load's link
 * resolves to against the live roster, the row a linked peek shows, and the
 * link written for whatever the pane shows. The rule every miss case guards:
 * a link that cannot be honoured says so — the old fallback to `sessions[0]`
 * opened a different thread in silence and looked like it worked.
 */
import { describe, it, expect } from "vitest";
import {
  isConversationId,
  isDeadLink,
  relinkOnRoster,
  reopenMissNotice,
  waitingNoticeStep,
  type WaitingNotice,
  linkFor,
  loadMissNotice,
  peekRowFor,
  resolveLink,
  withLink,
  replaceUrl,
  type LiveSessionRef,
} from "../web/src/conversation-link";
import type { LoadedConversation } from "../web/src/api";

const live: LiveSessionRef[] = [
  { id: "sess_a", conversationId: "conv_a" },
  { id: "sess_b", conversationId: "conv_b" },
  { id: "sess_sub", conversationId: "conv_b~ag_1" },
  { id: "sess_fresh", conversationId: null },
];

describe("resolveLink — what a loaded link asks for", () => {
  it("focuses a live session already on the linked conversation", () => {
    expect(resolveLink("?c=conv_b", live)).toEqual({ t: "focus", sessionId: "sess_b" });
  });

  it("focuses a live sub-agent by its `root~agent` id", () => {
    expect(resolveLink("?c=conv_b~ag_1", live)).toEqual({ t: "focus", sessionId: "sess_sub" });
    // …and the percent-encoded form the URL bar writes reads the same.
    expect(resolveLink("?c=conv_b%7Eag_1", live)).toEqual({ t: "focus", sessionId: "sess_sub" });
  });

  it("peeks a conversation no live session holds — in history or not", () => {
    expect(resolveLink("?c=conv_old", live)).toEqual({ t: "peek", conversationId: "conv_old" });
  });

  it("peeks a sub-agent that is not live, like clicking it in history", () => {
    expect(resolveLink("?c=conv_old~ag_2", live)).toEqual({ t: "peek", conversationId: "conv_old~ag_2" });
    // Its root being live does not make the agent live.
    expect(resolveLink("?c=conv_a~ag_9", live)).toEqual({ t: "peek", conversationId: "conv_a~ag_9" });
  });

  it("lands on the reopened session after a restart (X-66): session ids change, conversation ids do not", () => {
    const afterRestart: LiveSessionRef[] = [{ id: "sess_new", conversationId: "conv_a" }];
    expect(resolveLink("?c=conv_a", afterRestart)).toEqual({ t: "focus", sessionId: "sess_new" });
  });

  it("refuses a malformed id before it goes near a request, and says so", () => {
    for (const bad of ["../../etc", "a~b~c", "", "conv a", "conv%2F..%2Fx"]) {
      const got = resolveLink(`?c=${encodeURIComponent(bad)}`, live);
      expect(got.t).toBe("miss");
      if (got.t === "miss") expect(got.notice).toMatch(/different thread/);
    }
  });

  it("honours a legacy `?session=` link that still names a live session", () => {
    expect(resolveLink("?session=sess_a", live)).toEqual({ t: "focus", sessionId: "sess_a" });
  });

  it("says a legacy `?session=` link is gone rather than landing on sessions[0]", () => {
    const got = resolveLink("?session=sess_dead", live);
    expect(got.t).toBe("miss");
    if (got.t === "miss") {
      expect(got.notice).toContain("sess_dead");
      expect(got.notice).toMatch(/different thread/);
    }
  });

  it("prefers the conversation when both parameters are present", () => {
    expect(resolveLink("?session=sess_a&c=conv_b", live)).toEqual({ t: "focus", sessionId: "sess_b" });
  });

  it("asks for nothing without a link", () => {
    expect(resolveLink("", live)).toEqual({ t: "none" });
    expect(resolveLink("?other=1", [])).toEqual({ t: "none" });
  });

  it("a conversation link with an empty roster still peeks", () => {
    expect(resolveLink("?c=conv_a", [])).toEqual({ t: "peek", conversationId: "conv_a" });
  });
});

describe("isConversationId", () => {
  it("accepts the shapes ids have, a sub-agent's included", () => {
    expect(isConversationId("conv_0123abcd")).toBe(true);
    expect(isConversationId("conv_0123abcd~ag_99ff")).toBe(true);
    expect(isConversationId("3f2c1d9e-aaaa-bbbb-cccc-1234567890ab")).toBe(true);
  });
  it("rejects anything a file path could be built from", () => {
    expect(isConversationId("../x")).toBe(false);
    expect(isConversationId("a/b")).toBe(false);
    expect(isConversationId("a~")).toBe(false);
  });
});

describe("peekRowFor — the header a linked peek shows", () => {
  const base: LoadedConversation = { id: "conv_a", activeLeaf: null, entries: [] };

  it("takes the root's row: its folder, date and title", () => {
    const got = peekRowFor("conv_a", {
      ...base,
      title: "Fix the parser",
      row: { id: "conv_a", workingDir: "/w/other", createdAt: "2026-12-01T00:00:00Z", title: "Fix the parser", agents: true, deleted: false },
    });
    expect(got).toEqual({
      row: { id: "conv_a", workingDir: "/w/other", createdAt: "2026-12-01T00:00:00Z", title: "Fix the parser", agents: true },
    });
  });

  it("titles a sub-agent the way its history row is: `<root> › <agent>`", () => {
    const got = peekRowFor("conv_a~ag_1", {
      ...base,
      id: "conv_a~ag_1",
      title: "researcher",
      row: { id: "conv_a", workingDir: "/w", createdAt: "t", title: "Fix the parser", agents: true, deleted: false },
    });
    expect(got).toEqual({ row: { id: "conv_a~ag_1", workingDir: "/w", createdAt: "t", title: "Fix the parser › researcher" } });
  });

  it("falls back to the root's short id when the root has no title yet", () => {
    const got = peekRowFor("conv_0123456789ab~ag_1", {
      ...base,
      row: { id: "conv_0123456789ab", workingDir: "/w", createdAt: "t", deleted: false },
    });
    expect("row" in got && got.row.title).toBe("conv_0123456 › ag_1");
  });

  it("survives a thread with no index row", () => {
    expect(peekRowFor("conv_a", base)).toEqual({ row: { id: "conv_a", workingDir: "", createdAt: "" } });
  });

  it("treats a deleted thread as a miss, and says so", () => {
    const got = peekRowFor("conv_a", { ...base, row: { id: "conv_a", workingDir: "/w", createdAt: "t", deleted: true } });
    expect(got).toEqual({ notice: expect.stringMatching(/conv_a.*deleted.*different thread/) });
  });

  it("names the id and the server's reason when the load fails", () => {
    expect(loadMissNotice("conv_zz", "no such conversation")).toMatch(/conv_zz.*no such conversation.*different thread/);
  });
});

describe("linkFor + withLink — the URL follows the pane", () => {
  const href = "http://127.0.0.1:7000/";

  it("writes the focused session's conversation", () => {
    const link = linkFor({ peekId: null, focusedId: "sess_a", focusedConversationId: "conv_a" });
    expect(link).toEqual({ param: "c", id: "conv_a" });
    expect(withLink(href, link!)).toBe("http://127.0.0.1:7000/?c=conv_a");
  });

  it("writes the peeked conversation over the focused one — a sub-agent's included", () => {
    expect(linkFor({ peekId: "conv_old", focusedId: "sess_a", focusedConversationId: "conv_a" })).toEqual({ param: "c", id: "conv_old" });
    const link = linkFor({ peekId: "conv_old~ag_1", focusedId: "sess_a", focusedConversationId: "conv_a" })!;
    const url = new URL(withLink(href, link)!);
    expect(url.searchParams.get("c")).toBe("conv_old~ag_1");
  });

  it("writes the session id until a fresh session has a conversation, then the conversation", () => {
    const before = linkFor({ peekId: null, focusedId: "sess_new", focusedConversationId: null })!;
    expect(before).toEqual({ param: "session", id: "sess_new" });
    const first = withLink(href, before)!;
    expect(first).toBe("http://127.0.0.1:7000/?session=sess_new");
    const after = linkFor({ peekId: null, focusedId: "sess_new", focusedConversationId: "conv_new" })!;
    // The legacy parameter goes: one link, never two that could disagree.
    expect(withLink(first, after)).toBe("http://127.0.0.1:7000/?c=conv_new");
  });

  it("writes nothing while nothing is in view, so a load keeps the link it is resolving", () => {
    expect(linkFor({ peekId: null, focusedId: null, focusedConversationId: null })).toBeNull();
  });

  it("does not rewrite an unchanged URL, and keeps unrelated parameters", () => {
    expect(withLink("http://h/?c=conv_a", { param: "c", id: "conv_a" })).toBeNull();
    expect(withLink("http://h/?x=1&session=s", { param: "c", id: "conv_a" })).toBe("http://h/?x=1&c=conv_a");
  });

  it("keeps the path a prefix mount gave the page (X-05a)", () => {
    expect(withLink("https://p.example/i/abc/pass/?c=old", { param: "c", id: "conv_a" })).toBe(
      "https://p.example/i/abc/pass/?c=conv_a",
    );
  });

  it("a replaceState that throws is caught — only the address-bar link is lost (X-05a)", () => {
    const calls: string[] = [];
    expect(replaceUrl("http://h/?c=a", { replaceState: (_s, _t, u) => void calls.push(String(u)) })).toBe(true);
    expect(calls).toEqual(["http://h/?c=a"]);
    const refusing = {
      replaceState: () => {
        throw new DOMException("opaque origin", "SecurityError");
      },
    };
    expect(replaceUrl("http://h/?c=b", refusing)).toBe(false);
  });
});

/**
 * Review R1 must-fix: a tab open across a restart. The bus reconnects with a
 * roster of new session ids, the focused one is gone, and `nextFocus` alone
 * slid the pane to `ids[0]` — a different thread, silently — after which the
 * URL effect overwrote the link that named the right one.
 */
describe("relinkOnRoster — a later roster frame finds a vanished focus again", () => {
  const reopened: LiveSessionRef[] = [
    { id: "sess_root2", conversationId: "conv_root" },
    { id: "sess_agent2", conversationId: "conv_root~ag_1" },
  ];
  const on = (id: string | null, conversationId: string | null, blank = false) => ({ id, conversationId, blank });

  it("lands a sub-agent's tab on its reopened session, not ids[0]", () => {
    expect(relinkOnRoster(on("sess_agent1", "conv_root~ag_1"), null, false, reopened)).toEqual({
      t: "focus",
      sessionId: "sess_agent2",
    });
  });

  // Review R2 must-fix: with a peek up the bar names the *peek*, so resolving
  // the bar answered for the wrong thread and the focus behind it slid to ids[0].
  it("finds the focused thread by its own conversation while a peek owns the bar", () => {
    expect(relinkOnRoster(on("sess_agent1", "conv_root~ag_1"), null, true, reopened)).toEqual({
      t: "focus",
      sessionId: "sess_agent2",
    });
  });

  // Review R3 must-fix: falling back *quietly* behind the peek meant closing it
  // showed a different thread in silence.
  it("says so behind a peek when the focused thread did not come back — the notice waits for the peek to close", () => {
    const got = relinkOnRoster(on("sess_gone", "conv_other"), null, true, reopened);
    expect(got).toEqual({ t: "behind-peek", notice: expect.stringMatching(/conv_other.*did not come back.*different thread/) });
  });

  it("says nothing behind a peek about a blank thread either", () => {
    expect(relinkOnRoster(on("sess_fresh", "conv_fresh", true), null, true, reopened)).toBeNull();
  });

  // From the focused thread itself, not a re-read of the bar (review R3 nit):
  // the two agree only once the URL effect has run.
  it("peeks the focused thread when it did not come back live and nothing is over it", () => {
    // …carrying a notice for if it is closed without a send (review R4): the
    // fallback under it is a different thread.
    expect(relinkOnRoster(on("sess_gone", "conv_other"), null, false, reopened)).toEqual({
      t: "peek",
      conversationId: "conv_other",
      notice: expect.stringMatching(/conv_other.*did not come back.*different thread/),
    });
  });

  it("says nothing about a blank thread (never typed into): it had no file, so nothing was lost", () => {
    expect(relinkOnRoster(on("sess_fresh", "conv_fresh", true), null, false, reopened)).toBeNull();
  });

  it("says the session is gone when its conversation was never known", () => {
    const got = relinkOnRoster(on("sess_gone", null), null, false, reopened);
    expect(got).toEqual({ t: "miss", notice: expect.stringMatching(/sess_gone.*did not come back.*different thread/) });
  });

  it("leaves a focus that is still live alone — a reconnect without a restart", () => {
    expect(relinkOnRoster(on("sess_root2", "conv_root"), null, false, reopened)).toBeNull();
  });

  it("leaves a pending promotion alone: not gone, not here yet (D-85a)", () => {
    expect(relinkOnRoster(on("sess_new", "conv_root"), "sess_new", false, reopened)).toBeNull();
  });

  it("has nothing to do with nothing focused", () => {
    expect(relinkOnRoster(on(null, null), null, false, reopened)).toBeNull();
  });

});

describe("isDeadLink — only a 404 turns a linked peek into a miss", () => {
  it("a 404 is a dead link", () => {
    expect(isDeadLink(404)).toBe(true);
  });
  it("a server error or a dropped connection is worth retrying, so the link stays", () => {
    expect(isDeadLink(500)).toBe(false);
    expect(isDeadLink(503)).toBe(false);
    expect(isDeadLink(undefined)).toBe(false);
  });
});

describe("reopenMissNotice — a restart's 404 says it in restart words", () => {
  it("names the thread you had open, not 'that link'", () => {
    const n = reopenMissNotice("conv_a", "no such conversation");
    expect(n).toMatch(/thread you had open \(conv_a\).*reopened.*no such conversation.*different thread/);
    expect(n).not.toMatch(/link/);
  });
});

/**
 * Review R4: one waiting-notice slot outside the slices. Every miss writes it;
 * it lands on the pane once nothing covers it; a promotion clears it (App);
 * roster frames never touch it — which is what lets it survive a second restart.
 */
describe("waitingNoticeStep — when the waiting notice lands", () => {
  const w: WaitingNotice = { notice: "N", target: "conv_a" };
  const view = (o: Partial<Parameters<typeof waitingNoticeStep>[1]> = {}) => ({
    peekUp: false,
    focusedId: "sess_a",
    focusedConversationId: "conv_a",
    focusedReady: true,
    ...o,
  });

  it("does nothing with nothing waiting", () => {
    expect(waitingNoticeStep(null, view())).toEqual({ t: "idle" });
  });

  it("applies at once when nothing covers the fallback", () => {
    expect(waitingNoticeStep(w, view())).toEqual({ t: "apply", id: "sess_a", notice: "N" });
  });

  it("waits while a peek covers the pane, and applies when it closes", () => {
    expect(waitingNoticeStep(w, view({ peekUp: true }))).toEqual({ t: "wait" });
    expect(waitingNoticeStep(w, view({ peekUp: false }))).toEqual({ t: "apply", id: "sess_a", notice: "N" });
  });

  it("waits for the auto-created session, then lands on whatever is focused first", () => {
    const anyPane: WaitingNotice = { notice: "N", target: null };
    expect(waitingNoticeStep(anyPane, view({ focusedId: null, focusedConversationId: null, focusedReady: false }))).toEqual({ t: "wait" });
    expect(waitingNoticeStep(anyPane, view({ focusedId: "sess_new", focusedReady: false }))).toEqual({ t: "wait" });
    expect(waitingNoticeStep(anyPane, view({ focusedId: "sess_new", focusedConversationId: "conv_new" }))).toEqual({
      t: "apply",
      id: "sess_new",
      notice: "N",
    });
  });

  it("drops it when the reader chose a different thread — 'this is a different thread' would be wrong there", () => {
    expect(waitingNoticeStep(w, view({ focusedId: "sess_b", focusedConversationId: "conv_b" }))).toEqual({ t: "drop" });
  });

  it("survives a second roster (a second restart): addressed by thread, so a renamed session still takes it", () => {
    // First restart: fallback sess_a1 on conv_a, peek up. Second restart: the
    // focus is found again as sess_a2 — same thread — and the peek closes.
    expect(waitingNoticeStep(w, view({ peekUp: true, focusedId: "sess_a1" }))).toEqual({ t: "wait" });
    expect(waitingNoticeStep(w, view({ peekUp: true, focusedId: "sess_a2" }))).toEqual({ t: "wait" });
    expect(waitingNoticeStep(w, view({ focusedId: "sess_a2" }))).toEqual({ t: "apply", id: "sess_a2", notice: "N" });
  });
});
