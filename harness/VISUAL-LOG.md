# JLCode — Visual Verification Log

Tests catch regressions, but a test with more mocks than target code can pass
while the real thing is broken or ugly. So for anything with a rendered surface
(the browser frontend, §11), we **look at it in a real browser at least once**
per slice and record it here — what we loaded, what we confirmed with our own
eyes, and a screenshot. This complements the automated tests; it does not
replace them.

## How the peeks are driven — use the tool

**`harness/peek/peek.mjs` is the recipe. Don't hand-roll it again.** (Joshua's
call, 2026-08-06: this used to be prose here, so every slice rebuilt the same
three throwaway scripts from scratch.) No extra deps — Node's global `fetch` +
`WebSocket`, so it wants Node 22+. Nothing here ships; `package.json` publishes
`dist` only.

```bash
npm run build                                                  # peek drives dist/
node harness/peek/peek.mjs up --ctx 4000 --buffer 1000 --trigger suggest
node harness/peek/peek.mjs chat "Give me a short overview."    # prints the state frame
node harness/peek/peek.mjs shot x24-meter                      # → harness/visual/x24-meter.png
node harness/peek/peek.mjs shot x24-crop --crop topbar         # named crop, for chip-sized detail
node harness/peek/peek.mjs shot x05f-phone --viewport 390x844  # a phone: < 700 px wide is emulated as mobile + touch (X-05f)
node harness/peek/peek.mjs click ".tool-head" --shot x23-open  # a real mouse, then the shot
node harness/peek/peek.mjs new                                 # a fresh session (empty states)
node harness/peek/peek.mjs state                               # just the state frame
node harness/peek/peek.mjs down
```

What it handles, so you don't rediscover it:

- **Isolated everything.** Writes its own `config.json` under `/tmp/jlcode-peek-<port>`
  with `JLCODE_CONFIG_DIR`/`JLCODE_DATA_DIR` pointed there and `JLCODE_FAKE_LLM=1`
  — no real key, no spend, and your actual `~/.config/jlcode` is never touched.
- **`--ctx` / `--buffer` / `--trigger` are the dials that pose the compaction and
  context surfaces.** They set `contextLength`/`bufferTokens`/`triggerModes`,
  which is what decides whether a fake turn (≈1,000 prompt tokens) reads as
  quiet, crossed, or over the wall. `--delay <ms>` sets `JLCODE_FAKE_LLM_DELAY_MS`
  so mid-stream surfaces are screenshottable at all.
- **CDP, with a real wait.** Chrome's `--virtual-time-budget` screenshot stalls on
  the long-lived SSE connection the client holds open, so the tool drives a real
  page and waits (`--wait ms`, default 2500).
- **It never touches your browser — unless you ask.** By default it launches
  Chrome on a *deliberately unconventional* CDP port (9411, not 9222) with a
  throwaway `--user-data-dir`, **refuses to attach** to a listening port it
  didn't start, and opens its own tab instead of navigating whichever page is
  first in the target list. (Both hazards were real: the first version reused
  any browser on 9222.)

### Two peeks at once — `JLCODE_PEEK_PORT` (D-67)

A peek **instance is its server port**, and the port moves:

```bash
JLCODE_PEEK_PORT=7811 JLCODE_PEEK_CDP_PORT=9421 node harness/peek/peek.mjs up
```

Everything transient is keyed by it — `/tmp/jlcode-peek-<port>/` holds that
instance's state file, config, data, chrome profile and pids — so a second peek
is a second instance rather than a second writer of the first one's state. That
is what makes `down` safe with two agents on one machine: **it signals only the
pids it recorded**, and no longer POSTs `/shutdown` at whatever answers on the
port. `up` refuses a port that is already serving when it didn't start that
server, and says which env vars to move. Verified 2026-08-07 by running
7811/9421 and 7821/9431 side by side and taking the second one down: the first
one's server *and* its browser were still up, untouched.

### `peek click` — the surfaces that need a mouse (D-67)

Hover-revealed affordances and collapsed blocks can't be reached by `shot`
alone. X-12b and X-23 each hand-rolled the same throwaway CDP script; this is
that script, once. **Steps run in order in one invocation** and `--shot` captures
the result — peek opens its tab per command and closes it after, so a hover in
one process is already gone by the time a second one starts. That is also why
hover is a *step* (`hover:<sel>`) and not a verb of its own.

```bash
# X-23's case: a tool block starts collapsed — expand it, then shoot.
node harness/peek/peek.mjs click ".tool-head" --shot x23-transcript-write

# X-12b's case: the ✕ is opacity:0 until its row is hovered, and the confirm is
# a click deeper. Three steps, one invocation.
node harness/peek/peek.mjs click "hover:.rail-item.history@1" \
     ".rail-item.history .rail-close@1" ".rail-confirm-actions .danger" \
     --shot x12b-deleted --crop rail
```

- **Addressing is a CSS selector**, plus peek's own `@n` suffix. `@n` picks from
  that selector's own match list and therefore goes at the **end** — to act
  inside the nth container, index the leaf (`.rail-item.history .rail-close@1`)
  or scope it in CSS (`:nth-of-type(2)`).
- **Nothing fails quietly**, because the failure that matters is a screenshot of
  a page that never changed. No match (after `--timeout`, default 3000ms),
  several matches, a 0×0 match, or a match with something else on top of it all
  **exit 1 and write no PNG**. An ambiguous step lists its matches by their text
  *and their parent's* — which is the only thing that tells three identical `✕`
  buttons apart:

  ```
  peek: ".rail-item.history .rail-close" matches 3 elements — say which with @n …
      0  button.rail-close "✕"   in div.rail-item-top "Third thread✎✕"
      1  button.rail-close "✕"   in div.rail-item-top "Rail hover affordances✎✕"
  ```
- **A click that changed nothing says so** (`warning — the DOM is identical to
  before the click`) before the shot is written. A hover changes CSS only, so it
  is exempt.
- `--settle <ms>` (default 300) is the pause after each step for the render it
  caused; `--wait` still governs the first page load, `--timeout` how long a step
  waits for its element to appear.

Both recipes above were re-run against the real browser on 2026-08-07 as the
acceptance test for the command: the ✕/confirm sequence really did delete the
thread (`GET /conversations` dropped from 3 to 2), and the tool block really did
expand to its args and file body.

### `--attach` — screenshotting the browser *you* are looking at

The opposite default, opt-in per command (Joshua's call, 2026-08-06): sometimes
the useful thing is "grab what's on my screen". `--attach` makes that possible
without making it possible *by accident* — it is never sticky, never a fallback
from a failed launch, and has to be typed every time.

```bash
google-chrome --remote-debugging-port=9222     # you start this
node harness/peek/peek.mjs tabs --attach       # read-only: what's open
node harness/peek/peek.mjs shot look --attach --tab 2
```

In attach mode peek **navigates nothing and resizes nothing** (your tab is
captured as-is, at whatever size it is), opens no tab and closes none, and
records no pid — so `down` can never kill your browser. With several tabs open,
ambiguity is an **error listing them**, not a guess: silently capturing the wrong
window is the failure that actually matters. Named crops (`topbar`) are refused,
since they're measured against peek's own viewport; give `x,y,w,h` instead.
Captures land in `/tmp/jlcode-peek-<port>/`, **not** `harness/visual/` — they're ad-hoc,
may hold anything that was on screen, and must not drift into a commit.

*Caveat worth knowing before you try it:* a Chrome that is **already running**
can't be opted in after the fact. `google-chrome --remote-debugging-port=9222`
against a live Chrome just opens a window in the existing process and drops the
flag. Quit it first, or start a separate profile with `--user-data-dir=<dir>`.

---

## P5a — transport + streaming chat · 2026-07-23 · ✅ looked good

**Screenshot:** [`visual/p5a-chat.png`](visual/p5a-chat.png)

Loaded `/?session=<id>` for a seeded conversation (fake echo driver). Confirmed
with my own eyes:

- **Layout renders** — "JLCode" header, right-aligned user bubble, left assistant
  bubble, composer with placeholder + Send button; dark theme intact.
- **SSE connected** — the header status dot is green (the `ready` frame arrived;
  the browser is subscribed to the live event stream).
- **Deep-link history loads** — the page reconstructed the prior turn from
  `GET /session/:id` on load (not just live deltas).
- **Markdown pipeline works** (marked → DOMPurify) — the assistant reply rendered
  `- alpha` / `- beta` as a real bullet list and `inline code` as monospace. (The
  `## Hello` stayed inline because it followed "You said:" on the same line —
  correct markdown, not a bug.)
- **Reasoning disclosure** — the echo driver's reasoning shows as a collapsible
  "reasoning" `<details>` above the answer.

Not yet exercised visually (later slices): live token-by-token streaming *as it
arrives* (only the settled result was captured here), approvals/ask_user (P5b),
cost/controls (P5c), branch nav / journal / Mermaid / images / TTS (P5d).

---

## P5b — interactive gating in the browser · 2026-07-23 · ✅ looked good

**Screenshots:** [`visual/p5b-approval.png`](visual/p5b-approval.png) ·
[`visual/p5b-ask.png`](visual/p5b-ask.png) ·
[`visual/p5b-fence.png`](visual/p5b-fence.png) ·
[`visual/p5b-e2e-done.png`](visual/p5b-e2e-done.png)

Drove the built server with the new **fake agent driver** (`JLCODE_FAKE_LLM=1`,
isolated config/data dirs) — it turns prefixes in a message into real tool calls
(`write:` / `run:` / `ask:` / `form:`), so the gated flows run end-to-end offline
with no key/spend. Seeded each surface over the HTTP API, then screenshotted via
CDP. Confirmed with my own eyes:

- **Header mode/approval controls** — the `ask · plan · code` segmented control
  (Code active) and the approval-policy dropdown (`manual`) render in the top bar
  on every surface. Flipping them POSTs `/session/:id/mode`; the session re-gates
  live and the choice is persisted as the config default (Joshua's call).
- **Approval card, hybrid editor (D-16)** — `write_file` with a red **WRITE**
  capability badge, the reason, a prominent editable **`path`** primary field, a
  collapsible **raw args (JSON)** box, and **Approve / Deny**. The composer
  placeholder switches to "Respond to the agent above…" and Send is disabled
  while a prompt is open.
- **Soft-fence out-of-fence prompt (D-19)** — writing to `/tmp/…` (outside the
  fence) shows the ⚠ "outside the workspace fence" note with the offending path
  and the three choices: **Allow once**, **Remember `/tmp`** (the suggested root
  in a code chip), **Deny**.
- **Multi-question ask_user form (D-18)** — three fields with header chips
  (STORE / TARGETS / NOTES), option pills, a "choose any" hint on the multiSelect
  field, free-text inputs where allowed, and a single **Submit**.
- **End-to-end gated work from the browser** (P5b "done when") — typed
  `write: from-browser.txt | …` into the composer, pressed Enter, the approval
  card appeared, clicked **Approve**; the file was **written to disk** (verified)
  and the assistant's final answer streamed in. A tool-call-only turn no longer
  renders an empty bubble.

Not yet exercised visually (later slices): live spend/cost + cap, queued message,
background-task kill, global stop (P5c); branch nav / journal / Mermaid / images /
TTS (P5d); multi-session UI (P5e); auth (P5f).

---

## P5c — cost & interruption control · 2026-07-23 · ✅ looked good

**Screenshots:** [`visual/p5c-spend-cap.png`](visual/p5c-spend-cap.png) ·
[`visual/p5c-tasks-queue.png`](visual/p5c-tasks-queue.png) ·
[`visual/p5c-stop-menu.png`](visual/p5c-stop-menu.png) ·
[`visual/p5c-cap-reached.png`](visual/p5c-cap-reached.png)

Drove the built server with the fake driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs, **full-auto** so `run_command` runs without a gate). The fake
driver now emits token usage, and the peek config carries fallback **pricing**
($3 / $60 per Mtok), so spend is real. Seeded each surface over the HTTP API and
screenshotted via CDP. Confirmed with my own eyes:

- **Whole-tree spend in the corner (D-33)** — after two turns the chip reads
  **`$0.0127`**; clicking it opens the cap popover (input + Set / Clear). Spend
  is priced from token usage × the config's fallback pricing (the fake driver
  reports no API `cost`).
- **Settable cap + breach (D-33)** — with a tiny cap set, a tool turn that
  crosses it turns the chip **red** (`$0.0042 / $0.00`) and drops a banner:
  "Spend cap reached … The agent stopped before the next model call; **nothing
  was killed**," with **Double the cap** / **+$1.00** to raise-and-resume —
  exactly Joshua's "don't kill anything, just don't make another LLM call."
- **Background-task list + kill (D-34)** — `run: sleep 30` shows a **background
  tasks** card ("running · killable") with the command, a live elapsed counter,
  and a red **Kill**. The 30s timeout is gone; the child is its own process
  group, so Kill / global Stop take the whole tree.
- **Queued message (D-34)** — typing while a command runs flips the composer to
  **Queue** ("Enter to queue"); the message parks as a **QUEUED** chip with an
  **✕** to cancel, and applies at the next turn boundary (it did **not** barge
  into the running turn — `send()` now refuses a busy session).
- **Global stop, two-mode (D-34)** — a red **◼ Stop** (hard: abort the LLM +
  kill tasks + clear the queue) with a **▾** caret opening **"Stop LLM loop
  only — let running commands finish; take no further turn"** (soft), matching
  Joshua's dropdown ask.

Fixed while peeking: `pricing` was dropped by the config-store loader (spend read
$0.0000 until `normalizeModelConfig` carried it through); and `send()` now
refuses a running session so a mis-timed Send can't re-enter the loop (the UI
queues instead once anything is busy).

Not yet exercised visually (later slices): the watchdog's 30-min out-of-band kill
prompt (covered by tests; impractical to screenshot); branch nav / journal /
Mermaid / images / TTS (P5d); multi-session UI (P5e); auth (P5f).

---

## P5d — branching, journal & rich rendering · 2026-07-23 · ✅ looked good

**Screenshots:** [`visual/p5d-rich.png`](visual/p5d-rich.png) ·
[`visual/p5d-branches.png`](visual/p5d-branches.png) ·
[`visual/p5d-journal-drawer.png`](visual/p5d-journal-drawer.png)

Drove the built server with the fake driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs, full-auto). A new **`demo`** prefix in the fake driver returns
a rich-markdown reply (heading / list / inline PNG data-URI / mermaid graph), and
I seeded a **branch** by sending a message, edit-forking the user turn, then
rewinding to branch A. Screenshotted via CDP (forcing the hover-only `.msg-tools`
visible so the per-message buttons show). Confirmed with my own eyes:

- **Rich rendering (§11)** — the assistant reply renders the `## heading`, the
  bullet list with **bold** / `inline code` / a link, a real **inline image**
  (the red PNG, rounded via `.markdown img`), and a **Mermaid** flowchart
  (User → JLCode → Sandbox / Browser) — the *actual* mermaid library, loaded as
  a separate lazy chunk (D-42a/b). No network; all offline.
