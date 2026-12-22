/**
 * The URL names the conversation; a pasted link opens it (X-50(1), D-115).
 *
 * `?session=` addressed a *live session* — the one identifier that cannot
 * survive a restart — and only `focus()` wrote it, so a history peek left the
 * previous thread's link in the bar. A link now carries the **conversation**
 * (`?c=<convId>`, a sub-agent's `root~agent` included), written by whatever the
 * main pane shows, and on load it resolves to a live session already on that
 * conversation or else to a read-only peek of it, exactly as clicking it in
 * history does. A link that cannot be honoured **says so**: falling back to
 * `sessions[0]` in silence is what turned a dead link into a wrong-thread bug.
 *
 * Pure, so the rules are Tier-0 tested; `App.tsx` supplies the browser facts.
 */
import type { ConversationRow, LoadedConversation } from "./api";

/** The link's parameter: a conversation id. Short because it is pasted. */
export const LINK_PARAM = "c";
/** The old parameter: a live session id. Still honoured on load when it names a
 *  live session, so a link from before this change is not broken for nothing. */
export const LEGACY_PARAM = "session";

/** The shape every conversation id has — `newId`'s `<prefix>_<hex>`, older ids
 *  included — with at most one `~agent` part (D-88). Checked before the id goes
 *  near a request: a pasted link is a stranger's string, and the store builds a
 *  file path from it (H-38). */
const ID_PART = /^[A-Za-z0-9_-]+$/;
export function isConversationId(id: string): boolean {
  const parts = id.split("~");
  return parts.length <= 2 && parts.every((p) => ID_PART.test(p));
}

/** Enough of a live session to match a link against: the roster's view. */
export interface LiveSessionRef {
  id: string;
  conversationId: string | null;
}

export type LinkResolution =
  /** A live session already holds it (or a legacy link named one): focus it. */
  | { t: "focus"; sessionId: string }
  /** Not live here: open a read-only peek; the first send makes it live. */
  | { t: "peek"; conversationId: string }
  /** The link cannot be honoured; fall back, and show `notice`. */
  | { t: "miss"; notice: string }
  /** No link at all: the ordinary first-load pick. */
  | { t: "none" };

/** Ends every miss notice: the pane the reader lands on is *not* the link's. */
const FALLBACK = "This is a different thread.";

/**
 * What a page load's URL asks for, given the live roster.
 *
 * A conversation link focuses a live session on that conversation when there
 * is one — after a restart that is the reopened session on the same thread
 * (X-66), since session ids are new but conversation ids are not — and
 * otherwise asks for a peek; whether the peek can load is the server's call
 * (`peekRowFor`). A legacy `?session=` link is honoured only while it still
 * names a live session: there is no way back from a session id to a
 * conversation, so a miss can only say it is gone.
 */
export function resolveLink(search: string, live: readonly LiveSessionRef[]): LinkResolution {
  const params = new URLSearchParams(search);
  const conv = params.get(LINK_PARAM);
  if (conv !== null) {
    if (!isConversationId(conv)) return { t: "miss", notice: `That link does not name a conversation (“${conv}”). ${FALLBACK}` };
    const holder = live.find((s) => s.conversationId === conv);
    return holder ? { t: "focus", sessionId: holder.id } : { t: "peek", conversationId: conv };
  }
  const session = params.get(LEGACY_PARAM);
  if (session !== null) {
    if (live.some((s) => s.id === session)) return { t: "focus", sessionId: session };
    return {
      t: "miss",
      notice: `That link named a live session (${session}) that is gone — session links do not survive a restart. ${FALLBACK}`,
    };
  }
  return { t: "none" };
}

/**
 * Whether a linked conversation's failed load means the link is dead. Only the
 * server's "no such conversation" (404) does: a 5xx or a dropped connection is
 * a failure worth retrying, so the peek stays up with its error and the bar
 * keeps the link — turning it into a miss would replace the link with the
 * fallback's, and a reload could no longer try again. `status` is undefined
 * for a network failure (no response at all).
 */
export function isDeadLink(status: number | undefined): boolean {
  return status === 404;
}

/** The focused session as the last render saw it — what a reconnect needs to
 *  find it again once its id has gone. */
export interface FocusView {
  id: string | null;
  /** Its conversation, once known. */
  conversationId: string | null;
  /** A thread never typed into: its tree loaded and holds nothing — nothing
   *  typed, so nothing to restore. */
  blank: boolean;
}

/** What a reconnect does about a vanished focus: a first load's outcomes, plus
 *  one for a peek in view — the focus behind it moves to a fallback, the peek
 *  stays, and `notice` waits on the fallback for when the peek closes. */
export type RelinkResolution =
  | { t: "focus"; sessionId: string }
  /** `notice` waits for the peek to close without a send (R4): the fallback
   *  under it is a different thread. */
  | { t: "peek"; conversationId: string; notice: string }
  | { t: "miss"; notice: string }
  | { t: "behind-peek"; notice: string };

/** The thread in view did not come back with the restart (a restore that
 *  failed, D-114(f), or another folder's thread, D-114(h)). */
function notBackNotice(focus: FocusView): string {
  return focus.conversationId
    ? `The thread you had open (${focus.conversationId}) did not come back after the restart; it is still in history. ${FALLBACK}`
    : `The session you had open (${focus.id}) did not come back after the restart. ${FALLBACK}`;
}

/**
 * What a roster frame **after** the first one should do about a focused
 * session that is not in it (X-50(1) with X-66). A server restart reconnects
 * the bus with a roster of *new* session ids — the reopened threads — so the
 * focused one has vanished, and left to `nextFocus` the pane would slide to
 * `ids[0]`, a different thread, in silence, and the URL effect would then
 * overwrite the link that named it.
 *
 * The thread to look for is the **focused session's own conversation**, never
 * the bar: with a peek up the bar names the *peek* (the URL follows the pane),
 * and even without one it agrees only once the URL effect has run (review R2,
 * R3). So:
 *
 * - a live session on the focused conversation → focus it (behind any peek);
 * - a blank thread (never typed into) → nothing: nothing was lost, and a notice
 *   would be a false alarm after every routine restart (`nextFocus` falls back);
 * - a peek up → `behind-peek`: the focus behind it falls back, and the notice
 *   is waiting there for when the peek closes — otherwise closing it would show
 *   a different thread in silence, spec point 3's bug through another door;
 * - otherwise → a peek of the focused thread, as a first load opens a link,
 *   carrying the same notice for if it is closed without a send (R4). A load
 *   that 404s closes the peek and says so (`reopenMissNotice`); any other
 *   failure keeps the peek, with its error, so a reload can retry. With no
 *   conversation known at all, a miss that says the session is gone.
 *
 * Null also when nothing is focused, the focus is still live, or it is a
 * promotion that has not arrived yet (D-85a).
 */
export function relinkOnRoster(
  focus: FocusView,
  pending: string | null,
  peekUp: boolean,
  live: readonly LiveSessionRef[],
): RelinkResolution | null {
  const { id, conversationId, blank } = focus;
  if (!id || id === pending || live.some((s) => s.id === id)) return null;
  const holder = conversationId ? live.find((s) => s.conversationId === conversationId) : undefined;
  if (holder) return { t: "focus", sessionId: holder.id };
  if (blank) return null;
  if (peekUp) return { t: "behind-peek", notice: notBackNotice(focus) };
  const notice = notBackNotice(focus);
  return conversationId ? { t: "peek", conversationId, notice } : { t: "miss", notice };
}

/** A restart's peek of the thread you had open, refused by the server (404). */
export function reopenMissNotice(id: string, message: string): string {
  return `The thread you had open (${id}) could not be reopened after the restart: ${message}. ${FALLBACK}`;
}

/** A notice waiting for a pane to land on (R4). `target` is the conversation
 *  of the fallback it describes — a conversation, not a session, because a
 *  second restart renames every session but not the thread — or null for
 *  "whatever is focused first" (a session still being created). */
export interface WaitingNotice {
  notice: string;
  target: string | null;
}

/**
 * What to do with the waiting notice, given what the pane shows (R4):
 *
 * - a peek covers the pane → wait; it lands when the peek closes;
 * - nothing focused yet, or its slice has not arrived → wait (the
 *   auto-created session is on its way);
 * - the reader has moved to a different thread than the fallback it was
 *   written for → drop it: they chose where they are, and "this is a
 *   different thread" would be wrong there;
 * - otherwise → apply it to the focused pane.
 *
 * A promotion (the reader sent from the peek, or opened it live) clears it in
 * `App.tsx` — they are on the thread they wanted. Roster frames never touch it.
 */