- **Branch arrows + pencil (D-10/D-17)** — the user message "What is a monad?"
  shows **‹ 1/2 ›** (we're on branch A of the two siblings from the edit-fork)
  and a **✎** to edit-and-fork again. The arrows POST `/rewind` to
  `leafOf(sibling)`; the pencil opens an inline editor → `/edit`.
- **Per-turn journal (D-15)** — the **ⓘ** on the assistant reply expands that
  turn's debug record inline: `LLM fake/model · 0ms · 2 msgs · stop`, the tool
  list, `tokens: 1000→26`, and the reasoning/text previews. It's tied to the
  turn by the new `entryId` on each record.
- **Journal drawer (D-15)** — the header **journal** button opens a slide-over
  listing the **whole conversation's** records (here both branches: `↳ You said:
  What is a monad?` and `↳ You said: Explain monoids instead`), each grouped
  under its turn, with a reload ↻ and close ✕.
- **TTS (§11)** — the **🔊** button sits on each assistant reply (audio can't be
  screenshotted; it toggles `speechSynthesis` speak/stop).

Not exercised visually (covered by tests / later): the actual branch *switch* and
pencil-edit round trips (fork-rewind + server tests); multi-session UI (P5e);
auth (P5f).

---

## P5e — concurrent sessions (the "bag of agents") · 2026-07-24 · ✅ looked good

**Screenshots:** [`visual/p5e-multi-approval.png`](visual/p5e-multi-approval.png) ·
[`visual/p5e-multi-chat.png`](visual/p5e-multi-chat.png)

Drove the built server with the fake agent driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs) and seeded **three live sessions** in distinct states over the
HTTP API, then screenshotted via CDP. All three ride **one multiplexed `/events`
stream** (D-43). Confirmed with my own eyes:

- **Left rail of live sessions (D-43)** — three cards, each with the model
  (`fake/echo-model`), a status dot, live spend (`$0.0000` — the fake driver has
  no API cost and this peek config carries no fallback pricing; spend accrual is
  covered by the P5c tests), and the mode (`CODE`). The focused card has the
  accent border. A **+ New** sits at the top; a **✕** closes each card.
- **Distinct per-session badges, live in the background** — session A **idle**
  (grey dot), session B **needs approval** (amber dot), session C **working…**
  (blue dot — it has a `sleep 40` running under full-auto). Crucially, in the
  second shot I focused A and **B and C kept their amber/blue badges** — the
  background slices stay current off the multiplexed bus while another session is
  focused (the whole point of the fan-in).
- **Focus swaps the pane** — focusing B shows its `write_file` **approval card**
  (WRITE badge, editable `path`, Approve/Deny) and the composer reads "Respond to
  the agent above…" with **Queue**; focusing A shows its clean reply ("You said:
  …") with the per-message TTS/ⓘ tools and the composer back to "Message JLCode…"
  with **Send** (A is idle, so it takes a fresh send; B is blocked, so it queues).
- **Header controls are per-focused-session** — journal, spend chip, Stop (+ soft
  caret), the ask/plan/code segmented control, and the approval dropdown all bind
  to whichever session is focused.

Close-to-stop (the ✕: hard-stop + drop from the bag + `session-removed`) is
covered by the server tests; the removed-frame → drop-tab → refocus path is the
client reducer's `removed` case (Tier-0). Not exercised visually (later): auth
(P5f).

---

## P5f — serve modes & auth (D-40) · 2026-07-24 · ✅ looked good

**Screenshots:** [`visual/p5f-login.png`](visual/p5f-login.png) ·
[`visual/p5f-authed-app.png`](visual/p5f-authed-app.png)

Ran the built server **bound outward** (`serve --host 0.0.0.0 --generate-password`,
`JLCODE_FAKE_LLM=1`, isolated config/data dirs) so the auth guard is active, then
drove Chrome via CDP. The launch banner printed **`AUTH ON (outward bind)`** with
the generated password and a **one-hit sign-in URL** (`/?token=…`). Confirmed with
my own eyes:

- **Login page (unauthenticated)** — navigating to `/` with no cookie serves the
  self-contained sign-in card ("JLCode", a password field, **Sign in**), light/dark
  aware, centered. This is the guard returning the login HTML (with a 401) for a
  browser navigation rather than leaking the app.
- **One-hit URL logs in** — visiting the printed `/?token=…` set the **httpOnly
  session cookie** (303 → clean `/`) and the **full app loaded authenticated**: the
  green SSE status dot (the live `/events` stream connected *carrying the cookie*),
  the left rail, and the seeded conversation ("Hello from behind auth!" → "You said:
  …"). So the cookie authorizes SSE + every API call, not just the first page.
- **The guard actually guards (not just the UI)** — probed server-side during the
  peek: an in-browser (cookie-bearing) `GET /health` returned **200**, while the
  same endpoint hit from Node **without** the cookie returned **401**, and a
  `POST /auth/login` with the wrong password returned **401**. Nothing sensitive is
  served unauthenticated when bound outward.

Not exercised visually (covered by `test/auth.test.ts`): the one-hit token being
**single-use** (a second exchange 401s), cookie **tamper/expiry** rejection, scrypt
hash verify, and that a **localhost bind serves auth-free** (no guard installed).

---

## P6c — compaction trigger-mode UX · 2026-07-24 · ✅ looked good

**Screenshots:** [`visual/p6c-cancelable-pause.png`](visual/p6c-cancelable-pause.png) ·
[`visual/p6c-suggest-banner.png`](visual/p6c-suggest-banner.png)

Drove the built server with the fake driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs) and a **tiny context window** (`compaction.contextLength: 1500`,
`bufferTokens: 1000` → threshold 500) so any turn crosses the budget without a
key/spend. Seeded the two blocking/non-blocking surfaces over the HTTP API and
screenshotted via CDP. Confirmed with my own eyes:

- **Header trigger-mode selector (D-27)** — a new dropdown sits after the approval
  policy: **`compact: cancelable`** in the first shot, **`compact: suggest`** in the
  second. Switching it POSTs `/session/:id/trigger-mode`; the session re-resolves
  live and it's persisted as the config default (like mode/approval).
- **`cancelable` pre-send pause** — after the budget crossed on turn 1, sending a
  second message **held the turn** and raised the **"context nearly full — compact to
  continue?"** card: the token detail ("~1,052 tokens, 70% of the window"),
  **Compact & continue** (primary) + **Skip once**. The composer correctly flipped to
  **"Queue a message for the next turn…"** with a **Queue** button — the pause blocks
  a fresh Send, exactly like an approval/ask pause.
- **`suggest` banner (non-blocking)** — the same budget crossing in suggest mode
  showed the **"◆ Context is getting large — compacting will keep replies fast and
  in-window."** banner with **Compact now**, but the reply still came through and the
  composer stayed in normal **Send** mode — confirming suggest never gates the loop.

Not exercised visually (covered by tests / headless): `auto` (silent, P6b),
`hard` (Compact-only card — same component, `cancelable:false`), `manual` (the
header **compact** button), the actual compact round-trip, and the cross-model
summary path (`test/compaction-p6c.test.ts`, `test/server-p6c.test.ts`).

---

## D-46 — persistence-fault banner (closes H-01) · 2026-07-25 · ✅ looked good

**Screenshot:** [`visual/d46-persistence-fault.png`](visual/d46-persistence-fault.png)

Drove the built server with the fake driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs), sent one turn that saved normally, then **made that
conversation's log read-only** (`chmod 400 cv_….jsonl`) — a real EACCES on
`open(…, "a")`, the stand-in for a full disk — and sent a second turn. Confirmed
with my own eyes:

- **The session stops instead of drifting** — `/chat` returned
  `status: "awaiting-persistence"` with `pending: 2`, and the blocking
  **"⚠ can't save this conversation / stopped"** card rendered: the filename, the
  errno reason, "2 records are queued and unwritten", and what to do about it.
- **The composer is gated** — it flipped to **"Queue a message for the next turn…"**
  with a **Queue** button, exactly like an approval/ask pause. No fresh Send while
  records are unwritten.
- **The rail agrees** — the session card shows **`can't save`** with the red
  (halt) dot rather than a stale "idle".
- **Retry while still broken fails honestly** — clicking **Retry save** with the
  file still read-only kept the banner up and flipped its header to
  **`retry failed`**. It does not pretend to have saved.
- **Retry after fixing it recovers fully** — `chmod 600` (the "freed up disk
  space" moment) then **Retry save**: banner gone, rail back to **idle**, composer
  back to **"Message JLCode…"** with **Send**.
- **The records actually landed, in order** — read the JSONL back afterwards:
  header → user → assistant → user → assistant, **no dangling `parent`**. This is
  the point of stalling at the head rather than draining past a failure.

**Two defects this peek caught that the tests had not:** (1) the banner dumped the
full absolute path (already shown as the filename) and wrapped three lines — now
trimmed to the errno reason, with the path on a `title` tooltip; (2) the rail
badge read **`idle`** during a fault, because `statusLabel`/`dotClass` didn't know
about it. Also corrected the *tests*: they jammed the **directory**, which only
blocks *creating* a file — so they were passing on a timing accident (the header
not yet flushed). Jamming the **file** is deterministic, and that is what the
suite does now.

Not exercised visually (covered by tests): the discard path's confirm step
("Continue without saving…" → "Really discard N?"), a fault on the shared
`index.jsonl`, and journal-write failures (warn-only, they never stop a session).

---

## P7b — the MCP learn-on-pause card + status drawer · 2026-07-28 · ✅ looked good

**Screenshots:** [`visual/p7b-learn-card.png`](visual/p7b-learn-card.png) ·
[`visual/p7b-learn-answered.png`](visual/p7b-learn-answered.png) ·
[`visual/p7b-mcp-drawer.png`](visual/p7b-mcp-drawer.png)

Drove the built server against the **real stdio MCP fixture server**
(`test/fixtures/mcp-test-server.mjs`, spawned by the manager from an isolated
`mcp_settings.json`) with the fake agent driver — which gained an `mcp: <tool>
<json>` prefix so a bridged call can be triggered by hand offline. Sent
`mcp: testsrv__echo {"text":"…","note":"/etc/hosts"}` — a tool with no
`readOnlyHint` (presumed to write) and an unclassified slashy arg pointing
outside the fence, so every D-48 question fires at once. Confirmed with my own
eyes:

- **One card, both guesses.** The approval card shows the tool, the `COMMAND`
  class, the raw args, then *"JLCode guessed conservatively here — settle it once
  and it won't ask again"* with **Does `testsrv__echo` write anything?**
  (writes / read-only) and **Is `note` a file path?** — the offending value
  (`/etc/hosts`) shown beside it — plus the fence block below.
- **The answers change the card, live.** Clicking *just text* retires the fence
  section entirely and the buttons collapse from **Allow once / Remember /etc /
  Deny** to plain **Approve / Deny** — a field the user just called prose no
  longer widens the fence. (That's why `outOfFence` now carries the arg name per
  escape.)
- **Answering sticks, on the real file.** Clicking through Approve wrote
  `notPathFields: [text, note]` and `readTools: [echo]` into the actual
  `mcp_settings.json`, and the tool ran (*"Done — the tool ran and reported
  back."*).
- **Asked once, then never.** The identical call a second time returned
  `status: idle` with no pause at all — no fence prompt, no approval prompt.
  `jlcode mcp list --probe` agrees: `testsrv__echo [read]`.
- **The MCP drawer reads true.** The `mcp` header button opens a read-only
  drawer: `connected  testsrv  global`, each tool with its live class
  (`echo READ`, `peek READ`, `touch_file COMMAND presumed`), the learned lists
  (`paths`, `not paths`, `read-only`), and both settings-file paths. The amber
  **presumed** tag marks the classes that are still JLCode's guess.

Not exercised visually (covered by tests): the Ask-mode variant of the card
(the *"No — it only reads / Yes — it writes"* pair), a failed server's error row
in the drawer, and the workspace-scoped settings file.

---

## X-11 — tool output in the transcript · 2026-07-28 · ✅ looked good (one defect caught)

**Screenshots:** [`visual/x11-tool-collapsed.png`](visual/x11-tool-collapsed.png) ·
[`visual/x11-tool-expanded.png`](visual/x11-tool-expanded.png)

Drove the built server with the fake agent driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs, a scratch workspace) under **`full-auto`** so the calls run
without a pause — the point being what you can read *after* the approval card is
gone. Seeded four turns: `run: ls -la`, `read: src/index.ts` (success),
`read: nope/missing.txt` (error), and a deliberately **very wide** `printf` +
`ls -la src`. Confirmed with my own eyes:

- **A tool block sits in flow** between the turn that called it and the turn that
  talks about it (Joshua's call), collapsed to one line: caret, monospace tool
  name, the argument gist (`read_file src/index.ts`), and a size hint
  (`2 lines · 40 B`) right-aligned.
- **Errors read as errors** — red left rule and a red `ERROR` chip on the failed
  `read_file`, distinct from the amber rule of a normal call.
- **Expanded shows both halves** — the pretty-printed arguments above the **full**
  output (not the journal's 200-char preview), monospace, on its own panel.
- **A wide line scrolls the box, never the page** — measured, not eyeballed:
  with everything expanded the widest output box is `scrollWidth 1312` vs
  `clientWidth 847`, while `document.documentElement.scrollWidth ===
  clientWidth === 1280`. No horizontal page scroll.
- **A bare tool-call turn still draws no empty bubble** — the block carries it.

**The defect this peek caught that the tests could not:** every block rendered as
a **1px hairline**. `.thread` is a flex column, and a child whose contents scroll
has nothing to hold its height open — it shrank to nothing. `flex: none` on
`.tool-block` fixes it. A pure-function test suite would never have seen this.
Also corrected on sight: the size hint counted a trailing newline as a line, so a
two-line file read "3 lines".

Not exercised visually (covered by tests): the live path (a block appearing as
the turn streams — the same `entryView` shape now goes over SSE), and an empty
result rendering as `(no output)`.

---

## X-10 — the served workspace in the rail + tab title · 2026-07-28 · ✅ looked good

**Screenshot:** [`visual/x10-workspace.png`](visual/x10-workspace.png)

Ran a second instance from a *different* directory (`~/work2/general/JLCode-peek`,
fake driver, isolated dirs) — the actual complaint being that two projects'
tabs are indistinguishable. Read back from the live page via CDP:

- **`document.title` → `JLCode-peek`** — the **project folder**, which is the
  point: the tab used to say "JLCode", the name of the tool, on every instance.
- **Rail header → `~/work2/…/JLCode-peek`** — under the brand, monospace, muted;
  home collapsed to `~` and the middle elided so it fits the narrow rail.
- **Hover title → `/home/lansford/work2/general/JLCode-peek`** — the full path is
  still there, one hover away.

Not exercised visually (covered by tests): the no-home / short-path forms of the
abbreviation, and the `<label> — <folder>` tab composition (X-09 supplies the
label).

---

## X-09 — conversation labels in the rail + tab title · 2026-07-28 · ✅ looked good (one UX fix)

**Screenshots:** [`visual/x09-labels.png`](visual/x09-labels.png) ·
[`visual/x09-rename.png`](visual/x09-rename.png)

Two live sessions in the `JLCode-peek` instance (fake driver, isolated dirs).
The fake agent driver gained an answer for the **ephemeral auto-title question**
so labels can be peeked at offline — it replies with a few words off the opening
message instead of echoing the ask. Renaming was driven with **real** input
events (CDP `Input.insertText` + a genuine Enter key), not synthetic DOM events,
so React's controlled input was exercised the way a person exercises it.
Confirmed with my own eyes and read back from the page:

- **Both cards carry a label** instead of the same `fake/model` twice —
  `Src/index.ts` and `Why does compaction drop the` — with the model still on
  the hover title, and ✎ / ✕ appearing on hover like the existing close button.
- **The tab composes both features** — `document.title` reads
  `Src/index.ts — JLCode-peek`: what this thread is (X-09), in which project (X-10).
- **Rename is live and durable** — typed a new name, pressed Enter: the card
  updated, the tab title followed within the same tick, and
  `GET /conversations` (read from `index.jsonl`) already agreed. **Restarted the
  server** and the labels came back from disk.
- **A hand-picked name pins** — sent another turn on the renamed thread; it kept
  the manual name, no re-title.

**The UX gap this peek caught:** clicking ✎ pre-filled the field but did not
select it, so typing *appended* to the old name (`…drop theProvider pin…`) —
exactly what a real rename never wants. `onFocus → select()` fixes it; clicking
into the text still places the caret for an edit.

Not exercised visually (covered by tests): Escape-to-cancel, the empty-rename
rejection, and the auto-title's one-attempt-per-session guard.

---

## D-51 — a remark rides along with the approval decision · 2026-07-28 · ✅ looked good

**Screenshots:** [`visual/d51-note-typed.png`](visual/d51-note-typed.png) ·
[`visual/d51-note-landed.png`](visual/d51-note-landed.png)

Drove the built server with the fake agent driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs, `manual` approval), seeded a `write:` turn so a real
`write_file` approval card came up, then typed into the composer and clicked
**Approve** — via CDP, reading the page back afterwards. Confirmed with my own
eyes:

- **The composer is open while the card is up**, and its placeholder now says what
  the text will do: *"Say something with your decision — it goes in with
  Approve/Deny…  (Enter queues it for later instead)"*. Both outlets are named, so
  the queue doesn't silently lose its meaning.
- **Typed "Yes, but call it deploy-notes.txt and tell me what you find."** with the
  approval card still showing `write_file` / **WRITE** / editable `path` /
  Approve · Deny — the two coexist, nothing is disabled or greyed.
- **Clicking Approve landed the remark in the transcript** as an ordinary
  right-aligned user bubble, *below* the `write_file` tool result — the order the
  wire requires — and the composer cleared itself back to the normal
  "Message JLCode…" placeholder.
- **The agent actually saw it**: the fake driver's next turn echoed
  "You said: Yes, but call it deploy-notes.txt and tell me what you find." So the
  note is in the replayed window on the *very next* call, not a turn boundary later
  the way a queued message would have been.

Not exercised visually (covered by tests): the deny path, the trimming, and the
hold-until-the-batch-drains ordering with two tool calls in one assistant message.

---

## D-52 — a queued message is consumed mid-run · 2026-07-28 · ✅ looked good

**Screenshots:** [`visual/d52-queued-chip.png`](visual/d52-queued-chip.png) ·
[`visual/d52-queued-consumed.png`](visual/d52-queued-consumed.png)

Fake agent driver, isolated dirs, `full-auto` so the run proceeds unattended.
Started a long turn from the composer (`run:sleep 8` → a real backgrounded
command), then typed a second message *while it ran* and clicked **Queue** —
driven through the page, not the API. Confirmed with my own eyes:

- **While running**, the composer is in queue mode ("Queue a message for the next
  turn…  (Enter to queue)", Queue button), the **background tasks** card shows
  `sleep 8` with a live elapsed counter and a **Kill** button, and the queued
  message sits above the composer as a `QUEUED` chip with its ✕.
- **At the tool-loop boundary the chip cleared on its own** — no reload, no
  further input — and the message appeared in the transcript as a normal user
  bubble **directly under the `run_command` result**, which is the boundary D-52
  moves it to.
- **The model answered it in the very next turn**: the fake driver replied
  "You said: Probably should rebase things as well." Before this fix that reply
  could not have come until the whole run had settled.
- Read back from the page: `entries` = `user assistant tool user assistant`, and
  `document.querySelector('.queue')` → gone.

This is the exact message text from Joshua's stuck live session, used deliberately
so the peek reproduces the reported symptom rather than a synthetic stand-in.

Not exercised visually (covered by tests): the multi-message flush at one boundary,
and the hold-behind-a-soft-stop.

---

## X-12a — the browser history list · 2026-07-31 · ✅ looked good

**Screenshots:** [`visual/x12-rail.png`](visual/x12-rail.png) ·
[`visual/x12-peek.png`](visual/x12-peek.png) ·
[`visual/x12-promoted.png`](visual/x12-promoted.png)

Fake agent driver, isolated config/data dirs, server fenced to a scratch
workspace. Seeded four threads (one with a real `editFork` branch), then **shut
the server down and started a new process** — so every thread was genuinely
history, loaded from disk, with nothing live. Drove the rest through the page.
Confirmed with my own eyes:

- **The rail carries both lists.** `▾ LIVE 1` over `▾ HISTORY 4`, each with its
  own scroller. Titles come from X-09 (`How should I structure the`), and a
  thread recorded before it had one falls back to its short id (`cv_d4d01b768`) —
  old logs stay untitled rather than being back-filled.
- **A peek is read-only and creates nothing.** Clicking a row swapped the pane to
  a `HISTORY`-badged transcript with the thread's title and its `workingDir`; the
  rail's live card stayed exactly where it was, `GET /sessions` still reported
  the one auto-created session, and the **pencil is absent** on user messages
  (edit-fork is a write with nothing to write into).
- **Branch arrows walk locally.** Stepped `2/2 → 1/2` in the peek: the transcript
  swapped to the other branch (4 messages instead of 2) while the conversation's
  **`activeLeaf` on disk never moved** — a peek writes nothing, not even an
  `active-leaf` record.
- **Typing is the promotion, and it continues the branch you're looking at.**
  Typed into the peek composer (real CDP `Input.insertText`) while viewing branch
  1/2 and sent: the peek closed, **LIVE went 1 → 2 and HISTORY 4 → 3** — the
  thread moved across the divider, which is the "closing a session leaves it
  recoverable" story told without words — and the new turn landed on the *viewed*
  branch (checked on disk: the new entry's parent is that branch's tip, not the
  persisted leaf).
- **`all folders` works.** A thread seeded from a second server in a different
  directory was correctly absent from the default list and appeared under the
  toggle, tagged `otherproj` against the local rows' `work`.
- **A stale tab heals.** Restarted the server under the open page: the roster
  reset to zero, the transcript pane fell back to "No session open" with **no
  ghost approval card**, and every thread — including the two that had been live
  — appeared under HISTORY. Reopening one from the list and typing continued it
  across the process boundary.
- **Sections collapse and the split persists.** `▸ LIVE 2` collapses to its
  header (count still visible) and history takes the rail; both flags and the
  divider position survive a reload via `localStorage` (the X-12 prefs helper).
- **The divider appears only when it can do something.** With one live card the
  section shrinks to fit and there is no grip; at three cards against a 170px cap
  the grip appears, the live list scrolls, and dragging it (real CDP mouse
  press/move/release) moved the cap and stored it. **Fixed while looking:** the
  first cut held a fixed 240px band of empty rail above HISTORY, and the second
  showed a grip that couldn't move anything — both only visible in a browser.

Not exercised visually (covered by tests): the attach-don't-duplicate path for
two tabs reviving one conversation at once, the symlinked-`workingDir` filter
fix, and the pre-H-04 `Invalid signature` card (no such log exists to hand — the
guard is wired to the `/chat` error and unit-tested through its trigger string).

---

## D-53 — `apply_edits` unified-diff approval card · 2026-07-31 · ✅ looked good

**Screenshots:** [`visual/d53-apply-edits-diff.png`](visual/d53-apply-edits-diff.png) ·
[`visual/d53-apply-edits-cannot-apply.png`](visual/d53-apply-edits-cannot-apply.png)

Drove the built server with the fake agent driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs, throwaway workspace) using its new **`edit:`** prefix, so a real
`apply_edits` batch reaches the approval pause with no key/spend. Confirmed with my
own eyes:

- **The diff is the card.** A two-file batch (a method added to `store.py`, a line
  added to `NOTES.md`) renders as a real unified diff — `2 files +6 −0` in the
  header, then per-file rows `store.py +5 −0 1 site` / `NOTES.md +1 −0 1 site`,
  hunk headers (`@@ -5,6 +5,11 @@`) in accent, added lines green-tinted. The raw
  JSON is still there, now **collapsed by default** when a preview exists — the
  args stay editable (D-16), they just stop being the only way to read the call.
- **Approve wrote both files, in one decision.** Checked on disk afterwards:
  `store.py` gained `order_cutover_moment()` in the right place and `NOTES.md`
  gained its bullet. One pause, two files.
- **All-or-nothing is real, and visible *before* you approve.** A batch whose
  first file had an anchor matching **3** sites showed `2 files +1 −1  1 cannot
  apply`, with `adapter.py` marked **cannot apply** and its reason inline
  (*"anchor found 3 time(s), expected 1 — extend the anchor until it is unique,
  or set 'expected_count'"*) while the *other* file still rendered its clean diff.
  Approving it anyway wrote **nothing** — `NOTES.md`'s md5 was unchanged — and the
  model got the same reason back as the tool result. This is the property the
  throwaway `/tmp` scripts had and `write_file` never did.
- **Long content scrolls inside its own box**, not the page (the diff body caps at
  340px with its own `overflow`), matching the X-11 tool-output rule.

**Found while looking** (mocks could not have caught either): the preview is
computed server-side against the *real* file, so a malformed batch returns no
preview at all and the card silently falls back to raw JSON — that is the correct
behavior but it is only obvious in a browser. And the fake driver's `|`/`;`
delimiters collide with content containing those characters, which is a peek-harness
limitation, not a tool one — fixture content must avoid them.

Not exercised visually (covered by tests): `read_file`'s `offset`/`limit` paging
(headless, no rendered surface), and the per-file write failure mid-batch.

---

## H-05 — reading another branch while a turn runs · 2026-07-31 · ✅ looked good

**Screenshots:** [`visual/h05-mid-turn-off-branch.png`](visual/h05-mid-turn-off-branch.png) ·
[`visual/h05-stream-off-branch.png`](visual/h05-stream-off-branch.png) ·
[`visual/h05-back-on-branch.png`](visual/h05-back-on-branch.png)

Fake agent driver, isolated config/data dirs, server fenced to a scratch
workspace. Seeded one exchange, edit-forked the opening message into a second
branch, then drove the rest through the page. The fake driver gained
`JLCODE_FAKE_LLM_DELAY_MS` for this peek — a turn that settles in one tick cannot
be screenshotted mid-flight, so the streaming surfaces were otherwise unpeekable.
Confirmed with my own eyes:

- **Branch arrows are genuinely passive mid-turn.** Approved `run: sleep 12` on
  branch B, then stepped `2/2 → 1/2` while it ran. The transcript swapped to
  branch A's two messages and *stayed* two messages; the rail card still read
  `working…`, Stop was still live, and the **background tasks panel kept counting**
  (`sleep 12 … 8s`) — the turn never noticed. Before the fix this is the click
  that re-parented the reply.
- **Nothing leaks onto the branch you're reading.** The turn ran to completion
  with branch A on screen: the `run:` message, the `run_command` result and the
  final answer never appeared there, and A was still exactly two messages when
  the session went `idle`.
- **The live overlay stays with its own branch.** Sent a plain message on B and
  jumped to A mid-stream: `pondering…` and the rail's `working…` still showed
  (the *session* is busy, and saying so is right), but **no streaming bubble** was
  drawn on A. Stepping back to B mid-stream picked the overlay right back up,
  half-written, at the bottom of B.
- **The tree on disk matches what the screen said.** The log carries
  `{"kind":"activeLeaf","leaf":"e_8cd49…"}` — the mid-turn hop to A — with the
  turn's entries still chained onto B's tip either side of it, and a final hop
  back. Edit-fork now writes its move too (`{"leaf":null}` for a fork of the very
  first message); it used to mutate the pointer silently, which is why the reply
  looked lost.

**Found while looking:** nothing broken, but the arrows only render on hover, so
the affordance for "read the other branch while this one works" is discoverable
only if you already know it is there. Worth a look when branch nav gets its next
pass — not filed as a defect.

Not exercised visually (covered by tests): the approval/ask pause holding the pin
across a resume, and the wire being rebuilt from the pinned branch.

---

## D-57 — Retry: re-attempting a turn · 2026-08-04 · ✅ looked good

**Screenshots:** [`visual/d57-retry-live-error.png`](visual/d57-retry-live-error.png) ·
[`visual/d57-retry-recovered.png`](visual/d57-retry-recovered.png) ·
[`visual/d57-retry-error.png`](visual/d57-retry-error.png) ·
[`visual/d57-auto-retrying.png`](visual/d57-auto-retrying.png) ·
[`visual/d57-hung.png`](visual/d57-hung.png) ·
[`visual/d57-hung-recovered.png`](visual/d57-hung-recovered.png)

Fake agent driver, isolated config/data dirs, scratch workspace. The driver grew
three failure prefixes for this (`fail:` a 402, `flaky:` two 503s, `hang:` a
request that never answers) — each misbehaves once and then works, because what
needs looking at is the recovery, not the failure. Confirmed with my own eyes:

- **The reported bug, and its fix.** `OpenRouter 402 Payment Required:
  Insufficient credits` in red with **↻ Retry** sitting on the same line. Clicked
  it: the error and the button vanished, the answer streamed in **under the
  original message**, and the log on disk holds four entries —
  `user | assistant | user | assistant` — with **no "continue" message** invented
  to restart the thread. That is the whole feature in one screenshot pair.
- **A reload does not lose the button.** Opening `/?session=<id>` fresh, after a
  failure the tab never witnessed, still offers Retry — the settled state carries
  `retryable`, with a generic line standing in for the error text the page missed.
  *(Found while looking: it didn't, at first. The button was nested inside the
  live-event notice, so F5 threw the only way out of a failed turn away.)*
- **An automatic retry says so.** Mid-backoff: `percolating…` still spinning above
  `Provider failed (OpenRouter 503 Service Unavailable: upstream is busy) —
  retrying 1/3 in 1s…`. It reads as *working*, not stalled — which is the point,
  since a user who thinks it is wedged will retry by hand on top of the retry
  already in flight. *(Found while looking: the notice outlived its own success,
  leaving a red provider-failure line hanging over a perfectly good answer. It is
  now retired when the turn lands.)*
- **A hung request is a warning, not an error.** After 26s of silence: the
  half-streamed `Let me think about` still on screen, `percolating…` still going,
  and a **muted grey** `No response for 26s. The request may be stuck. ↻ Retry` —
  visibly a different weight from the red 402. **Stop stays lit right beside it**,
  which is the distinction that matters: Retry abandons the request, Stop
  abandons everything.
- **Retrying a hung turn keeps it a turn.** Clicked Retry on the wedged request:
  the abandoned half-reply was discarded (not concatenated onto the new one — the
  overlay resets per attempt), the real answer landed, and the tree again held
  exactly four entries.

Not exercised visually (covered by tests): the breaker-reset path from `halted`,
the 20s gate itself (waited it out rather than faking the clock), and the refusal
when no request is in flight.

---

## H-06 — the window a session measures itself against · 2026-08-06 · ✅ looked good

**Screenshots:** [`visual/h06-suggest-window.png`](visual/h06-suggest-window.png) ·
[`visual/h06-assumed-window.png`](visual/h06-assumed-window.png)

The defect being closed was invisible by construction: `serve` never injected a
context window, so `compactionBudget()` was undefined and **no compaction surface
had ever rendered in real use** — the P6c peek below was driven by a hand-set
`contextLength` that no real config has. So the thing to look at here is whether
the window is now *stated*, and whether a guessed one reads as a guess.

Drove the built server with the fake driver (`JLCODE_FAKE_LLM=1`, isolated
config/data dirs) in `suggest` mode across two turns, screenshotted via CDP.
Confirmed with my own eyes:

- **A known window is named.** The suggest banner now reads "◆ Context is getting
  large — compacting will keep replies fast and in-window. **(window 1,500
  tokens)**". Previously the banner asserted the context was "getting large"
  without ever saying large *relative to what*.
- **An assumed window says so, in the same breath.** For a model id the catalog
  doesn't list, a second line appears under the banner: "⚠ This model isn't in
  the OpenRouter catalog, so the window above is an assumed default. Set
  `compaction.contextLength` for this config (or `jlcode config set <name>
  --context-length <n>`) to measure against the real one." It renders at a
  lighter weight than the banner text, so it reads as a caveat rather than a
  second alarm, and it names the exact fix rather than just flagging doubt.
- **The state frame carries all three fields.** `GET /session/:id/state` returned
  `contextWindow: 1500, contextThreshold: 500, contextWindowSource: "config"` for
  the known case and `…Source: "fallback"` for the unknown one — the numbers X-24's
  meter needs are on the wire now, not just in the card.
- **The real presets resolve.** Outside the peek, `serve` against Joshua's own
  `MM - Opus` and `OmegaMusic-Opus` both banner **"context window 1,000,000 tokens
  (from OpenRouter)"** — including the `:online` one, which an exact-id lookup
  would have missed entirely.

*Method note:* the assumed-window shot needed a fallback small enough for a fake
turn (1,000 prompt tokens) to cross, so `FALLBACK_CONTEXT_WINDOW` was temporarily
lowered **in `dist/` only** for that one screenshot and the tree rebuilt after.
The rendering is what was being checked; the constant is covered by tests.

*Noticed while looking, not fixed here:* the header model chip truncates from the
right (`openai/gpt-4o-mi…`, `someone/unlisted-m…`), hiding the part that
identifies the model and keeping the vendor prefix that doesn't. That is Joshua's
first observed-item and is still unfiled.

Not exercised visually: the `auto`/`hard`/`cancelable` surfaces with the new
window line (same components, same props), and a real over-window compaction
against a live model.

---

## X-24 — the context meter · 2026-08-06 · ✅ looked good

**Screenshots:** [`visual/x24-meter-states.png`](visual/x24-meter-states.png) (the
three chip states stacked) · [`visual/x24-meter.png`](visual/x24-meter.png) ·
[`visual/x24-over-threshold.png`](visual/x24-over-threshold.png)

First peek driven by `harness/peek/peek.mjs` rather than hand-rolled scripts, and
the tool was hardened mid-peek after Joshua asked whether it could act in *his*
Chrome with *his* cookies (see the method section above — it could have, on a
port collision; now it refuses).

Posed with `--ctx 4000 --buffer 1000` (quiet) and `--ctx 1200 --buffer 200`
(crossed), since a fake turn reports ≈1,000 prompt tokens. Confirmed with my own
eyes:

- **The meter exists, continuously, with no crossing required.** A single quiet
  turn shows `26%` with a partly-filled blue bar. That is the whole filing: the
  same number previously appeared *only* on the compaction card, i.e. only once
  it was too late to act on. The state frame behind it read
  `contextTokens: 1054, contextWindow: 4000, contextThreshold: 3000`.
- **The threshold is a mark, not the denominator.** The hairline sits at 75% of
  the track (3,000 of 4,000) while the fill reads 26% — so "how full" and "when
  will it compact" are separately legible, which was X-24's open question (c).
- **Unmeasured reads as unmeasured, not as empty.** A fresh session shows an empty
  track and `—`, not `0%`. A confident `0%` is exactly the lie that let H-06 hide
  for a month, so this was the case most worth looking at.
- **Crossing is one visual event.** At 87% the chip turns red — border, fill and
  figure together — at the same moment the suggest banner appears below the
  thread. The meter and the banner agree because they read the same budget.
- **It sits with the spend chip and matches it.** Same height, radius, border and
  mono figure, so the corner reads as one row of instruments rather than a
  widget bolted on.

*Noticed while looking, not fixed here:* past the threshold the red fill swallows
the threshold hairline (the mark is drawn in `--muted` over `--danger`). Harmless
— once the bar is red you already know you are over it — but if the mark ever
needs to stay visible there, it wants a contrasting colour rather than one tone.

Also re-confirmed, still unfiled: the header model chip truncates from the wrong
end (`pe…` for `peek/model`), keeping the vendor and hiding the model. Same
observed-item as the H-06 peek.

Not exercised visually: the meter under `auto`/`hard`/`cancelable` (same
component, same props), and its reset across a real compaction — the post-compact
`—` is covered by tests but was not screenshotted.

---

## X-12b — deleting and renaming a past thread · 2026-08-06 · ✅ looked good

**Screenshots:** [`visual/x12b-row-hover.png`](visual/x12b-row-hover.png) (the two
affordances) · [`visual/x12b-confirm.png`](visual/x12b-confirm.png) ·
[`visual/x12b-renamed.png`](visual/x12b-renamed.png) (both writes landed) ·
[`visual/x12b-peeked-row.png`](visual/x12b-peeked-row.png) (no ✕ on the row you
are reading)

Posed by seeding three threads through the fake driver and closing each session,
so they fall to HISTORY. The hover and click states are not something
`peek.mjs shot` can reach on its own — the affordances are `opacity: 0` until
hover and the confirm is a click deeper — so this peek drove `Input.dispatchMouseEvent`
over the same CDP session the tool opens. Worth folding into the tool if a third
slice needs it; two is not yet a pattern.

Confirmed with my own eyes:

- **The row now has the same two affordances as a live card**, revealed on hover
  in the same place (✎ then ✕), and the ✕ reddens under the cursor. A past thread
  reading as a quieter version of a live one was X-12a's call; keeping the
  affordances identical is what stops "quieter" from meaning "different".
- **The confirm names the thread, in the row.** *Delete "Compaction budget math"?
  It leaves the list, but stays on disk.* Deliberately not a browser `confirm()`:
  a native dialog can't be screenshotted, and it would take the name out of the
  place the name is. The full title wraps rather than truncating — the row above
  it truncates at `Compaction budget…`, which is exactly what a confirm must not
  do.
- **The second clause is the honest one.** *Stays on disk* is literally true, and
  it is what makes the ✕ a safe thing to click. Verified underneath: after the
  delete, `index.jsonl` carries one new line —
  `{"kind":"deleted","id":"cv_91c4b9d81997","deleted":true,"ts":…}` — the
  conversation log is byte-for-byte unchanged and 619 bytes on disk, and
  `GET /conversation/<id>` still answers **200**.
- **The hand-flip recovery path works.** Editing that one line to
  `"deleted":false` and re-listing brought the row back, titled. That is Joshua's
  stated recovery ("go dumpster diving in the json file and flip the flag back"),
  and it is the reason this is a flag rather than a tombstone.
- **Rename from a row lands everywhere.** ✎ opens the same in-place input the rail
  card uses, pre-selected; Enter committed, the row relabelled, and
  `GET /conversations` agreed on the new title. No reload.
- **The peeked row does not offer ✕** while the other rows still do (asserted in
  the DOM, not just by eye: `pencil:true close:false` on the open row,
  `close:true` on both others). Deleting the thread rendered in the pane beside
  you would pull it out from under you.
- **An abandoned session leaves no trace at all.** Opening a session, typing
  nothing, and closing it left the history count at 3 and wrote **no**
  `cv_….jsonl` — the stub is gone at the source rather than masked after the
  fact.

*Environment note for whoever peeks next in a container:* headless Chrome needs
`/dev/shm` at `1777` or it dies before CDP comes up (its own error message says
so), and without a font package the rail's ✎/✕ render as `□`. Neither is a JLCode
defect — but a peek that shows boxes where the glyphs should be is not a peek.

Not exercised visually: the failed-write `.rail-notice` (the rename/delete error
path has no session card to report into, so it renders in the history section);
it is styled but was not provoked in the browser.

---

## X-23 — a write you can read before approving it · 2026-08-06 · ✅ looked good

**Screenshots:** [`visual/x23-overwrite-diff.png`](visual/x23-overwrite-diff.png)
(overwrite → diff against disk) ·
[`visual/x23-create-file.png`](visual/x23-create-file.png) (new file → its body) ·
[`visual/x23-delete-file.png`](visual/x23-delete-file.png) (delete → size + head) ·
[`visual/x23-transcript-write.png`](visual/x23-transcript-write.png) (after the
fact, in the transcript) · [`visual/x23-no-change.png`](visual/x23-no-change.png)
(an identical write) ·
[`visual/x23-whitespace-only.png`](visual/x23-whitespace-only.png) (the case that
made the point)

Posed with `peek up` plus two new fake-driver seeds — `delete: <path>` joins
`write:`/`edit:` — over a workspace seeded with a small `.ts`, a 92-line
`CHANGELOG.md` and two `.env` samples. The transcript shot needed a click (the
tool block starts collapsed), which is the same gap X-12b hit; a throwaway CDP
script did it, and that is now **twice**, so a `peek click` is worth adding the
next time a slice needs one.

Confirmed with my own eyes:

- **An overwrite renders as a diff against what is actually on disk.** The card
  reads `1 file +4 −2` with `@@` hunks, green/red rows and the file's own
  `+4 −2` on its summary — the same card `apply_edits` gets. Before this, that
  same call was `path: src/session-state.ts` and a collapsed raw-JSON box.
- **No `sites` count on a write.** Anchor sites are an `apply_edits` notion; the
  span is simply absent here rather than reading `1 site`, which would be a
  number invented for the sake of the layout.
- **A new file shows its body, not an all-green wall** — a `NEW FILE` badge, the
  path, `17 lines · 338 B`, then the markdown as text. Compared side by side
  with a hand-made `+`-diff of the same file, this is the readable one; the
  green marks add nothing when every line is new.
- **A delete finally shows what it is destroying**: a red `DELETE` badge,
  `92 lines · 6.3 KB`, the first 40 lines, and `… 52 more lines not shown`. That
  is enough to recognize the file, which is the decision (c) framing — the size
  is what tells you how much is going.
- **The transcript is readable after the fact.** The expanded `write_file` block
  now carries a `src/session-state.ts` / `17 lines · 503 B written` header and
  the file as text. This is where the old defect was worst: the approval card is
  gone by then, so the escaped-JSON args were the *only* surviving record.
- **An identical write says so** — `1 file +0 −0  identical — this changes
  nothing`, and no diff body at all. The empty body box was the first render and
  it read as broken, so it is now suppressed; the label carries the meaning.
- **The case that justifies the whole slice, found by accident while posing the
  identical one:** two files that look the same in the composer differed only in
  a **trailing newline**. The card shows `+1 −1` on the last line
  (`x23-whitespace-only.png`); the raw JSON showed nothing at all. That is the
  defect in one image.
- **The raw-args box is still there, still collapsed, still the editable one**
  (D-16). Both new cards are read-only, exactly as the diff card has been.

Not exercised visually: the not-UTF-8 and not-a-regular-file fallbacks and the
400-line cap on a create (all covered by tests, none of them worth seeding a
binary into a peek workspace for); and the out-of-fence path, where the preview
is deliberately absent and the card is the soft-fence one already logged in P5b.

---

## X-26 — a blip when a session needs attention · 2026-08-07 · ✅ looked good (and it works, but nobody heard it)

**Screenshots:** [`visual/x26-rail-notify.png`](visual/x26-rail-notify.png) (the
NOTIFICATIONS cluster, on) ·
[`visual/x26-rail-notify-off.png`](visual/x26-rail-notify-off.png) (off, and
persisted) · [`visual/x26-two-pauses.png`](visual/x26-two-pauses.png) (two
sessions wanting you at once — the state that produced exactly one note)

**Sound is the one thing a screenshot cannot show, and this container has no
audio device**, so this peek was designed around that rather than pretending
otherwise. It splits three ways, and the log says which is which every time:
what was **seen** (the toggle, the rail's attention dots, the state that
triggers it), what was **read out of the live page** (`document.title`,
`document.hidden`, `localStorage`), and what was **measured as actual audio** —
because the shipped `createBlipper` was made to render through the browser's own
`OfflineAudioContext` and the resulting samples were analysed. Nothing here was
confirmed by ear. Nobody has heard this feature yet.

Posed with `peek up --ctx 40000 --buffer 8000 --trigger suggest` and two fake-driver
sessions, then driven over CDP on the tool's own Chrome (9411) — the toggle
needs a real click (that is the whole point of the autoplay half), a hidden tab
needs a second target activated, and the audio needs a substituted context, none
of which `peek shot` does on its own. That is now the **third** slice to hand-roll
CDP clicks after X-12b and X-23; `peek click` has earned its place.

Confirmed with my own eyes:

- **The NOTIFICATIONS cluster sits at the foot of the rail**, under a header
  styled like LIVE / HISTORY but with no caret (there is nothing to collapse yet,
  and a caret that does nothing reads as broken). One checkbox — *blip on
  attention* — with room beside it for X-13 and X-16, which is the point of
  putting it here instead of next to whatever feature it belongs to.
- **Two sessions wanting you at once look like it**: `needs answer` and
  `needs approval`, both with the amber attention dot, in the same rail as the
  toggle that decides whether you hear about them.

Read out of the live page (not eyes — the DOM):

- **Nothing audio exists until you click.** On load, with the preference already
  on, `AudioContext` had been constructed **0** times. That is the autoplay trap
  in one number: a context built here would be born `suspended` and the feature
  would be silent forever.
- **The toggle round-trips.** Click → unchecked, `jlcode.notify.blip = "false"`;
  click again → checked, `"true"`, and the context was created **once** and
  resumed once across both clicks.
- **The tab marker works in a genuinely hidden tab.** With a second target
  activated (`document.hidden === true` confirmed, not simulated), a turn was
  posted to the session behind it. `document.title` went from
  `"Sketch the blip design — work"` to **`"● Sketch the blip design — work"`**,
  and back to the unmarked form the moment the tab was activated again.
- **The suppression rule holds, both directions.** A background session settling
  while the tab was *visible* and a different session focused → the blipper was
  called. The **focused** session settling on screen in the same visible tab →
  **zero** notes scheduled. That is X-26(e) working.
- **A batch is one note.** Two sessions pushed into `awaiting-input` and
  `awaiting-approval` simultaneously behind a hidden tab scheduled **2**
  oscillators — i.e. one two-note chirp, not two.

Measured as real audio (rendered by the browser, analysed sample-by-sample):

- The blip the shipped code scheduled, rendered through `OfflineAudioContext`:
  **two bursts, 65.9 ms each, starting at 0 ms and 89.8 ms, peak 0.0696 and
  0.0697, and 881 Hz then 1321 Hz** by zero-crossing count. That is the design
  (880 → 1318.5 Hz, 70 ms, gain 0.07) coming out of a real audio graph, with the
  ~4 ms shortfall exactly the ramp at each end. It ascends, it is short, and it
  is quiet.

**The defect this peek caught, which no test would have.** The first
implementation decided "a session settled" by comparing `attentionOf(slice)`
before and after each render. In a real backgrounded tab, Chrome throttles hard
enough that **an entire fake turn arrived as a single DOM mutation** — measured:
a `setInterval(…, 100)` ran 5 times in 4.5 s, and the rail's status text never
once said `working…`. So the level went `idle → idle` and the feature did
nothing at exactly the moment it exists for. Fixed by making the edge a
monotonic `settleSeq` counter bumped by the wire events themselves, which no
amount of batching can collapse; the level comparison stays as a second edge for
a session that settled while the SSE bus was disconnected. Re-peeked after the
fix — that is where the `●` above comes from.

Not verified: **that it is actually pleasant to hear.** No speaker was involved
at any point; the waveform is right, but whether 880 → 1318.5 Hz at 0.07 is the
*right* little blip is Joshua's call the first time a session settles behind his
tab, and the two constants to turn are `NOTES` and `PEAK` in `web/src/blip.ts`.
Also not exercised in the browser: the preference **off** path (a one-line `&&`
in `App.tsx`), a browser with no WebAudio at all (unit-tested — it stays silent
and the tab marker still works), and re-arming from a *remembered* preference
across a reload, which uses the same `arm()` the toggle does and was confirmed
only through an ordinary click in the second pass.

---

## X-28 — the way out of an `ask_user` question · 2026-08-07 · ✅ looked good

**Screenshots:** [`visual/x28-ask-escape.png`](visual/x28-ask-escape.png) (a
single question with options — the free-text box and the Skip that were not
there before) · [`visual/x28-ask-form.png`](visual/x28-ask-form.png) (the P5b
multi-question form, every field with a text box) ·
[`visual/x28-ask-required-blocked.png`](visual/x28-ask-required-blocked.png)
(the one case where the skip is withheld, and it says why) ·
[`visual/x28-ask-result.png`](visual/x28-ask-result.png) (what the model is
actually handed — the point of the whole slice)

Posed with `JLCODE_PEEK_PORT=7821 JLCODE_PEEK_CDP_PORT=9431 peek up`, the fake
driver's `ask:` and `form:` seeds, and `peek click` for the mouse. The `ask:`
seed now takes options (`ask: <q> | a, b, c`), because posing this card with a
Yes/No question is posing the one shape where "pick one" is nearly honest.

What was confirmed by eye:

- **`ask: Which database should I use for the ledger? | sqlite, postgres`** —
  the shape the defect was reported against. Two option buttons, and beneath
  them a text box reading *"…or say something else — you don't have to pick
  one"* and a dashed **Skip this question** beside Submit, with one line under
  the actions saying what skipping means. Before this slice the same call
  rendered two buttons and a disabled Submit, full stop.
- **Skip actually skips, and the model is told so.** Clicking it (`peek click
  ".ask-skip"`) settled the turn, and the tool result on disk reads *"The user
  declined to answer: … declined — the user did not answer this"* followed by
  the instruction not to substitute the closest option. Not an empty string,
  which is what a blank would have been.
- **The multi-question form (P5b) got the same treatment field by field** —
  including the two that only ever had buttons. The `choose any` hint and the
  header chips are untouched; the text box is simply always there now.
- **`required` is the only thing that takes the escape away, and it shows its
  work.** With `Ticket` required and left blank, *both* buttons go disabled and
  an amber line names the offender: *"An answer is required: Which ticket is
  this for?"*. A disabled button with no explanation would have been the same
  defect wearing a different hat. With two of four answered the labels read
  **Submit 2 of 4** / **Skip the rest**, so the card says what pressing either
  one would send.
- **What the model receives, read in the transcript** (expanded with `peek
  click ".tool-head"`): four labelled lines, each keeping its own shape —
  `picked none of the offered options and typed: duckdb`, two `declined`, and
  one plain `JL-411` — then the decline note, once. That is the whole argument
  of D-72 in one screenshot: three different things that used to flatten into
  one comma-joined string.
- **Live, against the real server, not a mock:** POSTing the form with the
  required field blank came back **400** (`This question requires an answer:
  Which ticket is this for?`) and the session stayed `awaiting-input`; the same
  POST with `JL-411` typed went through. `required` is enforced on the server,
  so it means the same thing to a CLI as to the card.

**A defect this turned up that no test had reached:** `submitAnswer` cleared
`pendingAsk` optimistically and never restored it on failure. Until D-72 gave
`answer()` a reason to refuse, nothing could fail there — so a rejected answer
would have left the session sitting in `awaiting-input` with the card gone and
no way to answer it. Fixed by putting the request back on the error path.

Not exercised visually: typing into a field (peek has no keyboard — the typed
cases were driven over HTTP against the same live server and are unit-tested),
and Enter-to-submit on a single question for the same reason. Also unchanged and
deliberately so: the **approval** card, whose Deny button, editable raw-args box
(D-16) and composer note (D-51) already give the refusal and the override this
slice was adding — see D-72's rationale.
## X-29 / X-30 — the chip that hid the model, and the scroll that stole the view · 2026-08-08 · ✅ looked good

**Screenshots:** [`visual/d71-chip-before.png`](visual/d71-chip-before.png) →
[`visual/d71-chip-after.png`](visual/d71-chip-after.png) (the chip) ·
[`visual/d71-scroll-before.png`](visual/d71-scroll-before.png) →
[`visual/d71-scroll-after.png`](visual/d71-scroll-after.png) (reading up while a
reply streams) · [`visual/d71-jump-new.png`](visual/d71-jump-new.png) (the count
building) · [`visual/d71-jumped.png`](visual/d71-jumped.png) (back at the tail)

Posed on `JLCODE_PEEK_PORT=7811 JLCODE_PEEK_CDP_PORT=9421` (D-67's movable port,
so this ran while a sibling drove its own browser on 7801/9411) with the fake
driver, a config id of `anthropic/claude-opus-5:online`, and turns long enough
that a reply takes real time to render.

Confirmed with my own eyes:

- **The chip before is `an…`** — two letters of "anthropic", which names neither
  the vendor nor the model. It is worse than the filed report suggested: the
  report cited `openai/gpt-4o-mi…`, but at the width the chip actually gets,
  what survives is the *first two characters of the namespace*.
- **The chip after is `…/claude-opus-5:online`** — the model, and the `:online`
  suffix that changes what it *is*, with the vendor peeled off the front. The
  full id is in the `title`, so nothing is lost, only deprioritized.
- **Reading up during a stream stays put.** Scrolled to the middle of a long
  thread, the next tokens no longer yank the viewport; the before/after pair is
  the same moment of the same reply, one chasing the bottom and one not.
- **The count is entries, not tokens.** A streaming reply is one message in
  progress, so the jump button reads a number that means something instead of
  racing upward.

Not exercised visually: the middle-elision path (no real model id is long enough
to need it at the shipped budget — it is unit-tested at absurd widths), and the
resumed-thread reset, which renders identically to a branch switch by
construction and is covered by `isViewSwitch`'s tests.

*Caught by the peek and not by the suite:* the first cut re-pinned on every
message, because `activeLeaf` advances with each appended entry and the code read
that as a branch switch. See D-71(c) — the fix is a pure `isViewSwitch`, and the
regression is now pinned by tests that can actually reach it.
## X-13 — auto-read, and the jam underneath it (H-07) · 2026-08-08 · ✅ looked good (and this time the API was made to testify)

**Screenshots:** [`visual/x13-rail-notify-off.png`](visual/x13-rail-notify-off.png)
(the NOTIFICATIONS cluster with the new toggle, **off** — the default) ·
[`visual/x13-rail-notify-on.png`](visual/x13-rail-notify-on.png) (on, persisted,
and the *◼ reading aloud* row that appears only while something is being read) ·
[`visual/x13-reading-reply.png`](visual/x13-reading-reply.png) (a reply being
read: the ◼ lit on the message itself **and** the rail row, together)

**A screenshot cannot show speech, and this container has no voice at all** —
`speechSynthesis.getVoices()` returns **0** and every utterance is handled by a
null engine. So, as in X-26, the log says which of three kinds each claim is:
what was **seen** (the cluster, the lit ◼, the states that trigger it), what was
**read out of the live page** (`localStorage`, `speechSynthesis.speaking`, and a
recorder wrapped around `speak`/`cancel` that still delegates to the real
engine), and what was **measured as engine behaviour** (utterance event traces,
timed). **Nothing here was confirmed by ear. Nobody has heard this feature yet.**

Posed with `peek up` on 7801/9411 and the fake agent driver. The toggle and the
arming gesture need a real mouse (`peek click` did the toggle); the rest needed
peek's own Chrome driven directly, because a recorder has to be installed
*before* the turn arrives and `peek shot` opens a fresh tab per command.

### The jam first — H-07, "TTS jamming intermittently"

Reproduced before anything was written, against the **shipped** `toggleSpeak`
shape run verbatim in the browser.

- **What Chrome actually does.** `error` is a normal outcome and it fires
  **instead of** `end`. Twenty replies each replacing the last (a reply every
  900 ms — the auto-read case and the impatient-clicker case at once) produced
  **19 utterances that ended in `error: "interrupted"` with no `end` event**, and
  one — run 16 — that `speak()` accepted and which **never started at all**
  before dying `interrupted`. That single silent drop is ~5%, and 5% is exactly
  what "jams intermittently" feels like from the outside.
- **The deterministic case, and the actual defect.** The simplest thing a user
  can do: click 🔊 once, on a cold engine, and wait. **Five fresh browsers, five
  latched buttons** — every trial failed `error: "synthesis-failed"` and the UI's
  `speakingId` was **still set 15 seconds later with nothing being read**. The
  shipped code registered `u.onend` and no `onerror`, so this is a state it can
  enter and never leave: the ◼ stays up, and the next auto-read believes it is
  still busy.
- **Why it is intermittent and not constant.** It depends entirely on which
  terminal event the engine picks, which varies with how cold it is and whether
  anything interrupted it. In one 20-reply run the last utterance happened to
  `end` cleanly and the UI cleared; in another the first two failed outright.
  Same code, same browser, same page.
- **Two smaller facts the browser volunteered**, both of which shape the fix:
  `start` is asynchronous (**130–620 ms** after `speak()`), so "did it begin?"
  cannot be answered in the calling task; and the failing error can arrive
  **synchronously inside `speak()` itself**, which means a naive fix that
  attaches `onerror` *after* `synth.speak(u)` would silently miss it.
- **The fix, measured the same way, in the same rig.** Five fresh browsers,
  same single click: **0/5 latched.** The trace says which mechanism did it —
  `engine.cancel@0 → ui=e1@0 → engine.speak@61 → error:synthesis-failed@61 →
  ui=null@61`. The **`onerror` handler** cleared it, immediately; neither
  watchdog was needed. That is the point worth being careful about: the fix
  addresses the *cause* (a terminal event with no handler), and the watchdogs
  are the backstop for the case where the engine says nothing at all, not the
  thing doing the work here.
- **What was *not* reproduced:** Chrome's ~15 s cutoff on long utterances. An
  1,800-character utterance here started and was still going 40 s later with no
  cutoff and no error — consistent with the null engine's simulated ~14
  characters/second (≈126 s for that text), not with a watchdog. So chunking is
  **not** what shipped: it would pay a certain ~300 ms gap at every sentence
  boundary (that measured `start` latency, once per chunk) to hedge a bug this
  container cannot demonstrate. A periodic `resume()` — free on a healthy engine
  — hedges it instead. If Joshua ever hears a reply cut off mid-sentence at
  about fifteen seconds, chunking is the fallback and `tts.ts` is where it goes.

### Auto-read, read out of the live page

A recorder wrapping `speechSynthesis.speak` (still delegating) says what the
shipped client asked to have said, and when:

- **The toggle round-trips and speaks its own confirmation.** Click →
  `checked`, `jlcode.tts.autoRead = "true"`, and one utterance: *"Auto-read is
  on."* That click is both the preference and the gesture.
- **A settled reply is read, and it is the reply.** Posting a turn produced
  exactly one utterance, `"You said: Tell me what changed in the notifications
  cluster."` — at settle, not during the stream.
- **A pause reads why it stopped, not the prose before it.** An `ask:` pause
  produced `"A question for you. Should the migration run now? Options: Yes,
  No."` That is X-13 (b) working end to end: the question, and its options, and
  nothing about the paragraph above it.
- **A background session says nothing.** A second session was posted a turn
  while the first was on screen; it settled; **zero** utterances.
- **…and switching to it stays silent.** Focusing that session afterwards
  produced **zero** utterances — it does not read out what it said while you
  were away. It has already blipped; it is history by the time you look.
- **Typing stops it mid-sentence.** One `input` event on the composer → exactly
  **one** `cancel()`.
- **Nothing speaks before a gesture, and the design depends on this being
  sticky.** The first attempt at the reply screenshot came back with no ◼ and no
  rail row, because that tab had never been clicked — `speak()` refused, exactly
  as intended. Measured separately: a `speak()` with no gesture anywhere in the
  document's history fails `not-allowed`, but **one ordinary click is enough for
  an utterance fired from a timer fourteen seconds later** (`isActive: false`,
  `hasBeenActive: true`). That is what makes auto-read possible at all, since it
  always fires from a wire event and never from a click.

### The defect this peek caught, which no test would have

**Auto-read lit a stop button nobody could see.** A reply being read gets `.on`
on its own 🔊/◼ — but `.msg-tools` is `opacity: 0` until the turn is hovered
(P5d), which is right for an affordance you go looking for and wrong for a state
you did not ask for. So the only visible sign that the machine had started
talking was in the rail. Fixed with one rule — `.msg-tools:has(.icon.on)` stays
visible — and the reply screenshot above is after the fix: the ◼ is lit on the
message *and* the rail row is up, which is what makes "what is being read" and
"make it stop" answerable without hunting.

**Screenshot honesty.** `x13-reading-reply.png` was taken with
`speechSynthesis.speak`/`cancel` **stubbed to no-ops** — the same substitution
X-26 made with `OfflineAudioContext`, and for the same reason. This engine fails
most utterances synchronously in ~60 ms, which is not a window a shutter can
catch; a `speak` that neither fails nor ends holds the app in the state a real
voice would hold it in, until the 4 s start-watchdog resolves it. Everything
rendered in that image is the real client. `x13-rail-notify-on.png` needed no
stub at all — it caught a genuine utterance in flight.

**Not verified: any of how it sounds.** Whether the reply is pleasant to listen
to, whether *"A question for you."* is the right preamble or grates by the tenth
time, whether the default rate is too slow, and whether reading a very long
reply in full is what Joshua wants rather than a cap — none of that can be known
without a voice. Also not exercised in the browser: an approval pause read aloud
(covered at Tier-0, and the ask pause exercised the same code path), the
compaction and cap pauses, and a browser with no `speechSynthesis` at all
(unit-tested — it stays silent and returns false rather than throwing).

---

## H-08 — the fence prompt that no longer offers "just once" · 2026-08-11 · ✅ looked good

**Screenshot:** [`visual/h08-fence-no-allow-once.png`](visual/h08-fence-no-allow-once.png)

Posed with a **new `peek --mcp <file>`** (D-73) pointing at the real
`file_utils` server, on `JLCODE_PEEK_PORT=7811 / 9421`, then
`peek chat 'mcp: file_utils__read_file_range {"path":"/etc/hostname",…}'`.
Worth recording why the flag had to exist: MCP children are spawned **before the
server listens** (D-47e), so an `mcp_settings.json` written after `peek up` is
too late — which is why every MCP surface built in P7a/P7b (the status drawer,
learn-on-pause, and now this) had gone unpeeked until now.

Confirmed with my own eyes:

- **"Allow once" is absent**, not greyed. What stands in its place is the reason:
  *"This goes to an MCP server, which can remember the location — so it cannot be
  allowed just once. Widen the workspace, or deny."* Only **Remember `/etc`** and
  **Deny** remain.
- **The escape still reads as an escape** — `⚠ outside the workspace fence:` over
  the offending path, unchanged from P5b.
- **D-48's learn-on-pause still rides the same pause**, which is the property that
  made this fix cheap: *Does `file_utils__read_file_range` write anything?* and
  *Is `path` a file path?* are answered here too, so nothing about the fix costs
  the user an extra stop.
- The `COMMAND` badge and *"access outside the workspace"* reason line are the
  conservative classification doing its job: this tool is genuinely read-only, but
  the server advertises no `readOnlyHint` (the separate minor row above).

Not exercised visually: the **native**-tool fence card, which deliberately still
offers "Allow once" and is unchanged since P5b (covered by a test that asserts
the difference); and the *Remember* path itself, which widens the fence and is
covered end-to-end by the live re-run recorded in H-08.

*Cosmetic, noticed and not fixed:* the `<code>/etc</code>` inside the **Remember**
button sits low against the button's fill — it inherits the transcript's code
styling, which was never meant to sit inside a primary button.

---

## X-31 — the shared todo list · 2026-08-11 · ✅ looked good

**Screenshots:** [`visual/x31-empty.png`](visual/x31-empty.png) ·
[`visual/x31-open.png`](visual/x31-open.png) ·
[`visual/x31-editing.png`](visual/x31-editing.png) ·
[`visual/x31-start.png`](visual/x31-start.png)

Posed with `peek up` + `peek chat`, then the **person's own path** —
`curl -X PUT /session/<id>/todos` with three items, which is byte-for-byte what
the Save button sends. The fake driver cannot call a tool, so the agent's half
was exercised at Tier-0 instead; everything below is the person's half plus the
live event that carries the agent's.

Confirmed with my own eyes:

- **The empty state is one quiet line** — `TODO  no items  [start a list]` above
  the composer. It is always present rather than appearing once a list exists,
  which is what makes seeding one by hand discoverable at all.
- **The panel updated live from the PUT with no reload** — the page had been
  loaded before the list existed, so the `todos` event and its slice reducer are
  what put those three rows on screen. That is the same path an agent write takes.
- **Done reads as done**: `☑` plus a strikethrough in muted text, `2 of 3 undone`
  on the collapsed bar.
- **Edit mode hands over the whole list** — checkbox, text field, `✕` per row,
  `+ item`, and Save/Cancel. Leaving it is the commit; there is no per-keystroke
  traffic.
- **The queued nudge is visible as a queued chip**, reading *"[todo] The user
  edited the todo list — 2 of 3 items still undone…"* — the count, not the
  payload — and the session stayed `idle`: editing a list did **not** spend a
  model call on the user's behalf.
- **The user's edit is marked in the transcript** (*you edited the todo list*)
  where it happened. An agent write gets no such marker, because its `todo_write`
  tool block is already there and marking it twice would make striking six items
  look like twelve events.

**What the browser changed.** `start a list` originally opened an empty editor
with a `+ item` button — a button whose only job was to undo the emptiness. It
now opens with one row, focused, cursor in it (`x31-start.png` is after that fix).

Not exercised visually: an agent write landing **while the editor is open**,
which draws the ⚠ *"the agent changed the list while you were editing"* note —
it needs a live model to produce, and the condition behind it is a pure
comparison covered at Tier-0. Also unseen: a list long enough to hit the panel's
`30vh` scroll cap.

---

## D-77 — notes, rewording, and being told what changed · 2026-09-03 · ✅ looked good (one fix while looking)

**Screenshots:** [`visual/d77-todo-panel-notes.png`](visual/d77-todo-panel-notes.png)
(the panel: a struck item with its outcome hung under it) ·
[`visual/d77-todo-edit-notes.png`](visual/d77-todo-edit-notes.png) (edit mode:
the note field, and the ✎ that offers one to the rows without)

Posed with `peek up` plus a new fake-driver seed — `todo:` reads the list,
`todo: {json}` writes it verbatim — so the *agent's* half of the surface can be
driven offline for the first time. Sequence: read (empty), add four, then one
call that rewords one item, notes another and strikes it. The person's half was
driven through the same `PUT /session/:id/todos` the panel calls.

Confirmed with my own eyes:

- **The tool result marks what the call touched and hangs the note under its
  item**, aligned to the text column:

  ```
  Todo list (3 of 4 items still undone) — → marks what this call changed:
  → [x] td_92b039547031  read the harness
                         ↳ done — commit 6173b82
  → [ ] td_06b37c7745a9  regenerate the fixtures (~5 calls)
    [ ] td_48fa80097e7f  wire the renderer
  ```
  The untouched rows are still there, unmarked — the whole list, which is what
  makes the next write safe (D-77c).
- **The reword landed in place**: `(~2 calls)` → `(~5 calls)` on the same id,
  which is the stale-wording complaint that opened the report.
- **The panel draws the note quietly and never strikes it through.** The item
  above it is struck; the outcome under it stays readable, which is the point of
  recording it.
- **The person's save that says nothing about notes keeps them.** A `PUT` with
  the note field absent — one reword, one strike, one add, one deletion —
  returned the item with `note: "done — commit 6173b82"` intact (D-77f).
- **The queued notice says what changed**, not just how many are left:

  ```
  [todo] The user edited the todo list — 2 of 4 items still undone.
    ~ td_48fa80097e7f  wire the renderer + the panel (was: wire the renderer)
    x td_f59bd832a854  update ROADMAP
    + td_688c0acd11fb  check the favicon slice
    - td_06b37c7745a9  regenerate the fixtures (~5 calls)
  Call todo_read for the full list.
  ```
- **The barrier still re-arms after that edit** — the next blind `todo_write`
  came back `Refused: the todo list has changed since you last read it`, with the
  current list (notes and all) attached. The two mechanisms back each other up,
  which is what the field report said it valued.

**What the browser changed.** In edit mode the note started as a second
full-width input under the text — it read as a *second item*, not as a note. It
now sits behind the same `↳` the view mode and the tool result use, at the muted
size. The screenshot above is after that fix.

Not exercised visually: a note long enough to wrap, and the 12-line cap on the
edit notice (Tier-0 covers the cap; posing it by hand means pasting twenty rows
into the editor).


## P8e — the images arrive, and the drops say why · 2026-09-03 · ✅ looked good (one fix while looking)

**Screenshots:** [`visual/p8e-images.png`](visual/p8e-images.png) (both inputs
rendered: a 30 KB screenshot from `read_file`, and a picture an MCP server sent)
· [`visual/p8e-dropped.png`](visual/p8e-dropped.png) (the two refusals, expanded)

This is the peek the **whole phase exists for**: `peek.mjs shot` writes the
screenshots *I* look at while building JLCode, and until P8a its own agent got a
page of U+FFFD instead. Posed with `peek up --mcp <settings>` pointing at
`test/fixtures/mcp-test-server.mjs`, whose new `screenshot` tool returns a real
`image` content block; the peek config now carries `acceptsImages: true`, because
the peek's model id is deliberately unlisted so the catalog says `unknown` and
P8b collapses that to text-only — without it every image surface is unpeekable.

Confirmed with my own eyes:

- **`read: screenshot.png`** — the transcript block shows the picture itself,
  capped at 320×220 with `screenshot.png` under it, and the fake model's reply
  says `I can see the image: screenshot.png` — i.e. the flush really did put an
  `image_url` part in the user message after the tool result (P8b), driven
  through the built `dist`, not a fixture.
- **`mcp: shots__screenshot {}`** — the input that was being discarded renders
  the same way, captioned `shots/screenshot image 1`, which is the *same* label
  the wire's text part uses. The picture and the sentence about it cannot drift.
- **The images show while the block is collapsed.** A picture is the result, not
  noise behind a caret; the caret still hides the text half.
- **A drop is never silent.** `{"kind":"lying"}` (a text body labelled
  `image/png`) reads `[image claimed as image/png, 16 B — dropped: the bytes are
  text, not one of image/png, …]`, and `{"kind":"big"}` reads `[image image/png,
  6.0 MB — dropped: over the 5.0 MB an image may be to go to the model]` — with
  the server's own `here is a big shot` line still above it.

**What the browser changed while looking.** The first shot rendered the MCP
server's 24×16 PNG blown up to 320px: `.tool-image` is a flex *column*, so its
default `align-items: stretch` was resizing the `<img>` to the block's width. A
tiny icon has to look tiny — that is information about what the model was handed.
`align-items: flex-start` fixes it; the screenshot above is after that fix.

Not exercised visually: many images in one turn (the flush groups them, Tier-0
covers the wire shape), and a conversation reloaded from history — the URL a cold
`GET /conversation/:id` advertises is asserted to be byte-identical in Tier-1
instead.

### Riding along with the same peek — the favicon and the reasoning speaker

**Screenshots:** [`visual/p8e-reasoning-tts.png`](visual/p8e-reasoning-tts.png)
(a reasoning-only turn: 🔊 on the disclosure line, and **no** speaker in the
tools bar below it) · [`visual/p8e-favicon.png`](visual/p8e-favicon.png) (the
mark at 16/32/64/128, which is the only way to know whether it survives a tab)

Two items off Joshua's observed list (X-38, X-39), both browser-only, both
cheaper to look at while a peek was already posed.

Confirmed with my own eyes:

- **The dead button is gone.** A `read_file` turn has planning and no text; its
  tools bar now shows only ⓘ, where it used to offer a 🔊 wired to `""`. Driving
  this at all needed the fake driver's tool calls to emit a reasoning delta —
  they never had, so the very shape that produced the bug was unpeekable.
- **The reasoning has its own speaker**, revealed on hover, keyed separately from
  the reply so the two reads do not fight.
- **The favicon reads as `>_` down to 16 px.**

**What changed while looking, twice.** (1) The summary was laid out with
`display: flex` to seat the button — which silently drops the `▸`/`▾` marker,
because a flex `summary` is no longer a `list-item`. The button is inline again.
(2) The favicon rendered as a **broken image at every size**: its own comment
contained a `--`, which XML forbids inside a comment, so the file failed to parse
while still being served as a `200 image/svg+xml`. Both screenshots above are
after those fixes; both are the kind of thing only a look catches.

Not exercised: the voice itself. This container's Chrome has no speech engine, so
what was checked is which controls exist and what they are wired to — the channel
below them is H-07's, and unchanged here.

---

## D-79 — the pause that used to be a silent stop · 2026-09-06 · ✅ looked good (one fix while looking)

**Loaded:** `node harness/peek/peek.mjs up --rounds 1` (and `--rounds 3`) →
`chat "loop: README.md"`, then the Continue button by **real mouse click**.
Both dials are new and exist for this: `--rounds N` writes
`commands.toolRounds`, and the fake driver's `loop:` keeps calling `read_file`
forever, since a budget can only be exhausted by a model that will not stop
(D-77g's precedent — a surface with no offline driver is a surface nobody looks
at).

**Screenshots:** [`visual/d79-continue-card.png`](visual/d79-continue-card.png)
(the card, after one round) ·
[`visual/d79-continue-rail.png`](visual/d79-continue-rail.png) (the rail badge) ·
[`visual/d79-continued.png`](visual/d79-continued.png) (after clicking Continue:
six tool calls, six results, the card back at budget → 12) ·
[`visual/d79-journal-note.png`](visual/d79-journal-note.png) (the new `note`
record in the drawer)

Confirmed with my own eyes:

- **Every tool call has a result, and then the card.** Three `read_file` rows,
  three results, *then* the pause — which is the whole fix. The old cap ended the
  turn one step earlier, leaving the last call issued and never run.
- **Continue resumes the same turn**, by real click: three more rounds, spend
  $0.0099 → $0.0198 (six turns, not a restart), and the card returns saying
  budget → 12. Nothing was replayed and no duplicate entry appeared.
- **The rail no longer says `idle`.** It reads **`continue?`** with the amber
  attention dot. This is the surface that made the original bug so convincing —
  a session that had quietly given up looked exactly like one that had finished.
- **The journal says why it stopped.** `NOTE — Paused after 1 model turn on one
  message (budget 1). Continue → 2.`, in the drawer *and* in the persisted
  `.journal.jsonl`. The investigation that produced D-79 was slow precisely
  because that line did not exist; `tail` on the journal now answers it.
- **Typing instead of clicking still works.** A fresh message while paused starts
  a new turn on a fresh budget (checked over HTTP: `status: idle`, the reply
  landed) — so the card is an offer, not a gate.

**What changed while looking:** the card and the note both read "1 model
**turns**". Pluralised in both places — a one-round budget only comes up in a
peek, but the same string renders at every other count too.

## X-40 — the model switched under an open thread · 2026-09-10 · ✅ looked good

**Loaded:** `node harness/peek/peek.mjs up` → `chat "hello from opus-era"`, then
**from another terminal**, against the peek's own config dir:

```bash
cd /tmp/jlcode-peek-7801/work
JLCODE_CONFIG_DIR=/tmp/jlcode-peek-7801/config JLCODE_DATA_DIR=/tmp/jlcode-peek-7801/data \
  node dist/cli.js config model peek/model-mk2 --offline
```

…then `chat "and now, after the switch"` into **the same thread**. That is the
whole point of D-82a: nothing was restarted, nothing was told the server, and the
CLI does not know a server exists.

**Screenshots:** [`visual/x40-model-switch.png`](visual/x40-model-switch.png)
(both turns in one thread, chip on the new model) ·
[`visual/x40-model-chip.png`](visual/x40-model-chip.png) (the chip, cropped)

Confirmed with my own eyes:

- **One thread, two models.** Both exchanges are in the same conversation, the
  session stayed live (rail: one LIVE session, `idle`), and the second turn ran
  on `peek/model-mk2`. Nothing was restarted and no second session appeared.
- **The chip followed.** The pane header reads `peek/model-mk2`, not the model
  the thread opened on. Before the `config` event was folded into the browser
  slice this said `peek/model` until a reload — a pane labelled with the model
  the thread *started* on is the kind of quiet lie that costs an hour of
  debugging the wrong model.
- **The banner says which kind of server this is.** `follows this folder's config
  — `jlcode config model` applies at the next user turn`. Started with
  `--config <name>` it says it is pinned instead, which is D-82a's "the server
  says so itself rather than being warned about from outside".
- **The CLI's own report is the honest one.** It printed `Created  work —
  model-mk2 … key unchanged — the one "Peek" uses`, warned that the catalog was
  unavailable so the slug was taken as typed, and reported `images unknown to the
  catalog` — because the peek config's hand-set `acceptsImages: true` is one of
  the four fields a switch **re-derives** rather than carries (D-82). Exactly
  right, and visible rather than silent.

## X-43 — a file shown to Joshua that the model never read · 2026-09-10 · ✅ looked good (one fix while looking)

**Loaded:** `node harness/peek/peek.mjs up`, then two files dropped into the peek
workspace (`/tmp/jlcode-peek-7801/work`) — a 220×220 bar-chart PNG written by a
throwaway script, and a two-line `notes.md` — and

```bash
node harness/peek/peek.mjs chat "show: chart.png, notes.md"
node harness/peek/peek.mjs shot x43-file-url
```

`show:` is new in the offline driver (`src/session/fake.ts`) and is deliberately
`read:`'s opposite number: the file goes to *Joshua*, not to the model, so the
peek can see a picture the fake driver never looked at.

**Screenshot:** [`visual/x43-file-url.png`](visual/x43-file-url.png)

Confirmed with my own eyes:

- **The picture is there, in the transcript, rendered from a minted URL.** Not an
  attachment card — this is the agent's own markdown, `![chart.png](/conversation/
  cv_…/file/fu_…/0)`, and the browser fetched it back through the route. That is
  the whole of X-43 working end to end: `cv_e794cbe415ca`'s broken-image icon was
  this exact shape, failing.
- **The bytes never went to the model.** The `file_url` card reads `3 lines · 248 B`
  — three lines of text naming two URLs. A `read_file` of the same PNG would have
  put the image in the wire.
- **The markdown file is a link, not a broken image.** Which is the fix I made
  while looking: the first shot embedded *every* minted URL as `![…]()`, so
  `notes.md` drew a broken-image icon next to the chart — the driver making
  precisely the mistake `file_url`'s own description warns against. It now reads
  the mime out of the tool result and only images get an `![]()`. A test would
  not have caught this; nothing was *wrong*, it just looked wrong.
- **The headers are the pointer's, not the snapshot's.** Fetched from the live
  peek server: `content-type: image/png` / `text/markdown`,
  `x-content-type-options: nosniff`, and `cache-control: private, no-cache` —
  deliberately **not** the attachment route's `immutable`, because the file
  underneath can change while the URL stays valid.

## X-55 + X-50(2) — the unreadable chip, and the promotion that repaints wrong · 2026-09-15 · ✅ looked good (**the peek found a defect the filed row never named, and a bug in my own first fix**)

Two fixes in one commit because both are "the UI lies to you for a moment".
Also new in the tool: a **`type:<text>` step** for `peek click`, because the
promotion needed text in a composer and clicks alone cannot put it there — the
same reason `hover:` exists.

```bash
node harness/peek/peek.mjs up
node harness/peek/peek.mjs chat "read: /etc/hostname"       # → the out-of-fence card
node harness/peek/peek.mjs shot x55-remember-fixed
# the promotion: one live thread + one in history, then drive the peek composer
node harness/peek/peek.mjs click ".rail-item.history" "textarea" \
     "type:carry on from here" "footer.composer button" --settle 600 --shot x50-promoted-fixed
```

**Screenshots:** [`visual/x55-remember-chip.png`](visual/x55-remember-chip.png)
(before over after) · [`visual/x55-remember-fixed.png`](visual/x55-remember-fixed.png)
· [`visual/x50-promoted-pair.png`](visual/x50-promoted-pair.png) (before over
after) · [`visual/x50-promoted-normal.png`](visual/x50-promoted-normal.png) ·
[`visual/x50-promoted-before.png`](visual/x50-promoted-before.png).

Confirmed with my own eyes:

- **X-55 — `Remember /etc` is legible, and the number says how much.** Sampling
  the glyph and the chip fill straight out of the two PNGs: **1.19:1 → 5.82:1**.
  1.19 is not "hard to read", it is *the same colour*; 5.82 clears AA for body
  text. The chip now darkens the button it sits on instead of carrying
  `--panel-2`, so it stays right whatever `--accent` becomes.
- **X-50(2) — the pane holds the right thread through the handover.** Before, the
  promoted pane rendered the *live* session as a placeholder: title `session`,
  `1%` where the meter says `~1%`, `compact: cancelable` where the thread is on
  `suggest`. After, the pane keeps showing `HISTORY · The archived thread` with
  its real transcript until the descriptor lands, then swaps to the live pane
  with its title and `peek/model` chip intact.

**The race does not happen by itself, and that matters.** The first promotion
peek showed *identical* correct output before and after the fix, because on a
local server the `session-added` frame is written to the SSE stream before the
POST that caused it has even returned — the client is essentially never in the
gap. To see it at all I had to force the window open with a **throwaway** env
hook in `server.ts` delaying that one frame by 1200ms (written, used, reverted;
it is not in the commit). So X-50(2) is a **real but narrow** bug: it needs the
bus to fall behind its own POST, which is what a busy thread, a slow tab or a
buffering proxy does. It is not the constant the row implies.

**Two things the peek caught that reading did not:**

- **The row named the wrong symptom.** It predicted "the pane has no slice to
  render". What actually happens is worse and more visible: `reduceEvent`'s map
  conjures a bare `newSlice` for an id it has never seen, so the turn's own
  events beat the descriptor and the pane renders a session **with default
  identity** — and since `SessionState` carries no `model`, that slice kept
  `model: ""` for the rest of its life once the descriptor folded state only.
  That is `applyDescriptor`, and it would not have been written from the row.
- **My first fix released the hold onto that placeholder**, because it waited for
  `slices[promoting]` — "a slice exists" is true a beat before any *identity* is.
  Moving the release onto the descriptor frame fixed it, and then the *normal*
  path hung the peek open forever: the frame had already arrived before
  `setPromoting` ran, so nothing was left to listen for. Hence `describedRef` —
  a set of ids whose descriptor has been seen, consulted synchronously. **Both
  wrong versions were caught by looking, neither by the tests**, which is this
  discipline earning its keep twice in one slice.

**Left alone deliberately:** the *rail row* still reads `session` for as long as
the descriptor is late (`session.title || session.model || "session"`). That is
honest — a live session with no name yet — and it self-corrects. Hiding it would
mean hiding a running session from the rail, which is worse.

## P9b — the per-thread model picker · 2026-11-05 · ✅ looked good (one defect caught by looking; three more by reviewers' peeks)

**Recipe:**
- `peek up --model anthropic/claude-opus-5:online`.
- Then four configs added to the peek's temp `config/config.json` while the server ran, under two dummy keys: `…1a2b` holds Opus and Sonnet; `…9f3c` holds Sol and Luna (`openai/gpt-5.6-luna:flex`).
- `peek chat "hello there"`, then `peek click ".model-chip" ".mp-row@n" [".mp-confirm-actions .danger"]`.
- **Busy** = a `write:` turn left waiting on approval.
- **Deleted** = the config removed from config.json while the server ran.
- **Re-bind** = `folderBindings` edited while the server ran.

**Screenshots** (`harness/visual/`): `p9b-picker-open` · `p9b-same-key` · `p9b-cross-key-confirm` · `p9b-cross-key-applied` · `p9b-cross-key-again` · `p9b-pending-busy` · `p9b-pending-landed` · `p9b-deleted-config` · `p9b-deleted-confirm` · `p9b-deleted-repicked` · `p9b-deleted-promoted` · `p9b-edit-refused` · `p9b-midturn-picker` · `p9b-midturn-cross` · `p9b-midturn-pending` · `p9b-rebind-samekey` · `p9b-rebind-pinned`.

**Confirmed with my own eyes:**
- **Picker.**
  - The chip reads `…/claude-opus-5:online ▾`, cut from the front.
  - The popover lists "key …1a2b — Opus, Sonnet · this thread" first, then "key …9f3c — Sol, Luna".
  - Full ids are shown, wrapped and never cut. Opus is tagged current. There is no cost or fit line anywhere.
- **Same key.** One click on Sonnet switches the chip, and "switched to Sonnet (anthropic/claude-sonnet-5)" lands in the transcript.
- **Cross key.**
  - Sol opens an inline confirm under its group: "Sol uses a different OpenRouter key (key …9f3c) from this thread's (key …1a2b). Switch keys?" with Switch key / Cancel.
  - Going back asks again, with the fingerprints reversed.
  - A hovered row that is waiting on a confirm keeps its red border.
- **Pending while busy.**
  - With the approval card up, picking Luna leaves the chip on the running model, with `→ Luna · pending` beside it.
  - Approving finishes the turn, and then the chip flips and the marker lands after the reply.
- **Deleted config.**
  - The chip goes red with ⚠ and the lost model.
  - A red card under the transcript says the model no longer exists, with the picker open inside it.
  - The composer won't take focus.
  - A pick confirms against "This thread's key can't be confirmed…". Confirming clears the card and re-enables the composer.
  - Opening the thread from history and sending moves the pane to the newly created live session, with the card open and the typed text back in the composer.
- **Edit refusal on another branch** (`p9b-edit-refused`).
  - The thread runs: one → switch Sonnet → two → switch Opus → three, and then Sonnet is deleted.
  - Editing "two" shows a notice ("That edit would continue on Sonnet …, a model config that no longer exists — nothing was sent…").
  - The branch in view, which runs on Opus, stays unblocked.
- **Mid-turn, reading another branch** (`p9b-midturn-*`).
  - The thread is on Peek (`****`), switched to Tide (`…wxyz`); a `write:` turn waits on approval; then I rewound to the unswitched first reply.
  - The chip still names the running Tide model, but the picker heads "key **** — Peek · this thread" with Peek tagged current.
  - Tide asks the cross-key confirm. Switch key gives a pending pick.
- **Same-key folder re-bind** (`p9b-rebind-*`, from the round-5 reviewer's peek).
  - The binding moved to Sol on the same key while idle.
  - Reopening the picker tags Sol current.
  - One click on the held Peek row pins it ("switched to Peek (peek/model)").

**Caught by looking:**
- **X-46, back in the new chip.** The first deleted-state shot showed `⚠ openai/gpt-5.6-luna:fle…`: the ⚠ plus padding pushed the chip past `.pane-model`'s 320px cap, and CSS cut the tail. Fixed by taking the cap off `button.model-chip`; `fitModelLabel` already keeps the label to 28 characters. Re-shot with the tail intact.
- **A confirm opened out of sight.** The confirm inside the deleted-config card opened below the visible part of the thread. It now scrolls itself into view once, when it opens.
- **Defects the reviewers found by peeking, not by reading** (D-91):
  - A pick silently dropped mid-turn after a rewind (round 2, `r2-midturn`).
  - The same, after a same-key re-bind (round 4, reproduced with a probe and then seen fixed in round 5's peek).

## P9d — the pause card's "don't ask again" button · 2026-11-09 · ✅ looked good (**the peek found a defect: an unbraked loop starved Stop**)

**Setup:** run by the P9d implementer on peek pair 7821/9421, with the fake driver. The prompt was `loop: README.md` and `commands.toolRounds` was 3, so the D-79 card comes up after three rounds. The coordinator checked the screenshot.

**Confirmed by eye** (`p9d-stall-card.png`):
- The card shows the primary **Continue (budget → 6)** and, beside it, the secondary **Continue, don't ask again in this thread**. Both are readable on one row, inside the card's red border.
- The rail row reads `continue?`.

**Clicking the new button** with the real mouse, over CDP:
- The session kept running past the budget, and no new card appeared.
- The thread's `.jsonl` gained a `rounds-off` record.
- The server stayed responsive: a `state` request and then a Stop over HTTP both landed.

**Caught by looking:** the first click, before the fix, hung the server. With the pause off, the fake driver's loop never yielded, so no Stop request, log write or timer could run. The loop now yields once per round past the budget (D-93). A real driver always does network I/O, but a run with no brake must never lock out Stop.

## P9e — sub-agents nested in the rail, and agent cards in the transcript · 2026-11-10 · ✅ looked good (five cuts caught by looking; one stale-card defect found by a reviewer)

**Setup:** fake driver. The root script was `spawn: spawn: write: deep.txt | hi from the grandchild ;; msg: parent | hello from agent-2`, which builds root → agent-1 → agent-3 (waiting on approval), plus agent-2. The implementer peeked on 7831/9431, and the reviewers on 7841/9441 and 7851/9451. I looked at the PNGs myself.

**Confirmed by eye:**
- **Expanded** (`p9e-tree-expanded.png`): three indented levels. agent-1 reads dimmed "finished", and agent-3 reads yellow "needs approval".
- **Folded root** (`p9e-collapsed-lit.png`): the card is lit yellow, and its rollup reads "● agent-3 needs approval (3)".
- **Folded at depth 1** (`p9e-nested-fold-lit.png`): the status wraps whole under the name instead of being cut.
- **The rollup opens agent-3** (`p9e-open-grandchild.png`): a breadcrumb "Spawn: write… › agent-1 › agent-3", agent-3's own picker, a "← task from agent-1" card, the approval card, and the composer.
- **After Approve** (`p9e-approved.png`): agent-3 flips to "finished" live, and the lit border clears.
- **A child asking its parent** (`p9e-asks-parent.png`): an amber ring reading "asks parent". The folded root is *not* lit, and the parent's transcript shows "← question from agent-1".
- **A hard Stop over HTTP** with the tab open (`p9e-stop-retires-card.png`): the lit root drops to "agent-3 idle" with no reload.

**Caught by looking:**
- **Fixed by the implementer:**
  - Status labels were squeezed to "fi…" and "n".
  - A level-2 row caused a horizontal scrollbar.
  - The rollup cut "needs approval", first at the top level, then (round 1) at depth 1.
  - "asked its parent" was cut.
  - The notice wording "1 of its own sub-agent" read badly.
- **Found by the round-1 reviewer from a captured SSE stream:** a fanned Stop left the approval card alive in the client (D-94). Seen fixed in a real browser by the implementer and by the round-2 reviewer.
- **Noticed by the coordinator, filed as H-22(l):** the live list's overflow scrollbar is a light native bar on the dark theme.

## P9f — closed agents, the "N closed" fold, Wake after a restart · 2026-11-10 · ✅ looked good (two layout fixes and a red notice caught by looking; one stale Wake button found by a reviewer's peek)

**Setup:** fake driver. The implementer peeked on 7861/9461, and the reviewers on 7871/9471, 7881/9481 and 7891/9491. Restarts used the new `peek.mjs up --keep`, which restarts the server against the same config and conversations. I looked at the PNGs myself.

**Confirmed by eye:**
- **`p9f-closed-sink`:** closed agents are grey dashed one-line rows below the open siblings.
- **`p9f-closed-fold` / `-open`:** six closed fold into "▸ 6 closed", which expands in place.
- **`p9f-reopened`:** clicking a closed row reopens it with its transcript intact, and it rises into the open list.
- **`p9f-restart-history`:** after a restart mid-stream, nothing came back live. History marks the tree and nests agent-1…3 under it.
- **`p9f-restart-open`:** "open live" brings the root and its children back at rest.
- **`p9f-restart-interrupted`:** the root carries "wake 3". agent-1 reads orange "interrupted", agents 2 and 3 read "owes a reply", and each has its own wake pill.
- **`p9f-wake-running`:** mid-wake, every child reads "working…" with its pill gone. The Wake summary is a muted grey notice. **Stop is lit on the idle root** while its children work (H-22a).
- **`p9f-restart-woken`:** all children finished, and their notices reached the root.

**Caught by looking:**
- **Fixed by the implementer:**
  - Closed rows were full height with an empty second line; they are now one line.
  - The wake pill on the meta line squeezed the root's status to "o…"; it moved to the top line.
  - The Wake summary rendered in error red; it is now a muted `info` notice.
- **Found by the round-1 reviewer:** after Wake, agent-1 read "working…" but still showed a wake pill. A loaded session never announced `rest: null` (D-96). It was seen fixed in `p9f-wake-running`.
- **The reviewers' own peeks** confirmed:
  - close and sink with 6–7 closed;
  - Wake healing an open `run_command` / `ask` call after a restart;
  - a reopen bringing a closed grandchild's open parent back with it;
  - the tree spend staying whole across close, restart and reopen (round 3).

## P9f2 — a parent changes a child's mode · 2026-11-12 · ✅ looked good (one wrap caught by looking)

**Setup:** fake driver. The implementer peeked on 7901/9501, and the reviewers on 7911/9511 and 7921/9521. I looked at `p9f2-child-pane.png` myself.

**Confirmed by eye:**
- **`p9f2-before`:** under a CODE root, agent-1's rail row reads "finished · peek/model · ASK".
- **`p9f2-after`:** after `mode@agent-1#code:`, the row reads CODE, and the root's transcript shows an amber "→ set agent-1 to code / was ask" card.
- **`p9f2-child-pane`:** the child's mode toggle shows **code**. Its transcript reads "← task from root", then the amber "mode set by root to code" card, then "← root write: hello.txt…". The write reaches a manual-approval card, not an Ask refusal.
- **Live update (round-2 reviewer):** with a tab left open and no reload, agent-1's row went from CODE to PLAN when the root set it.

**Caught by looking:** with "needs approval" showing, the mode label wrapped to a third line. The model label now gives way first (`p9f2-rail-mode` reads "needs approval · peek/… · CODE" on one line).

## X-57 — the current row cancels a pending model pick · 2026-11-19 · ✅ looked good

**Setup:** fake driver, plus a second same-key config ("Peek B") in the peek's temp `config.json`.
The implementer peeked on 7871/9471, and the R1 reviewer on 7872/9472. Chrome was reached through a
`google-chrome` symlink to Playwright's chromium (H-28). I looked at `x57-pending-picker.png` and
`x57-cancelled.png` myself.

**Confirmed by eye:**
- **`x57-busy`:** a `run: echo hi` turn waits on manual approval. The chip reads `peek/model`.
- **`x57-pending-picker`:** after picking Peek B mid-turn, the chip reads `peek/model ▾ → Peek B · pending`.
  The reopened picker tags Peek "current" and Peek B "pending".
- **`x57-cancelled`:** clicking the current (Peek) row closed the popover, and the pending suffix is gone.
  The approval card is still waiting. Server state: `pendingModelSwitch` null.
- **`x57-turn-ended`:** after Approve, the turn ended on `peek/model`, with no model-switch entry in the
  transcript.
- **The R1 reviewer's own peek** saw the same flow with a `write:` turn, and a `DELETE` with nothing
  pending answering `cancelled:false`.

**Not seen:**
- The row's title tooltip; headless shots don't render native tooltips.
- The `cancelled:false` notices in the browser; peek can't stage that race.

Both are covered at Tier-0.


---

## X-61 — answered cards read as a record in history · 2026-11-24 · ✅ looked good

**Screenshots:** before: [`visual/x61-before-ask.png`](visual/x61-before-ask.png),
[`visual/x61-before-edits-run.png`](visual/x61-before-edits-run.png). After:
[`visual/x61-ask-form.png`](visual/x61-ask-form.png), [`visual/x61-ask-single.png`](visual/x61-ask-single.png),
[`visual/x61-edits.png`](visual/x61-edits.png), [`visual/x61-edits-collapsed.png`](visual/x61-edits-collapsed.png),
[`visual/x61-other-cards.png`](visual/x61-other-cards.png).

**Setup:** fake driver. Chrome came through a `google-chrome` symlink to Playwright's chromium on `PATH`
(the H-28 workaround). Forms were answered through `POST /session/:id/answer`, so each answer shape is
exact. The first navigate timed out once, as H-28 notes, and the retry worked.

**Before (what Joshua reported):** an expanded `ask` was pretty JSON args above the model's result
prose, and the D-72 decline note ran off the right edge. The collapsed line read
`[{"header":"Store","question":"Which store s…`. `apply_edits` was nested `old_string`/`new_string` JSON.

**Confirmed with my own eyes:**
- **The `form:` card reads like the card that asked it.** The STORE/TARGETS/TICKET/NOTES chips and their
  questions are shown, with `✓ sqlite` lit and `postgres` dimmed. `✓ dev` and `✓ prod` are lit beside `staging`.
  REQUIRED is on Ticket, with its typed `JL-42` under an accent rule. Notes reads *Declined — no answer
  given*, in muted italics. The header reads `4 questions — Store…` · `3 of 4 answered`.
- **Single questions:** "Ship it today?" shows all three options dimmed, then `NONE OF THE OPTIONS · TYPED`
  and "after the demo on Thursday". A declined one says `declined` in the header and shows the decline line.
- **The raw result stays one click away** under "as the model read it", wrapped rather than running off the edge.
- **`apply_edits`:** per file, `a.txt · 2 edits` with `alpha`/`ALPHA` and `gamma`/`GAMMA` as red/green
  pairs, then `b.txt`. The collapsed line reads `3 edits · a.txt, b.txt`.
- **`run_command`:** `command: ls -la` on one line, where it used to be a three-line JSON box.

**Caught by looking:** the first decline wording, "none of these was picked", read wrong under a question
that had no options. It is now "Declined — no answer given".

Not exercised visually: a parent agent's reply to `ask@parent` and a stopped `ask`. Both are covered at Tier-0.

---

## P10c — process notices and the Stop dropdown · 2026-11-26 · ✅ looked good

**Screenshots:** [`visual/p10c-stdin-card.png`](visual/p10c-stdin-card.png),
[`visual/p10c-stop-menu.png`](visual/p10c-stop-menu.png), [`visual/p10c-notice-card.png`](visual/p10c-notice-card.png),
[`visual/p10c-stop-kill.png`](visual/p10c-stop-kill.png),
[`visual/p10c-processes-write-card.png`](visual/p10c-processes-write-card.png).

**Setup:** fake driver on its own port pair, `JLCODE_PEEK_PORT=7811 JLCODE_PEEK_CDP_PORT=9421`, under the
peek's default `manual` policy. Approvals went through `POST /session/:id/approve`. Chrome came through the
H-28 symlink. The first `shot` timed out on `Page.navigate`, and the retry worked. Commands, in order:
`bg: cat`, `stdin: hello there`, the panel's Kill, `bg: sleep 300` under full-auto, then ▾ → "Stop and kill
processes", then a `write:` into the conversation's own `processes/` directory.

**Confirmed with my own eyes:**
- **The stdin card (P10b, first peek).** `write_file` has a COMMAND badge and "input to a running process —
  approval required by policy". It shows a STDIN tag, "to process task_… · running", `12 B`, `$ cat`, and then
  the exact bytes. There is no path field.
- **The tasks panel.** It is headed "running commands". Each row has a `background` tag, the command, its
  `task_…` id, the elapsed time and Kill.
- **The Stop control on an idle pane with only a background process.** The big Stop is dimmed and the caret
  is live. In the menu, "Stop LLM loop only" is greyed and "Stop and kill processes" is enabled, with its
  hint. The rail reads "process run…". The composer offers **Send**, not Queue.
- **The panel's Kill makes a notice that wakes the agent.** The card reads "process ended", then
  `task_… · killed by the user · 52s`, then `$ cat`, with a red (warn) edge. The fake driver's turn
  answered it. The panel went away, and Stop and its caret are both disabled.
- **"Stop and kill processes" parks the notice.** The session stays idle and no turn opens. QUEUED holds
  the `[Background process task_…` chip. The rail card carries the `wake` chip and reads "process noti…"
  (truncated by the card's width). My next message (the `write:` below) took the parked notice along with
  it, as R3 says. The notice landed **after** my message, as any queued agent message does, so the fake
  driver answered the notice (its last user message) and not the `write:`. I had to **resend** the
  `write:`; `p10c-processes-write-card.png` shows the first `write:`, the notice card and its answer above
  the resent one.
- **P10a's card for a write into `processes/` (first peek).** It shows "access outside the workspace"
  with the path. It offers **Allow once / Deny**, and no Remember. Denied.

**Not exercised visually:** a sub-agent's background process enabling the parent's kill item (covered at
Tier-0 by `treeHasProcesses`), and the timeout notice (covered at Tier-0). The two small "▯" glyphs under
replies are headless Chrome lacking the font for the reply controls. They are not a P10c change.

## D-111 — starting with no model config, deleting the last one · 2026-11-28 · ✅ looked good

Peeked on 7801 (fake driver) with the new `peek up --empty` (a config file with no model configs and
no bindings). Chrome came through the H-28 symlink again; the first navigate of each fresh server
timed out once and the retry worked.

- Server banner: "no model config for this folder yet — open the browser and follow the setup
  notice", with the `config add` alternative and https://openrouter.ai/keys.
- `d111-first-run.png` — the thread opens with an accent (not red) card: "No model is set up yet…",
  two steps with the openrouter.ai/keys link, and **Set up a model**. The chip reads "⚠ no model";
  the composer says "No model yet — set one up above to send." (First look: the card's text was red
  like an error, the chip said "session", and the composer still said "model no longer exists" —
  all fixed.)
- `d111-setup-dialog.png` — the button opens the manager straight on a blank form with a
  getting-started box (key link, name/model/key, "Press Create — it becomes this folder's
  default"), and a "Get a key at openrouter.ai/keys" link under the key box.
- `d111-created.png` — after Create: "folder default" tag and "Created "mine". It is this folder's
  default, so threads here can use it now." (First try: the dialog vanished the moment the card
  cleared, taking the line with it; the card now re-reads the thread on close.)
- `d111-first-send.png` — dialog closed: chip says `peek/model` before any send (the placeholder
  thread adopts the new default on its state read), and a message runs.
- `d111-delete-last.png` — Delete… on the only config: "It is the last config, so no OpenRouter key
  will be left on this machine…", no refusal.
- `d111-after-delete.png` — deleted and closed: the same thread is back on the setup card, the
  composer locked; `config.json` contains no `sk-or` string.

## X-62 — the model manager dialog · 2026-11-26 · ✅ looked good

Peeked on 7801 (fake driver) with three configs on three keys and a hand-written catalog cache
(names, windows, prices) in the peek data dir.

- `x62-manager.png` — the gear opens a full dialog: configs grouped by key (`key …aaaa`), the folder
  default tagged, the core fields, the key fieldset (keep / use the key from / enter new), "Advanced
  settings" folded. The (i) rendered as an empty box here (headless Chrome has no glyph for "ⓘ"), so
  it is now a CSS-drawn circle with an "i" — as seen in every later shot. Save now greys out when
  nothing changed (it looked enabled).
- `x62-clone.png` — Clone on "Client A — Sonnet": named "Client A — Sonnet copy", key preset to
  "use the key from …aaaa", model shows its catalog facts; the Model (i) opened its help text.
- `x62-catalog.png` — New config, typing "claude" in Model: the catalog list with name, context,
  price per M and "images".
- `x62-advanced.png` — the advanced fold: Prompt and Sampling sections, defaults named in the
  selects and placeholders, Temperature's help open. (Placeholders then lost a redundant
  "default:" prefix.)
- `x62-delete.png` — Delete… on the folder default: the warning says what happens to threads and
  asks for the new default.
- `x62-created.png` — the clone saved: listed under `…aaaa` beside its source, "shared with 1 other
  config", "Created …". On disk it holds Client A's key; nothing but last-fours reached the page.
- `x62-deleted-live.png` — the thread switched to "Client B — GPT-5", then Client B deleted in the
  dialog: on closing, the same tab shows the "model no longer exists — pick one" card with the gear.
  (First attempt showed nothing until a reload; the dialog now refreshes the thread's state after a
  change.)

## X-18a — copy a reply's markdown source · 2026-12-03 · ✅ looked good

Peeked on 7821/9431 (fake driver). Sent a message with `**bold**`, `` `code` `` and a fenced `ts`
block; the echo reply renders them as bold, inline code and a code block.

- `x18a-hover.png` — hovering the reply: the `.msg-tools` row reads 🔊 📋 ⓘ, the 📋 (title
  "copy markdown") sitting beside the speaker as asked. The glyph renders in headless Chrome (no
  empty box, unlike ⓘ in X-62).
- `x18a-copied.png` — hover, then a real click on the 📋: the button turned into an accent ✓
  within the 300 ms settle. The ✓ is only drawn when `copyText` resolved `true`, i.e. the browser
  accepted the write (on `localhost`, a secure context, so the async API path).
- **Reviewer's peek (7822/9432) read the clipboard back** over CDP (`Browser.grantPermissions` +
  `navigator.clipboard.readText()`): byte-identical to the entry's `text` from `GET /session/:id`,
  bold, inline code, list and fence intact. With `writeText` stubbed to reject, the fallback ran
  after the `await` and still landed the markdown (a `SENTINEL` written first was replaced), so
  the ✓ is honest there too. The row stays visible while the ✓ shows with the pointer away.
- Still not seen in a real browser: a non-secure LAN origin with no `navigator.clipboard` at all.
  Pinned Tier-0 in `test/web-clipboard.test.ts`.

## X-66a — live threads survive a restart (and a crash) · 2026-12-03 · ✅ looked good

Peeked on 7823/9433 (fake driver). Made two threads, x'd the first with a real click on its
rail ✕, then **killed the server with `kill -9`** (no `/shutdown`, no flush) and brought it back
with `peek up --keep` — same config and data dir, a new process. The serve banner read
`1 live thread reopened at rest (x one to close it)`.

- `x66a-before-x.png` — LIVE 2 (both threads), HISTORY 0.
- `x66a-after-x.png` — after the ✕: LIVE 1 (second thread), HISTORY 1 (first thread).
- `x66a-after-restart.png` — after the crash and restart: LIVE 1 (the second thread), focused
  and rendering its transcript; the x'd one is still under HISTORY only. The index held
  `live:true` for both, then `live:false` for the x'd one, and nothing else.
- `x66a-sent-restored.png` — clicked the restored thread, typed into the composer, Send: the
  message and the echo reply landed on it, the card stayed put, no "pick one" / unbound state.
- `x66a-history-promoted.png` — the case Joshua reported in X-66 c: clicked the x'd thread in
  HISTORY (peek), typed into the peek's composer, Send. It moved into LIVE (2), **highlighted
  and in the pane**, HISTORY 0 — no bounce to a blank or wrong-thread pane. The index gained a
  fresh `live:true` for it.
- Seen in passing, not X-66's: a restored thread's spend chip reads lower than it did before the
  restart ($0.0072 → $0.0038 on the same thread). Same `materialize` path as any history open, so
  it predates this slice. Hunch, unverified: `Session` re-seeds spend from the assistant entries'
  usage only (`session.ts` ~753), so spend that never became an entry (the auto-title call) drops
  out on reload. Flagged for filing, not fixed.

## X-50(1)a — the URL names the conversation; a pasted link opens it · 2026-12-03 · ✅ looked good

Peeked on 7841/9441 (fake driver) by the implementer, and independently by five reviewers on their own
ports over CDP. `peek` now prints the page's final URL after `shot`/`click`, since headless Chrome has no
URL bar and the bar is now part of what is checked. Restarts held one tab open across a `kill -9` + `up --keep`
(clear `serverPid`/`chromePid` in the state file first, or `up` kills Chrome too); a failed restore was
simulated by appending a `{kind:"live", live:false}` record to `index.jsonl` while the server was down.

- `x50-1a-history-click.png` — a real click on a HISTORY row: the peek is up and the bar went to the peeked
  thread's own `?c=`. A legacy `?session=` load had already rewritten the bar to `?c=`.
- `x50-1a-link-opens-peek.png` — that URL in a fresh load opens the read-only peek (HISTORY badge, title from the row).
- `x50-1a-link-sent-live.png` — Send from the linked peek: the thread moved into LIVE, highlighted, URL unchanged.
- `x50-1a-bogus.png`, `x50-1a-legacy-miss.png` — `?c=cv_doesnotexist` and `?session=sess_gone` land on the live
  thread with a red notice ending "This is a different thread." Never silent.
- `x50-1a-after-restart.png`, `x50-1a-after-restart-second.png` — after a restart both pre-restart links focus
  their reopened sessions, including the one that is not `sessions[0]`.
- `x50-1a-empty-roster-peek.png`, `x50-1a-empty-roster-bogus.png` — with every session x'd, a link opens its peek
  over the auto-created session; a bogus link's notice lands on that session.
- **The four restart variants the reviews found, each shown before → after the fix:**
  `x50-1a-reconnect-before/after.png` (a tab on a non-first thread slid to the first; now stays),
  `x50-1a-peek-restart-before/after.png` (same, behind a history peek; closing the peek now lands on the right thread),
  `x50-1a-unrestored-behind-peek-before/after.png` and `x50-1a-unrestored-nopeek-before/after.png` (the thread did not
  come back: silent before, the "did not come back after the restart; it is still in history" notice after),
  `x50-1a-two-restarts.png` (the notice survives a second restart). `x50-1a-blank-restart.png` — a never-typed thread
  falls back quietly, no false alarm.
- **The lesson:** no test caught any of the four; each was a real tab held across a real restart. Mocks of the bus
  cannot reproduce "every session id changed under an open tab".

## X-64a — two prices in the top bar · 2026-12-15 · ✅ looked good

Peeked on 7811/9411 (fake driver) by the implementer; the R1 reviewer peeked independently on 7812/9412 and closed an agent
mid-peek to confirm the total did not drop. Native hover tooltips do not show in headless screenshots; `test/web-spend.test.ts`
covers their text.

- `x64a-root-two-prices.png` — a root that spawned two agents: `$0.0176 · $0.0241 total`, the total muted.
- `x64a-subagent-one-price.png` — a leaf agent's pane collapses to one number, `$0.0032`.
- `x64a-root-cap.png` — a $0.02 cap on the root: chip `$0.0176 · $0.0241 total / $0.02` in red; the banner says
  "this thread and its agents have spent $0.0241 / $0.02". Before this slice it quoted $0.0176 — under the cap.
- `x64a-sub-cap.png` — agent-1 stopped by the same cap: chip `$0.0032 / $0.02`, banner "the whole agent tree has spent
  $0.0241 / $0.02". Honest until X-64b gives a sub-agent its own cap.

## X-64b — nested spend caps · 2026-12-15 · ✅ looked good

Peeked on 7821/9421 (fake driver) by the implementer over a tree root → agent-1, agent-2 → agent-3; reviewers peeked
independently in R1 (7822/9422) and R4 (7824/9424). Hover text is covered by `test/web-spend.test.ts`.

- `x64b-sub-own-cap.png` — a $0.01 cap on agent-2's pane: chip `$0.0088 · $0.0121 total / $0.01` in red, banner
  "this thread's cap: this thread and its agents have spent $0.0121 of $0.01". The root kept running meanwhile.
- `x64b-grandchild-bound-by-agent2.png` — agent-3, no cap of its own: chip `$0.0032 ⤒`, banner names "agent-2's cap",
  buttons name agent-2.
- `x64b-agent1-root-cap.png` — agent-1 stopped by root's $0.04 cap; banner names root, $0.0599 of $0.04.
- `x64b-root-chip-red.png` — root's chip red at `$0.0326 · $0.0599 total / $0.04` though root itself is not parked.
- `x64b-hint-chip.png` — the ⤒ ancestor-cap marker on a sub-agent's chip.
- `x64b-r4-root-raised.png` — R4: "Double root's cap" clicked on agent-2's pane raised root's cap to $0.04; agent-2
  resumed while agent-1 stayed parked on its own cap.

## X-69c — the pane shows an active wait · 2026-12-18 · ✅ looked good (after one fix)

Peeked on 7869/9469 (fake driver, full-auto) by the implementer. The fake driver gained `wait: <json>` (read_file's args
verbatim; no `process`/`path` → the last process named), so a real `read_file` wait runs offline against a real
background script (`serve.sh`: prints "Listening on http://127.0.0.1:8080" after 20 s) and real files in the work dir.

- **First look found a bug no test could:** the line was in the DOM with the right text but **0 px tall** — the
  transcript is a fixed-height flex column and the line's `overflow: hidden` (for the ellipsis) let it shrink to
  nothing. Fixed with `flex-shrink: 0` on `.wait-line`; `peek click ".wait-line"` reported the 853×0 box.
- `x69c-process-wait.png` — page **loaded mid-wait** (the snapshot path): "waiting on task_460b2bb44370 for
  /listening on/i · 8s" in the working word's place, above the running-commands panel.
- `x69c-process-wait-ended.png` — after the match: the line is gone, the read_file block shows the result.
- `x69c-file-wait.png` — page **open before the wait began** (the live-event path): "waiting on logs/app.log for new
  lines · 4s"; it read "· 0s" at the hover a moment earlier, so it ticks.
- `x69c-appear-wait.png` — "waiting for out/report.json to appear, then for /done/ · 3s".
- `x69c-appeared-following.png` — the file was created: "waiting on out/report.json for /done/ · 12s" — the phase
  changed and the clock carried on rather than restarting.
- `x69c-file-waits-ended.png` — after "done" was appended: cleared.
- Hover text (untruncated, "gives up after 1m" / "no time limit (forever)") does not show in headless shots;
  `test/web-wait-status.test.ts` covers it. Stop / message ends were not peeked; Tier-0 covers them.
- **R1 fix — Stop during a wait (peeked again on 7869/9469).** The review found Stop disabled, and the composer
  reading "Send", during a wait in a pane that was open when the turn began. The reducer had dropped `working` at
  every `assistant-end`, tool calls or not. Re-ran that repro (fresh full-auto pane open first, then
  `wait: {"path":"f.log","wait":"forever","until":"never"}`), probing the DOM over CDP:
  `x69c-r1-stop-live-during-wait.png`: line "waiting for f.log to appear, then for /never/ · 2s", Stop and its
  caret enabled, composer "Queue". At 25 s, still the same, with **no** "No response… Retry" banner (a tool round is
  not a hung request). Clicking Stop: the line cleared, Stop disabled, composer "Send", server `idle`, `wait: null`
  (`x69c-r1-after-stop.png`).
- **R2 fix: no false "looks hung" after a tool round (peeked on a fresh server, 7870/9470).** The R2 review found
  that the silence clock counted the tool round, so when the next model call started, the "No response for 22s ↻ Retry"
  banner could show for up to 2 s. The silence is now measured from the last event at render time (`hungFor`).
  Repro: `run: sleep 26` in full-auto, then at 3 s queue `hang: after the tool`. The DOM was polled every 250 ms
  from 3 s to 41 s, across the command's end and the start of the hanging request. **No banner at any point.** At
  ~51 s, 20+ s into the really-hung request, the banner did appear ("No response for 24s… ↻ Retry"),
  so the real case still works (`x69c-r2-really-hung.png`).
- **The working word during tool rounds.** Since R1 the rotating word ("noodling…") also shows while a foreground
  command or another tool runs. It sits just *above* the running-commands panel, where the wait line goes
  (`x69c-r2-tool-round-working-word.png`). It reads as "the turn is still going" and does not look odd next to
  the panel, so I kept it.

## X-05a — JLCode under a path prefix · 2026-12-22 · ✅ looked good

**Setup:** `peek up --prefix /x/y/` on 7821/9421, the fake driver, Chrome for Testing 159 (Playwright's chromium
symlinked as `google-chrome` on `PATH`, H-28). The new `harness/peek/prefix-proxy.mjs` sat in front of the server,
stripping `/x/y` and recording every request, `Location` or cookie path that left the prefix. `chat` seeded a thread
with `hello`, `read: shot.png` (an attachment) and `show: shot.png` (a `file_url` image written into markdown as
`/conversation/…`, the root-absolute form).

- `x05a-prefix.png` — `http://127.0.0.1:<proxy>/x/y/`. The page loaded (relative `./assets/…`), the bus was connected
  (green dot), and the URL picked up `?c=…` under the prefix. The attachment thumbnail and the agent's markdown image
  both rendered: the second one only works because `renderMarkdown` turned `/conversation/…` into `./conversation/…`.
- Sending from the composer (`.composer textarea` → Send) answered "You said: sent from the prefixed page". Closing
  the session moved it to HISTORY, and clicking the row opened the peek. The URL stayed `/x/y/?c=…` throughout.
- `x05a-prefix-link.png` — the conversation link opened at the **bare** prefix, `/x/y?c=cv_…`, in a fresh tab. The
  proxy redirected to `/x/y/?c=cv_…` (query kept), and the HISTORY peek opened with both images loaded from disk.
  This doubles as the reload check.
- `peek state`: **0 escapes recorded** after all of the above. A bare `GET /favicon.ico` is the browser's own
  request, made when a document with no icon link (a shared file opened from a link) is opened top-level. Since R1 the
  proxy lists it separately as `browser-implicit` and does not count it as an app escape.
- `x05a-root.png` — the same build at the root (`up --keep`, no prefix): page, bus, a `show:` image and the `?c=`
  link all as before. `/assets/nope.js` → 404 `text/plain` (it used to be index.html).
- Not peeked: the bus re-open after a `502` in a real browser (peek opens one tab per command, so it can't hold a
  page open across a server restart). `test/prefix-mount.test.ts` covers it through the same proxy with a
  spec-following `EventSource`. Sign-in under a prefix was not peeked either (peek binds to localhost, which has no
  auth); the same test walks it.

## X-05d — the fleet page · 2026-12-22 · ✅ looked good (Chromium 159 and Firefox 162; two fixes caught by looking, one by R1)

**Setup:**
- **Proxy:** `wrangler dev` on 8801 in local mode, with `DEV_SIGNIN=1` and `ALLOWED_GITHUB_IDS=1001`.
  - Wrangler's config, logs and state went to a temp dir, with `WRANGLER_SEND_METRICS=false`.
  - `CLOUDFLARE_CF_FETCH_ENABLED=false` makes places read Miniflare's stand-in "Austin, US" instead of a real
    location.
- **Machine A, `devbox`:** paired over HTTP as the CLI does, with its token written into the config's `fleet` block,
  so no real hostname shows. Two real `serve --fleet` instances ran on it under the fake LLM: `devbox · project`
  and `devbox · notes`.
- **Machine B:** labelled `<b>lab</b>-box` + a bidi override. A throwaway "hostile" connector used its token.
  - It named its instance `<script>alert("name")</script><img src=x onerror=alert(1)>` and reported two awaiting items.
  - It answered every relayed request with `Clear-Site-Data`, `NEL`, `Report-To`, `Set-Cookie` and
    `X-Frame-Options`, plus a page probing the parent, cookies and storage.
- **Driver:** Playwright 1.65.
  - `peek.mjs` drives a local `serve` and opens a tab per command, so it cannot hold one page across a `serve` or
    proxy restart.
  - Chromium at 1280×800 and an emulated phone (390×844, touch). Then the same walk in **Firefox 162**, the system
    snap, over WebDriver BiDi.
  - **Safari: no WebKit build on this machine, not checked.**
- **Results:** 53 checks in Chromium and 41 in Firefox, all passing on the final code. The scripts lived in the
  session scratchpad.

Kept screenshots:
- `x05d-desktop.png`: the page after `/auth/dev`.
  - Tabs for both instances, with the first online one framed at a freshly minted pass (`/i/<id>/p1…/`).
  - `sandbox` is exactly the relay's set. Inside the frame, `self.origin` is `"null"` and JLCode's bus dot is green.
- `x05d-badge.png`: the badge.
  - `run: echo …` paused for approval and the tab grew a **1** badge within the 2 s status debounce.
  - Clicking Approve inside the frame cleared it.
- `x05d-hostile-frame.png`: the hostile page, framed.
  - It reports `parent blocked: SecurityError`, `cookie blocked`, `localStorage blocked` and `origin: null`.
  - Its `fetch("/fleet/state")` fails CORS.
  - The document's response headers, as the browser received them, carried **none** of the five machine headers.
    Only the relay's CSP/CORS/referrer/nosniff were there.
  - `__Host-jlf_session` survived, and `/fleet/state` still answered 200.
- `x05d-offline.png`: an offline instance with nothing mounted.
  - With `notes`' `serve` stopped, its tab greyed with "just now".
  - Selecting it showed "Offline · last seen …" with **no frame and no pass**.
  - Restarting `serve` made the frame appear by itself.
- `x05d-paused.png`: the in-flight guard.
  - The proxy restarted with `GUARD_HOURS_PER_DAY=0.0004`, and the roster socket came back by itself.
  - A `loop:` turn spent the budget. The frame unmounted to "Fleet relay paused until 19:00" (UTC midnight in local
    time).
  - With the proxy restarted uncapped, the fresh snapshot remounted the frame by itself.
  - The `resetsAt` + jitter re-read (at midnight) is unit-tested.
- `x05d-phone-list.png`, `x05d-phone-instance.png`: the phone.
  - The list is the home screen, with no frame and the waiting total in its heading.
  - Tapping an instance gives back + a dropdown over the frame. The dropdown switches (still one frame), and back
    unmounts.
  - Inside the frame, JLCode's own page keeps its desktop layout (see below).
- `x05d-machines.png`: the machine list.
  - Machines read "paired 2026-12-22 from Austin, US" plus online or last seen.
  - `<b>lab</b>-box` is shown as text, with its bidi override already stripped by the DO.
  - Revoke asked first, naming the paired line, and the hostile tab went.
  - Forget is offered only on offline rows. It removed `notes` once that `serve` was stopped.
- `x05d-ff-chat.png`: Firefox, a chat streamed back inside the sandbox.

Also checked, without a kept screenshot:
- **Signed out:** "Sign in with GitHub" (→ `/auth/github?next=%2F`), nothing else.
- **Inside the frame:** a chat sent from the frame (a preflighted POST) streamed back.
- **History and `?i=&c=`:**
  - Opening a thread from HISTORY put `?c=cv_…` on the frame's URL.
  - `/?i=<id>&c=<that>` in a fresh tab opened the frame at `…/?c=cv_…`. The `c` is used once; switching tabs
    rewrites the address bar to `/?i=<id>`.
- **Attachments:** `read: shot.png` (a thumbnail) and `show: shot.png` (a `file_url` image) rendered. The thumbnail
  opened a popup on its relay URL, which carries `CSP: sandbox …; frame-ancestors http://localhost:8801`.
- **Model manager:** after an edit, closing it raised JLCode's own `confirm(…)` (`allow-modals`), and accepting
  closed it.
- **Rename:** renaming to `<script>alert(1)</script> notes` shows literal text, with no element made. The hostile
  name is text too, with a badge of **2**.
- **Recovery without remount:** with a mounted frame and `serve` stopped, the tab greyed and JLCode's own dot went
  grey **inside the kept frame**. On restart the dot went green by itself. The iframe element (tagged from the
  parent) and its pass URL were the same, so nothing remounted.
- **Expiry bar:** the mint answer's `exp` was rewritten in the browser to now + 8 s.
  - The pass lifetime is a constant and no dev var was added, so what is shown is the bar's timing. The real close at
    `exp` is X-05c's test.
  - The bar read "This view's pass expires soon — Reload", then "…expired — Reload", and the frame was left alone.
    Reload minted a new pass and the bar went.
  - `wrangler dev`'s `/pass` answer carries **no `Date` header**, so the clock-skew correction (`localExpiry`) is
    unit-tested only.
- **Sign out everywhere:** that page dropped its frame for "Sign in with GitHub". A second context on the same
  account fell back to the same by itself (roster `1008` → `/fleet/state` 401 → stop). A plain "Sign out" cleared
  the cookie.
- **Allowlist:** changed to another id, the page read "This proxy is private — your GitHub id is 1001…" (403), with
  no retries. With `ALLOWED_GITHUB_IDS` emptied it read "Proxy not configured" (503).
- **The 5-minute hidden unmount:** R1 peeked it with a scaled timer, including a page loaded already hidden. It is
  also unit-tested (`hiddenWatch`).
- **Status storm (R1's repro):** a machine sent a status every 20 ms.
  - Before the fix, 3 of 30 real presses on other tabs were lost: each delta rebuilt every tab button. Keyboard
    focus was dropped too.
  - Now the strip, dropdown and panel rows are patched in place, keyed by id. Result: 30/30 tab presses, 0 elements
    replaced (91 attribute/text patches), focus kept through 3 s, 10/10 Rename presses in the drawer, and 10/10 row
    presses on the phone's list.
  - After that fix, the walk's own selectors honour the kept-but-`hidden` badges and Forget buttons
    (`:not([hidden])`). The 53/53 (Chromium) and 41/41 (Firefox) above are from that corrected walk.
- **R2's add/remove storm** (instances added and removed while pressing): 45/45 presses landed, focus was kept, the
  order matched, a click on a gone id was harmless, and a focused "Try again" survived.
  - R2's two nits (a gone id's click is inert, and a removed row's focus goes to a neighbour) came after the full
    walk. A focused check covered them: the focused `notes` tab was forgotten, and focus moved to the `project` tab,
    not `<body>`.
- **Firefox 162:** the same walk.
  - Covered: sign-in, chat + badge + approve, history, `?i=&c=`, the attachment popup, the `confirm`, rename, the
    hostile machine (headers stripped, cookie kept, parent/cookie/storage blocked), offline → online, `/events`
    recovery with no remount, the expiry bar and the phone layout.
  - One harness note: Playwright's BiDi `fill()` does not fire React's input event, so the walk types real keys
    there.

**Fixed by looking:**
1. The strip was light over JLCode's dark page. It now uses JLCode's own palette, dark only like JLCode.
2. An offline instance kept its last "busy" dot. `badgeOf` now never calls an offline instance busy. It keeps the
   badge count, since sessions survive a restart (X-66).
3. Found by R1: deltas swapped buttons out from under clicks. Fixed by patching in place, above.

**Not peeked:** a real GitHub sign-in and avatar (there is no OAuth app locally, and `/auth/dev` sets no avatar), and
Safari.

**Seen, not this slice's:** inside a 390 px phone frame, JLCode's own page keeps its desktop layout. The rail takes
half the width and the topbar wraps (`x05d-phone-instance.png`). D-122 (i) has JLCode's page gain nothing for the
proxy, so this is flagged as a candidate backlog item.

## X-05f — JLCode on a phone, at the root, under a prefix and in the fleet frame · 2026-12-22 · ✅ looked good (two fixes caught by looking)

**Setup:**
- **Root and prefix:** `peek up` (then `up --prefix /x/y/`) on 7831/9441 under the fake LLM, seeded over the API with
  four threads: one with a 400-character unbroken word, a `wait:` with a long JSON path, a fenced code block and a
  three-item todo list; one paused on `run:` for approval; one on `form:` (the four-question ask); one closed into
  HISTORY.
- **Driver:** Playwright 1.65's Chromium (the npx cache), at **390×844** and **360×740** emulated as a phone (touch,
  `isMobile`) and **1280×800** desktop. The walk measured, at each step, `documentElement.scrollWidth` vs the window
  and `.thread`'s scroll vs client width, listed every control under 40 px tall and every text input under 16 px.
  `peek` itself gained `--viewport WxH` for the same look (below 700 px wide it emulates mobile + touch); its
  `click ".rail-toggle" ".rail-item.history" --viewport 360x740` walked the drawer under the prefix.
- **Fleet:** `wrangler dev` on 8804 in local mode (`DEV_SIGNIN=1`, `ALLOWED_GITHUB_IDS=1001`, `XDG_CONFIG_HOME` and
  `WRANGLER_LOG_PATH` in a temp dir, `WRANGLER_SEND_METRICS=false`, `CLOUDFLARE_CF_FETCH_ENABLED=false`). The machine
  paired over HTTP as the CLI does, as hostname `devbox`, its token written into a temp config's `fleet` block; a real
  `serve --fleet --name "devbox · project"` under the fake LLM. Signed in through `/auth/dev`, the fleet page's phone
  list → the instance, then JLCode driven *inside* the sandboxed frame at 390 and 360. The temp dir (state, token,
  logs) was removed after; `~/.config/.wrangler` gained nothing from this run (a concurrent `wrangler deploy` from
  another session did write there — see the X-05f report).

Kept screenshots:
- `x05f-before-phone.png`: before, at 390 at the root — the X-05d finding without the fleet: the rail takes half the
  width, the topbar stacks into seven rows, the transcript gets 176 px and scrolls sideways (3581 px).
- `x05f-phone-transcript.png`: after, 390, under `/x/y/`. One topbar row: ☰ (with the count of other sessions
  waiting on you), the model chip, Stop (◼ only), and `code ⋯`. A 220-character token wraps inside its bubble; a
  markdown table keeps its cells whole and scrolls within itself; a long URL wraps. `.thread` 390/390.
- `x05f-phone-menu.png`: ⋯ opened: journal, mcp, the context meter, spend, the mode switch, approval and compaction
  fold out as rows under the bar, in the flow (the transcript moves down, nothing is covered). All ≥ 44 px.
- `x05f-phone-360-drawer.png`: the rail as a drawer at 360, over a dimmed pane: LIVE (all three cards — the
  desktop divider's cap is dropped in the drawer), HISTORY, the folder toggle and NOTIFICATIONS, ✎/✕ always visible
  (no hover on touch). Tapping a card switched sessions and shut the drawer;
  tapping HISTORY opened the peek and shut it; the scrim and Escape shut it too.
- `x05f-phone-model-manager.png`: the model manager full-screen, its list stacked over the editor, fields 16 px and
  44 px tall, Revert/Save at the foot.
- `x05f-fleet-instance.png`: through the fleet at 390 — the fleet page's back + dropdown on top, JLCode's own narrow
  layout under it, inside the sandbox (`self.origin` `"null"`): one-line bar, a 300-character word wrapped, a code
  block scrolling in place. 0 sideways scroll in the frame.
- `x05f-fleet-360-approval.png`: through the fleet at 360 — the approval session, reached from the framed drawer;
  Approve/Deny full-size. A chat typed into the framed composer streamed back.
- `x05f-desktop.png`: desktop 1280×800, no regression: rail, the one-row topbar and the cards as before.

Also checked, without a kept screenshot:
- **Every surface at 390 and 360, root and `/x/y/`:** transcript, todo panel open, a chat streaming, model picker
  (spans the screen under the bar, 8 px margins), model manager, topbar menu, approval, ask form, the drawer, a
  history peek — **no sideways scroll anywhere** and **every text input at 16 px**. `peek state`: 0 escapes under the
  prefix.
- **The empty pane** (every session closed): the ☰ sits top-left, so the rail is still reachable.
- **Desktop no-regression, pixel-diffed** against the same seed on the untouched build: the topbar's rows are
  identical in every shot, and side by side the rail and cards match (the history row's clock differs). The transcript differs where intended: H-48's 400-character word now wraps (`.thread` 900/900, was
  3581/900). One visible desktop change rode along, deliberately (D-128): a short user message no longer wraps one
  word early (`run: echo hello from a phone` was two lines in an 85%-wide row; the bubble's 85% was cyclic).

**Fixed by looking:**
1. The H-48 rule first wrapped `todo:` as `tod / o:` on desktop: the user bubble's `max-width: 85%` resolved against
   its own shrink-to-fit column. The cap moved to `.msg-inner`, whose 85% is of the full-width row.
2. At 360 the bar first wrapped (☰ + chip + `◼ Stop ▾` + `code ⋯` = 362 px): Stop folds to ◼ on a phone and the chip
   takes what is left (basis 0, a 16-character front-elided label).

**R1 (review) — fixed and re-peeked:**
- **Tables split mid-word** (desktop too): `anywhere` was inherited by table cells. `.markdown table` is now a
  block that scrolls within itself with `overflow-wrap: normal`. Checked against HEAD's stylesheet swapped into the
  same page: a table that fits renders cell for cell the same at 1280 and 390 (`somewhatlongcellvalue`,
  `another_long_identifier_value` whole); at 360 a wide one scrolls inside its bubble (2173/285) and `.thread` stays
  360/360.
- **Ask options widened the transcript** (`BUTTON.opt` 1760 px at 360): `.opt` now wraps in its pill, live and
  answered. A sweep at 360 (root and `/x/y/`) measured `.thread` with every tool block and `<details>` opened:
  table, long URL, long inline code, `todo_write` + the todo panel with a 220-character item, a `read_file` error on
  a 240-character path, a long `wait:`, the spend popover (8…352), `write_file`/`apply_edits`/`run_command`
  approvals on long paths and tokens, the ask card and its answered record — **all 360/360**. 390 and 1280 too.
- **Drawer keyboard and a11y**, walked with the keyboard at 390, root and `/x/y/`: ☰ carries `aria-controls` →
  `#session-rail` and `aria-expanded`; Enter opens it and focus lands on the focused session's card; the pane is
  `inert` (25 Tabs never left the drawer); Escape shuts it and focus returns to ☰; Escape in the rename box cancels
  the rename and the drawer stays; Enter on another card switches, shuts, and focus lands on the *new* pane's ☰
  (deferred a frame — the first try reopened the drawer, because the same Enter's keypress clicked the freshly
  focused ☰); a scrim tap shuts it; widening to 1000 px with it open shuts it and lifts `inert`, and narrowing
  again leaves it shut. The fleet walk re-ran green in the sandboxed frame.
- **Nits taken:** in the drawer, LIVE and HISTORY share the height (no desktop cap; each at least one row); a
  sub-agent's crumb shares the row with the chip at 360 (one row, 57 px, both ellipsized); a pending model pick is
  an 8 px dot beside the chip, its words the title (CSS checked with the element injected — no second model config
  to pose a real pending pick); the journal drawer's ↻/✕ and the manager's ⓘ hit areas are 44 and 36 px.

**R2 nits, re-peeked at 390:** Enter in the rail's rename box commits it with no session switch and the drawer
open; ✕ on a live card with the drawer open hands focus to the neighbouring card (6 → 5 cards); with a history peek
up, opening the drawer focuses that history row. The table rule gained `width: max-content`: a fitting table is
still cell-for-cell HEAD's at 1280 and 390, and a wide one scrolls in place (2173/710 at 1280, 2173/285 at 360).

**Not peeked:** Safari/iOS (no WebKit build here) — the 16 px inputs are for its focus zoom, which only it does, so
that is asserted, not seen. A real phone's on-screen keyboard over the composer. Firefox at a phone width.
Emoji glyphs in the per-message tools render as boxes in this headless Chromium (no emoji font) — pre-existing, not
the layout.

## X-21 — a failed approve/answer, posed in a real browser · 2026-12-27 · ✅ after two fixes

[`visual/x21-card-back.png`](visual/x21-card-back.png) · [`visual/x21-reply-lost.png`](visual/x21-reply-lost.png)

`peek up`, then a CDP script that wrapped the page's `fetch` to fail three ways over a pending `write_file` approval:
- **POST never sent:** the card comes back, same request id, "Your approval was not applied", the note back in the composer.
- **POST and the state re-read both fail:** the card comes back from the local copy, "may not have arrived".
- **POST lands, reply lost:** no card, "the request you responded to is no longer waiting"; the file was written once.
- The question card: dropped, back, answered.

**Fixed by looking:** the note was lost when both requests failed; and "not applied" stayed up after the retry worked.

## X-63 — the pull-out terminal · 2026-12-27 · ✅ after fixes

[`open`](visual/x63-open.png) · [`vim`](visual/x63-vim.png) · [`after-exit`](visual/x63-after-exit.png) ·
[`paste-interrupted`](visual/x63-paste-interrupted.png) · [`restart`](visual/x63-restart.png) ·
[`reopened`](visual/x63-reopened.png) · [`disconnected`](visual/x63-disconnected.png) · [`lost`](visual/x63-lost.png) ·
[`two-pages`](visual/x63-two-pages.png) · [`phone-390`](visual/x63-phone-390.png) ·
[`phone-360`](visual/x63-phone-360.png) · [`phone-more-390`](visual/x63-phone-more-390.png) ·
[`prefix`](visual/x63-prefix.png) · [`relay`](visual/x63-relay.png) · [`unsupported`](visual/x63-unsupported.png)

Posed with `peek` and CDP scripts by the implementer and five reviewers, headless Chrome: colours, vim, less, top, drag to
resize, hide and show with a loop running, thread switch, reload, `up --keep`, ✕ and back from history, two pages on one
terminal, `--prefix /x/y/` (0 escapes), 390 and 360 wide (no overflow), a build with no PTY, and the real relay under
`wrangler dev`.

**Fixed by looking** (unit tests were green each time):
1. xterm puts the class `terminal` on its own element, so our `.terminal` rule hit it and the screen went blank after a
   flood and `clear`. Ours is `terminal-panel`.
2. The slide-in made xterm think it was hidden: about 1 reopen in 40–110 sat at the top of the old output.
3. `exit⏎exit⏎` typed the second one into the composer and sent the draft.
4. With latency, `ls⏎` right after F4 went to the model, and `echo rm notes` ran as `rm notes`.
5. Two same-tab revisits hung the page (Chrome keeps left pages connected). The first fix left the transcript stale after
   Back.

**Known, cosmetic:** `x63-lost.png` shows a white scrollbar beside the banner. **Not peeked:** Firefox, Safari, macOS,
Windows, a real phone's keyboard, the deployed proxy.