export function waitingNoticeStep(
  waiting: WaitingNotice | null,
  view: { peekUp: boolean; focusedId: string | null; focusedConversationId: string | null; focusedReady: boolean },
): { t: "idle" } | { t: "wait" } | { t: "drop" } | { t: "apply"; id: string; notice: string } {
  if (!waiting) return { t: "idle" };
  if (view.peekUp || !view.focusedId || !view.focusedReady) return { t: "wait" };
  if (waiting.target !== null) {
    if (view.focusedConversationId === null) return { t: "wait" };
    if (view.focusedConversationId !== waiting.target) return { t: "drop" };
  }
  return { t: "apply", id: view.focusedId, notice: waiting.notice };
}

/** What to say when a linked conversation's load failed (`message` is the
 *  server's answer, e.g. "no such conversation"). */
export function loadMissNotice(id: string, message: string): string {
  return `That link's conversation (${id}) could not be opened: ${message}. ${FALLBACK}`;
}

/**
 * The history row a linked peek shows, built from what `GET /conversation/:id`
 * returned — the thread need not be in the history list in view (another
 * folder's, or simply not loaded). A sub-agent is titled the way its history
 * row is (`<root> › <agent>`). A deleted thread (masked, X-12b) is a miss: the
 * person removed it from view, and a link must not quietly bring it back.
 */
export function peekRowFor(id: string, conv: LoadedConversation): { row: ConversationRow } | { notice: string } {
  if (conv.row?.deleted) return { notice: `That link's conversation (${id}) was deleted. ${FALLBACK}` };
  const [rootId, agentId] = id.split("~") as [string, string | undefined];
  const rootTitle = conv.row?.title;
  const title =
    agentId === undefined
      ? conv.title ?? rootTitle
      : `${rootTitle || rootId.slice(0, 12)} › ${conv.title ?? agentId}`;
  return {
    row: {
      id,
      workingDir: conv.row?.workingDir ?? "",
      createdAt: conv.row?.createdAt ?? "",
      ...(title !== undefined ? { title } : {}),
      // Only a root nests agents; a sub-agent's peek is reached through its root.
      ...(agentId === undefined && conv.row?.agents ? { agents: true } : {}),
    },
  };
}

/** What the main pane shows, as the URL needs it. */
export interface PaneView {
  /** The peek's conversation, when a peek is up — it is what is in view. */
  peekId: string | null;
  focusedId: string | null;
  /** The focused session's conversation, once known. */
  focusedConversationId: string | null;
}

export type Link = { param: typeof LINK_PARAM | typeof LEGACY_PARAM; id: string };

/**
 * The link for what is in view: a peek's conversation, else the focused
 * session's conversation, else — a session whose conversation is not known yet
 * — its session id, the best there is until the conversation arrives and this
 * is asked again. Nothing in view writes nothing, so a load does not wipe the
 * link it is still resolving.
 */
export function linkFor(view: PaneView): Link | null {
  if (view.peekId) return { param: LINK_PARAM, id: view.peekId };
  if (!view.focusedId) return null;
  if (view.focusedConversationId) return { param: LINK_PARAM, id: view.focusedConversationId };
  return { param: LEGACY_PARAM, id: view.focusedId };
}

/** `href` with `link` written into it (and the other parameter dropped), or
 *  null when it already says exactly that — so an unchanged view does not
 *  rewrite the history entry on every render. */
export function withLink(href: string, link: Link): string | null {
  const url = new URL(href);
  const other = link.param === LINK_PARAM ? LEGACY_PARAM : LINK_PARAM;
  if (url.searchParams.get(link.param) === link.id && !url.searchParams.has(other)) return null;
  url.searchParams.set(link.param, link.id);
  url.searchParams.delete(other);
  return url.toString();
}

/** Put `href` in the address bar without navigating; false if refused. Older
 *  engines throw on `replaceState` in an opaque-origin (sandboxed) document, as
 *  JLCode is under the fleet relay (X-05a) — that costs only the address-bar
 *  link, never the render that asked for it. */
export function replaceUrl(href: string, history: Pick<History, "replaceState"> = window.history): boolean {
  try {
    history.replaceState({}, "", href);
    return true;
  } catch {
    return false;
  }
}
