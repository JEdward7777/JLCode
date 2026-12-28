# JLCode — Roadmap

Status: **building.** Architecture settled ([`DECISIONS.md`](DECISIONS.md) D-01…D-44e, no open
items). Phases **0–6 done** (M1 "talk to a client" + M2 "does real work" + M3 "real product" + **M4
"Fable-proof at scale"** all complete; the HTTP browser frontend P5a…P5f and the compaction slices
P6a…P6c all shipped). **Phase 6 — compaction (M4) — is DONE:** headless trigger detection (P6a) +
the safe-harbor engine (P6b) + trigger-mode UX, the cross-model summary path, and the live Fable
validation (P6c). Stack: **React + Vite** (D-39); serving/auth is a **CLI serve-mode surface**
(D-40). **Milestone M4 reached (O-02 resolved by design, D-38).** The post-v1 phases are done too:
**Phase 7 — MCP client** (X-01) and **Phase 8 — images** (X-37, live-validated in P8f). **Next:
post-v1 backlog** (see "Later" + the H-01 hardening item). *`observed_items_needing_filed_in_harness.txt`
is empty — its fifteen observations were triaged and filed 2026-09-13 as **X-46 … X-55**.* **X-40 — `config model`, switching a folder's
model without moving its key — is built and shipped (D-82/D-82a/D-82b, SPEC §4).** **Building: Phase 9 — per-thread model switching + background sub-agents (X-56, D-87/D-88/D-89), designed 2026-10-20; P9a ✅ 2026-11-04 (D-90), P9b ✅ 2026-11-05 (D-91), P9c ✅ 2026-11-07 (D-92), P9d ✅ 2026-11-09 (D-93), P9e ✅ 2026-11-10 (D-94), P9f ✅ 2026-11-10 (D-96), P9f2 ✅ 2026-11-12 (X-58, D-97), P9g ✅ 2026-11-12 (live, $0.008) — **Phase 9 complete.** ~~next P9g — paid, waiting on Joshua's level.** *Off the backlog since:
**X-55** and **X-50(2)** (D-85/D-85a, 2026-09-15).*

Principle: **bottom-up, runnable early.** Each phase leaves something that works and is
testable at the free tiers ([`TESTING.md`](TESTING.md) Tiers 0–1).

## Current status — resume here

> **When you update this block, check [`../README.md`](../README.md) too.** The README is the
> public face of the repo and deliberately carries **no status of its own** — it points here — but
> a phase that changes *how a user runs or drives JLCode* (new command, new flag, a different
> front end) does belong in the README. Keep the two from drifting; that is what stale-status rot
> looks like.

> **Resume block — 2026-12-27 (X-63 ✅ — the pull-out terminal).** **Next free ids: D-132, X-76, H-60.**
>
> F4 or `terminal` slides up a real shell in the workspace folder, one per thread, private to Joshua. D-131 (ratchet,
> R1–R4 FIX → R5 CLEAN): `src/terminal/terminal.ts`, `web/src/{TerminalPanel.tsx,terminal.ts,early-keys.ts}`. It also
> changed the main page: streams drop on `pagehide`, and a transcript is re-read after every reconnect. Filed: X-75 (six
> tabs per server), **H-56 and H-57 (the proxy's lockfile, and a current wrangler refusing the worker: fix before the
> next deploy)**, H-58, H-59. Not tried: Windows, macOS, Firefox, Safari, a real phone, the deployed proxy. **Next:**
> X-72 and H-52, as before.

> **Resume block — 2026-12-27 (X-21 ✅ — a failed approve/answer no longer strands the session, and a decision names its request).** **Next free ids: D-131, X-75, H-56.**
>
> D-130. The browser re-reads the settled state after a failed approve/answer/compact/continue POST, and `/approve` and
> `/answer` take a `requestId` and 409 (`stale-request`) on a mismatch. **Next: X-63, the pull-out terminal** — Joshua
> settled its design on 2026-12-27 (see the X-63 row in DECISIONS); build it.

> **Resume block — 2026-12-24 (X-73 ✅ — a parent agent is told "finished" once, when everything under the child is at a stop).** **Next free ids: D-130, X-75, H-56.**
>
> From Joshua's `cv_512c6eb9c465`: a coordinator sub-agent going idle over its own running sub-agent kept waking a
> ~731k-token root. D-129 (ratchet, R1–R3 FIX → R4 CLEAN): the finished notice is held while anything at or below the
> child has more to come, background processes included, then sent once. Errors, messages and questions still go up at
> once; what a person stops or closes releases it without opening a turn. Two live agent suites re-recorded (paid,
> approved). Filed: **X-74** (an agent sets itself a repeating wake-up), **H-53** (the command watchdog may not work —
> Joshua's hunch, verify first), **H-54**, **H-55** (older gaps in what a parent is told). Next is unchanged from the
> block below: X-72, H-52, X-05e, X-70, H-50, H-51.

> **Resume block — 2026-12-22 (the fleet is live — deployed, signed in, paired; post-deploy sign-in fixes).** **Next free ids: D-129, X-73, H-53.**
>
> Walked Joshua through `proxy/DEPLOY.md`: the proxy is live at `https://jlcode-fleet.hootowl7777-cloud.workers.dev`
> (open sign-up, guard 8 h), its three secrets set via a hidden-dialog script straight into `wrangler secret put`
> (never on disk or in the transcript), Joshua signed in on desktop and phone, machine "Oliver" paired as
> JEdward7777 and connected with `serve --fleet`. **Found live:** GitHub's token endpoint answers **429 with
> `Retry-After: 300`** ("Access to this site has been…") after several sign-ins close together — the first attempts
> of the day and the phone. Fixed and deployed (`e37f33c`, `7765d6b`, `f383c35`, `29d38bb`): our own token exchange
> with a distinctive User-Agent; a 429 is **not** retried server-side; the busy page states GitHub's wait, counts it
> down and retries by itself (≤ 3 per tab per 30 min); every sign-in failure page links to a fresh sign-in; the log
> carries GitHub's status, headers and body. Proxy tests **144**. **Next, in Joshua's order of interest:** **X-72**
> restyle the pairing page (`proxy/public/pair.html`/`pair.css` is bare — white, default controls — beside the dark
> fleet page); H-52 (compaction saves cut-off summaries — fix soon); X-05e (notifications from the proxy); pair
> Joshua's other machines; X-70; H-50, H-51. Redeploy after any `proxy/` change: `cd proxy && npx wrangler deploy`
> (Joshua is logged in; deploying his proxy is his call each time unless he says otherwise).

> **Resume block — 2026-12-22 (X-05f ✅ — JLCode looks right on a phone; the X-05 ratchet run is complete).** **Next free ids: D-129, X-72, H-53.**
>
> X-05f (D-128; R1 FIX → R2 CLEAN): JLCode's own page has a narrow layout at ≤ 640 px — the same at the root, under
> a prefix and in the fleet's sandboxed frame — with the rail as a drawer behind ☰, a one-row topbar folding the rest
> behind ⋯, 44 px targets, 16 px inputs, and H-48 fixed; desktop is unchanged but for short user messages no longer
> wrapping early. Green: root **1920**, `npm run test:proxy` **140**; **Safari unverified**. The proxy is **deployed
> by Joshua** at `https://jlcode-fleet.hootowl7777-cloud.workers.dev` (secrets set; sign-in and machine pairing in
> progress with Joshua). Remaining: X-05e (notifications from the proxy), X-70 (agent adapters), H-50, H-51, and
> **H-52** (compaction saves cut-off summaries and shows nothing — fix soon).

> **Resume block — 2026-12-22 (X-05d ✅ — the fleet page; ratchet, X-05f next).** **Next free ids: D-128, X-72, H-51.**
>
> X-05d (D-127; R1 FIX — clicks lost to rebuilds → R2 CLEAN): the fleet page works end to end. It has tabs with
> awaiting-input badges over each instance's own JLCode page, sandboxed at a fresh pass, one frame at a time. It also
> has the offline and paused placeholders, the expiry bar, `?i=&c=`, a phone layout (list, then back + dropdown),
> rename / forget / revoke and sign-out. It was peeked in Chromium 159 and Firefox 162 against `wrangler dev` + a real
> `serve --fleet`; **Safari unverified**. Green: root **1894**, `npm run test:proxy` **140**.
> **Next: X-05f / X-71** (JLCode looks right on a phone, proxied or not). Ratchet stop point: X-05f pushed. Outside the
> run: deploying (Joshua's step, `proxy/DEPLOY.md`) and X-05e (notifications from the proxy).

> **Resume block — 2026-12-22 (X-05c ✅ — the relay: Worker + a Durable Object per person; ratchet, X-05d next).** **Next free ids: D-127, X-72, H-51.**
>
> X-05c (D-126; R1–R2 FIX → R3 CLEAN): `proxy/` is a deployable Cloudflare Worker — GitHub OAuth (`arctic`), a `Person`
> DO per account holding the roster and the hibernatable machine and fleet-page sockets, the relay under
> `/i/<id>/<pass>/` (pass-only, sandboxed, header allowlist, credit, cancel, liveness alarm, in-flight guard) and the
> `Pairing` DO for typed codes; `proxy/DEPLOY.md` is the checklist. **Joshua's call: open sign-up by default**
> (`ALLOWED_GITHUB_IDS="*"`, guard on at 8 h; a list of ids makes it private). Root fix on the way: the connector paces
> big single-buffer bodies by credit. Green: root **1894**, `npm run test:proxy` **109**; `proxy/scripts/interop.mjs`
> drove the real connector and CLI through `wrangler dev`. The fleet page is still a placeholder.
> **Next: X-05d** (the fleet page — UI + peek), then **X-05f / X-71** (JLCode looks right on a phone, proxied or
> not — Joshua, 2026-12-22). Ratchet stop point: X-05f pushed.

> **Resume block — 2026-12-22 (X-05b ✅ — instance identity, pairing and the connector; ratchet, X-05c next).** **Next free ids: D-126, X-71, H-51.**
>
> X-05b (D-125; R1 CLEAN): `jlcode fleet pair <url>` pairs a machine by a typed device code (the secret is made locally,
> only its hash is sent; the approving login is printed prominently), `fleet unpair` and `fleet` (status) round it out,
> and `Config.fleet` survives `normalize`. `serve --fleet [--name …]` starts `src/fleet/connector.ts` on `ws`: requests
> come down the framing of `src/fleet/protocol.ts` (dependency-free, for `proxy/` to import) and are answered in-process
> by `app.fetch(req, {[RELAYED]: true})`, which skips an outward serve's password guard; bodies stream coalesced,
> chunked and credit-bound; cancel, keepalive, backoff and the stop conditions are in; the agent-neutral status summary
> is pushed on change. Tested against a fake relay and a fake pairing endpoint. Free tiers green: **1893**.
> **Next: X-05c** (the relay — Worker + a `Person` DO per person — in `proxy/`, local Workers runtime). Ratchet stop
> point: X-05d pushed. Still pending: Joshua's confirmation of the required `ALLOWED_GITHUB_IDS` allowlist (D-123).

> **Resume block — 2026-12-22 (X-05a ✅ — JLCode serves under any path prefix; ratchet, X-05b next).** **Next free ids: D-125, X-71, H-50.**
>
> X-05a (D-124; R1 CLEAN): every URL the client and server hand out is document-relative (`api.ts`, Vite `base: "./"`,
> favicon, attachment URLs, agent markdown links via a `renderMarkdown` hook), sign-in works under a mount (`POST /login`,
> a cookie with no `Path`, a relative one-hit redirect), and the event bus re-opens with backoff after an HTTP error such
> as the relay's `502`. Also: `/assets/` misses 404, `CSP: sandbox` on file and attachment bytes, an SSE `: keepalive`
> after 25 s idle. Guarded by a source scan and a walk through `harness/peek/prefix-proxy.mjs` with zero escapes;
> `peek up --prefix /x/y/` gives the real-browser look. Free tiers green: **1825**. **Next: X-05b** (instance identity,
> pairing and the connector). Ratchet stop point: X-05d pushed. Still pending: Joshua's confirmation of the required
> `ALLOWED_GITHUB_IDS` allowlist (D-123).

> **Resume block — 2026-12-21 (X-05·0 ✅ — the fleet proxy's settled design; ratchet, X-05a next).** **Next free ids: D-124, X-71, H-50.**
>
> X-05·0 (D-123; R1–R8 FIX → R9 CLEAN; docs only): DECISIONS "X-05 — fleet proxy: settled design" turns D-122 into a
> build plan for X-05a–d. Key calls: JLCode dials out over a WebSocket (custom framing on `ws`) to a `Person` Durable
> Object per GitHub account; GitHub OAuth, limited by a required `ALLOWED_GITHUB_IDS` (pending Joshua's confirmation);
> machines pair by a **typed** device code; instance content runs **sandboxed off the proxy origin**, reached by a
> per-instance pass, never the person's cookie (Joshua's protocol-level fix: a device cannot command other devices);
> relay response headers pass an allowlist; no response timeout, a liveness alarm instead; the in-flight budget guard
> is off by default; X-70 (agent adapters) filed. **Next: X-05a** (JLCode serves under any path prefix). Run as the
> ratchet (Joshua), stop point X-05d pushed.

> **Resume block — 2026-12-18 (X-69 ✅ complete — X-69c, the pane shows an active wait; ratchet run done).** **Next free ids: D-122, X-70, H-50.**
>
> X-69c (D-121; R1–R2 FIX → R3 CLEAN): while a `read_file` wait lasts, the working-word line reads "waiting on <target> for <pattern|new lines> · <elapsed>" or "waiting for <path> to appear…", with the deadline in the hover; it survives a reload and clears on every way a wait ends. Fixed on the way (pre-existing, exposed by the line): a turn now stays *working* through its tool rounds, so Stop stays live, the composer queues, and a background tab no longer blips "idle" on every tool round; "looks hung" is measured at render time and never counts tool-round silence. Free tiers green: **1794**. Filed H-48 (long unbroken messages scroll the transcript sideways) and H-49 (a pre-send compaction shows the hung banner, whose Retry errors). **X-69 is complete** (a, b, c). Later addition noted in the design: background waits on several things at once.

> **Resume block — 2026-12-18 (X-69b ✅ — waits on a file being appended to; ratchet, X-69c next).** **Next free ids: D-121, X-70, H-48.**
>
> X-69b (D-120; R1–R4 FIX → R5 CLEAN): `read_file(path:)` gains `wait`, `until`, `iuntil` — follow a log, wait for a file to appear, end on truncation/replacement/deletion. Plain reads of a file once waited on keep offered offsets meaningful (continued lines, "nothing after line T yet"); the agent's own write/edit/delete tools forget the file so edits are never rotations; a plain read of a file changed from outside says so in one line and reads normally. A UTF-8 character cut at the 8 KB sample no longer gets a file refused; a cut tail on a plain read is held back with a note, never silently. Live fixtures re-recorded (≈$0.084; agents-p9g-live (e) needed three recordings — gpt-4o-mini's root sometimes writes the file itself; replay is deterministic). Free tiers green: **1759**. Filed H-44…H-47 (FIFO read blocks, symlink check-then-read race, a line wider than the char cap loops its cursor, a small followed log refused mid-character). **Next: X-69c** (the pane shows an active wait; UI slice, Tier-0 + peek + VISUAL-LOG).

> **Resume block — 2026-12-17 (X-69a ✅ — waits on a background process; ratchet, X-69b next).** **Next free ids: D-120, X-70, H-44.**
>
> X-69a (D-119; R1–R6 FIX → R7 CLEAN): `read_file(process:)` gains `wait` (seconds or "forever"), `until`, `iuntil` (RE2). Results always say why they returned; Stop and inbound messages interrupt (named sender). The continuation rule for lines still being written (offset K includes the unseen rest of line K−1) keeps prompt → reply flows lossless; a seeded fuzz guards it. Live fixtures re-recorded ($0.0745, approved by Joshua for this build: paid runs under $5 need no ask **for X-69 only**). Free tiers green: **1703**. **Next: X-69b** (file waits) then **X-69c** (pane), ratchet; `path:` waits are refused with "not yet supported" until X-69b. X-69b will change read_file's description again → re-record the same three fixtures and prune.

> **Resume block — 2026-12-15 (X-64 ✅ — two prices + nested spend caps; ratchet).** **Next free ids: D-118, X-69, H-44.**
>
> X-64b (D-117; R1–R3 FIX → R4 CLEAN): a cap belongs to the pane it was set on and limits that thread plus everything under it; an agent stops at the first cap it hits (own or an ancestor's), the banner names it, and raising from an ancestor-bound pane raises that ancestor's cap. Sub-agent chips hint at an ancestor's cap. The cap is now checked before *every* model call (compaction and the watchdog included). The reviews also closed: a raise under a persistence fault no longer shows a stale banner whose buttons could lower the cap; a Compact click refused by a cap carries only that turn's resume. Filed: **H-43 (caps never survive a restart — pre-existing)**; X-68 (async questions) designed by Joshua, not built. Free tiers green: **1628**. **Next:** H-43 or X-68 (Joshua's pick), then H-38.

> **Resume block — 2026-12-15 (X-64a ✅ — two prices in the top bar; ratchet).** **Next free ids: D-117, X-68, H-43.**
>
> X-64a (D-116; R1–R2 FIX → R3 CLEAN): the spend chip shows the thread's **own** spend and its **total** (own + every agent under it, closed/unloaded/orphaned included), one number when they print the same, hover text on each. The total rides the `subtree` event, re-announced up the ancestors on every spend. The cap's "/ $X" and the banner quote the figure the cap measures. Spend walks are cycle/duplicate-safe. Filed: H-41 (`loadOpenBelow` cycle guard), H-42 (`peek shot` output path), X-67 (Wake in the top bar). Free tiers green: **1603**. **Next: X-64b** — nested caps (a cap on any pane limits that agent's subtree; an agent stops at the first cap it hits; the banner names which cap; a sub-agent pane hints when an ancestor's cap applies — Joshua, 2026-12-15), ratchet, then H-38.

> **Resume block — 2026-12-03 (X-50(1) ✅ — the URL names the conversation; a link opens it; ratchet).** **Next free ids: D-116, X-67, H-41.**
>
> X-50(1)a (D-115; R1–R4 FIX → R5 CLEAN): `?c=<conversationId>` written from whatever the pane shows (a peek included); a
> link focuses a live holder, else opens a read-only peek that goes live on send; a 404/deleted/malformed link or a dead
> `?session=` falls back **with a red notice, never silently**. After an X-66 restart the tab finds its thread again by
> conversation; a thread that did not come back says so through one waiting-notice slot that survives restarts and peeks.
> `GET /conversation/:id` gains `title`/`row`. `peek` prints the page URL after `shot`/`click`. Filed: **H-38 (path traversal
> on conversation ids — pre-existing, fix soon)**, H-39 (promotion caught by a restart), H-40 (leftovers). Free tiers green:
> **1591**. **Next:** H-38, then the post-v1 backlog.

> **Resume block — 2026-12-03 (X-18 ✅ + X-66 ✅ — copy a reply's markdown; live threads survive a restart; ratchet).** **Next free ids: D-115, X-67, H-38.** *(H-37 filed after this block: watchdog journal trail ✅, ask timeout OPEN.)*
>
> X-18a (R1 CLEAN): a 📋 beside the 🔊 copies the reply's raw markdown. X-66a (D-114; R1 FIX → R2 CLEAN): root threads carry an
> open/closed mark in `index.jsonl` (`{kind:"live"}`, newest wins, absent = closed), written when it changes; `serve` reopens this
> folder's open roots at rest before it listens, each fail-safe; a server in another folder never moves this folder's marks.
> Peeked through a `kill -9` restart. Filed from the reviews: H-34 (spend lost on reload, pre-existing), H-35 (two `serve`s in one
> folder both restore the same threads), H-36 (X-66a leftovers). Free tiers green: **1543**. **Next:** X-50(1), which pairs with X-66.

> **Resume block — 2026-12-03 (X-53 ✅ — prompt-cache TTL per model config, default 1h).** **Next free ids: D-114, X-67, H-34.** *(Filed 2026-12-03, nothing built: X-64, two prices in the top bar and the cap on the total; X-65, turn the tool-round pause off up front; X-66, live threads survive a restart. H-33 gained the Wake-on-the-wrong-fork case.)*
>
> Measured first (D-112: live probes + offline replay in `harness/cache-ttl/`; always-1h beat every adaptive rule, even a
> perfect-foresight one, because upgrading a warm 5m cache re-writes the prefix). Built through the ratchet as X-53a (D-113):
> `cacheTtl: "5m"|"1h"` in the field registry (manager dialog), absent ⇒ 1h, one TTL for every call of a thread,
> `cache_write_tokens` recorded. Bedrock/Vertex accept it. Free tiers green: **1517**. X-18 (copy reply markdown) re-raised
> and pinned. **Next:** the post-v1 backlog.

> **Resume block — 2026-11-28 (D-111 ✅ — no model config is a normal state).** **Next free ids: D-112, X-64, H-34.** *(Filed 2026-12-03, nothing built: X-63, a pull-out terminal; H-33, a sub-agent's reply lands on the branch in view — open design question.)*
>
> Joshua: allow deleting every config (a shared machine) and the `--config`-pinned one; start with no
> config and set everything up in the browser, with an obvious path and an OpenRouter link. **Built
> (D-111):** delete refusals removed; `serve` starts unconfigured; threads build on a keyless
> placeholder; an unswitched branch with no folder default refuses (`reason: "unbound"`) rather than
> run on the held key; setup card + manager getting-started box + openrouter.ai/keys link; first
> config for a folder becomes its default. Peeked end to end with `peek up --empty` (VISUAL-LOG
> "D-111"). Free tiers green: **1505**.
>
> **Next:** the post-v1 backlog.

> **Resume block — 2026-11-26 (X-62 ✅ — model manager dialog).** **Next free ids: D-111, X-63, H-33.**
>
> Joshua asked for a browser dialog to manage model configs: clone (copying the key), replace or enter
> a key, delete old ones, every setting editable with an explanation, advanced folded, kept current as
> settings grow. Settled over five questions (D-110). **Built:** `src/config/fields.ts` (one field
> registry, compile-time coverage guard), `src/config/manage.ts` (pure ops), `src/server/config-routes.ts`
> (`/model-config-fields`, `/model-configs` CRUD, `/default`, `/model-catalog`), catalog names,
> `web/src/ModelManager.tsx` + `model-manager.ts`, the gear in the picker. Keys never reach the browser.
> Peeked (VISUAL-LOG "X-62"). Free tiers green: **1500**. Not run through the ratchet (Joshua didn't ask).
>
> **Next:** the post-v1 backlog.

> **Resume block — 2026-11-26 (Phase 10 ✅ complete — X-36 background processes; P10a, P10b, P10c pushed).**
>
> **Next free ids: D-110, X-62, H-33.** Joshua designed X-36 over nine questions (D-104) and asked for it
> through the ratchet. All three slices are built, reviewed CLEAN and pushed:
> - **P10a ✅ (D-107):** output on disk under `<data>/processes/<conv>/<task>/`, `read_file(process:, stream:)`,
>   negative offsets everywhere, truncation note with id+offset, dispose on close, heartbeat sweep,
>   read-only fence root, Win32 `tree-kill` (mock-tested only).
> - **P10b ✅ (D-108):** `run_command(background: true)`, `write_file(process:)` stdin with its own gate and
>   card, `delete_file(process:)` kill, `list_dir(processes: true)`, watchdog `action: background`, Stop
>   spares background, `POST stop {killProcesses}`.
> - **P10c ✅ (D-109):** completion notices (new `InboundMeta` kind `process`, none for `delete_file`),
>   `QueuedMessage.parked` gating `drainQueue` (Wake bypasses; X-31's nudge treated as parked), hard Stop
>   parks notices, browser notice card, tasks panel id + background tag, "Stop and kill processes" in the
>   Stop menu, plain Stop off for background-only panes, busy send falls back to queue. Peeked
>   (VISUAL-LOG "P10c"); README drive section updated. Code R1 CLEAN → R2 FIX (busy code never sent on
>   the real path) → R3 CLEAN. No re-record needed.
>
> **G-02 consumed: total $0.079** (P10a $0.037, P10b $0.042). Free tiers green: **1470**.
>
> **Open, filed:** H-31 (`cmd &` foreground never returns; also a daemon of a finished task outlives
> close), H-32 (older tests leak temp dirs), H-27 (narrowed by `parked`). Windows paths of Phase 10
> are mock-tested only — worth a real Windows run.
>
> **Next:** the post-v1 backlog. This thread is long; a fresh thread resumes cleanly from here.

> **Resume block — 2026-11-24 (X-61 ✅ — answered cards read as a record in history).** **Next free ids: D-104, X-62, H-30.**
>
> Joshua reported that an answered `ask` card was very hard to read in history, and asked for the other cards to be checked too.
> **Built (D-103), browser only, nothing new stored:**
> - An answered `ask` reads as questions, options with the picked ones lit, and answers, with declines shown as declines.
>   It is read back from `formatAnswers`' output, so old logs render too.
> - `apply_edits` shows anchor/replacement pairs per file.
> - Every other tool's args are labeled fields, with strings unescaped.
>
> Peeked (VISUAL-LOG "X-61"). Agent cards, `write_file`, and the todo/model-switch marks already had their own views.
> Build + free tiers green: **1346**.
>
> **Next:** unchanged, the post-v1 backlog. H-27 is small and pairs with H-25's leftovers. H-28 bit again
> (the symlink workaround worked).

> **Resume block — 2026-11-19 (ratchet run X-59 → X-60 → X-57 — all ✅, run complete).** **Next free ids: D-103, X-61, H-30.**
>
> Joshua asked for X-59, X-60 and X-57, in that order, through the ratchet, with the plan ratcheted first.
> The plan is in "Phase 9 follow-ups" below and took five review rounds, R5 CLEAN. Joshua's calls:
> - X-57: picking the current row cancels a pending pick.
> - Paid re-records are approved up to **$1 in total**.
> - X-43 is marked built (`982b207`).
>
> **X-59 ✅ (D-100):** spawn_agent's `model` accepts an unambiguous model id, and "default" gets a specific
> refusal. Re-record cost **$0.0089**, which is the spend so far. 60 orphan fixtures were pruned, and H-26 is filed.
> Build + free tiers green: **1304**.
>
> **X-60 ✅ (D-101):** the finished notice says how many messages the child sent since its last notice.
> Dropped messages are not counted. Three code rounds:
> - R1 found that a hard Stop could leave a dropped result still counted.
> - R2 found a test that leaned on H-27, which is now filed.
>
> Re-record cost **$0.0029**, so total spend is **$0.0118**. P9g went from 52 to 40 calls, and 29 orphans were pruned.
> Build + free tiers green: **1315**.
>
> **X-57 ✅ (D-102, amends D-91):** while a pick is pending, clicking the current row cancels it, through
> `DELETE /session/:id/model/pending`. Two code rounds. R1 found an order-dependent test. Peeked by the
> implementer and the R1 reviewer (VISUAL-LOG "X-57"). The README picker bullet now mentions it.
> Build + free tiers green: **1326**.
>
> **Run total: $0.0118 of the $1 grant**, which is now spent and closed. Filed during the run: **H-26** (four old orphan fixtures,
> to prune when G-01 is spent), **H-27** (a Stop in the post-turn title window can drain a parked
> notice), and **H-28** (the peek tool can't find Chrome here).
>
> **Next:** the post-v1 backlog. H-27 is small and pairs with H-25's leftovers.

> **Resume block — 2026-11-17 (H-25 ✅ — closes H-11).** **Next free ids: D-100, X-61, H-26.**
>
> **What happened:** a sub-agent hung forever in a real session. Its turn read `config.json` again (D-87)
> mid hand-edit, the `SyntaxError` escaped to the coordinator's log, and the agent sat `running` with
> nothing told to anyone.
>
> **What was built (D-99), through the ratchet in four rounds (R4 CLEAN):**
> - **Layer 1:** an unreadable config store is not a deleted config. The session keeps its last good
>   config and logs one warning per streak.
> - **Layer 2:** a backstop in `Session.advance`. Any throw becomes a retryable error with
>   `settled` "failed", so a parent hears.
> - **The rule on `advance`:** entry points only decide before it; all writes happen inside it.
>
> Build + free tiers green (**1295**). Leftovers are filed as **H-25**.
>
> **Next:** unchanged from the block below.

> **Resume block — 2026-11-12, later (Phase 9 complete — P9a…P9g ✅).** **Next free ids: D-99, X-61,
> H-25.**
>
> **P9g, the live validation, is done:** **$0.0082** for 60 calls on `openai/gpt-4o-mini` (sibling
> `openai/gpt-4.1-nano`). Approved by Joshua 2026-11-12. P9c's Tier-1 test and five P9g scenarios
> are recorded and replay free. Three review rounds removed the "is it recorded?" skip gates, so a
> changed request now fails loudly instead of skipping quietly, and tightened (b), the mid-task
> correction, so it proves the correction lands before the child's next call.
>
> **What the model did with the tools:**
> - It spawned and ended its turn, named children correctly, routed a child's `ask(to: parent)` and
>   answered it with `send_message`, and passed a mid-task correction on.
> - It loosened a stuck Ask child with `set_agent_mode` unprompted, then nudged it with `send_message`.
> - It passed `mode` to `spawn_agent` freely.
> - **Two wastes, filed:** **X-59**, where it guessed `spawn_agent`'s `model` as "default" or a raw slug
>   and recovered from the error; and **X-60**, where the finished notice's wording made the root ask
>   for results it already had (about 3 extra calls per tree).
>
> **The P9f2 flake is closed (D-98).** "tightening > caps the child's live sub-agents now…" failed
> once under heavy load. The hunt found no product race: `capBelow` / `modeLanded` run synchronously,
> and an `idle()` probe held 287/287 times. The likely cause was found, though: fsync per record makes
> agent tests disk-bound, and another p9f2 test hit 22s against the 20s timeout under fsync stress.
> The agent suites now use `ConversationStore({ fsync: false })`, which cuts them from about 63s to
> about 2s, or from 2 minutes to 2s under stress. Production still fsyncs.
>
> **Next:** the post-v1 backlog; see "Later", H-items and X-items. Natural candidates from Phase 9:
> X-59/X-60 (wording fixes, needing a cent of re-recording), X-57 and H-17…H-24.

> **Resume block — 2026-11-12 (Phase 9 — P9a…P9f2 ✅; next P9g, approved).** **Next free ids:
> D-98, X-59, H-25.**
>
> **P9f2 — a parent changes a child's mode — shipped (D-97, X-58).** This was Joshua's feedback
> from using sub-agents: a child spawned in Ask that needs Code could only complain. Two review
> rounds. R1 found that a child could loosen its own child while its own tightening was held,
> leaving a code grandchild under an ask parent (ceilings now read `modeAhead`, and a landed mode
> caps below). It also found that the mode note cancelled the spawn yield at the cost of an extra
> billed call. R2 CLEAN. Build + free tiers green (**1265**). Peeked (VISUAL-LOG "P9f2"). Filed **H-24**.
>
> **Next — P9g, approved by Joshua 2026-11-12:** ≈$0.50–2 on `openai/gpt-4o-mini`, with a $2
> per-tree spend cap. Record P9c's Tier-1 fixture first, then the live scenarios: a same-key
> sibling spawn, a mid-task correction, a child question to its parent, a cross-model switch and
> back via fork, and **a child spawned in ask, loosened by its parent with `set_agent_mode`**.

> **Resume block — 2026-11-10 (Phase 9 as the ratchet — P9a…P9f ✅; P9g waits on Joshua).** The
> ratchet run Joshua asked for (P9a…P9f) is **complete**. **P9g is paid: ask Joshua which level
> before running anything.** **Next free ids: D-97, X-59, H-24.** Joshua approved P9g's spend on 2026-11-12 (estimate ≈$0.50–2 on gpt-4o-mini, with a $2 per-tree cap). **X-58** was filed the same day: a parent can't change a child's mode. Joshua ruled loosening free, up to the parent's mode, and asked for it to be built **before P9g** as **P9f2**.
>
> **P9f — lifecycle: close, `list_agents`, Wake, boot — shipped (D-96).** Three review rounds.
> - **R1:** a reopen right after a close re-delivered already-answered messages (a stale inbox); a woken agent kept its Wake button; a restart during an auto compaction marked an agent "finished"; and Wake reset the failure breaker.
> - **R2:** closing a sub-agent dropped its spend from the tree's cap. That was H-18a, but `close_agent` made it a cap bypass the model could reach. Also, a hard Stop of a cap park never showed Wake, and a fault listener leaked per close/reopen.
> - **R3:** CLEAN.
> - Build + free tiers green: **1239**, which includes Joshua's D-95 hotfix tests (+47 over P9e's 1192).
> - Peeked by the implementer and by all three reviewers (VISUAL-LOG "P9f").
> - README's "Sub-agents" section covers close, reopen, open live and Wake.
> - Fixes H-17f, H-18a, H-22a and H-22k; H-18b partly. Filed **H-23**.
>
> **Next — P9g (paid, ask first):** a real tree on a cheap model: spawn on a same-key sibling, a
> mid-task correction, a child question routed to its parent, a cross-model switch and back via fork.
> **Also record P9c's Tier-1 fixture**: `JLCODE_LIVE=1 npx vitest run test/agents-live.test.ts`
> (`openai/gpt-4o-mini`, override with `JLCODE_AGENTS_MODEL`).

> **Resume block — 2026-11-10 (Phase 9 as the ratchet — P9a…P9e ✅, next P9f).** Same run as the
> blocks below (scope P9a…P9f, stop before P9g and ask Joshua the paid level).
> **Next free ids: D-96, X-58, H-23.** (D-95 was taken by an out-of-band fix on 2026-11-10: in-stream
> OpenRouter errors are surfaced, and 429s retry without a cap. P9a…P9e state below is unchanged.)
>
> **P9e — the rail and the transcript cards — shipped (D-94).** Two review rounds. R1: a Stop
> fanned over a child's approval card left the card alive in the browser, so the folded ancestor
> stayed falsely lit. Now every resting or working status retires all pending cards. R2 CLEAN.
> The implementer's peek caught five layout cuts and fixed them. Both reviewers peeked too. Build +
> free tiers green (**1192**, +34 over P9d). README's "Sub-agents" section now describes the nested
> rail. Fixes H-16(a). Filed **H-22** (incl. no tree-wide Stop from an idle root, for P9f to
> weigh).
>
> **Resume checklist if interrupted:** P9e committed + pushed → start **P9f** (lifecycle: close,
> `list_agents`, Wake, boot — Tier-0 + peek; fresh implementer; peek pair 7861/9461, reviewers
> upward), its own commit. **Stop before P9g** and ask Joshua the level; P9g also records P9c's
> Tier-1 fixture.

> **Resume block — 2026-11-09 (Phase 9 as the ratchet — P9a…P9d ✅, next P9e).** Same run as the
> blocks below (scope P9a…P9f, stop before P9g and ask Joshua the paid level).
> **Next free ids: D-94, X-58, H-22.**
>
> **P9d — addressed questions, stricter children, the off switch — shipped (D-93).** Two review
> rounds. R1: an explicit `mode` equal to the parent's wasn't recorded, so a revival after the parent
> loosened ran the child looser. Also a status guard on `answerFromParent`, which closes a gap that
> could strand a child. R2 CLEAN. The peek itself found a real bug: with the pause off, an unbraked loop
> starved the event loop so Stop couldn't land (it now yields each round). Build + free tiers green
> (**1158**, +28 over P9c). README covers `--tool-rounds`, the card's new button, stricter children
> and addressed questions. Peeked (VISUAL-LOG "P9d"). Filed **H-21**.
>
> **Resume checklist if interrupted:** P9d committed + pushed → start **P9e** (rail nesting +
> transcript cards — Tier-0 + peek; fresh implementer; peek pair 7831/9431, then upward), then **P9f**
> (peek), each its own commit. **Stop before P9g** and ask Joshua the level; P9g also records P9c's
> Tier-1 fixture.

> **Resume block — 2026-11-07 (Phase 9 as the ratchet — P9a ✅, P9b ✅, P9c ✅, next P9d).** Same
> run as the blocks below (scope P9a…P9f, stop before P9g and ask Joshua the paid level).
> **Next free ids: D-93, X-58, H-21.**
>
> **P9c — the agent core — shipped (D-92).** Seven review rounds. R1–R3 kept finding unanswered
> tool calls left on a branch by one stop/settle path or another; a **second opinion** turned that
> into one invariant (no user entry, and no turn at rest, over an unanswered `tool_use`), which also
> **closes H-10**. R4–R6 were stop/park/cap edges and persistence-fault recovery (a fault now
> restores the pause it covered; recovery is idempotent by fault id and answers before the resumed
> turn runs). R7 CLEAN. Build + free tiers green (**1130**, +64 over P9b). Headless (sub-agents show
> as plain threads until P9e). README gained a "Sub-agents" section. **Re-cuts:** `AgentCoordinator`
> instead of `SessionManager` parent links; the Tier-1 recording moves to **P9g**. Filed **H-17…H-20**.
>
> **Resume checklist if interrupted:** P9c committed + pushed → start **P9d** (addressed questions,
> stricter children, the off switch — Tier-0; fresh implementer), then **P9e** and **P9f** (UI, peek —
> port pairs from 7821/9421 upward, one fresh pair per agent), each its own commit. **Stop before
> P9g** and ask Joshua the level; P9g also records P9c's Tier-1 fixture.

> **Resume block — 2026-11-05 (Phase 9 as the ratchet — P9a ✅, P9b ✅, next P9c).** Same run
> as the 2026-11-04 block below (scope P9a…P9f, stop before P9g and ask Joshua the paid level).
> **Next free ids: D-92, X-58, H-17.**
>
> **P9b — the per-thread picker in the browser — shipped (D-91).** Five review rounds, the theme
> each time being *"current" in the picker disagreeing with what the server would do*: an edit
> refusal locking the wrong branch (R1); a stale cross-key confirm still clickable (R1, R2 → closed at
> the server with an `expectFrom` fingerprint check); mid-turn the running turn's config tagged
> "current" (R2); after a same-key folder re-bind the held config tagged "current" so a click
> silently did nothing (R4 → "current" now comes only from `GET /configs`'s `currentConfigId`). R3
> and R5 were CLEAN. Build + free tiers green (**1066**, +43 over P9a). Peeked (VISUAL-LOG "P9b").
> README gained a "Switching one thread from the browser" paragraph. Left open: **X-57** (cancel a
> pending pick — Joshua's call) and **H-12…H-16**.
>
> **Resume checklist if interrupted:** P9b committed + pushed → start **P9c** (agent core: tree
> storage, spawn/message, brakes — Tier-0 plus one Tier-1; fresh implementer; peek pairs from
> 7821/9421 upward), then P9d, P9e, P9f in order, each its own commit. **Stop before P9g.**

> **Resume block — 2026-11-04 (Phase 9 running as the ratchet — P9a ✅, next P9b).** Joshua asked
> for Phase 9 **P9a…P9f run as the ratchet** ([`pipelines/ratchet.md`](pipelines/ratchet.md)):
> coordinator never implements, a fresh implementer per slice, a new reviewer every round until
> `VERDICT: CLEAN`, bookkeeping, commit by explicit path, push. **Stop before P9g** (paid tier — ask
> Joshua which level). No second-model gate on this plan. Baseline before P9a: **982** green.
> **Next free ids after P9a: D-91, X-57, H-12.**
>
> **P9a — the switch entry, headless — shipped (D-90).** Eleven review rounds. R1–3 kept finding one
> class — the session's in-memory config out of step with the branch being acted on (a cross-key
> pick landing unacknowledged after a rewind; Retry sending one model's signed reasoning to
> another) — and R3 turned it into a documented invariant in `Session` with helpers. R4–R10 were
> stop/resume/settle edges next to each fix: a `turnGen` generation so a stale settle tail can't
> clobber a newer turn (also closes the old title-ask settle race), hard Stop of a suspended turn
> doing its own end-of-turn work, resumes marking `running` once their card is consumed. A
> round-8 throw guard (`settleAfterThrow`) caused two regressions and was **reverted on a second
> opinion** — the throw hazards are filed as **H-11**, the Stop-from-card dangling call as **H-10**.
> Build + free tiers green (**1023**, +41 in `test/model-switch.test.ts`). Headless — no UI, no
> peek, README unchanged (the picker that makes this drivable is P9b).
>
> **Resume checklist if interrupted:** P9a committed + pushed → start **P9b** (picker in the
> browser, Tier-0 + peek; fresh implementer; peek port pairs from 7811/9411 upward, one fresh pair
> per agent), then P9c, P9d, P9e, P9f in order, each its own commit. P9b consumes P9a's state fields
> (`configId`, `configName`, `model`, `pendingModelSwitch`, `modelMissing`), the
> `model-switch-pending` event, `GET /configs`, `POST /session/:id/model` (409 `cross-key` with both
> fingerprints; 409 `model-config-missing` with `missingView`).

> **Resume block — 2026-10-20 (X-56 designed and phased — next build is Phase 9).** Joshua wants
> (a) a per-thread **model picker in the browser** that overrides the CLI binding, and (b)
> **background sub-agents** that talk both ways with their parent and nest under it in the rail —
> Claude Code / Codex style, possibly on another model, same key only. Designed over a 21-question
> round (2026-10-13…20, one question at a time); decisions **D-87 / D-88 / D-89**, the full ruling
> record is DECISIONS **"X-56 — settled design"**, SPEC §4 and §27 carry the user-visible shape, and
> the build plan is **Phase 9 (P9a…P9g)** below. Nothing is built. **Start at P9a** (the switch
> entry, headless) — switching ships independently of agents. Joshua delegated the slicing: re-cut
> if the build shows a better seam, but keep moving. Notable rulings to not relitigate: no "back to
> default" once a thread is switched; no fit/cost warnings in the picker; D-79's tool-round cap
> becomes switch-off-able; the root thread's config governs a whole tree's limits.
>
> **Still true from 2026-10-06:** D-86/D-86a (`--provider`) shipped and reviewed clean, **not yet
> seen against a live endpoint**. Build + free tiers green (**982**). **G-01 is untouched and still
> unspent.** **X-50(1)** is still open.

> **Resume block — 2026-10-06 (D-86 — a config can name its OpenRouter endpoint).** Joshua wanted
> `openai/gpt-5.6-sol` on the **`openai/flex`** endpoint, and nothing could say so: the only routing
> JLCode sent was the automatic signature pin (D-49), which pins by provider *name* (`OpenAI`) and
> so cannot name an endpoint. `ModelConfig.provider` is now OpenRouter's `provider` object, hand-edited
> and sent verbatim (`{"only":["openai/flex"],"allow_fallbacks":false}`) — since D-86a set with
> `config set --provider openai/flex`, hand edits kept for anything richer. Joshua's design call: it
> **replaces** the pin at send time and touches nothing else — the pin keeps recording underneath, and
> a backend that rejects replayed reasoning after a switch is the user's to own.
>
> **Where it lives:** `Session.routing()` is the one helper every request to the working model goes
> through — turns, the title ask, same-model compaction, and the **command watchdog** (which, found in
> review, had been sending *no* `provider` at all — not even the pin — ever since D-49 introduced it).
> A cross-model compactor
> gets neither. `configuredRouting()` is the one shape check: only a non-empty plain object counts, so
> the bare-string typo or `{}` falls back to the pin rather than sending garbage or switching it off.
> Every CLI surface judges through it (`describeRouting()`): `config which` prints the block or says
> it is ignored; `config model` never carries it (a model-specific field, D-82) and shows it on the
> switch-back row and picker; `config set --model` keeps it but warns (unless `--provider` rides
> along, D-86a). The journal logs it whole as
> `routing` (turn and watchdog records) rather than squeezing a slug into `pinnedTo`. D-49 is marked
> amended; README gained **"Pinning a model to one endpoint"** — this *does* change how a user drives
> JLCode.
>
> **D-86a, same day:** `config set/add --provider <endpoint[,endpoint…]|none>` — slugs, never JSON
> (Joshua's call), writing `only` with `allow_fallbacks:false` by default and keeping any other
> hand-edited keys. Seen working through the built CLI against a scratch config dir.
>
> **Process:** shipped as `459cc90`, then an independent review loop (a fresh reviewer agent, report
> only) at Joshua's request — round 1 found the watchdog gap, the missing shape check, and doc drift
> (`1d40142`); round 2 found three CLI surfaces still reading the raw field (`1581056`); round 3
> **clean** on code, flagging only this block. No UI slice, so no peek. **Not yet seen against a live
> endpoint** — the free tiers prove the request shape and the HTTP body only; the first real Sol call
> settles whether OpenRouter takes `openai/flex` as written. Build + free tiers green (**982**, +40 over
> D-85's 942). **G-01 is untouched and still unspent.** **X-50(1)** is still open.
>
> **Resume block — 2026-09-15 (D-85/D-85a — X-55 + X-50(2), two UI lies).** Joshua picked two
> rows off the 2026-09-13 backlog. **X-55 was the one-liner it looked like.** `.actions button.primary
> code` painted `--panel-2` inside a button whose text is near-black for contrast against `--accent`,
> so `Remember <root>` — the highest-stakes control in the app — printed the path at a measured
> **1.19:1**. The chip now darkens the button it sits on: **5.82:1**, sampled off the two screenshots
> rather than computed. The row's parenthetical is answered and acted on in the same breath: **there is
> no light mode**, so `markdown.ts` stops asking the OS for **mermaid's** theme and pins it dark.
>
> **X-50(2) was not the one-liner it looked like, and the peek is what said so** (working-discipline 5,
> twice over). The row predicted "the pane has no slice to render". **What actually happens is more
> visible:** a turn's own events beat the `session-added` descriptor, `reduceEvent` conjures a bare
> `newSlice` for the unknown id, and the promoted pane renders with **default identity** — titled
> `session`, `compact: cancelable`, the meter's `~` gone. And since `SessionState` carries no `model`,
> the descriptor folding state alone left that slice at `model: ""` **forever**; `applyDescriptor` now
> folds identity, and `sliceFromDescriptor` is defined through it so the two cannot drift. **Two wrong
> versions of my own fix reached a browser and no test caught either:** releasing the hold on
> `slices[promoting]` landed on the placeholder ("a slice exists" is true a beat before any identity
> is), and releasing on the *next* descriptor frame hung the peek open forever, because on a local
> server the frame is written **before the POST that caused it returns**. Hence `describedRef` — a set
> of ids whose descriptor has been seen, consulted synchronously.
>
> **The race does not happen unaided**, which re-ranks the row: the frame normally wins, so the first
> promotion peek showed *identical correct* output before and after the fix. Forcing it open needed a
> throwaway `server.ts` env hook delaying that one frame 1200ms — **written, used, reverted, not in the
> commit**. So X-50(2) is **real but narrow**: it wants the bus to fall behind its own POST (a busy
> thread, a slow tab, a buffering proxy), not the constant the row implies. **Left alone deliberately:**
> the *rail row* still reads `session` while the descriptor is late — honest, self-correcting, and
> hiding it would hide a running session from the rail.
>
> **Also new in the tool:** `peek click` grew a **`type:<text>` step** (`Input.insertText`, so React
> sees a real edit), because the promotion needed text in a composer and clicks cannot put it there —
> the same reason `hover:` exists. Build + free tiers green (**942**, +11). README checked: nothing
> here changes how JLCode is run or driven. **G-01 is untouched and still unspent.** **X-50(1)** — the
> `?session=` link that silently opens a *different* thread — is **still open** and is the larger half.

> **Resume block — 2026-09-15 (D-84 — titles came back).** Joshua: *"we tried to fix title
> generation because it was missing the cache… now we don't have any titles at all."* He is right,
> and it is **D-81's second half, not its cache fix**. *Title once, and early* put `maybeAutoTitle`
> directly behind the model turn — **before the tool results land** — where the live window ends on an
> assistant message whose `tool_calls` nothing has answered. An ephemeral ask appends a user message
> there, which every backend on this protocol rejects outright, and an agentic model answers with prose
> *and* a tool call on most turns, so that boundary is the **first one the trigger ever passes** and it
> fails every time. The `catch` then swallowed the error **and wrote no journal line**, so the failure
> left no trace anywhere: three recent threads have *zero* `[title]` records, and the one thread that
> got named fired behind the single turn that finished `stop` — $0.036 on 30,631 cached tokens, D-81's
> fix working exactly as designed on the one request that was well-formed. It never self-corrects,
> because the mark is burned before the call and D-81 also defaulted `autoRetitle` **off**.
>
> **Fixed:** the early call moved **down to the drained turn boundary** (after the batch, just before
> the next live call) — still inside the first exchange, still sendable, and now riding the exact
> prefix that next turn sends, so the ask writes the cache the turn reads back. `endsWithUnansweredToolCall`
> (pure, `wire.ts`) guards the paths the loop doesn't, and a thrown ask now journals an `error` line.
> **The blind spot was D-81's, one layer on:** every ephemeral-ask test scripted turns finishing `stop`,
> so none ever put an ask behind a turn that ended in a tool call. The new test does, and was verified
> by putting the call back where D-81 had it and watching it fail. Build + free tiers green (931).
> **Verified live** (Joshua asked for it): `test/title-live.test.ts` is a new **Tier-2** smoke on
> `openai/gpt-4o-mini` — real tools, a prompt that forces a tool call, `autoTitle` on — recorded green
> for **$0.000346** across three calls (the title ask accepted on an 809-token window that included the
> tool result, thread named *"Extracting release codename from file"*). It replays free from the
> committed fixture. And the **old** window shape, fired at the same provider, returned the sentence
> that was invisible for a week: *"An assistant message with 'tool_calls' must be followed by tool
> messages responding to each 'tool_call_id'."* A rejected request is not billed — which is exactly why
> this cost nothing and showed nothing. README checked: it says a thread *"names itself early in the
> first exchange"*, still true. **G-01 is untouched and still unspent.**

> **Resume block — 2026-09-13 (Joshua's observed-items list triaged and filed — no code).** Fifteen
> observations off `observed_items_needing_filed_in_harness.txt`, read against the harness and against
> the code, filed as **ten rows, X-46 … X-55**, and the file cleared. **Nothing on the list was already
> filed, and nothing was fully fixed** — which is the useful headline, because two of them *looked*
> fixed. **X-46**: the model chip cutting its tail is X-29/D-71 verbatim, and that fix is intact — but
> only on the **pane header**; the rail still tail-cuts an untitled thread's model id with plain CSS, so
> either that is the surface Joshua saw or the header regressed. **It is filed with the caveat and wants
> a peek before the fix, not after.** **X-51**: the 🔊 on reasoning blocks shipped with X-38, so the
> missing one on question cards reads as an oversight — it is, and five more TTS gaps came with it
> (pause, speed, play-from-here, the reply's control sitting at the *bottom* while reasoning's sits at
> the *top*, and no trace of what you have already heard). Filed as **one** row: it is one control
> surface, and six rows would design it six times.
>
> **Two of the fifteen are decisions being reversed, not oversights, and that is recorded as such.**
> **X-47** — the composer's text is swallowed when the pause is an `ask_user` question — is exactly what
> **D-51** scoped out in its own words (*"Applies to approvals only; `ask_user` already has its own
> free-text field"*). The reasoning held as far as it went; what it missed is that the composer is where
> you are already typing, and a box that honours your input on one kind of pause and silently eats it on
> another is worse than either rule applied consistently. **X-49** — *"safe-auto doesn't seem to actually
> do anything"* — is **true by construction**: `auto-safe` differs from `manual` only by
> `autoSafeAllowlist`, which defaults to `[]` and appears in **two** files in the repo, neither of which
> can write it. No CLI, no `config set` path, no browser editor. It brushes **D-50** (config editing
> stays manual), but D-50 was about secrets and live reload, and a command allowlist is neither — so the
> row asks to carve it out rather than overturn it, and names the sharp edge (prefix-matching a *shell
> string* means `git` admits `git push --force`).
>
> **The rest.** **X-48** `run_command` has no field to say *why* — filed with the "it is a model claim,
> not a verified fact" constraint D-83 just spent a slice establishing. **X-50** is two defects on one
> path: `?session=` addresses a **live** session id and silently falls back to `sessions[0]` when it
> misses (an old link opens someone else's thread and looks like it worked), and `promotePeek` focuses a
> session before its `session-added` frame lands, so the pane has no slice and the rail highlights
> nothing — which is the "looked like everything was hung". **X-52** is the cache break in
> `cv_3281bc4bdbce` at 21:18:11Z that **D-81 did not explain** — 13 seconds after the prior turn, 4,885
> cached tokens out of 201,177 — promoted from a loose end in the 2026-09-07 resume block to a row.
> **X-53** is the 1-hour cache TTL: `cache-breakpoints.ts` has only ever emitted `{"type":"ephemeral"}`,
> and a session that shells out to 7-minute verification runs re-uploads ~200k tokens at the 1.25× write
> rate every time. One field on the wire; the real question is *when to ask for it*, since the 1h TTL
> is written at 2×. **X-54** how long a command took — and the decision buried in it is that the cheap
> timestamp-delta version silently includes approval wait, which on an approved command is most of it.
> **X-55** the Remember button's path chip is near-black on near-black (`.actions button.primary`'s
> `color: #08111f` over `.actions code`'s `--panel-2`), on the highest-stakes control in the app — and
> **no, there is no light mode**, one `:root` palette, except that mermaid asks the OS for its theme, so
> a light-OS user gets a light diagram on a dark panel today.
>
> **Nothing is built against any of them.** Suggested order if they get picked up: **X-55** (one line),
> **X-50(2)** (a handful, and it is the one that reads as a hang), **X-51(e)** (placement), then the ones
> wanting a design round — **X-49**, **X-47**, **X-53** — with **X-52** worth an hour of journal-diffing
> on its own, since its failure mode is expensive and completely silent.

> **Resume block — 2026-09-10 (X-42 filed — a sizing, no code).** Joshua asked how big a job it
> would be to talk to **OpenAI directly instead of only through OpenRouter**. Sized before designing
> (D-75) and filed to pick from later: **DECISIONS X-42** (the row + two durable findings) and
> **ROADMAP X-42** (the tier-by-tier breakdown). Answer: **~a day, and the client is only ~2 hours of
> it** — `LlmDriver` is one method, `OpenRouterClient` is 78 lines, and the wire is already
> OpenAI-compatible, so it is a sibling class rather than an abstraction layer. **The cost is the
> catalog:** OpenAI's `GET /models` carries no window, price, modality or parameter list, so five
> things in `src/llm/models.ts` go dark at once and the naive build reports $0.00 spend while
> compacting ~3x too early — the D-58/H-06 shape. Two things written down so they are not
> rediscovered: the effort→`reasoning_effort` mapping **must stay at the wire boundary** or every
> committed Tier-3 fixture invalidates (D-24 hashes the `ChatRequest`, not the body), and **direct
> Anthropic would not be similarly cheap** — the Messages API is a different wire format, so a
> `provider` enum must not be read as a portability promise. **Nothing built, nothing decided.**
>
> ⚠ **Still outstanding from D-81:** `test/fable-live.test.ts`'s safe-harbor fixture is stale and
> needs one paid Tier-3 re-record. **Joshua has pre-authorized it — grant G-01 in
> [`TESTING.md`](TESTING.md)**, one run, the agent picks the moment. Using it means deleting the
> grant block in the same commit; if the grant is gone from that file, it has already been spent.

> **Resume block — 2026-09-10 (X-43 built).** The agent can now **show Joshua a file without the
> bytes going through the model**. `file_url` takes paths, fences them, and mints
> `/conversation/<cv>/file/<token>/<index>`; the agent pastes that into its own markdown and the
> browser fetches it back. Deliberately a **live pointer, not a snapshot** — the entry records where
> the file was, so nothing new lands base64-inline in the append-only log (P8c's unpaid bill) — and
> the route therefore re-checks everything at fetch time: realpath back inside the **recorded**
> `fenceRoot` (a symlink swapped in afterwards is refused), bytes re-classified so a file that turned
> binary stops being served, `nosniff`, and `private, no-cache` rather than the attachment route's
> `immutable`. Images serve as themselves, markdown as `text/markdown`, other text as `text/plain`,
> binaries refused at mint — which puts SVG on the text path for free (D-78b), so it can never come
> back as active content on JLCode's own origin. **The two mechanisms stay distinct on purpose:** an
> attachment means the model *looked* at it; a `file_url` link means it is showing you something it
> has not seen. Joshua's four calls and the rejected alternative (rewriting relative `<img src>` at
> render time) are in **D-83**; the build plan is **ROADMAP X-43**. `fenceEscapes` learned about
> **array** path args along the way, so `paths: []` still gets the D-19 escape pause. **927 Tier-0/1
> green, 76 files**, including `test/file-url.test.ts` and `test/file-url-route.test.ts`. Peeked in a
> real browser — chart rendered inline, markdown as a link, headers checked against the live server
> (VISUAL-LOG "X-43"), with one fix made while looking.
>
> ⚠ **Two adjacent gaps, now filed as X-44 and X-45 (2026-09-13).** **X-44:** the web client sends
> **no `Content-Security-Policy` at all**, so agent markdown may already fetch an image from any
> origin — an exfiltration channel needing no tool call and no approval, and one that got sharper the
> day `browser_snapshot` began pulling untrusted page content into the context. `img-src 'self'
> data:` closes it, and X-43 is what makes that affordable. **X-45:** MCP config has no **per-tool
> block list**, so a tool like Playwright's `browser_run_code_unsafe` (core, and RCE-equivalent by
> its own description) can only be made to *prompt*, never removed. Neither is broken today; both are
> doors that were always open, next to something newly installed that walks through doors. If only
> one gets done, **X-44 first** — it is the one reachable without Joshua clicking approve.

> **Resume block — 2026-09-10 (X-40 built).** `jlcode config model [<slug>]` ships: switching a
> folder to another model no longer means two commands and a key copied out of `config.json` by
> hand. It is a **derive** operation keyed on the pair **(key, model)**, so a back-and-forth switch
> converges on two rows instead of growing one per switch, and the three outcomes — *created* /
> *switched back* / *already there* — are named as three different sentences. Effort, mode,
> approval, addendum, sampling, watchdog, toolRounds and environment carry and are **printed**; the
> four fields that describe the *old* model (`pricing`, `compaction.contextLength`,
> `compaction.thresholdTokens`, `acceptsImages`) are re-derived, and what the catalog says the new
> model invalidates is **warned about by name, never clamped**. Every ambiguity is a numbered picker
> and every prompt has a flag, so a non-interactive run refuses by *naming the flag that would have
> answered it* — which is also how the Tier-0 tests drive the real picker instead of a branch around
> it. Bindings **walk up** to the nearest bound ancestor (`resolveForCwd` stays exact-path, on
> purpose). `config add --use` adds and binds in one line. **The server notices the switch itself**
> at the top of a user turn (D-82a) — never mid-cycle, where the message above an `ask_user` carries
> the outgoing model's signed reasoning — and the browser's model chip follows. **909 Tier-0/1
> green, 74 files**, including `test/config-model-switch.test.ts` and `test/serve-config-switch.test.ts`.
> Peeked in a real browser: one thread, two models, chip correct (VISUAL-LOG "X-40"). Three build-time
> calls the design had left open are recorded as **D-82b**. **X-41** (recovering an over-window
> thread) is still open and untouched.
>
> ⚠ **Still outstanding from D-81:** `test/fable-live.test.ts`'s safe-harbor fixture is stale and
> needs one paid Tier-3 re-record. **Joshua has pre-authorized it — grant G-01 in
> [`TESTING.md`](TESTING.md)**, one run, the agent picks the moment. Using it means deleting the
> grant block in the same commit; if the grant is gone from that file, it has already been spent.

> **Resume block — 2026-09-10 (X-40 designed, nothing built).** A question round with Joshua, no
> code. Joshua's report: putting a project on a different model takes two commands *and* a hand-copy
> of the key out of `config.json`, because `config add` cannot know the key you want is the one that
> folder already uses. The answer is **`jlcode config model [<slug>]`** — a *derive* operation that
> takes the key from the config this directory resolves to and finds-or-creates a sibling keyed on
> **(key, model)**, so switching back and forth converges instead of accumulating. The whole design
> is written down: **D-82** (the command, what carries and what is re-derived, pickers everywhere
> ambiguity appears, a flag for every prompt, walk-up bindings) and **D-82a** (the server notices the
> switch, at the top of a user turn — *not* per LLM call, which would hand one model another's signed
> thinking mid-cycle). Build steps and the Tier-0 test list are sized in **ROADMAP X-40**; the
> user-visible surface is in **SPEC §4**. Two of Joshua's own calls shaped it more than anything I
> proposed: the numbered picker as the universal disambiguation idiom, and *"wouldn't it be the
> server's job to notice the config switched?"* — which deleted a pidfile, a liveness check and the
> CLI's knowledge of the server. **X-41** is split out and deferred: recovering a thread that no
> longer fits its window by summarizing what fits and replaying the rest as a user message. X-40
> ships the error; X-41 ships the way out. Nothing is committed against either yet.
>
> ⚠ **Still outstanding from D-81:** `test/fable-live.test.ts`'s safe-harbor fixture is stale and
> needs one paid Tier-3 re-record. **Joshua has pre-authorized it — grant G-01 in
> [`TESTING.md`](TESTING.md)**, one run, the agent picks the moment. Using it means deleting the
> grant block in the same commit; if the grant is gone from that file, it has already been spent.

> **Resume block — 2026-09-07 (D-81).** The **ephemeral asks now actually ride the live prefix**.
> A `402 in_flight_budget_exhausted` sent us into the halp journal for `cv_3281bc4bdbce`, where a
> `[title]` call had cost **$2.47 for a 14-token answer**: the title ask and the same-model
> compaction summary hand-built their requests without `tools`/`provider`/`reasoning`, and tool
> definitions render at position 0 — so the whole ~197k cached prefix was invalidated at byte zero.
> Across every journal on this box, **25 title calls cost $25.42 and only 2 ever read cache**. One
> `ephemeralRequest` helper now copies everything the cache keys on and deliberately leaves
> `tool_choice` unset (setting it invalidates the messages cache — the obvious fix would have
> recovered 4,885 tokens and nothing else); the asks forbid tool calls in prose instead, and the
> cross-model compactor keeps `tool_choice:"none"` since it has no prefix to ride. Joshua's second
> half: threads are titled **once** and **early** — `maybeAutoTitle` also fires at the turn-loop
> boundary rather than only at the settle (first titles were landing at message 192), and
> `autoRetitle` now defaults **off**. **873 Tier-0/1 green, 72 files**, including a new
> `test/ephemeral-cache-contract.test.ts` that gives a session real tools and asserts the ephemeral
> request against a live one — the shape no previous test had, which is why the bug survived.
>
> ⚠ **One Tier-3 fixture is stale and the suite is red on it.** `test/fable-live.test.ts`'s
> safe-harbor compaction case replays a recorded request keyed on `messages`+`tools`+`reasoning`
> (D-24), and this change alters all three by design, so the fixture can never match again. It
> needs one re-record — `JLCODE_LIVE=1` + a key — which is paid Tier 3 and awaits Joshua's go-ahead.
> Nothing else is outstanding.

> **Resume block — 2026-08-11 (second pass).** Phases 0–7 are done, and **X-31 — the agent's
> shared todo list — is built and pushed (D-74)**, which empties Joshua's observed-items list
> entirely: all five are now filed *and* fixed. **752 Tier-0/1 green, 64 files.** X-31 is state
> folded from `todo` ops on the conversation's branch (D-37's model), so it survives resume, fork,
> rewind **and compaction**; the agent addresses items by exact text or by a stable id, a miss fails
> loudly with the list attached, and writes are barred until it has read — a barrier that re-arms
> whenever the person edits, and that one look clears. The browser half is a panel between the thread
> and the composer: leaving edit mode is the commit, and it queues a nudge stating the count without
> spending a model call. Peeked in a real browser (VISUAL-LOG "X-31").
>
> **X-32 … X-35 are triaged (D-75, 2026-08-11)** — the field report Joshua relayed from Opus 5
> driving JLCode. Outcomes: **X-32 is closed no-fix** (the per-call ceiling could be stamped, but the
> *meter* cannot exist — the only channel to a generating model is a prompt already sent; D-30's
> truncation notice stays the whole answer). **X-33 is scoped down to what already exists**: the
> watchdog has always asked *the model* (`decide_kill`, out-of-band), so the work is exposing
> `watchdogMs` in config, telling the model in `run_command`'s description that the check exists —
> today it claims "there is no timeout" — and adding a per-call `timeout` for the scale 30 minutes
> cannot cover; the background/poll/tail half is split to **X-36**. **X-34 is deferred with its
> sizing done** and is an MCP question, not a native one: npm `tree-sitter-wasms` = 39 grammars /
> 51.7 MB, Python `tree-sitter-language-pack` = 371 languages / 7.7 MB over the `uvx` path P7c
> validated; Joshua leans a **separate server** over `file_utils`, to decide again later. **X-35 both
> build** — `cwd` on `run_command`, and a refused `apply_edits` naming the sibling file its anchor
> would have matched, only when that is exactly one site in exactly one other file.
> **X-33 and X-35 are built and pushed (D-76). 784 Tier-0/1 green, 65 files.** `run_command` gained
> `cwd` (a fenced path arg, so an out-of-fence directory asks first) and `timeout` (seconds; kills
> through the registry as a fourth `KillReason`, so a timed-out task reads as killed everywhere and
> the note names it as the caller's bound rather than a failure of the command). The watchdog
> interval is `commands.watchdogMinutes` (`config set <n> --command-watchdog 5|off|default`), read
> **once** in the factory and handed to both the timer and `run_command`'s description — asserted
> together in `serve-context-window.test.ts`, the file H-06 created, because a description promising
> a check the timer will not honour is worse than the original defect. `apply_edits` now names the
> sibling file a missing anchor would have matched, when that is exactly one site in exactly one
> other file of the batch; the refusal is otherwise unchanged and never redirects. No browser peek:
> the task panel lists only *running* tasks and never rendered a kill reason, so nothing new is
> drawn. Also open and unblocked: X-14, X-16, X-18, and X-34/X-36 as deferred rows.
> **D-77 built 2026-09-03 — the todo list answers its own field report.** Joshua relayed a report
> from an agent that had *used* X-31 for a session; his question round took all four
> recommendations, and they shipped as one slice. The agent can now **reword** an item (`edit`, a new
> op in the fold) and **hang an outcome note** under it (`note`, a new field) — so "~2 calls" stops
> lying after the fifth call, and "done — commit 6173b82" lives on the list rather than only in the
> transcript. `todo_write` still returns the **whole** list but marks the rows it touched with a
> gutter arrow; the person's edit notice carries a **capped diff** (`+ ~ x o -`) instead of a bare
> count; and the "must I re-read before every write?" worry turned out to be a prompt bug, not a
> missing etag — `TODO_GUIDANCE` now says the rule the barrier actually enforces. A snapshot that
> says nothing about notes **keeps** them, so an older page cannot erase them by saving. The fake
> driver learned `todo:`, which is how this got peeked at all (VISUAL-LOG "D-77"; one fix while
> looking — the note field read as a second item until it got the `↳`). **791 Tier-0/1 green, 65
> files.** The todo block is struck from `observed_items_needing_filed_in_harness.txt` per that
> file's own operation note; the other items in it are untriaged and still Joshua's list.
>
> **X-37 sized and phased 2026-09-03 (D-78) — Phase 8 is the build plan; P8a is in progress.**
> The sizing changed the design, which is why it happened first (the D-75 lesson). The load-bearing
> find: **the OpenAI/OpenRouter wire rejects image content in a `role:"tool"` message** — so the tool
> answers with text and the bytes ride in a following `user` message, and `ToolResult.content` /
> `ToolEntry.content` therefore stay `string`. That is the whole reason X-37(b) — "content parts are
> a change to the on-disk transcript format everywhere" — stops being true. Confirmed against
> KiloCode v2, which implements both protocols and splits on exactly this line (its
> `supportsMediaInToolResult` predicate defaults to `false`); clone kept out of tree. Two other
> answers moved: **caching is unaffected** (an image block is cacheable; images sit in the
> `tool_choice` invalidation tier, so tools+system caches survive), and **X-37(c) was simply wrong** —
> `architecture.input_modalities` is already in the `GET /models` payload `src/llm/models.ts` fetches
> and caches. Six slices, P8a…P8f, each green on its own; **P8a changes no wire, no types and no
> persistence** — it only stops `read_file` returning U+FFFD mush through `ok()`. P8f is paid and
> **must be asked about first**.
>
> **P8a built 2026-09-03 — `read_file` stops lying about binaries. 809 Tier-0/1 green, 66 files.**
> New `src/tools/media.ts` classifies from an 8 KB sample by **magic bytes** (`file-type` v22, D-45),
> never the extension: a PNG named `notes.txt` is caught, a `.png` full of text still reads as text,
> and **SVG stays on the text path** (it is source the model should edit, not a picture). An image
> refusal names the format and size and says why; any other binary is refused naming its type where
> `file-type` knows one. No wire, type or persistence change — `ToolResult` is untouched, and half
> the new tests exist only to pin the text path byte-for-byte.
>
> **P8b built 2026-09-03 — bytes to the model. 840 Tier-0/1 green, 67 files.** `ToolResult` and
> `ToolEntry` gained `attachments`; `buildWireMessages` grew KiloCode's `pendingImages`/`flushImages`,
> so a run of tool results flushes as **one** labelled `user` message while the `tool` messages stay
> text-only and unbroken. `ChatMessage.content` widened to `string | ContentPart[] | null` on
> **user only** — every other role, and the whole on-disk transcript, is untouched. `markable()`/
> `mark()` learned parts (and mark the **last** one, so the images sit inside the cached prefix);
> the cache *anchor* narrowed to a **typed** user turn, because the attachment message is a `user`
> message written mid-turn that would otherwise steal it. `ModelCatalog` now keeps
> `architecture.input_modalities` beside `context_length` and answers `yes`/`no`/**`unknown`**; the
> session factory collapses `unknown` to text-only, with `ModelConfig.acceptsImages` as the
> hand-editable way back, and `read_file` uses that one flag **twice** — what its description
> advertises and what it does — so a model that cannot see is never told it can. Six calls the
> sizing hadn't covered are recorded in **D-78g** (the 5 MB cap, per-image labels, the anchor, the
> modality-aware `ensureKnown`, the `unknown` collapse, and `entryView` deliberately not shipping
> blobs). Driven for real against a 240 KB screenshot through the built `dist`, not a fixture.
> **P8c is STRUCK (D-78h, 2026-09-03) — no content-addressed sidecar; the bytes stay inline in the
> `.jsonl`.** Joshua's call after the case for it was examined: the consumers that want the text
> without the bytes turned out to be *two existence checks*, and a shared blob store would
> accumulate forever with no safe GC, since deletion never unlinks. **Next: P8d** — media leaves the
> replayed window when it stops earning its place. It matters more now than it looked: with no
> sidecar an attachment rides the prefix of every turn until P8d lands, and
> `truncateToolOutputsForSummary` cannot shrink an image, so an over-window *caused by* media fails
> loudly instead of recovering. **P8d is now MOSTLY STRUCK too (D-78i)**: its first half was
> already true (safe-harbor cuts at the tip, so a compacted image is gone from the wire — measured),
> and its second half — stripping media mid-window while keeping the turns — is a **losing trade**
> Joshua ruled out, since changing the prefix costs a full-tail cache re-write at 1.25x to save
> ~1,100 image tokens. Forking above a cut rebuilds the image from the tree, which works only
> because the bytes stayed inline (D-78h). One narrow piece is left and needs his call: stripping
> media from the **summary input** on the D-44b over-window retry — and that is closed too: the
> default compactor **is** the working model and understands the pictures, while a smaller text-only
> compactor already receives none, since `buildCrossModelSummaryInput` flattens tool entries to
> strings and never reads `attachments` (verified — 393 chars, no base64). What is left is a **size**
> question, not a comprehension one: a prefix that over-windows *because of* images fails the D-44b
> retry, loudly. Left as a known limit, not a slice. **P8d is fully struck.**
>
> **P8e built 2026-09-03 — the other two inputs, and the browser. 851 Tier-0/1 green, 68 files.**
> The MCP bridge no longer writes `[image … — not inlined]` over a picture: `renderMcpContent`
> returns `{content, attachments}` and the bytes ride P8b's flush. It **sniffs** rather than
> believing the server's `mimeType` — a claim exactly like a filename (D-78b) — and a drop
> (mislabelled bytes, over the 5 MB cap, a model that cannot see) always names its reason next to
> the server's own text. The capability reaches a bridged tool through **`ToolContext`**, not
> construction: MCP tools are built once per instance and shared by sessions whose models differ per
> folder — the one place P8b's "settle it once in the factory" could not reach. **`entryView`'s open
> question is decided (D-78j): metadata + a URL, never a `data:` URI** — the argument is fan-out,
> not size, since an entry frame goes to *every* tab over the multiplexed bus (D-43). The route is
> `GET /conversation/:id/attachment/:entryId/:index`, by **conversation** so a cold history load and
> a live thread advertise the same URL (X-11), answered from the live session first because
> persistence is async. A turn holding a 30 KB screenshot is under 4 KB of transcript JSON, and a
> text-only tool entry ships with no `attachments` key at all. Peeked in Chrome with a real MCP
> child (VISUAL-LOG "P8e"); one fix while looking — a flex column was stretching a 24×16 PNG to
> 320px.
>
> **Two of Joshua's observed items rode along with that peek (X-38, X-39).**
> **X-38 — the TTS "jam" was a dead button**, and his own diagnosis was right: a
> tool-calling turn has planning and no text, the transcript renders it for the
> reasoning alone, and its 🔊 was wired to `entry.text` — `""`. The speaker
> correctly refuses to say nothing (H-07), so the click did nothing, which is what
> a jam looks like from the outside. The reply's button now appears only when there
> is a reply, and the reasoning block gained its own, keyed `<entryId>:reasoning`.
> Nothing in `tts.ts` changed. **X-39 — a favicon**: `web/public/favicon.svg`, a
> `>_` prompt in the app's own colours, checked at 16/32/64/128. Both fixes needed
> a look to be right: a `display: flex` summary silently loses its ▸ marker, and a
> `--` inside the SVG's comment made the whole file fail to parse while still
> serving `200 image/svg+xml`. The fake driver's tool calls now emit a reasoning
> delta — realistic, and what made X-38 peekable at all. **Six items are left on
> `observed_items_needing_filed_in_harness.txt`**, still untriaged — including one
> Joshua added mid-session: *"safe-auto mode doesn't seem to actually do anything.
> I still have to click aprove just like if it were in manual"*, which reads as a
> defect in the D-08 gate rather than a nicety.
>
> **P8f built 2026-09-03 — a live model looked at a picture. Phase 8 is DONE (X-37 closed).**
> Joshua proposed the smoke test and supplied the subject: a 36 KB photo of a cat, and the reply has
> to contain the word. `anthropic/claude-fable-5` answered *"It shows a fluffy brown tabby cat with
> yellow-green eyes looking at the camera"* — **two calls, $0.033**, recorded into the committed
> request-keyed cache and free forever after (7.4 s live → 27 ms replayed). The test drives the whole
> chain, not the wire: the model chooses to call `read_file`, P8a classifies by magic bytes, P8b
> flushes the bytes into the following `user` message. Staying free needed two things and Joshua
> named the first before it bit: `turnTimestamps: false` (a wall clock re-keys the cache every run,
> TESTING.md's standing rule) and a **relative** path, since the path appears three times in the
> request. The image bytes are part of the key, so `cat.jpg` must never be re-encoded — recorded in
> TESTING.md. **Caching measured rather than argued:** the second call read 1,721 of 2,132 prompt
> tokens from cache, so an image turn still lands on a warm prefix (D-26/D-78). **852 Tier-0/1 green,
> 69 files**, plus this Tier-3 test replaying free.
>
> **D-79 built 2026-09-06 — the agent loop stopped stopping. 867 Tier-0/1 green, 71 files.**
> Reported live: a session ran a command, printed a reasoning block, and quit. It was `runLoop`'s
> `for (let iter = 0; iter < this.maxToolIterations; iter++)` — **12**, hardcoded, in no spec
> document — falling out of the bottom into the same code as a finished answer: no event, no journal
> line, and **the model's last tool call left un-run and then discarded** by the next `send`. Eight
> orphaned tool calls sit at exactly 12 turns across the logs, so this was the repeating bug; it read
> as random because the counter restarted at zero on every approval / `ask_user` / compaction resume.
> Now: the budget lives on a field, is spent **before the next model call** (batch drained, results
> on the tree — nothing to drop), and raises `awaiting-continue` with a card, a `POST
> /session/:id/continue`, and a **doubling** budget. Per **user message**, default **50**
> (`commands.toolRounds`), because none of the eight hits was a runaway and D-33's spend cap is the
> real cost backstop. Two things fell out: the journal gained a **`note`** record — the investigation
> was slow precisely because the stop wrote nothing there — and the rail badge now says **"continue?"**
> with an attention dot instead of `idle`. Peeked in Chrome including the resume by real mouse click
> (VISUAL-LOG "D-79"); the fake driver learned `loop:` and `peek up --rounds N` poses it.
>
> **D-80 built 2026-09-06 — D-79's pause was invisible in an already-open tab. 871 Tier-0/1 green.**
> The pause fired correctly and Joshua's browser drew nothing; his guess ("the wrong frontend
> loaded") was right, and rendering *his* live session URL in a clean browser proved it. The static
> route sent **no cache headers at all**, so the browser heuristically reused an `index.html` naming
> a previous build's asset hashes. Now `index.html` and the SPA fallback are `no-cache` and
> `assets/*` is `immutable` — the pairing, not one or the other. Plus the defensive half: an
> unrecognized `awaiting-*` status now reads **"waiting…"** with the attention dot instead of falling
> through to `idle`, so a tab older than its server cannot re-create the exact "it just stopped"
> appearance D-79 removed.
>
> **X-37 filed 2026-08-13 — the model reading images.** Joshua's ask, filed not built. `read_file`
> decodes every file as UTF-8, so a `.png` returns U+FFFD mush and *no error*, and the MCP bridge
> already drops the `image` blocks servers send it. The cost is not the tool: `ChatMessage.content`
> is `string | null` through request build, the D-37 append-only branch state on disk, resume/fork/
> rewind and compaction, so content parts change the transcript format everywhere. Size that before
> drawing a tool shape (the D-75 lesson). The earlier stretch (P6c → P7c) fixed, in order: H-06 (D-60), X-24 (D-61), X-27 (D-62), X-23
> (D-63), X-25 (D-64), X-26 (D-65), X-17 (D-66), the peek tool's port + click (D-67), the config
> loader's whitelist (D-68), X-15 (D-69), X-13 and H-07 (D-70), X-29/X-30 (D-71), X-28 (D-72), and
> H-08 (D-73). Upstream, `file_utils`' `uvx` crash is capped and **merged by Joshua** as PR #1.
> Standing calls to carry forward: free tiers only unless he says otherwise (**ask every time**),
> push after a green commit on `main`, prefer **rebase over merge**, and the "Later" list keeps every
> row and strikes the shipped ones.

Built, tested (**732 Tier-0/1 tests green**, + 2 live Fable tests that replay free from the committed
cache), and committed through **P6c — Phases 0–6 done, Milestone M4 reached**:

> **Cost (2026-08-04, D-58/D-59).** Two compounding defects found by reading the debug journal of a
> real **$120.84** conversation. (1) **D-26 was never implemented** — `cachedTokens` was `0` on every
> call of every conversation JLCode had ever run, so 23.9M prompt tokens billed at full price;
> breakpoints now ship, **live-verified** against `anthropic/claude-opus-5` on Amazon Bedrock
> (cold call wrote 20,314 tokens at the 1.25x premium, warm call read 20,312 at the 0.1x rate —
> **12.3x cheaper**). (2) **`grep` capped match count but not output size** — three single-line
> `.js.map` files in `node_modules` produced one 706KB (~347k-token) tool result that the
> append-only transcript then re-sent 58 times; it *was* the huge prefix. Same search on the same
> tree now returns 54.8KB. Neither defect ever errored, which is why both survived to production —
> an uncached request is a *correct* request that costs 8x more.

- **P0** scaffold (npx `jlcode` bin, config/data dirs, rotating diagnostic logger, CI).
- **P1** config store + folder-aware model selection (`config list/which/use/clone/add/set/remove`;
  keys via stdin or `JLCODE_ADD_KEY`; `config.json` chmod 600).
- **P2** OpenRouter client (streaming, verbatim reasoning, request-keyed cache `src/llm/cache.ts`
  + `CachingDriver` — proven to serve hits without calling the model) + conversation tree/wire +
  Session/SessionManager + `chat` REPL. Truncation (D-30) + circuit breaker (D-32).
- **P3a** sandbox + native tools (read/write/delete/list/glob/grep + run_command) + tool loop.
- **P3b** mode∩approval gate + pause→approve/deny/**edit** + `ask_user`; **soft fence** (D-19):
  out-of-fence access prompts allow-once / remember-root (persisted `folderRoots`) / deny.
- **P4 (in progress):** `AppendLog` (D-37 — single serialized async queue per file, no locks) +
  `ConversationStore` (append-only JSONL per conversation, injectable dir) + Session emits `entry`
  events + resume from a loaded conversation. **Wired into the dev server:** `/chat` resumes via
  `conversationId`, `GET /conversations?dir=` history, `GET /conversation/:id` from disk; store
  flushed on `/shutdown`; `/chat`, `/approve`, `/answer` **flush before responding**
  (read-your-writes). **Live-validated cross-process restart-resume** (two server processes,
  shared data dir, isolated from real history). **Fork/rewind:** `setActiveLeaf` (rewind/switch),
  `editFork` (pencil-edit = sibling branch), persisted `active-leaf` so resume restores the viewed
  branch; server `/session/:id/rewind` + `/edit`; entries expose id/parent. **Debug journal**
  (D-15): per-conversation verbose per-turn record (llm request summary/result/timing/usage +
  tool I/O + errors) via `DebugJournal`, `GET /conversation/:id/journal`. **Phase 4 done.**
- **Dev harness (beyond the phase list):** `jlcode serve` HTTP endpoint (`/chat`, `/session/:id`,
  `/approve`, `/answer`, `/config`, `/health`, `POST /shutdown`); `serve --config <name>` pins a
  config; server re-resolves config live; sandbox fenced to the launch dir. Fake echo driver via
  `JLCODE_FAKE_LLM=1`. This is how conversations/tools are driven & tested (incl. by the agent).

**Live-validated** (real gpt-4o-mini, deepseek-r1): multi-turn memory, truncation, reasoning
capture, gated tool read/write verified on disk, sandbox fence (approve→still-fenced then soft
allow/remember), `/shutdown`.

**Known carve-outs:** background-task **kill** (D-34) rides with P5; the request-keyed cache is
built but not yet wired as the live record/replay layer (Tier-1) or the runtime feature (§21);
`chat` REPL has no tools (tool flow is server-only so far); tools not wired into the live agent
outside `serve`.

To resume: `npm install && npm run build && npm test`, read this file + `DECISIONS.md`, then
continue at the next unchecked phase below. **Phase 5 (P5a…P5f) is COMPLETE** (P5a: React+Vite
client, SSE/POST bus, streaming markdown chat; P5b: browser approvals with edit-before-approve,
multi-question ask_user, live mode/approval controls, out-of-fence soft-fence prompts; P5c:
whole-tree spend + settable cap, queued message, background-task kill + 30-min watchdog, two-mode
global stop; P5d: tree-driven view with inline branch arrows + pencil edit-fork, per-turn + drawer
debug-journal viewer, real lazy-loaded Mermaid + inline images, TTS; P5e: concurrent sessions —
left rail of N live sessions, one multiplexed per-instance bus, close-to-stop; **P5f: serve
modes & auth — outward bind requires a hashed password, three provisioning modes, httpOnly signed
session cookie + one-hit setup URL, guard over every route** — all verified end-to-end in Chrome,
see [`VISUAL-LOG.md`](VISUAL-LOG.md)). **Phase 6 — compaction (M4), sliced P6a…P6c** (engine →
controls → live-validation; see the Phase 6 block below) is underway. **P6a + P6b are done.** P6a:
headless token-accounting + trigger detection — the session emits `needs-compaction` from
ground-truth usage one turn late, `budget = window − buffer` with an **injected** window (config
`contextLength` fallback), compactor-fit guard, over-window hard-wall hook (**D-44/D-44c**). **P6b:
the safe-harbor compaction engine** — `Session.compact()` folds the active branch into a
`compaction` overlay entry (`replayCut` + summary) so the wire replays only `system + summary`;
**cache-reuse same-model path** (D-29) sends the exact live prefix + an ephemeral
`tool_choice:"none"` instruction; **anchored evolving structured summary** with bookend quoting
(D-28); **auto** trigger mode compacts in-loop before the next send; the **D-44b over-window
fallback** compacts (forced, tool-output-truncated input) and retries once. Safe-harbor cuts at the
tip because the append-only tree can't keep a tail (**D-44d**). Pure pieces in
`src/session/compaction.ts`. **P6c is DONE** (D-44e): the five trigger modes are drivable in the
browser (header selector + `auto`/`manual`/`suggest`/`cancelable`/`hard`, with a real
`awaiting-compaction` pre-send pause for the blocking two); the **cross-model summary path** sends
structured messages to a cheaper compactor id (readable planning kept, signed `reasoning_details`
dropped, tool outputs truncated); and the **Fable tier ran live** — the D-14 verbatim reasoning
round-trip and the safe-harbor-compaction-accepted-by-Fable tests are recorded into the committed
cache (`test/helpers/{live,judge}.ts`) and replay free. **Phase 6 / Milestone M4 complete.** Stack
decided in D-39; serve-mode/auth in D-40. **194 Tier-0/1 tests green** (+ 2 replayed Fable tests).
**H-01 is now FIXED (D-46)** — persistence failures stop the session with a recoverable Retry
banner, and append logs retain no file descriptors. **D-25 (minimize-deps) is RETIRED by D-45:**
use the mainline library when one fits; treat surviving `D-25` citations in code comments as
historical, not a live constraint.

**Post-v1 work started: Phase 7 — the MCP client (X-01), design in D-47.** **P7a is done**
(2026-07-28): `src/mcp/` holds settings loading (KiloCode's `mcp_settings.json` shape, global +
per-workspace override), a stdio client manager over `@modelcontextprotocol/sdk` (one child per
server per instance, failures reported not fatal), and the bridge that turns each discovered MCP
tool into a native `Tool` — namespaced `<server>__<tool>`, classified conservatively unless
`readOnlyHint`, `alwaysAllow` honored as pre-approval, and args flattened to jq-style field names
for the learned `pathFields`/`notPathFields` fence lists. `jlcode mcp list|import|path` ships with
it, and `serve` starts the servers. **P7b is done** (2026-07-28): **learn-on-pause (D-48)** —
a pause that is happening anyway also settles JLCode's two guesses about an MCP call (*does this
tool write?*, *is this field a path?*), answered in the browser and persisted into the owning
`mcp_settings.json` (`writeTools`/`readTools` beside `pathFields`/`notPathFields`). It never stops
just to ask: under `full-auto` with in-fence args the call runs unattended. A mode/policy denial
resting only on the presumed write (Ask mode, `read-only`) becomes the write question instead of a
silent wall. Plus `GET /mcp` and a read-only **MCP status drawer** in the browser.

**H-02 fixed (D-49, 2026-07-28), out of band from the phase plan** — found the first time Opus 5
was driven through OpenRouter for real. OpenRouter routed turn 3 of a conversation to a different
Anthropic backend than turn 1, and the replayed `reasoning_details` were rejected
(`Invalid signature in thinking block`). Turns now record the backend that served them, and later
requests pin to it (`allow_fallbacks:false`), with the pin derived from the replayed window so
compaction releases it.

**H-03 fixed (2026-07-28)** — Ctrl-C couldn't stop `serve` while a browser tab was open (the
never-ending SSE bus kept `server.close()` waiting), and that handler also skipped the durability
flush. Both paths now share one teardown that flushes, then force-closes the sockets; a second
Ctrl-C exits immediately.

**H-04 fixed (2026-07-28)** — the real cause of the `Invalid signature in thinking block`
failures. Streamed `reasoning_details` arrive as deltas keyed by `index` (text in pieces, the
signature in a final fragment); we appended them instead of merging, so every signed thinking
block was stored as several partial ones plus an orphan signature. Found *because* D-49's journal
fields showed the provider pin working while the call still failed — which ruled out routing and
pointed at the payload.

**H-05 fixed (2026-07-31)** — forking or switching branches *while a turn was running* re-parented
the in-flight reply, and a rejected edit still moved the pointer. Fixed the agreed way: a turn now
**pins its parent at turn start** and every entry it appends chains off that pin, so branch
navigation is genuinely passive (SPEC §27) and you can read a sibling while a turn works. The
pointer follows an append only when the append continues the branch it points at (`appendEntry`,
and `load()` mirrors it); `editFork` checks busy *before* moving and routes the move through
`setActiveLeaf` so it is announced and persisted. The invariant this establishes — *a turn's
entries belong to the branch that turn started on* — is the correctness floor under **X-14**
(multiple agents live on different forks), which is now unblocked. See D-54.

**Conversations recorded before H-04 are unrecoverable** — fragmented reasoning is on disk and the
append-only log isn't rewritten. If one fails on resume with `Invalid signature`, start a new
conversation; a repair-on-read that assembles fragments at wire-build time was considered and
**not** built (offer it before assuming it's wanted).

**Also settled 2026-07-28 (D-50): config editing stays manual** — no `config set --key`, no
live-config reload into running sessions. Both gaps are real and both were deliberately declined;
don't re-propose them unprompted. Backlog additions from real use: **X-09** conversation labels,
**X-10** workspace/cwd in the page + tab title, **X-11** tool output kept visible in the
transcript, **X-16** reasoning notes default-open (the first browser-side UI preference — no
`localStorage` use exists yet, so that slice defines the mechanism X-13's toggle should share). Push discipline changed the same day — **push after every green commit** (CLAUDE.md),
because `npx github:…` is how JLCode is launched; note npx caches by *spec string*, so a push
alone doesn't reach the user.

**D-52 shipped 2026-07-28 — queued messages actually get consumed (bug fix).** Joshua reported a
queued message sitting unconsumed through a whole run; the live `cv_9bbb7bb76b12` log confirmed it —
**one** user entry after fifty entries of tool calls. `drainQueue()` was only reachable at the bottom
of `advance()`, so the "turn boundary" D-34 promised was really the *settle to idle*: during a long
autonomous run the queue waited for the agent to finish everything, which is exactly when it is
useless. Now `flushPendingUser()` (the D-51 seam) appends the queue as user entries at **each pass of
the tool loop**, before the next LLM call, flushing **all** pending messages in order. It never
splits a tool batch, and it is held back behind a stop (a stopped loop takes no further turn, so an
injected message would strand unanswered). The settle-time `drainQueue()` remains for the message
that arrives after a run's last LLM call. Peeked in Chrome (VISUAL-LOG "D-52").

**D-51 shipped 2026-07-28 — a pause is an opening to speak.** Whatever is sitting in the composer
when you click **Approve** or **Deny** rides along with the decision (`note` on `ApprovalDecision`)
and lands in the transcript as an ordinary **user** entry, so it is in the replayed window on the
*very next* call. Before this the queue was the only outlet, and a queued message applies at the
next **turn boundary** — after the whole tool loop finishes — far too late to steer the call you are
looking at. Two mechanics to preserve: the note is **held until the tool batch drains**
(`flushNote()` only runs with `pendingToolCalls` empty — a user turn wedged between two tool results
of one assistant message is malformed on the wire), and **Enter still queues** while a card is up so
"after this finishes, do X" keeps working; the placeholder names both. Approvals only — `ask_user`
already has its own free-text field. Peeked in Chrome (VISUAL-LOG "D-51").

**X-11 shipped 2026-07-28 — tool output now stays in the transcript.** A `tool` block renders
**inline, in flow** (Joshua's call): collapsed to tool name + argument gist + a size hint
(`2 lines · 40 B`), expanded to the pretty-printed args and the **full** output — the journal's
200-char preview was never a substitute for reading real output. Errors read distinctly, and a wide
line scrolls inside its own box, never the page (measured in Chrome). `entryView` gained
`toolCallId` + the assistant call `id` so a result pairs with the arguments it ran on, and **live
`entry` events now go over SSE through that same projection** — one shape whether you watched it
arrive or reloaded, and the opaque signed `reasoning` blobs (D-14) stop being pushed to every tab.

**X-10 shipped 2026-07-28 — you can tell two instances apart.** `GET /config` carries the
instance's `workingDir` (+ `homeDir` so the browser can shorten it); the rail header shows
`~/work2/…/JLCode` with the full path on hover, and the **tab title is the project folder name**
(Joshua's call — "JLCode" names the tool, not the project). `tabTitle()` already takes an optional
label first, which is where X-09 plugs in.

**X-09 shipped 2026-07-28 — threads have names.** Joshua's design for the auto title: after the
first exchange, an **ephemeral** question is tagged onto the end of the live conversation and asked
of the **active** model (`tool_choice:"none"`, small `max_tokens`) — never appended to the tree, so
nothing has to be flattened and the same prompt-cache reuse that makes same-model compaction cheap
(D-29) applies. It is **opt-in per session** (`SessionOptions.autoTitle`, on under `serve`) because
it costs one extra call, and it runs **once**: a failure leaves the thread unnamed rather than
costing a turn, and a hand-picked name pins. Titles are append-only records in the conversation log
*and* `index.jsonl` (newest wins), so `GET /conversations` labels history for free and old logs
simply stay untitled. The rail renames in place via `POST /session/:id/title`, and the tab reads
`<label> — <folder>`. The fake agent driver answers the title question offline so this is peekable
without spend.

**Found while scoping X-09 and logged as X-12: there is no browser history list.** The endpoints
have existed since Phase 4 (`GET /conversations`, `GET /conversation/:id`, resume-by-id) but no P5
slice ever built a UI over them — so "close a session, it's recoverable from history" means
recoverable by API, not by clicking. Not dropped on purpose; it fell between the phases.

**X-12 designed 2026-07-28, not yet built — start a fresh thread here.** The browser history list
now has a settled design (full note at the end of the Deferred table in
[`DECISIONS.md`](DECISIONS.md); read it before writing code). It is mostly a UI slice: the cwd
filter + show-all and the `createdAt` sort need **no** backend change, and resume-without-duplicate
already holds by construction. Three small server additions: a `{kind:"deleted", id, deleted:true}`
**masking** record folded out of `list()` (delete never unlinks — Joshua wants to be able to flip
the flag back by hand), a conversation-scoped `POST /conversation/:id/title` that routes through a
live session when one holds that id, and a `conversationId` (+ optional `leaf`) fallback in `/chat`
so a peek's first message — and a stale browser tab — materializes the session lazily instead of
404ing. A peek itself creates no session and no rail card. Auto-re-titling on drift was split out as
**X-17** and is explicitly *not* part of this slice.

**Filed 2026-07-31: X-19 — a browser affordance for model presets** (switch the selected preset for
this workspace; edit a preset's settings). Presets are CLI-only today and `GET /config` is
read-only, so changing model means leaving the page — impossible under P5f outward bind. Joshua
raised it, which is the prompting **D-50** asked for; D-50 still governs the *how* (an edit reaches
new sessions only, and must say so), and the key field stays a hand-edit. Full row in
[`DECISIONS.md`](DECISIONS.md).

**X-12a shipped 2026-07-31 — you can open an old conversation from the page.** The endpoints had
existed since Phase 4 with no UI over them; now the rail carries **HISTORY** under **LIVE** (Joshua's
placement call — one rail, two temperatures of the same concept), each section independently
scrolling and collapsible, split by a draggable divider whose position persists. Clicking a row
**peeks**: the transcript renders read-only from `GET /conversation/:id` with branch arrows that move
a *local* leaf — no `Session`, no rail card, nothing written, not even an `active-leaf` record — while
a running turn keeps streaming behind it. **Typing is the promotion**: `/chat` now takes
`conversationId` (+ optional `leaf`) and materializes the session, continuing the branch you were
looking at. That same fallback heals a **stale browser tab** across a restart, and it **attaches** to
a live session already on that conversation rather than duplicating it (the X-14 hazard). Also fixed
in here: `list()` compared `workingDir` as a raw string, so a symlinked or trailing-slash launch path
split one project into two invisible buckets — both sides are canonicalized now. Pre-H-04 logs get a
"can't be resumed, start a fresh thread" card instead of a raw provider error (`isUnresumable`).
First browser-side preference mechanism lands as `web/src/prefs.ts` — **X-16 and X-13 add keys to it,
they do not grow a second path**. Peeked in Chrome (VISUAL-LOG "X-12a"), where two layout calls were
made that mocks could not have caught: the live section holds a *cap* rather than a fixed height, and
the divider renders only when there is something to resize.

**D-53 shipped 2026-07-31 — `apply_edits`, a native anchor-based multi-edit tool.** Joshua found the
agent writing throwaway Python into `/tmp` to edit files and asked what flexibility it was giving
itself; the nine recovered scripts (2026-07-30, the discogs bridge) were the design input. The motive
was cost, not preference: **17** anchored edits to a **107 KB** `shopify_adapter.py`, which through
whole-file `write_file` is ~27K tokens *per edit*. Every script asserted `src.count(anchor) == 1`
before writing and used an explicit `count=3` where three sites were meant — **the model invented the
safety rail**, which is why the native tool takes an integer `expected_count` (default 1) rather than
a `replace_all` boolean: a file that disagrees is drift the model must see, not something to absorb.
Shape (Joshua's call — "go for the moon"): one call edits **many anchors across many files**,
`{files:[{path,edits:[{old_string,new_string,expected_count?}]}]}`, **all-or-nothing across the whole
batch** — every anchor is located before *any* file is written. Literal anchors only (a config toggle
stays a `sed` one-liner). Edits apply to an in-memory buffer in order, so a later anchor may match
what an earlier edit produced. Fenced via `classifyPaths` on the nested `files[].path` (no D-48
learning — nothing here is a guess). Two gaps closed in the same slice: **`read_file` gained
`offset`/`limit`** (it capped at 100,000 chars with no paging, so the agent was anchoring into a
107,227-char file **whose tail it had never seen**), and a new `Tool.preview()` seam renders the
pending call as a **read-only unified diff** on the approval card (`diff` dep, D-45), with the raw
JSON still the editable truth (D-16) but now collapsed by default. Planning *is* the preview, so a
batch that cannot apply shows its reason **before** you approve rather than after. On D-30: this is a
*replacing* op, and a truncated call stays unparseable JSON that `tryExecute` rejects atomically —
nothing in the new code repairs partial args. Peeked in Chrome (VISUAL-LOG "D-53"), where approving a
batch with one bad file was confirmed to write **nothing**.

**Filed 2026-08-02, FIXED 2026-08-06 — see the X-12b block in the status section above: X-12b now has
its own row in [`DECISIONS.md`](DECISIONS.md)** — it was only a
parenthetical on the X-12a row, which reads as done when only the *decision* is done. Joshua, from
real use: *"the History items do not have an X to delete them… we decided they are not actually
deleted but just marked in the index as deleted. But there isn't any way that I can see to do that
marking."* Confirmed: none of the masking is code — `IndexRow` has no `deleted` field, `list()` folds
newest-wins for `title` only, and the server has no mutating conversation-scoped route. The slice is
three parts: (1) **delete = the reversible masking flag** (index only, so there's one flag to
hand-flip), with a hover `×` on the row and a confirm that names the thread; (2) **rename from a
history row** (`POST /conversation/:id/title`, routed through a live session if one holds that id, or
the rail card goes stale); (3) **an empty session shouldn't join history at all** — `startSession`
writes the index row eagerly at construction (`server.ts:223`), so closing a thread you never typed
into leaves an untitled stub. Prefer deferring `create()` to the first entry over masking-on-close;
audit what reads the index during the live-but-silent window first.

**Landed 2026-08-04: D-55 (grep) and D-56 (serve ports)** — two small correctness slices, both from
real use. **D-55**: `grep` no longer reports an absence it did not verify — a file may be named as
`path`, a missing path is an error rather than an empty result, the 2000-file scan cap is gone (a
cap on *matches* is honest; a cap on *files* just stops the tool looking and then answers "no
matches" for files it never opened), and every uncovered case is stated in the result. Enumeration
moved off `fs.globSync` onto a `walkFiles` generator, because `**` does not descend into
dot-directories. **D-56**: `serve` walks past a busy *default* port (4517 → the block above it →
an OS-assigned port) instead of dying on an unhandled `EADDRINUSE`, while a port you asked for by
name still fails loudly; banner URLs now come from `server.address()`, not the flag.

**Filed 2026-08-04: X-20 — `glob` is still blind to dot-directories.** D-55 fixed this for `grep`
and deliberately scoped itself there, but `glob` is still `fs.globSync(pattern)`
(`src/tools/file-tools.ts`), so `**/*` cannot see `.github/`, `.env`, `.vscode/` or any other
dot-path — verified in this repo, where `**/*.yml` answers `[]` while `.github/workflows/ci.yml`
sits right there. Same defect, same silent-false-negative shape, and `walkFiles` now exists to fix
it. Open
question to settle first: `glob` also carries a 500-match cap and no `node_modules` exclusion, so
decide the cap/exclusion story for both tools at once rather than twice — D-55's answer for `grep`
(no file cap, `.git` only) means a repo-root search now reads all of `node_modules`, which is
~8s cold on this repo and scales with the tree.

**Landed 2026-08-04: D-57 — a Retry button.** From real use: an OpenRouter *out of credits* error
ended a turn with no way to resume it. A failed attempt appends nothing, so re-running the loop
rebuilds an identical prefix — which makes Retry one act (*throw away this attempt and make it
again*) with three doors: after an error, after the breaker tripped (resetting it), and against a
**running** request that has gone silent for 20s, where it aborts only the LLM stream and leaves
tasks/queue alone. Transient failures (429/408/5xx/network) are re-sent automatically with backoff
first, so the button is reserved for what a machine cannot fix; the client now throws a typed
`HttpError` to keep that split off message-regexes. `POST /session/:id/retry`; peeked in the
browser across all four surfaces (`VISUAL-LOG.md`). Carries the **re-sync seam** X-21 needs —
`GET /session/:id/state` + `resync(id)` — since retry's own failed-POST path has the same
"did that land?" problem; see the correction in the X-21 row.

**✅ DONE 2026-12-27 (D-130). Filed 2026-08-04: X-21 — a failed approve/answer POST strands the browser out of sync with the
session.** From real use (Joshua, session `sess_f430000fc69c`): a network error while resolving an
approval, then every subsequent message bounced with *"Session is waiting for input; resolve it
before sending."* and no card on screen to resolve. The server was right and the browser was wrong.
`resolveApproval` (`web/src/App.tsx:399`) clears the card **optimistically** —
`patch: { pendingApproval: null, working: true }` — then `await apiApprove(...)`, and its `catch`
only paints `notice`; it never restores `pendingApproval`. So a POST that fails leaves the server in
`awaiting-approval` with the client believing nothing is pending: the composer re-enables, `/chat`
relays `assertCanSend`'s throw (`src/session/session.ts:828`) and the user is told to resolve
something the UI has stopped showing. Nothing re-syncs, because the failure was on the POST and the
SSE bus stayed up — no fresh `roster` frame arrives to correct the slice. Verified live: the running
npx build had `status:"awaiting-approval"` holding a `write_file` on
`FeatureFlagsDiagnostics.tsx`, its conversation log ended on an assistant entry with a tool call and
no result, and the shipped bundle (`dist/web/assets/index-*.js`) carries the same optimistic clear.
**`submitAnswer` (`App.tsx:421`) has the identical hole** for `ask_user`/`pendingAsk`. Fix on the
`catch` path: **re-fetch the settled state and `applyState` the response** rather than restoring
the local copy — the POST may have landed with only the reply lost, and resurrecting a card the
session already consumed is its own bug; the server's settled state is the only honest answer, and
`applyState` (`web/src/session-state.ts`) already folds `approvalRequest`/`question` back in, which
is why a plain page reload cures it today. **Correction (D-57, 2026-08-04): not from `GET
/session/:id`** — that route answers with the *tree* (entries + leaf) and carries no
`approvalRequest`/`question`, so folding it through `applyState` sets `pendingApproval = null`,
which is precisely the state the stranded browser is already stuck in: the fix as originally written
would look right and do nothing. A page reload cures it because the pause arrives on the SSE
`ready`/roster frame (built by `stateOf`), not from that GET. The seam now exists — **`GET
/session/:id/state` → `stateOf(session)`**, with `api.fetchSessionState` and an App-level
`resync(id)` dispatching `{t:"state"}` — landed with D-57, which needed it for its own failed-POST
path. X-21 is then the two remaining call sites (`resolveApproval`, `submitAnswer`) calling
`resync`, plus the `appr_…` addressing below, which is the substantive half. **Second defect, found by Joshua while reading this row —
`/approve` is not addressed to a request.** The route (`src/server/server.ts:681`) checks only
`session.status !== "awaiting-approval"` and then applies the decision to whatever is pending *at
arrival*; the server mints `appr_…` (`session.ts:1306`) and ships it to the browser, but the browser
never sends it back, and `/answer` is the same (no question id). So a duplicate or late-delivered
decision can land on **a different tool call than the one the user read** — and since `/approve`
runs the tool inline before responding, a network error genuinely can mean *the patch applied and
the reply was lost*. The re-fetch above keeps the user from re-approving a call that already ran,
but it cannot make the POST itself safe: **send the `appr_…` id with the decision and 409 when it
doesn't match the pending request** (same for `/answer`). That makes double-submit safe by
construction and turns "did my decision land?" into an answerable question. Don't lean on the tools
being idempotent — `apply_edits` would probably fail its anchor match on a re-run and `write_file`
overwrites the same bytes, but `run_command` is not idempotent at all, and no fix should require the
user to reason about the race (*"click Deny this time"* is not a fix). Related UI call: when the
re-fetch shows the **next** request in a batch right after a failed click, the card must read as a
new request, not as the retry of the one that just errored — otherwise the reflex click approves
something unread. Two more notes for whoever picks it up: (1) `/chat`'s message
says *"waiting for input"* for an **approval** pause too, which sends you hunting for a question
that was never asked — the three awaiting states are distinguishable and the copy should say which
one; (2) this overlaps the in-flight D-57 retry work, which is already editing `App.tsx` and
`session-state.ts` — same failure family (a request that didn't land), so land it after D-57 and
consider whether the reconnect/re-sync belongs in one place rather than per call site.

**Filed 2026-08-04: X-22 — a requested-but-not-yet-run tool call is not durable, and the log it
leaves behind cannot be replayed.** Raised by Joshua while reading X-21, asking whether the real
defect is that we have no way to represent "this has already happened but hasn't been LLM'd yet".
Close, and worth stating precisely, because one of the two boundaries is fine and the other is not.
**Fine:** *tool ran, model hasn't answered yet.* `tool` is a first-class entry type with its own
`parent` link, written as the result lands, and `buildWireMessages` (`src/conversation/wire.ts:40`)
replays it as a `role:"tool"` message — kill the process there and resume simply owes an LLM call.
**Not fine:** *model asked for a tool and it hasn't run yet.* Two gaps. (1) **The intent is
in-memory only** — `pendingToolCalls` and `pendingApproval` (`src/session/session.ts:216`) are
plain fields; nothing in `src/persist/` has ever heard of them, so a kill loses the queue of
un-run calls and keeps only the assistant entry that requested them. (2) **What survives is
unreplayable**: verified by running `buildWireMessages` over a conversation whose leaf is an
assistant entry with `toolCalls` and no matching `tool` entry — it emits `assistant(tool_calls)`
followed by the next `user` message, with nothing synthesizing the missing result, and every
provider requires each `tool_use` to be answered by a `tool_result`. Nothing repairs this on load.
A live fixture exists: `cv_9c76e3ad2172` sits in exactly this state on disk. Same *shape* as X-12's
`Invalid signature` trap — a log that reads fine and cannot be picked back up. Two directions,
probably both: **(a) repair on read** — close a dangling call at *wire-build* time with a synthetic
`tool_result` ("not run — session ended"), which makes every existing log replayable and, being a
wire-build concern, rewrites nothing (the log is append-only by design and X-12 already committed to
never rewriting it); **(b) persist the pending batch and its approval** as a durable record so
resume re-raises the approval instead of discarding the work. (a) is the floor that stops data
loss from becoming a dead thread; (b) is what actually resumes it. **Do (b) with the id** —
`appr_…`/tool-call id in the record — because that is also the structural fix for X-21: reconnect,
page reload, process restart and a duplicate POST all collapse into one idempotent operation (read
the pending record, compare ids, act at most once) instead of four separately-handled cases. X-21
is this same gap seen from the browser; it can be fixed first and cheaply, but this row is the one
that makes it impossible.

**H-06 FIXED 2026-08-06 (D-60) — every session now knows its context window.** The deferred D-44c
`/models` fetch landed as `src/llm/models.ts`: a keyless `GET /models`, cached to
`dataDir/models.json` behind a 24h TTL and refreshed at `serve` start, with `ensureKnown()`
refetching out of turn when the configured model is missing from an otherwise-fresh cache (a
newly-released model would otherwise take the fallback for a day). Lookup is **exact-match then
strip-the-variant**, because `:online` is a routing modifier OpenRouter does not list — an exact
lookup reported *no window* for `anthropic/claude-opus-5:online`, one of the two presets Joshua
actually runs. Precedence is config `contextLength` > catalog > a **labelled 128k fallback**, and it
is never undefined: guessing low costs an early summary, guessing high costs never compacting, which
was the defect. The window's **provenance travels with it** (`WindowSource`) into the serve banner,
`config which`, and the state frame, and the browser marks an assumed window as a guess while naming
the fix — a silently wrong window would be the same bug wearing a number. Verified live: both real
Opus presets banner **1,000,000 tokens (from OpenRouter)**. `createSessionFactory` was extracted to
`src/server/session-factory.ts` **because the wiring was untestable where it lived** — every
compaction test injects its own window into its own `Session`, which is exactly the level that
cannot see this bug; the new test runs against the factory `runServe` uses and was confirmed to fail
when the two window lines are removed. One deliberate deviation from the plan below: **`config add`
does not write a `contextLength`** (it would pin the window at add-time against a catalog that can
correct itself, and label a value the user never chose as theirs) — `contextLength` stays the manual
override, now reachable as `config set --context-length <n>`. Peeked in Chrome (VISUAL-LOG "H-06").
**This unblocks X-24 and X-27**, both of which were waiting on a budget existing at all.

*Original filing, 2026-08-04 — kept for the diagnosis:* **no window is known in `serve`, so
auto-compaction has never fired in real
use.** Found while filing X-27 below, and it is the missing third leg of the $120 conversation
(D-58/D-59): that thread was never going to compact. P6a made the context window **injected**
(`Session` `contextWindow`, with `config.compaction.contextLength` as the only fallback) and stated
"no window known → no trigger" — a sound call for a headless Tier-0 slice. But **nothing injects it
outside the tests**: `newSession` in `src/server/serve-command.ts:91` passes `config`, `driver`,
`tools`, `sandbox`, gate and `autoTitle`, and **neither `contextWindow` nor `compactorWindow`**; a
`grep` for `contextWindow` across `src/server/` and `src/cli*` returns nothing. So the fallback is
the whole mechanism in production, and `jlcode config add` writes `compaction: { auto: true }` with
no `contextLength` (`src/config/commands.ts:178`). Confirmed against Joshua's own
`~/.config/jlcode/config.json`: the two presets he actually works under — `MM - Opus` and
`OmegaMusic-Opus`, both `anthropic/claude-opus-5` — carry `{auto:false, triggerModes:["suggest"]}`
and **no `contextLength`**, so `budget()` never gets a window and `needs-compaction` can never be
emitted. Only `Fable — Live` has one (1,000,000), hand-set for the live tests. The consequence is
that every compaction surface built in P6a–P6c — the trigger, the suggest banner, the cancelable
pause, the whole safe-harbor engine — is **dead code in real use**, and a conversation grows until
the provider rejects it over-window (D-44b's hard-wall hook is the only path that still fires,
because it keys off the *error*, not a budget). Note this is a defect of wiring, not of design: the
fix is to give the instance a window. Order of preference — (1) the deferred **OpenRouter `/models`
fetch-and-cache** (D-44c) so the real `context_length` is known per model id, which is the answer
P6a always intended; (2) failing that, a conservative default in `serve` keyed off the model id, and
**say in the banner which window it assumed** — a silently wrong window is how this hid for a month;
(3) either way `config add` should write a `contextLength` so the fallback is populated for existing
presets too, and `jlcode config which` should show the effective window. Whoever takes this must
also add the test that would have caught it: an assertion at the **`serve` wiring level** that a
session built by `newSession` has a budget, not just a `Session` unit test that injects one.

**Filed 2026-08-07, FIXED 2026-08-07 (D-72) — see the X-28 block in the status section above:
X-28 — `ask_user` forces a choice, with no skip and no free-text escape.** Joshua, from real use,
via `observed_items_needing_filed_in_harness.txt`. The card (`AskForm`, `web/src/App.tsx:2795`)
rendered a question's `options` as buttons and gated Submit on `q.selected.length > 0`; the
free-text input was drawn only when the model set `allowFreeText`, which it essentially never did
because the flag is opt-in and the schema described it as "allow a typed answer too". So a
three-option question had exactly three expressible answers, and there was no skip, no "none of
these", and no way to say the thing the question failed to ask about. **Why this is worse than a
UI annoyance:** the tool exists to get a human's *actual intent*, and a forced pick produced a tool
result byte-identical to a considered agreement — nothing downstream could tell them apart, nothing
errored, and the model proceeded confidently on an answer the person did not mean. That is the
H-06/D-58 shape (a defect that never raises anything) applied to intent rather than to cost. The
escape had in fact existed in the type since P5b (D-41 built the multi-question form D-18
designed); it was simply the model's to withhold, which is the part that was wrong. The neighbouring
principle was already in the codebase: **D-16** keeps the raw-args box as the single editable truth
at an approval pause precisely so the human's override is expressible, and **D-48**'s learn
questions on that same card are declinable by construction ("unanswered stays fenced"). This is
that argument one surface over. Decisions taken and recorded in **D-72**: free text is
unconditional and no longer a flag; a decline is explicit, distinct from every option, and carries
an instruction not to substitute the closest one; `required` exists but can only compel *an*
answer, never a choice among the offered ones, and is enforced server-side; the multi-question form
(P5b) declines per field, so answering two of three is a normal outcome; and the approval card is
deliberately left as it is. A question the user simply never answers is unchanged — the loop stays
paused, which is correct — except that abandoning the card is no longer the only way to say no.

**Filed 2026-08-04, FIXED 2026-08-06 (D-63) — see the X-23 block in the status section above: X-23 —
`write_file` shows no preview but raw JSON, so a file write is unreadable
at the moment you're asked to approve it.** Joshua, from real use. The mechanism to fix it already
exists and `write_file` simply doesn't use it: `ToolPreview` (`src/tools/types.ts:38`, D-53) lets a
tool render something richer than its arguments at the pause, and **`apply_edits` is the only tool
that implements `preview()`** (`src/tools/edit-tools.ts:256`) — which is why an edit batch gets the
unified-diff card (`DiffPreview`, `web/src/App.tsx:2146`) with per-file +/− counts and a
"cannot apply" reason computed server-side. `write_file` (`src/tools/file-tools.ts:167`) has no
`preview`, so the approval card falls back to `primaryArgKey` — which picks `path` — and dumps
everything else into the raw-JSON box (`JSON.stringify(request.args, null, 2)`, `App.tsx:2270`).
A 300-line file therefore renders as **one JSON string with `\n` escapes**: you can see *that* it is
long, not *what* it says. The transcript has the same gap after the fact — `ToolBlock` renders args
through `prettyArgs` (`web/src/tool-view.ts`), which is `JSON.stringify(…, null, 2)` again. Shape of
the fix: `write_file.preview()` returns a `kind:"diff"` against the file **as it exists on disk**,
which is the honest framing — an overwrite of an existing file is a diff (and often a *small* diff
the raw JSON hides completely), and a new file is a diff against empty. `createTwoFilesPatch` from
`diff` is already a dependency (`edit-tools.ts:27`). Decisions to make and record: (a) **what a new
file shows** — a full-body `+` diff is honest but a 500-line all-green wall is noise; consider
falling back to a rendered body with a line/byte count above it, and cap it the way the diff card
already caps; (b) **the transcript half is a separate call** — after the write, the args are the
only record of what was written, so the same preview belongs in `ToolBlock`; decide whether the
entry stores the computed diff (durable, but the diff is against a file that has since changed) or
the transcript just pretty-prints `content` as text rather than JSON (cheap, honest, no
plumbing) — **recommend the latter**, since the post-hoc diff is a lie waiting to happen;
(c) **`delete_file` has the same silence** and is strictly more destructive — decide whether it
gets a preview (the file's size + first lines) in the same slice; (d) don't break D-16 — the
raw-JSON box stays the single **editable** truth, and the preview stays read-only, exactly as
`apply_edits` established.

**Filed 2026-08-04, FIXED 2026-08-06 (D-61) — see the status block above: X-24 — there is no
context-usage meter; you can't see how full the window is.**
Joshua, from real use: the page shows whole-tree **spend** in the corner (`SpendChip`,
`web/src/App.tsx:1479`) and nothing at all about context. The numbers exist and are already
authoritative — after each turn the session compares the just-finished response's `prompt_tokens`
against the budget (`evaluate()`/`knownPrefixTokens`, `src/session/compaction.ts:76`, D-44) — but
they surface **only at the moment it's too late to matter**: the `CompactionCard` computes
`Math.round(prefixTokens / window * 100)` (`App.tsx:1688`) and is the sole place a percentage is
ever rendered. So the user learns the window is nearly full when the loop stops on it. Wanted: the
same figure, continuously — a small bar or percentage beside the spend chip. Decisions to make and
record: (a) **it must not lie when the window is unknown** — which today is *always* in real use
(**H-06** above); a meter reading 0% because no window is configured is worse than no meter, so it
either renders an explicit "window unknown" state or the fix lands after H-06; (b) **the reading is
one turn stale by construction** (D-44 deliberately uses authoritative usage rather than counting
tokens, and there is no tokenizer) — the number jumps at turn end and does not creep during a
turn, which is fine but should be labeled so it doesn't read as broken; (c) **what the percentage is
*of*** — the budget (`window − buffer`, the line where compaction actually fires) or the raw window;
they differ by ~20K and the card already uses the raw window while the *trigger* uses the budget;
pick one, and consider showing the trigger point as a mark on the bar rather than choosing;
(d) **per session, not per instance** — with N live sessions (D-43) each has its own prefix, so it
belongs on the session slice beside `spendUsd`, not in the instance header; (e) `SessionSlice`
carries no token fields today, so this needs the number on the roster/state frame (`stateOf`) —
a small server change, not a UI-only one. Composes with **X-27**: once a threshold is configurable,
the meter is where you see it approaching.

**Filed 2026-08-04, FIXED 2026-08-07 (D-64) — see the status block above: X-25 — JLCode never tells
the model what day it is, so it writes wrong dates
into files. Joshua's call: stamp each user turn, not the system prompt.** From real use: *"JLCode
was leaving notes with the wrong date in them."* Confirmed — the system prompt is `BASE_SYSTEM` =
"You are JLCode, a helpful coding agent." plus the optional per-config `systemPromptAddendum`
(`src/session/session.ts:109`, `:298`) and **contains no date**; nothing else on the wire carries
one either (`buildWireMessages`, `src/conversation/wire.ts:16`, replays each entry's `role`/
`content` only — the `ts` every entry already carries is persistence metadata and has never been
sent). A model with a training cutoff and no clock dates a changelog entry to whenever it thinks
"now" is.

**Joshua's design call (2026-08-04), and it is the better one:** don't put a date in the base
prompt — *feed it as things go along, so the model can notice the passage of time*. A one-shot date
in the system prompt answers "what day is it" and destroys "you started this thread yesterday
morning"; a per-turn stamp answers both. He asked how KiloCode does it, since coming back the next
day it remarks on the gap. **Checked both KiloCode generations against source:**
- **Classic 5.11.0 (what Joshua runs; read out of the shipped `dist/extension.js`)** — every user
  turn gets an `<environment_details>` block appended, containing
  `# Current Time / Current time in ISO 8601 UTC format: <ISO> / User time zone: <IANA>, UTC±H:MM`
  (behind an `includeCurrentTime` setting, default on) alongside `# Current Cost`, `# Current Mode`,
  `# Recently Modified Files`, terminal output and optional `# Git Status`. Decisively, the block is
  **baked into the stored user message** — `addToApiConversationHistory({role:"user", content:[…,
  envDetails]})` — so **every historical user turn carries its own timestamp** and the model can
  diff them. That is exactly the behaviour Joshua remembers. (It strips any pre-existing
  `<environment_details>` from the content first, so a retried turn isn't stamped twice.)
- **v2 / 7.4.20 (the current rewrite, cloned to scratch)** — `injectEditorContext`
  (`packages/opencode/src/kilocode/session/prompt.ts:363`) appends the same block as a **synthetic,
  unstored part on the *last* user message only**, memoized per user-message id so "repeated loop
  iterations produce byte-identical messages (prompt caching)" — their comment. Newest-only: it
  answers "what time is it" and gives up the elapsed-time comparison classic had. A deliberate
  cache-driven trade, and worth knowing before copying the newer code.

**JLCode can have both properties for free, and more cleanly than either**, because `UserEntry`
already stores `ts` (`src/conversation/types.ts:15`) — verified in real logs: the most recent
conversation's user turns read `16:16:37`, `16:26:55`, `18:38:21`, so the gaps are already on disk,
just never rendered. So the implementation is **a rendering change in `buildWireMessages`, not a
storage change**: emit each `user` message with its own recorded `ts`. That gets (a) **retroactive**
— every existing conversation gains timestamps with no migration and no log rewrite (the log is
append-only by design, X-12/X-22); (b) **cache-safe by construction** — the stamp is frozen at
append time, so the replayed prefix stays byte-identical across turns *and* across the tool-loop
iterations inside a turn, which is the property v2 has to reimplement with a memo; and (c) the
system prompt stays clean, so D-26's breakpoint (1) over tools+system
(`src/llm/cache-breakpoints.ts:93`) keeps hitting. Note the trap being avoided: a date rendered into
the *system* message would re-render every turn and invalidate the entire cached prefix — the exact
defect D-58 just fixed at a measured 12.3x, so this is not a hypothetical.

Decisions the implementer still owns and must record: (a) **format** — recommend classic's shape
(ISO 8601 UTC + IANA zone + offset from `Intl.DateTimeFormat().resolvedOptions().timeZone`), since
UTC is unambiguous and the zone is what makes it actionable; (b) **where the text goes** — prefix
line on the user content, or a wrapping block; a wrapper (`<environment_details>`) is the extensible
choice, because this is the natural seam for the cwd/mode/cost lines KiloCode also carries, and it
lets the model tell *our* framing from the user's words; (c) **stamp only `user` turns** — assistant
and tool entries also carry `ts`, but stamping everything triples the noise and the user turns
already fix every gap worth seeing; (d) **compaction drops the stamps it folds** —
`compact()` re-emits one summary user message (`src/session/compaction.ts:184`), so decide whether
the summary carries the covered date range (recommend yes: "conversation from X to Y"), or a
compacted thread silently loses its history of time; (e) **opt-out** — KiloCode gates it with a
setting; a `compaction`-style config flag is cheap, but default it **on**, since silent wrong dates
are the failure being fixed; (f) **the very first turn of a resumed thread** is where this pays off
most — check the rendered prefix once by hand, in the journal, to confirm an overnight gap actually
reads as one; (g) this shares an injection seam with **X-15** (`AGENTS.md` — the *static* half,
which belongs in the system prompt exactly as KiloCode splits `staticEnvLines` from
`environmentDetails`); do them together or make sure the second doesn't rewrite the first's seam.

**Filed 2026-08-04, FIXED 2026-08-07 (D-65) — see the X-26 block in the status section above: X-26 —
no sound when a session needs attention.** Joshua: *"when JLCode has a
prompt it needs attention it needs to play a little blip sound."* Nothing in the client makes noise
today except TTS — `grep` for `new Audio|AudioContext|\.wav|\.mp3` across `web/src/` returns
**nothing**; the only audio path is `speechSynthesis` behind the per-message 🔊 button. Distinct from
its two neighbors and should not be folded into either: **X-13** (TTS auto-read) *speaks the reply*,
which is a much bigger, more intrusive act, and **P-02** (external push) reaches you when you are
away from the machine. This is the small one — you are at the desk with the tab in the background and
you want to know the agent stopped. The trigger is the same settled-and-waiting state all three
share: `awaiting-input`, `awaiting-approval`, `awaiting-compaction`, a cap breach, and arguably
plain `idle` (a finished answer is also "your turn"). Decisions to make and record: (a) **where the
sound comes from** — a short embedded/generated tone (a `WebAudio` oscillator blip needs no asset
and no bundling) beats shipping a `.wav`, unless a real sound is wanted; (b) **autoplay policy** —
browsers gate audio behind a user gesture exactly as they gate `speechSynthesis` (see X-13's note),
so the toggle must be a real click and the `AudioContext` created/resumed from it, not restored
silently on load; (c) **the preference belongs in `web/src/prefs.ts`** — the shared browser-side
prefs helper X-12a landed; X-13 and X-16 are already told to add keys there, and this makes three,
which is a good argument for grouping them into one small "notifications" cluster in the UI rather
than three scattered checkboxes; (d) **N sessions must not clatter** — with D-43's multiplexed bus,
several sessions can settle at once; debounce, or play once per settle-batch, and decide whether a
*background* session pings at all (recommend yes — that is the whole point, and it is the same
argument X-13(a) records); (e) **don't blip for a state the user caused** — a pause the user is
already looking at, or a settle that lands while the tab is focused and the session is the one on
screen, is noise; keying off `document.hidden` plus "not the focused session" is the cheap rule;
(f) consider whether the **tab title** gets a marker at the same time (`document.title` is already
computed by `tabTitle()`, X-10) — a badge is the silent half of this feature and costs almost
nothing once the trigger exists.

**Filed 2026-08-04, FIXED 2026-08-06 (D-62) — see the status block above: X-27 — a compaction
threshold you can actually set (KiloCode condenses at 171.5k).** Joshua: *"KiloCode condenses at 171.5k, so we should probably have a preset for
condensing at the same size. Shooting past by one turn is fine"* — the last clause is already how
JLCode works (D-44's accepted one-turn overshoot, since the trigger reads authoritative usage after
the turn). Today the threshold is **derived, not set**: `budget = window − bufferTokens`
(`src/session/compaction.ts:36`, D-44c), where `bufferTokens` defaults to ~20K. So asking for 171.5k
on a 200k model means computing `bufferTokens: 28500` by hand *and* hand-setting
`compaction.contextLength`, because **no window is known otherwise** — that is **H-06**, and this
row is blocked behind it in practice: a threshold is meaningless until a budget exists. What's
wanted on top: (a) an **absolute threshold** (`compaction.thresholdTokens: 171500`) or a
**fraction** (`compaction.thresholdFraction: 0.86`) as an alternative to expressing it as headroom
— absolute is what Joshua asked for and is legible; fractional survives a model swap. Recommend
supporting absolute and keeping `bufferTokens` as the derivation when it is absent, so nothing
existing changes meaning; state the precedence explicitly (threshold wins over buffer) and keep the
**compactor-fit guard** (D-44a `min(working, compactor)`) applying *after* it — a threshold above
what the summarizer itself can read must still tighten, or compaction fails at the moment it is
needed; (b) "preset" in Joshua's sense means **it should be reachable without hand-editing JSON** —
today `compaction` has no `config set` surface at all (`src/config/commands.ts`), and per **X-19**
the browser cannot edit preset settings either, so decide whether this ships as a `config set`
field, part of X-19's editor, or both; (c) the value pairs naturally with **X-24**'s meter — the
threshold is the mark on the bar; (d) sanity-check the value against the window and refuse a
threshold above it rather than silently never firing, which is the failure mode H-06 just
demonstrated is easy to miss.

**X-15 FIXED 2026-08-07 (D-69) — a repo's own `AGENTS.md` is now read, and the harness
auto-integrates.** Joshua asked twice (2026-07-28, again 2026-08-04 from real use); JLCode read
**nothing** from the workspace, so the harness pattern it is built around worked for Claude Code and
not for JLCode, in JLCode's own repo. The system prompt is now base → the workspace's file → the
per-config addendum, with the **addendum last on purpose**: it is the more specific of the two, so
where a project and a client disagree the client config — chosen most recently by the operator — wins.
Precedence is `AGENTS.md` → `CLAUDE.md`, **first
hit wins, never concatenated** (a repo carrying two of them is carrying the same rules twice, and
concatenating bills for both every turn), matched case-insensitively off a directory listing so one
repo behaves the same on Linux and macOS, searched in the launch dir and then **up to the repo root**
for the `repo/packages/web` case. **The load-bearing call is that it is read once**, at session
construction, and `Session` takes an already-rendered *string* rather than a directory — a session
that cannot re-read cannot regress into re-reading. A file re-read into a re-rendered system message
every turn would invalidate the whole cached prefix every turn: that is D-58's defect, measured at
**12.3x**, and the test that guards it rewrites `AGENTS.md` **mid-session** and demands the system
message not move a byte. Read-once is also the answer to **self-modification** — the agent can edit
that file with its own tools, and the injected block tells it in as many words that the edit lands in
the next session, not this one. **Nested per-directory files were deliberately left out**: content
discovered mid-session is per-turn content, and per-turn content belongs on a user turn (X-25's half
of the seam), never in the cached system message. Capped at **32 KiB**, head kept, cut on a line
boundary, with the truncation stated in the prompt *and* on the console — bytes that ride in every
request are a real cost and must not be a silent one. Visible from one function on two surfaces: the
`serve` banner and `config which` both print `project instructions: CLAUDE.md (6.4 KB)`. Opt out with
`config set <name> --project-instructions off` (`environment.projectInstructions`, default on — the
sibling key D-64 (e) left room for). **Confirmed by hand through the built artifact**, not only in
vitest: in this tree `config which` and the banner both name `CLAUDE.md`, and a session built by the
real `createSessionFactory` composes a 7,045-character system prompt whose middle is this repo's own
operating guide. **30 new Tier-0/1 tests**, including four at the **`serve` session-factory** level —
the level H-06 and D-60 both hid at, and the only level that can see a prompt production forgets to
compose. No peek: nothing rendered in the browser changed.

**732 Tier-0/1 green** (+2 replayed Fable; re-run 2026-08-11, 63 files). **H-06 is fixed (D-60)**,
**X-24 (D-61)**, **X-27 (D-62)**, **X-23 (D-63)**, **X-25 (D-64)**, **X-26 (D-65)**, **X-17 (D-66)**,
**X-15 (D-69)**, **X-13 + H-07 (D-70)**, **X-29 + X-30 (D-71)** and **X-28 (D-72)** are all fixed;
**X-12b is DONE**, `peek` grew a mouse and a movable port (D-67), and the config loader stopped
whitelisting fields it never validated (D-68).
**X-24 is fixed (D-61)**, **X-27 is fixed (D-62)**, **X-23 is fixed (D-63)**, **X-25 is fixed
(D-64)**, **X-26 is fixed (D-65)**, **X-17 is fixed (D-66)** and **X-13 + H-07 are fixed (D-70)**;
**X-12b is DONE**, and `peek` grew a mouse and a movable port (D-67).
**Next:** open — the backlog's still-open rows (X-14, X-16, X-18) and the todo tool, whose shape Joshua settled 2026-08-09. **P7c is done.** Rendered surfaces get a
real-browser peek per slice, logged in `VISUAL-LOG.md`.

**X-28 FIXED 2026-08-07 (D-72) — a question the agent asks now has a way out.** A call with N
options rendered N buttons and a Submit that stayed disabled until one was clicked, so the only
answers a person could give were the ones the model had already thought of — *"I want to tell you
something you didn't anticipate"* became *"pick the closest wrong answer"*, and the model then
proceeded on it confidently. **Free text is now on every question, unconditionally**: the
`allowFreeText` flag is gone from the tool schema, the types and the card, because a flag *letting*
the person speak is the wrong shape for a tool whose whole purpose is to hear what was not
anticipated (the same argument as D-16 one surface over — the human's override has to be
expressible, and cannot be conditional on the machine having offered). **A blank is an explicit
decline and reaches the model as one**: `AskUserAnswer` carries `chosen`/`typed`/`declined` beside
the flat answer, so the tool result distinguishes *chose "postgres"* from *picked none of the
offered options and typed: duckdb* from *declined*, where all three used to flatten into one
comma-joined string — and it says outright, once per result, that a decline means *none of these*
and the closest option must not be substituted. A blank with **no** flag reads as a decline too, so
a plain-text frontend gets the honest rendering for free. **`required` can compel an answer, never
a choice**: enforced in `Session.answer()` rather than only in the card (so a CLI sees the same
rule — a blank required question is a 400 and the pause survives it), and a typed answer always
satisfies it. The card gains a visible **Skip** beside Submit, labelled for what it would send
(`Skip this question` / `Skip the rest` / `Skip all`, and `Submit 2 of 4`), because the way out has
to be something you can see rather than an empty form you reason your way to; when `required`
withholds it, an amber line names the question rather than leaving a dead button. **The approval
card is deliberately untouched** — Deny is its refusal, the raw-args box its override (D-16), the
composer note its free text (D-51), and its D-48 learn questions are already declinable. The gating
logic moved to `web/src/ask-form.ts`, since it was a *rendering* decision with no test at all,
which is how it survived since P5b. Peeked in Chrome (VISUAL-LOG "X-28"), which also turned up a
latent hole the new refusal made reachable: the card was cleared optimistically and never restored
on error, so a rejected answer would have stranded the session in `awaiting-input` with nothing to
answer it. **26 new Tier-0 tests.**

**X-17 FIXED 2026-08-07 (D-66) — a thread is re-named as it becomes something else.** X-09 named a
thread from its opening exchange and stopped, so the threads worth finding in a list — the long ones —
kept whatever they were about in their first two minutes. The re-ask is X-09's same ephemeral question
(D-29 cache reuse, never appended to the tree); **everything decided here is *when* to spend it.** The
trigger is **geometric**: the branch must have roughly **doubled in user turns** since the current name
was chosen and grown by at least **6** turns — so a long thread pays about **log2(turns)** title calls
over its life, ≤8 across 200 turns, which a unit test asserts rather than hopes. Independently, **a
compaction is drift**: a fold is the system saying the early topic is no longer being sent, and it
arrives beside a summary call that dwarfs the title. Rejected: every-N-turns (linear cost, wrong at both
ends), a token threshold (measures how much was *said*, and reads 0 right after a fold), and a
refresh-button (nobody re-titles by hand — that is the defect). **A name a person chose is never
overwritten**, and the durable half of that was missing: `store.title()` has recorded `source` since
X-09 and nothing ever read it back, so a resumed thread would have re-titled over Joshua's own rename at
the next threshold — `load()` now folds `titleSource` onto the conversation (no source recorded reads as
`auto`). **The index needed no new write path**, which is what X-12b's row demanded: the re-title calls
the same `setTitle` the rail rename calls, emitting the `title` event the server already projects to the
log *and* the index row, so history, rail card and resume all move from one write — and **no `web/`
change was required**, since `session-state.ts` already folds that event. **A re-ask that keeps the name
writes nothing at all** (the model is shown the current name and may reply with it verbatim), so the
expected outcome on an undrifted thread is silence, not a rewrite of the same string. Opt-out per model
config: `config set <name> --auto-retitle off`, read back by `config which`. *Found in passing and
fixed:* `normalizeModelConfig` is a **whitelist**, so the new config field was silently dropped on load
and the opt-out did nothing — H-06's class exactly, caught only because the CLI test asserted the round
trip through disk. **21 new Tier-0/1 tests**, including the store round trip, the drift policy as a pure
function, the HTTP index/live-session composition, and the `serve` **session factory** (the level H-06
lived at). No peek: the slice is server-side and the only browser-visible surface is a title event the
rail has rendered since X-09.

**X-12b shipped 2026-08-06 — a past thread can now be renamed and removed.** The three parts the row
named, all of which X-12a designed and cut. (1) **Delete is a reversible masking flag**: `DELETE
/conversation/:id` appends `{kind:"deleted", id, deleted:true, ts}` to `index.jsonl` **only**, and
`list()` folds it out with the same newest-wins Map it already used for titles. Nothing is ever
unlinked — the log stays byte-for-byte on disk, `GET /conversation/:id` still answers 200, and
flipping that one line to `"deleted":false` brings the row back (verified by hand, since that is
Joshua's stated recovery path). Masking also sidesteps the trap a hard delete carried: this store and
`DebugJournal` each memoize an `AppendLog` per conversation id, so an unlink without evicting those
handles lets a queued append recreate the file. The row's hover `✕` opens an **inline confirm naming
the thread** — *"Delete 'Compaction budget math'? It leaves the list, but stays on disk"* — and is not
offered on the row currently peeked. (2) **Rename from a row**: `POST /conversation/:id/title`,
addressed by *conversation* so a thread with no session behind it can still be named; it **routes
through a live session** when one holds that id, or the rail card would show the old name until a
reload. (3) **An empty session no longer joins history at all** — `startSession` created the index row
eagerly at construction, so closing a thread you never typed into left an untitled stub with nothing
to peek at. `create()` is now deferred to the first `entry` (or `title`) event, which is shape (i),
the honest fix: an abandoned thread leaves no trace rather than a row we then hide. The audit that
choice needed holds — nothing reads the index during the live-but-silent window, since the browser
filters live conversations out of HISTORY and both the peek and `/chat`'s revival fallback read the
conversation *log*. Peeked in Chrome (VISUAL-LOG "X-12b"), where the hover/confirm states needed real
mouse events over CDP rather than a plain `peek shot`. *Caught by the change, as it should have been:*
the D-46 persistence-fault test jammed a conversation log by chmod-ing it straight after
`POST /session`, which no longer exists at that point.

**X-24 FIXED 2026-08-06 (D-61) — you can see how full the context is, all the time.** A meter beside
the spend chip: a bar reading a percentage **of the raw window**, with the compaction threshold drawn
as a **mark** on the track (X-24 asked "budget or window?" — showing both is what makes *how full* and
*when does it compact* separately legible). The number is `Session.contextTokens`, a **getter derived
from the active branch** rather than a latched field, so resume / fork / rewind / branch-switch are
right with no bookkeeping and the meter can never disagree with the trigger. It rides live on a new
**`context` event** emitted per LLM round trip — deliberately *not* off `spend`, which also fires for
the summary/title/watchdog calls whose prompt size isn't this branch's prefix — plus `contextTokens`
on the state frame for a tab joining mid-thread. **Unmeasured renders `—`, never `0%`** (a fresh or
just-compacted branch is small-but-unknown, and a confident zero is the exact shape of lie that hid
H-06); an assumed window (D-60 `fallback`) is marked `~`. Peeked in Chrome (VISUAL-LOG "X-24").
*Found in passing and fixed:* **`web/` was never typechecked** — `npm run build` runs `tsc` on the
server tsconfig then hands the browser client to Vite/esbuild, which strips types without checking
them, so H-06 had left two live type errors in `session-state.ts` that nothing reported.
`tsc -p web/tsconfig.json` is now in both `build` and `typecheck`.

**X-23 FIXED 2026-08-06 (D-63) — a write is now readable at the moment you're asked to approve
it.** `write_file` had no `preview()`, so the card fell back to `primaryArgKey` (which picks `path`)
and dumped `content` into the raw-JSON box: a 300-line file rendered as one string of `\n` escapes.
The framing is now **what the write does to the file**, which splits three ways. An **overwrite is a
diff against what is on disk** — the same `DiffPreview` card `apply_edits` gets, and usually a
*small* diff the JSON buried; a **new file shows its body** with a `NEW FILE` badge and a
`17 lines · 338 B` header rather than a full-body `+` wall (X-23 (a): against empty, every line is
"added", so green marks nothing); and **`delete_file`, which had the same silence and is strictly
more destructive, now shows size + head** (X-23 (c)), capped at 40 lines against a create's 400 —
what you need there is to recognize *which* file is going. `ToolPreview` became the union
`DiffPreview | FilePreview` for it, and `sites` is optional now that a tool without anchors uses the
diff shape. **The transcript half stores no diff** (X-23 (b), taking the row's own recommendation):
`ToolBlock` pretty-prints `content` as text, because it is read long after the fact and a diff
against a file that has since changed is a lie waiting to happen, while the content is what was
actually sent. **D-16 is untouched** (X-23 (d)) — both new cards are read-only and the raw-JSON box
is still the one editable truth. Two things fell out of building it: an **identical** write is
labelled *"identical — this changes nothing"* instead of showing `+0 −0` over an empty box, and a
preview is **never computed out of fence**, since reading the target before the user allows it is
what the fence is for. Peeked in Chrome (VISUAL-LOG "X-23"), where the sharpest case appeared by
accident: two files that look identical in the composer differing only by a **trailing newline** —
`+1 −1` on the card, invisible in the raw JSON. **19 new Tier-0/1 tests.**

**Peeks are now a tool, not a recipe** (Joshua's call, 2026-08-06): `harness/peek/peek.mjs`
(`up` / `chat` / `new` / `shot` / `state` / `down`) does the isolated-config + fake-driver + CDP
screenshot dance that every slice used to rebuild from prose. `--ctx`/`--buffer`/`--trigger` pose the
compaction surfaces; `--crop topbar` makes chip-sized detail legible. It launches Chrome on port
**9411** with a throwaway profile and **refuses to attach to a browser it didn't start** — the first
version reused anything on 9222, which would have meant driving Joshua's real profile, with his
cookies and tabs, on a port collision. See VISUAL-LOG's method section.

**X-27 FIXED 2026-08-06 (D-62) — you can now say "condense at 171.5k" and be obeyed.**
`compaction.thresholdTokens` states the threshold **absolutely**; `bufferTokens` stays the
derivation when it is absent, so no existing config changes meaning. Precedence is stated once, in
`computeBudget`: **absolute wins over the buffer, and D-44a's compactor-fit guard still applies
after both** — a threshold the summarizer itself cannot read has to tighten, or compaction fails at
the moment it is needed. Reachable without hand-editing JSON, per Joshua's "preset":
`config set <name> --compaction-threshold 171500` (`none` clears it), and readable back from
`config which` and the `serve` banner, both of which now print *where compaction fires and why*
beside the window D-60 added. **A threshold that is not below the window is refused, twice over:**
`config set` errors at the moment you type it when the window is *known* (and warns, but accepts,
against an assumed one — refusing on a guess would block a value that is probably right), and the
budget itself ignores an unfittable stored value, falling back to the derivation and reporting the
refused number so every surface can say so. The **meter needed no new wiring**: D-61 already draws
the threshold as a mark from `contextThreshold` on the state frame, and the new test asserts that
frame carries 171,500 — verified end-to-end rather than rebuilt, so no peek was needed for this
slice. Tested at four levels, deliberately including the **`serve` session factory** — the level
D-60's month-long bug lived at, which a `Session` test injecting its own budget cannot see.

**X-25 FIXED 2026-08-07 (D-64) — the model is now told when each turn was sent.** The bug was
Joshua's: *"JLCode was leaving notes with the wrong date in them."* Nothing on the wire carried a
date, so a model with a training cutoff dated a changelog entry to whenever it thought "now" was.
Each **user** turn is now replayed as the user's words followed by an `<environment_details>` block
— `# Current Time`, the ISO 8601 UTC instant, and `User time zone: <IANA>, UTC±HH:MM` — and
nothing was added to the log to do it: the `ts` every entry has always carried is simply **rendered**
now, in `buildWireMessages`. That is what makes it **retroactive** (every existing conversation gains
its timestamps, no migration, no rewrite of an append-only log) and **cache-safe by construction**
(the stamp froze when the entry was appended, so turn N's prefix stays a byte-identical prefix of
turn N+1's — asserted, including across a `compact()`). The **system prompt is deliberately still
date-free**: a date there would re-render every turn and invalidate the whole cached prefix, which is
the defect D-58 fixed at a measured 12.3x. A **compaction summary carries the span it replaces**
(`# Summarized History … from <ISO> to <ISO>`, root of the branch → the cut), or a compacted thread
would silently lose its history of time. Off is one flag — `config set <name> --turn-timestamps off`,
`environment.turnTimestamps`, **default on**, read back by `config which`. **Checked by hand** as the
row asked (f): a thread seeded at 2026-08-05 09:12 CDT and resumed at 2026-08-06 22:35 CDT through
the fake driver on port 7920 renders two stamps a night apart in the replayed prefix, and its
compacted variant renders the span line. **X-15 was left alone** (g) but its seam is now shaped:
per-turn detail is an `EnvSection` on the user turn; the static `AGENTS.md` half belongs in the
system prompt. *Two things fell out of building it:* all four of `Session`'s replay builders now go
through **one** `wire()`, because same-model compaction resends the exact live prefix for the cache
(D-29) and a one-byte difference would have turned that off silently; and **a wall-clock stamp and a
recorded-replay fixture cannot coexist** — the stamp changes the request-cache key (D-24) every run,
so the committed Fable tests replay with `turnTimestamps: false`, and the offline fake drivers strip
the block before reading the user's words (or `write: a.txt | hi` would write the timestamp into the
file). **26 new Tier-0/1 tests.** No peek: nothing rendered changed in the browser.

**X-13 FIXED 2026-08-08 (D-70) — the reply reads itself, and the TTS that used to jam no longer can.**
TTS was per-message and manual, so hearing a reply meant noticing it first. The session **you are
looking at** now reads its reply aloud the moment the turn comes back — and *only* that session:
speech is serial and unattributable, so **the two notifications divide the sessions between them**,
a background one gets X-26's blip and the one in front of you gets read out. That disposes of X-13's
queue question (one voice, nothing to queue) and of the worst failure mode it could have had (four
panes talking at once). **A pause reads why it stopped** — the question and its options, the tool an
approval is about and *never* the file body it would write, the compaction pause, the cap, a stalled
write — in X-26's attention precedence. A failed turn reads its notice, which is why `noticeKind`
now names the event that raised it: the notice *text* cannot tell "the provider refused" from "you
pressed Stop, and know it", and only one of those is worth saying aloud. `tts.autoRead` joins
`notify.blip` in the NOTIFICATIONS cluster, **default off** — the one place this parts company with
its neighbour, because a chirp nobody asked for is a notification and a voice reading a page of
prose at someone who did not know the feature existed is a fright. Typing stops it mid-sentence;
so does answering, switching session, or turning it off. Nothing empty is read, the reply is taken
from the branch actually on screen (`pathToLeaf` — a sibling's reply is H-05's hazard in audio), and
a session whose tree has just loaded is primed in silence. **No server change** — the settled states
already ride the state frame — and the trigger keys on **content, not a counter**, which is the one
place it is simpler than X-26: an entry id changes whether or not React batched the render, so
`settleSeq` was not needed. Peeked in Chrome (VISUAL-LOG "X-13"), where the browser taught two
things: the arming gesture is **sticky**, so one ordinary click buys an utterance fired from a timer
fourteen seconds later (which is the only reason auto-read can work — it never fires from a click);
and auto-read was lighting a **stop button nobody could see**, because `.msg-tools` is `opacity: 0`
until you hover the turn. One CSS rule now keeps the controls of a message that is *being read*
visible. **41 new Tier-0 tests**, and it shipped with H-07 below, which is the same object.

**H-07 FIXED 2026-08-08 (D-70) — "TTS jamming intermittently" was a five-out-of-five reproducible
latch.** Filed off Joshua's unfiled list and fixed in the same slice as X-13, because auto-read
would have turned an occasional stuck button into a feature that stops working. See the hardening
section below for the reproduction and the fix.

**X-26 FIXED 2026-08-07 (D-65) — a session that stops while you are looking elsewhere now says so.**
Nothing in the client made a sound except TTS, so "the agent handed the turn back" was only ever
discoverable by looking at it. It now plays a **two-note chirp** (880 → 1318.5 Hz, ~70ms each,
generated by a `WebAudio` oscillator — no asset to encode, commit, bundle and fetch) and prefixes the
tab title with **`●`**. The trigger is any wire event that hands the turn back — `assistant-end`, the
four `awaiting-*` pauses, `cap-reached`, `error`, `halted` — and *not* `stopped`, since you pressed
that. **It only makes a sound when you are not already watching it**: audible when the tab is hidden
**or** the settling session is not the focused one, so the pause you clicked *Compact now* to get,
on screen, is silent. **N sessions cannot clatter**: a 1.5s leading-edge debounce plays one note per
settle-batch (two sessions pausing at once was posed in the browser and produced exactly one chirp).
The preference is a single `notify.blip` key in `web/src/prefs.ts` (X-12a's helper), default **on**,
rendered as a **NOTIFICATIONS cluster at the foot of the rail** that X-13 and X-16 are meant to join
rather than each growing a checkbox somewhere else. The **tab marker is not gated on it** — it is
free, silent, and the only signal left for a tab you have not looked at in an hour. **No server
change:** the settled states already ride the state frame. Two things the browser taught that the
mocks could not (VISUAL-LOG "X-26"): audio is gated behind a real user gesture, so the
`AudioContext` is built **only** inside the toggle's click or the session's first ordinary click and
`blip()` is a no-op until then; and a **backgrounded tab batches so hard that the whole turn arrived
as one DOM mutation**, which killed the original design of diffing the state before and after a
render — the edge is now a monotonic `settleSeq` counter on the slice, which survives any amount of
batching, with the level comparison kept as a second edge for a session that settled while the SSE
bus was disconnected. **23 new Tier-0 tests.**

**The config whitelist is gone — D-68, 2026-08-07.** `normalizeModelConfig` rebuilt a `ModelConfig`
field by field, so a setting added to the type but not to that list was written by `config set`, read
back as `undefined`, and silently lost. It bit **twice in one day**: X-17's `autoRetitle` and X-25's
`environment` were each born broken, and each was caught only because its CLI test asserted a round
trip *through disk*. The loader now spreads the stored record and overrides only what it actually
coerces; the five fields it used to list with a bare `as` cast are gone, since naming them validated
nothing and only created the obligation to remember. Joshua's call on seeing the second instance.
A field nobody has invented yet (`futureSetting`) is asserted to survive load and a save→load round
trip, standing in for the next one.

**The agent's todo list is built — X-31, D-74, 2026-08-11.** Two tools (`todo_read` / `todo_write`)
and a browser panel over one piece of state: a list **folded from `todo` operations on the
conversation's own branch**, which is D-37's model and is what makes resume, fork and rewind correct
without any bookkeeping — and what makes the list **survive compaction**, since the ops sit above the
replay cut but are still on the branch. That last property is the feature's whole point: the list is
the memory a summary is most likely to blur. The agent addresses items by exact text or by the id
echoed on every read (content survives re-ordering, ids survive re-wording); a miss is refused with
the current list attached rather than striking a neighbour; and a write is refused until the agent
has read — a barrier that **re-arms whenever the person edits**, cannot hang anything, and is cleared
by the refusal itself. The person's half is a panel pinned between the thread and the composer:
leaving edit mode is the commit, an unchanged commit is a no-op, and a real one queues a message
stating **the count, not the payload** — without opening a turn, because editing your own list must
not spend a model call. Peeked in a real browser (VISUAL-LOG "X-31"), which cost *start a list* its
pointless extra click. **20 new Tier-0 tests.**

**`observed_items_needing_filed_in_harness.txt` is fully filed as of 2026-08-11 — nothing left on it.**
All five of Joshua's observed defects are now harness rows, and four are fixed: `ask_user`'s missing
escape as **X-28 (D-72)**, the chip and the scroll theft as **X-29 / X-30 (D-71)**, the intermittent
TTS jam as **H-07 (D-70)**. The fifth, **the agent's todo list, X-31**, is now built too
— Joshua's question round on 2026-08-09 answered every open call (shared list, a read-barrier
instead of a lock, content-addressed operations, pull-with-a-count delivery) and **D-74 shipped it
2026-08-11 as designed**, with the barrier made slightly stricter than the row's wording: it re-arms
on any change the agent did not make, not only on never-having-read. **The list is empty; nothing is
left on it.**


---

## Phase 0 — Scaffold & foundations ✅ done (2026-07-23)
**Goal:** an installable, testable empty shell.
- TypeScript project; **Vitest**; **Hono** dep; `package.json` with a `bin` so `npx jlcode`
  runs (D-22). Minimal-dep discipline, no native binaries (D-25).
- Config/data dir resolution: `JLCODE_CONFIG_DIR` / `JLCODE_DATA_DIR`, XDG defaults (D-13).
- Diagnostics logger + rotating log location (D-11).
- Tier-0 test setup.
- **Done when:** `npx jlcode` runs, prints version, resolves its dirs; CI runs Tier 0.

## Phase 1 — Config & model selection ✅ done (2026-07-23)
**Goal:** pick a client/model to work under.
- `config.json` schema: model configs (name, key, model id, **reasoning effort**, sampling,
  system-prompt addendum, default mode+approval, compaction settings) (D-05, D-27).
- Folder→config binding keyed off cwd (D-06); filter-search picker + clone-from-existing.
- **Done when:** launch → auto-selects last config for this dir (or filter/clone to pick);
  selection persists per directory. Tier-0 tested.

## Phase 2 — OpenRouter client + walking skeleton ✅ done (2026-07-23)
**Goal:** actually talk to a model end-to-end (headless).
- Thin fetch client (D-21): tool-calling protocol, streaming, **verbatim `reasoning_details`
  round-trip** (D-14), **prompt-cache breakpoints** (D-26).
- **Request-keyed LLM cache** (D-24) so tests are free after first record.
- Conversation tree in memory (append-only parent-pointer, `activeLeaf`) + wire assembly
  (D-15, D-17). A minimal CLI loop: send a message, stream a reply.
- **Session as a first-class object under a `SessionManager` (D-36)** — even at N=1, no
  "global current session" assumptions, so concurrency stays additive (the anti-entropy invariant).
- **Truncation handling (D-30):** detect `finish_reason: length`; re-express truncated
  reasoning as plain-text input so the model continues (no silent loss/loop). **Streaming
  partial recovery of tool-call args** (D-31): retain raw `arguments`, streaming value
  extraction + repair fallback.
- **Circuit breaker (D-32):** consecutive-failure counter → hard-stop + escalate.
- **Done when:** you can hold a real conversation from the terminal; reasoning round-trips;
  a truncated turn is detected and recoverable; repeated failures halt cleanly; Tier-1 tests cover it.

## Phase 3 — Tools, sandbox, modes & approval ✅ done (2026-07-23)
**Goal:** the agent can do gated work.
*(3a sandbox + tools + tool loop; 3b mode∩approval gate + pause/approve/deny/edit
+ ask_user, wired into the server. Background-task kill affordance (D-34) rides
with the P5 frontend.)*
- Sandbox path fence + out-of-fence approve/allow-remember/deny (D-19).
- Native file tools (read/write/create/delete/list/glob/grep) (D-03); shell tool (D-04).
- Structured **`ask_user`** tool (D-18).
- Mode capability gate (Ask/Plan/Code) ∩ approval policies; **editable-before-approval** (D-07,
  D-08, D-16).
- **Truncation-safe tool exec (D-30):** never apply a partial tool call; atomic writes; the
  additive-vs-replacing split (additive keeps + "continue"; replacing rejects); visible signals.
- **Background-task model (D-34):** long-running shell commands tracked with status + killable
  (UI affordance lands in P5). Per-turn **spend accounting** groundwork (D-33).
- **Done when:** the agent edits files & runs commands under the fence, respecting mode +
  approval, with inline command editing; a truncated write never deletes a tail; long tasks are
  trackable/killable. Tier-0/1 tested.

## Phase 4 — Persistence, resume, fork/rewind ✅ done (2026-07-23)
**Goal:** conversations survive and branch.
- Conversation store: flat JSON per conversation + `index.json`; **debug journal** (D-13, D-15).
- Persist + resume; history filtered by working dir with show-all (D-09).
- Fork (sibling branch) / rewind (move `activeLeaf`) navigation (D-10, D-17).
- **Done when:** restart resumes a conversation; you can fork/rewind and navigate branches.

## Phase 5 — HTTP frontend (React + Vite, D-39)
**Goal:** the real product — a browser you talk to. Sliced into six independently-shippable
vertical cuts (P5a…P5f), each green at the free tiers before the next. Stack is **React + Vite**
(D-39): the build toolchain is a devDependency that emits **pre-built static assets**, so the
`npx jlcode` runtime stays native-free (honors D-25's intent).

### P5a — Client toolchain + transport skeleton ✅ done (2026-07-23)
- React + Vite wired (`web/` → `dist/web`, `tsc && vite build`); React/marked/DOMPurify are
  **build-time devDeps** bundled into shipped static assets, runtime stays native-free (D-39).
- **SSE down / POST up** bus: `POST /session` (create), `GET /session/:id/events` (SSE; first
  `ready` frame = listener attached), `POST /chat` streams deltas then returns settled state. The
  `node-adapter` now **streams `ReadableStream` bodies** so SSE flushes live. Static handler serves
  `dist/web` with SPA fallback + traversal guard; API routes win. **`/shutdown` kept as the
  curl-only kill path** (no UI button).
- **Bind seam (D-40):** `--host` selects bind scope (localhost default, no auth; non-loopback warns
  until P5f). Configurable `--port`.
- Bare React chat view over Session/SessionManager: create/deep-link (`?session=`) → SSE → stream
  tokens → **sanitized markdown** (marked→DOMPurify) + reasoning disclosure. Whimsical working
  words (percolating…).
- Fixed a persistence race: `ConversationStore.create` now issues header+index appends before
  awaiting, so a fire-and-forget create can't outlive `flush`/`close` (was a teardown flake).
- **Verified:** 8 new Tier-0 tests (SSE streaming, session-create, static serving/SPA/traversal);
  **looked at it in Chrome** — see [`VISUAL-LOG.md`](VISUAL-LOG.md) (P5a). **Done.**

### P5b — Interactive gating in the browser ✅ done (2026-07-23)
- **Approval card with edit-before-approve** (D-16): a **hybrid editor** — a prominent field for
  the primary arg (command / path) + a collapsible raw-JSON box (Joshua's call). Capability badge,
  Approve/Deny; the edited args run, the assistant turn stays verbatim.
- **`ask_user` single + multi-question forms** (D-18): the tool contract now advertises a
  `questions[]` form (header / options / **multiSelect** / **allowFreeText**) *and* the
  single-question convenience; the session normalizes both, and the browser renders option pills +
  free-text with one Submit. Answers post back as `{text}` or `{answers:[…]}`.
- **Live mode (Ask/Plan/Code) + approval-policy controls** (D-07/D-08): header segmented control +
  dropdown → `POST /session/:id/mode`; the session **re-gates live** (new `buildGate` seam) and the
  change is **persisted as the config default** (Joshua's call), via a `persistDefaults` dep.
- **Soft-fence out-of-fence prompts** (D-19): allow-once / remember-root / deny, with the suggested
  root shown; edits to the path are re-checked server-side.
- **Offline driver for the gated flows:** `fakeAgentDriver()` turns message prefixes
  (`write:`/`run:`/`ask:`/`form:`) into real tool calls, so `JLCODE_FAKE_LLM=1` exercises approvals
  + ask_user end-to-end with no key/spend (used by the browser peek).
- **Verified:** 5 new Tier-0 tests (multi-question parse + labeled-answer formatting, live mode
  switch re-gates + emits, `/session/:id/mode` validation + persist, `/answer` with `answers[]`);
  **looked at it in Chrome** — approval card, ask form, soft-fence prompt, and a full
  type→Approve→file-on-disk round trip — see [`VISUAL-LOG.md`](VISUAL-LOG.md) (P5b). **Done.**

### P5c — Cost & interruption control (D-33, D-34) ✅ done (2026-07-23)
- Live **whole-tree spend** in a screen corner + settable **cap**; **queued message**
  (turn-boundary, editable/cancelable); **background-task list with per-task kill** (the D-34 kill
  carve-out); **global stop**.
- **Spend (D-33):** cost per model call prefers OpenRouter's authoritative `cost`
  (`usage:{include:true}` → `Usage.costUsd`), falls back to optional per-config `pricing` ($/Mtok,
  cache-aware) for the fake driver/offline. Session tracks whole-tree `spendUsd` (recomputed from
  stored usage on resume, grown per turn incl. the watchdog's out-of-band call), emitted as a
  `spend` event. Settable cap: at/over it the loop **declines the next LLM call, kills nothing**
  (Joshua's call), emits `cap-reached`; raising via `POST /session/:id/cap` resumes.
- **Interruption (D-34):** global stop `POST /session/:id/stop {scope}` — **hard** aborts the
  in-flight LLM (AbortSignal threaded through the driver → fetch), kills all tasks, clears the
  queue; **soft** (a dropdown beside the button) lets running commands finish but takes no further
  turn. **Background tasks:** `run_command` lost its 30s timeout (Joshua's call), spawns in its own
  **process group** (Kill takes the whole tree), and registers in a `TaskRegistry` — listed +
  individually killable (`POST /session/:id/task/:taskId/kill`); the tool result names how it ended
  so a kill reads differently from a clean exit. **Watchdog:** after 30 min (injectable), an
  out-of-band model call sees the task's output-so-far + elapsed and decides kill/keep via a
  `decide_kill` tool — a "no" re-arms and is never appended; a "yes" kills, surfaced only via the
  tool result (so the model knows it killed it), counts toward spend, never touches the tree.
  **Queued message:** typed mid-turn, applied FIFO at turn boundaries (`enqueue` / `setQueue`);
  `send()` now refuses a busy session so the queue is the only mid-turn path.
- **Also fixed:** config-store loader dropped the new `pricing` field (round-trip restored). Fake
  driver now emits token usage so offline spend accounting is exercisable.
- **Verified:** 21 new Tier-0/1 tests (computeCost precedence/fallback/cache-discount; spend accrual
  + cap breach/raise/resume + resume-recompute; hard-abort discards turn; hard clears queue; soft
  finishes command then halts; task list + kill; watchdog yes-kills out-of-band w/o touching the
  tree; watchdog no re-arms; queue FIFO drain; enqueue-while-idle; server cap/stop/queue/task
  endpoints). **Looked at it in Chrome** — spend chip + cap popover, cap-reached banner, task list +
  Kill, queued chip + Queue composer, soft-stop menu — see [`VISUAL-LOG.md`](VISUAL-LOG.md) (P5c).
  **Done.**
- **Done when:** spend + cap are visible and enforced; background tasks are killable; stop halts
  the loop and every task. ✅

### P5d — Branching, journal & rich rendering ✅ done (2026-07-23)
- **Tree-driven chat view:** the browser now renders the **active branch** (`pathToLeaf`) from the
  live entry stream + `GET /session/:id`, with a streaming overlay for the in-flight turn.
- **Branch nav (D-10/D-17):** inline **‹i/n› sibling arrows** switch the active leaf (rewind), a
  **pencil** edit-forks a user message — over the existing `/rewind` + `/edit` endpoints (D-42c).
- **Debug-journal viewer (D-15):** a **per-turn ⓘ expander** on each assistant reply *and* a
  **whole-conversation drawer**, enabled by tagging each `DebugRecord` with the producing turn's
  **`entryId`**; `GET /session/:id` now also returns `conversationId` for the fetch (D-42d).
- **Rich rendering (§11):** real **Mermaid** (the actual library, **lazy-loaded** as a separate
  Vite chunk — D-42a/b relaxes D-25 for build-time frontend deps), **inline images** through
  DOMPurify (http/https/data), and a **TTS** read-aloud button via `speechSynthesis` (D-42e/f).
- **Offline peek driver:** a `demo` prefix in `fakeAgentDriver` returns a rich-markdown reply
  (heading/list/inline PNG data-URI/mermaid) so rendering is eyeballable with no key/spend.
- **Verified:** 6 new Tier-0 tests (journal `entryId` linkage; `/session/:id` `conversationId`;
  client tree helpers — path/siblings/leaf/cycle-safety). **Looked at it in Chrome** — mermaid +
  inline image + markdown, branch arrows ‹1/2› + pencil, per-turn ⓘ journal, and the journal
  drawer — see [`VISUAL-LOG.md`](VISUAL-LOG.md) (P5d). **Done.**
- **Done when:** you navigate branches, inspect a turn's journal, see diagrams/images, hear
  replies. ✅

### P5e — Concurrent sessions — the "bag of agents" (D-36) ✅ done (2026-07-24)
- **Multi-session UI (D-43):** a **left rail** of N live session cards (model, status dot, live
  spend, mode); click to focus, **✕ to close**. Each session keeps its own status/spend/controls;
  the focused pane carries the full header controls + thread + composer. (Shared-folder; worktree
  isolation stays deferred.)
- **Multiplexed per-instance bus (D-43):** the `SessionManager` is now the instance fan-in — a new
  `GET /events` streams every session's events tagged with `sessionId`, plus `roster` /
  `session-added` / `session-removed` lifecycle frames (`manager.subscribe()` seam). One connection
  per instance — the shape the future fleet aggregator (§18) subscribes to. The per-session
  `/session/:id/events` stays for deep-link/embed. The browser folds the bus into an independent
  **slice per session** via a pure reducer (`web/src/session-state.ts`), so a background session's
  spend/status/streaming stay live while another is focused.
- **Close = stop + drop (D-43):** `POST /session/:id/close` hard-stops the session (abort LLM, kill
  tasks, clear queue) and removes it from the bag so it no longer appears/auto-opens; the
  conversation stays on disk (recoverable from history).
- **Verified:** 13 new Tier-0 tests (manager fan-in add/removed/tagged-events + idempotent add;
  `/events` roster + tagged fan-in + late `session-added`; `/session/:id/close` removal +
  `session-removed` + 404s; client slice reducer — descriptor adoption, streaming overlay, tree
  growth/dedupe, spend/cap/tasks, awaiting states, purity). **Looked at it in Chrome** — three live
  sessions in the rail with distinct badges (idle / needs approval / working…), focus-switch swaps
  the pane while the siblings' badges stay live, close ✕ on each — see
  [`VISUAL-LOG.md`](VISUAL-LOG.md) (P5e). **Done.**
- **Done when:** multiple live sessions coexist and are independently drivable in the browser. ✅

### P5f — Serve modes & auth (D-40, was P-01) ✅ done (2026-07-24)
- **Bind scope = the existing `--host` seam** (Joshua's call): a loopback bind serves **auth-free**;
  a **non-loopback (outward) bind requires auth**, replacing P5a's warning with real enforcement.
- **Password provisioning, three ways** on `serve`: **`--password <pw>`** (discouraged),
  **`--password-prompt`** (read via `readSecret`, off argv), **`--generate-password`** (make one +
  print it). If none is given but a password is already stored, it's reused. The password is kept
  **hashed** (`node:crypto` **scrypt**, salted — no native dep, D-25) in the config store's new
  server-wide **`auth`** block.
- **One-hit setup URL is always printed** (Joshua's call — even when the user chose the password):
  a launch-scoped, single-use token embedded in `/?token=…`; first load exchanges it for the cookie
  (303 → clean path) so it never lingers in history.
- **httpOnly signed session cookie** — a stateless `{exp}` payload HMAC-signed with a **persisted**
  `cookieSecret` (Joshua's call), so sessions **survive a server restart**. `SameSite=Strict`,
  `HttpOnly`, no `Secure` (an outward bind may be plain HTTP behind Joshua's TLS proxy).
- **The guard wraps every route** (installed before them): the login POST + one-hit exchange are the
  only unauthenticated paths; a browser navigation without a cookie gets the **login page** (a
  self-contained HTML card that POSTs `/auth/login`), everything else gets **401**.
- **Verified:** 8 new Tier-0 tests (`test/auth.test.ts`: scrypt hash verify + wrong-password reject;
  cookie sign/verify + tamper/expiry/wrong-key reject; cookie-header parse + typeable password;
  guard 401s the API + serves login HTML to browsers; login accepts the right password then the
  cookie unlocks the API; one-hit token is single-use; **no auth dep = open** localhost path; plus a
  config-store `auth` round-trip that drops a partial block). **Looked at it in Chrome** — the login
  page, the one-hit-URL login into the live authenticated app (SSE + API on the cookie), and a
  server-side probe (authed 200 / no-cookie 401 / bad-password 401) — see
  [`VISUAL-LOG.md`](VISUAL-LOG.md) (P5f). **Done.**
- **Done when:** localhost serves auth-free for dev; outward serving requires auth via any of the
  three provisioning modes; nothing sensitive is served unauthenticated when bound outward. ✅

## Phase 6 — Compaction (M4)
**Goal:** long conversations stay in-window and Fable-safe. Sliced into three cuts along the
**engine → controls → live-validation** seam (not P5's six UI surfaces — P6 is one cohesive
headless engine with a thin control layer, so fewer, coarser slices). Each green at the free
tiers before the next; the one paid/live-tier spend is isolated in P6c.

### P6a — Token accounting + trigger detection (headless, Tier-0) ✅ done (2026-07-24)
- **Trigger on authoritative usage, one turn late (D-44):** after each turn the session reads the
  just-finished response's `prompt_tokens` + `completion_tokens` (D-33 already surfaces these) — the
  next request's known prefix — and compares it to the budget, emitting a **`needs-compaction`**
  event (+ latching `session.needsCompaction`) when it's exceeded. Detection only: the loop still
  proceeds (the accepted one-turn overshoot). **No tokenizer / no from-scratch counting.**
- **Budget = `window − buffer`** (D-44c folds D-27's `reservedOutput` into the ~20K buffer). The
  **window is injected** (`Session` `contextWindow` option; tests dial it low to force the
  threshold) with a `compaction.contextLength` config fallback; no window known → no trigger. Live
  OpenRouter `/models` fetch deferred to a later slice (D-44c).
- **Compactor-fit guard (D-44a):** a smaller configured summarizer tightens the threshold
  (`min(working, compactor)`), injected via `compactorWindow`.
- **Trigger-mode plumbing** as resolved state (`activeTriggerMode`: auto / else first configured /
  else auto-but-cancelable default) rides on the signal; compaction itself is still a stub (P6b).
  **Over-window hard-wall hook (D-44b):** `oneAssistantTurn` catches an over-window rejection
  (`isOverWindowError`) and emits a **forced** `needs-compaction` without counting a failure —
  P6b fills the compact-and-retry.
- Pure math + recognizers live in `src/session/compaction.ts` (Tier-0, no model call).
- **Verified:** 17 new Tier-0 tests (`test/compaction.test.ts`: budget/threshold + floor,
  known-prefix, strict-above trigger, compactor-fit tighten/no-op, active mode, over-window regex;
  Session: announces one turn late, quiet under budget, no-window-no-trigger, config override,
  auto mode, compactor-fit earlier trigger, forced over-window without halt). **166 Tier-0/1 green.**
- **Done when:** the session knows *when* to compact from ground-truth usage; deterministic,
  free to test; no model call. ✅

### P6b — Safe-harbor compaction engine (the core, Tier-1) ✅ done (2026-07-24)
- **Checkpoint-overlay entry (D-15/D-17):** `Session.compact()` folds the active branch into a
  `compaction` overlay entry (`replayCut` + summary); `buildWireMessages` (already P6a-ready) resets
  at it, so the next request replays only `system + summary`. **Safe-harbor cuts at the tip**
  (D-44d): the append-only parent-pointer tree can't insert a summary mid-chain and keep a tail
  without re-parenting, which is exactly *why* v1 summarizes everything and keeps nothing — so the
  cut is always the current leaf and always a whole-cycle boundary.
- **Safe-harbor v1 (D-38):** summarize *everything* prior (zero thinking replayed) — Fable-safe by
  construction. **Cache-reuse same-model path (D-29):** the exact live wire prefix + an **ephemeral**
  instruction (`tool_choice:"none"`, `max_tokens`≈4K, never written to the tree); the provider serves
  the prefix from prompt cache. `tool_choice` added to `ChatRequest` (the client already spreads
  `...req`, so no client change).
- **Anchored evolving structured summary (D-28):** `buildCompactionInstruction` names the fixed
  template (Goal / Constraints / Progress / Key Decisions / Next Steps / Critical Context / Relevant
  Files) and asks for **bookend quoting** (original request + latest turn near-verbatim). On a later
  compaction the prior summary is already in the replayed prefix, and the instruction tells the model
  to fold it in — the **evolving** summary. The just-sent user message is folded into the summary
  (preserved by the bookend quote), not answered live (D-44d(b)).
- **Auto-in-loop (D-44d(a)):** the resolved `auto` trigger mode compacts before the next send once
  ground-truth usage latches `needsCompaction`; the other four modes route through the UI (P6c).
- **Fills the D-44b over-window fallback:** `assistantTurnWithCompaction` catches the over-window
  rejection → compacts (forced, tool outputs truncated in the summary input so it fits) → retries the
  turn once; still-too-big settles idle (unrecoverable by same-model compaction — the flattened
  cross-model path is P6c). Pure pieces (instruction, truncation) in `src/session/compaction.ts`.
- **Verified:** 10 new Tier-1 tests (`test/compaction-engine.test.ts`: instruction sections/order +
  bookend + evolving fold-in line; tool-output truncation keeps tail/marker & doesn't mutate/​cap
  user text; `compact()` overlay entry + cache-reuse request shape (exact prefix + ephemeral
  `tool_choice:none` instruction) + reset wire + ephemeral-not-persisted; nothing-to-compact no-op;
  auto compacts-then-continues with the reset wire; non-auto stays put; evolving replays the prior
  summary; forced compact-and-retry recovers + `forced:true`; double-over-window gives up idle).
  **176 Tier-0/1 green.** Headless engine — no new UI surface (trigger-mode UI is P6c), so no
  browser peek this slice.
- **Done when:** a real conversation crosses the budget, compacts, and continues coherently
  against the cached driver. ✅

### P6c — Trigger-mode UX + cross-model path + Fable validation ✅ done (2026-07-24)
- **Browser controls for the five trigger modes** (D-27, D-44e): a header selector (persisted like
  mode/approval) + `auto` (silent) · `manual` (anytime **compact** button) · `suggest`
  (non-blocking banner + **Compact now**) · `cancelable` (a real pre-send pause — **Compact / Skip
  once**) · `hard` (pre-send pause, **Compact only**). The blocking modes use a new
  `awaiting-compaction` status that mirrors `awaiting-approval`: once ground-truth usage latches
  `needsCompaction`, the next `send()` holds the turn for a decision (`POST /session/:id/compact
  {skip?}` resolves it; `POST /session/:id/trigger-mode` switches mode). Skip accepts the one-turn
  overshoot (D-44); hard can't skip.
- **Cross-model summary path (D-29, refined per Joshua in D-44e):** a cheaper compactor gets the
  ordinary structured `ChatMessage[]` via the same OpenRouter driver (just a different `req.model`)
  — **readable `reasoningText` kept** (the planning), the **signed `reasoning_details` dropped**
  (the one non-portable field), tool outputs truncated (~2K). No plain-text flatten; no cache reuse
  (different model). `buildCrossModelSummaryInput` is pure (Tier-0).
- **LLM-as-judge helper + the Fable-valid-request test (Tier 3, ran live):** (a) normal replay
  round-trips `reasoning_details` **verbatim** and Fable accepts it (D-14); (b) a safe-harbor
  `compact()` produces a **Fable-accepted, coherent** request (D-28/D-38). Recorded against
  `anthropic/claude-fable-5`, judged by `anthropic/claude-haiku-4.5`, into the committed
  request-keyed cache (replays free — verified 292ms, no key). Helpers in `test/helpers/{live,judge}.ts`.
- **Verified:** +19 Tier-0/1 tests (`compaction-p6c`: cross-model shaping/request, cancelable/hard/
  skip pause, suggest/manual no-gate, manual compact-now, trigger-mode switch; `server-p6c`: state
  exposure, switch+persist+validate, HTTP pause→resolve/skip; `web-session-state`: the compaction
  events fold) + 2 live Fable tests (replayed free). **Looked at it in Chrome** — the header
  trigger-mode selector, the cancelable pause card (token detail, Compact/Skip, composer blocks),
  and the non-blocking suggest banner — see [`VISUAL-LOG.md`](VISUAL-LOG.md) (P6c). **194 Tier-0/1
  green.**
- **Done when:** conversations compact automatically/optionally, drivable in the browser, without
  breaking Fable. Milestone M4 (O-02 resolved by design, D-38). ✅

- *(Fast-follow, post-v1: partial-keep-lite #2 for higher recent-context fidelity — D-38.)*

## Phase 7 — MCP client (X-01), post-v1

**Goal:** JLCode consumes MCP servers configured in KiloCode's `mcp_settings.json` format —
starting with [`../file_utils`](../../file_utils) — with every call still passing the same
mode∩approval gate and workspace fence as a native tool. Design calls in **D-47**.

### P7a — Config, stdio client & tool bridge (headless, Tier-0/1) ✅ done (2026-07-28)
- **Config (D-47a):** `mcp_settings.json` in the config store + optional per-workspace
  `.jlcode/mcp_settings.json` (same server name → workspace entry replaces global);
  `jlcode mcp import` copies KiloCode's file over; `jlcode mcp list` shows servers/status.
- **Client (D-47c):** `@modelcontextprotocol/sdk` stdio transport, one child per enabled server;
  connect → `tools/list` → bridge. A server that fails to start or times out is **reported, not
  fatal** — the session runs with the tools it has.
- **Bridge (D-47b/d):** each MCP tool becomes a `Tool` (`<server>__<tool>`, schema forwarded
  verbatim), classified conservatively unless `readOnlyHint`; args flattened to jq-style dot paths
  for the learned path-field lists (unknown slashy field ⇒ treated as a path until P7b can ask).
- **Lifecycle (D-47e):** one child per server per **instance**, started in `serve` before the
  listen and closed on shutdown; every session gets the same bridged tools. Flagged: a server with
  per-session memory (file_utils' `project_root`) then shares it across sessions.
- **Verified:** +28 tests (`mcp-config` Tier-0: merge/override, bad entries incl. a `url` remote,
  torn JSON, `env` as name-list or object, write-back preserving the rest of the file, and the
  whole flatten/classify/remember path — `edits[].file` asked once for N elements; `mcp-client`
  Tier-1 against a **real spawned stdio server**: discovery, conservative-vs-`readOnlyHint`
  classing, calls, tool errors, a dead server that doesn't take the others down, `alwaysAllow`
  pre-approval that still can't beat Ask mode or `read-only`, learned fields landing in the owning
  file; `mcp-session` Tier-1: an MCP write through the approval pause, an out-of-fence MCP path
  caught **even under full-auto**, a prose-classified slashy arg passing free, an unclassified one
  fenced fail-closed). **237 Tier-0/1 green.** Also driven for real: `jlcode mcp import` off
  Joshua's actual KiloCode `mcp_settings.json`, then `mcp list --probe` → **`file_utils`
  connected over `uvx`, all 6 tools discovered and namespaced**.
- **Done when:** a real stdio MCP server (spawned in-test) is discovered, listed, and callable
  through the gate, headless. ✅

### P7b — Session/UI integration: learn-on-pause + the MCP status surface ✅ done (2026-07-28)
- **Learn-on-pause (D-48).** The pause carries the questions JLCode's own guesses raise — *does
  `<tool>` write anything?* (D-47b) and *is `<field>` a file path?* (D-47d) — answered in the
  browser beside approve/deny and persisted into the owning `mcp_settings.json`. Answers are facts
  about the tool, not consent: kept on a deny, and applied **before** the fence is re-evaluated, so
  a field just called prose widens nothing (the card drops the fence block live).
- **Never a pause just to ask** (Joshua's rule): if the policy would let the call through
  unattended, the answer wouldn't change the outcome, so nothing is asked.
- **A denial resting on a guess becomes a question.** Ask mode / `read-only` blocking a
  *presumed*-writing tool now raises the write question instead of a silent wall — answering
  read-only reclassifies it and the call proceeds; "it writes" denies it permanently.
- **Status surface:** `GET /mcp` + a read-only browser drawer (server state/scope/error, each
  tool's live gate class with a **presumed** marker and `alwaysAllow`, the learned lists, and both
  settings-file paths); `jlcode mcp list --probe` shows the same classes.
- **Verified:** +12 tests (Tier-0 `classifyTool`/`rememberTool`; Tier-1 against the real spawned
  stdio server — the fence pause carrying the unclassified field, a prose answer sticking to disk
  and the next identical call running free, a path answer still fencing but not re-asking, the
  manual-approval write question relaxing the tool, Ask mode's block becoming a question that
  unblocks, full-auto in-fence staying silent, `readOnlyHint` never asked about; server-route tests
  for `/mcp` and the `learned` wire shape). **249 Tier-0/1 green.**
- **Peeked in Chrome** — the card, its live reaction, and the drawer, against the real fixture MCP
  server; see [`VISUAL-LOG.md`](VISUAL-LOG.md). The fake driver gained an `mcp: <tool> <json>`
  prefix so bridged calls can be driven offline.

### P7c — Live validation against `file_utils` ✅ done (2026-08-11)
- Drive the real `uvx` server end-to-end: anchor-based read/edit through the fence and the gate. ✅
- **Ran against the real server**, `uvx`-installed console script, fake LLM driver (no model spend —
  the *server* is what was under test, not the model). Confirmed, in this order:
  **discovery** (`mcp list --probe` → `connected file_utils (global) 6 tools`, namespaced
  `file_utils__*`); an **anchor-based read** of a 400-line file returning exactly the 21-line span
  between `ANCHOR-START`/`ANCHOR-END`; an **anchor-based edit** through the approval pause
  (`replaced_lines: 21 → new_lines: 1`, verified on disk); an **out-of-fence path** producing a
  D-19 soft-fence pause that names the offending *field* and suggests a root
  (`outOfFence: {paths:["/etc/hostname"], fields:["path"], suggestedRoot:"/etc"}`); the same
  **under `full-auto`, where it still pauses** — an in-fence read under the same policy runs
  without one, so the fence is not something an approval policy can switch off; and **deny**,
  which returns `denied by user: <reason>` to the model and reads nothing.
- **Two defects fell out of it — H-08 below (a real fence bypass) and the `readOnlyHint` gap.**
- **Also fixed, upstream:** `file_utils` itself crashed on every launch of its documented
  `uvx --from git+…` path — `mcp>=1.0.0` with no upper bound resolved mcp 2.0.0, which removed the
  low-level decorator API the server is written against, so it died on *import* with
  `AttributeError: 'Server' object has no attribute 'list_tools'` before any protocol traffic, and
  the host restarted it forever. Its `uv.lock` pins 1.27.2, so `uv run` and its 98 tests passed
  throughout — the lock is not read by a *tool* install. Capped at `<2`, PR'd to `JEL-LL/file_utils` and **merged by Joshua 2026-08-11** (PR #1, `0deb84f`). **P7c could not have run at all
  until this was found**, which is the argument for live validation in one sentence.

## Phase 8 — Images: the model looks at what Joshua drops in (X-37), post-v1

**Goal:** a screenshot, a mock-up or a diagram is something JLCode's agent actually *sees*.
Today `read_file` decodes a `.png` as UTF-8 and returns a run of U+FFFD through `ok()` — the
agent is told the read succeeded and hands itself mush. Design calls in **D-78**; the shape is
settled by one fact that cannot be designed around: **the OpenAI/OpenRouter wire rejects image
content in a `role:"tool"` message**, so the tool answers with text and the bytes ride in a
following `user` message. That is what keeps the slice affordable — parts appear on user
messages only, and `ToolResult.content` / `ToolEntry.content` stay `string`.

Bottom-up as ever: **P8a is a strict improvement with no wire change at all** and ships on its own.

### P8a — Stop lying about binaries: the sniff and the honest refusal (Tier-0) ✅ done (2026-09-03)
- **The sniff (D-78b):** read a **4 KB sample** first, classify by **magic bytes**, with the
  filename's mime as a *fallback only* — never the trigger, so a `.png` full of text still reads
  as text and a mislabelled screenshot is still caught.
- **Two new outcomes from `read_file`, both errors, replacing the U+FFFD mush:** a recognised
  image says so and names the reason it cannot be handed over *yet* (P8b removes this branch);
  any other binary is refused outright — the guard `looksBinary` was written for and never wired
  into the read path (it reaches only the `write_file` approval preview, `file-tools.ts:299,360`).
- **No wire, persistence or type change.** `ToolResult` is untouched.
- **Done when:** reading a PNG and reading a `.tar.gz` each fail with a sentence that says which,
  every existing text read is byte-identical, and Tier-0/1 is green. ✅
- **Built as `src/tools/media.ts`** — `classifySample`/`classifyFile` over **`file-type` v22**
  (D-45: the mainline package for signatures, and it lets a refusal *name* the format —
  "a binary file (application/gzip)" beats "not UTF-8 text"). KiloCode hand-rolls the same table in
  12 lines; the dep earns its place on the naming, not on the four image signatures. `looksBinary`
  moved here from `file-tools.ts` rather than being copied, so there is one definition, and the
  `write_file` preview now shares it.
- **Verified:** +18 tests (`media-classify.test.ts`) in two halves, because both directions are the
  point. **The refusals:** a PNG named `.png` *and* a PNG named `notes.txt` both refused naming
  `image/png`; gzip refused naming `application/gzip`; a signature-less blob of NULs refused as
  "not UTF-8 text" without inventing a format. **The text path unchanged:** whole-file read
  byte-for-byte, `offset`/`limit` paging with the `[lines 10-12 of 50 — continue with offset 13]`
  footer intact, an empty file still empty (not "binary"), a missing file still "read failed", an
  out-of-fence path still refused before touching disk — and **SVG still text**, which is the one
  that would have been a regression in *ability* rather than a bug. **809 Tier-0/1 green, 66 files.**
- **Also driven for real**, not only against fixtures: the built `dist/tools/media.js` classifies
  KiloCode's own 200 KB `logo.png` as `image/png` and this repo's `.ts`/`.json`/`.md` as text.

### P8b — Bytes to the model (Tier-0/1) ✅ done (2026-09-03)
- **`ToolResult` gains `attachments?: {mime, data}[]`** — additive; every existing tool and every
  consumer of `.content` is unchanged.
- **`ChatMessage.content` widens to `string | ContentPart[] | null`, used on `user` only (D-78f).**
  `buildWireMessages` grows KiloCode's `pendingImages`/`flushImages` shape: image attachments
  accumulate across consecutive tool results and flush as **one** `{role:"user", content:[…]}`
  before the next non-tool message (so three parallel screenshot reads make three tool messages
  and one user message, not three interleaved pairs). Text part first.
- **Caching must not silently die (D-78f, the D-58 lesson).** `markable()`/`mark()` test
  `typeof content === "string"` and would place **zero** breakpoints on a parts message with no
  error. Both learn parts; text messages keep the bare-string shape, which is also what keeps the
  committed Tier-3 replay cache keys valid (`requestSignature` hashes `req.messages`).
- **Capability, from a fetch we already do (D-78c):** `ModelCatalog` keeps
  `architecture.input_modalities` beside `context_length`; a model without `image` never has the
  image branch advertised to it, so the failure is *absence*, not a 400.
- **Done when:** a fake-driver session reads a PNG and the built request carries a text-only
  `tool` message plus a `user` message holding `data:image/png;base64,…`; a text-only model gets
  neither; a cache breakpoint still lands on the turn. ✅
- **Built as planned, plus six calls the sizing didn't cover (D-78g):** a **5 MB cap**
  (`MAX_IMAGE_BYTES`) refusing rather than sending; the flushed message carrying a framing sentence
  and a `[n] <path> (<mime>)` label before each image, because three parallel reads otherwise hand
  the model three unlabelled pictures; the cache **anchor** narrowed to a *typed* user turn, since
  the attachment message is a `user` message JLCode writes mid-turn and would have stolen the
  anchor; `ensureKnown` counting unknown modalities as not-known, so a pre-P8b catalog refetches
  once instead of reading text-only for a TTL; `unknown` capability collapsing to text-only with a
  hand-editable `ModelConfig.acceptsImages` as the way back; and `entryView` **not** shipping
  attachments, so no tab gets a blob it cannot render until P8e.
- **Verified:** +25 tests (`images-p8b.test.ts`). The two that matter guard *silent* failures:
  a parts message still gets its breakpoints (the old `typeof content === "string"` test would have
  placed **zero**, no error — D-58's measured 12.3x in a new hat), on the **last** part so the
  images sit inside the cached prefix; and a text-only conversation builds byte-for-byte the request
  it always did, which is what keeps the committed Tier-3 replay cache valid. Both were
  mutation-checked — reverting `markable()` fails 3, dropping the assistant-side flush fails 1.
  The rest pin the wire shape: three reads → three `tool` messages and **one** `user` message, the
  flush landing before the next assistant *and* the next user turn, compaction dropping unflushed
  bytes, and the image surviving into the **next** turn (the wire is rebuilt from the tree, so an
  attachment kept only on the live `ToolResult` would vanish while the model kept answering as if it
  could see). **840 Tier-0/1 green, 67 files.**
- **Also driven for real** through the built `dist`, against a 240 KB screenshot from
  `harness/visual/` rather than a fixture: `tool` message text-only, one `user` message, one
  327,506-char data URI, and not a replacement character in the request.
- **No browser peek:** the server DTO drops attachments and nothing new is drawn — the transcript
  shows the tool's sentence and no picture until P8e, which is the slice that opens `entryView`.

### ~~P8c — The bytes stop bloating the transcript~~ ❌ **STRUCK 2026-09-03 (D-78h) — no sidecar; the bytes stay inline**
Joshua's call, after the argument for it was examined and did not hold. **The images stay in the
`.jsonl`.** Kept here rather than deleted so a later session does not re-derive the sidecar from
D-78d and re-propose it. The original slice, for the record:
- ~~**Content-addressed sidecar (D-78d):** blobs in a sharded sha256 store (the `LlmCache.pathFor`
  shape), the entry keeping `{sha, mime, bytes}`. **Not inline base64** — `ConversationStore.load()`
  `readFileSync`s the whole log and parses every line on every resume, fork and rewind, and D-37's
  append-only rule means an inline blob is there forever.~~
- ~~**Every replay path keeps reading the old shape:** an entry with no attachments is exactly
  today's entry, so no migration and no log rewrite (the same property D-64 relied on).~~
- ~~**Done when:** resume, fork and rewind of a conversation containing an image all rebuild the
  same request, and the `.jsonl` stays small enough to read by eye.~~

**Why it fell (D-78h).** The stated benefit was consumers of the transcript that do not want the
bytes — and that list is **two existence checks** (`server.ts:774,790`, rename and delete, which
`load()` a whole log to answer a boolean), each fixable in two lines. The browser wants the images;
so does the replayed window. Delivery to the browser does not need a storage layer either: the read
can strip the blobs and register them for a follow-up fetch while the conversation is loaded, and
inline `data:` URIs may well be enough on their own. Against the sidecar, unaccounted for in D-78d:
deletion is a **masking flag** that never unlinks (`conversation-store.ts:146`), so a shared blob
store would accumulate forever with no refcount and no safe GC, where today a fat thread is one
file you can `rm` — and the conversation stops being one self-contained file. Grepping a log with a
320 KB line is a one-off script's problem, not an architecture's.
- **Still open, and cheap:** rename and delete parsing the whole log for an existence check. Fold
  into a later slice — it is unrelated to images and always was.

### ~~P8d — Minimize/expand: media leaves the window when it stops earning its place~~ ❌ **MOSTLY STRUCK 2026-09-03 (D-78i)** — the window keeps its images; one narrow piece survives

**Struck because two-thirds of it was already true and the last third was a bad trade (D-78i).**

- ~~**Drop image parts once their turn is compacted**~~ — **already true by construction.**
  Safe-harbor compaction cuts at the tip (D-44d), so the replayed window resets to
  `[system, summary]` and the image goes with everything else above the cut. Measured on the built
  `dist`: after a compaction the base64 is simply not in the wire. Nothing to build.
- ~~**Drop image parts from mid-window while keeping the turns**~~ (the X-08 minimize/expand
  reading) — **rejected, Joshua's call.** Removing an image from message 5 of 40 changes the prefix
  at that point, so every message after it is a cache miss and the whole tail re-writes at 1.25x
  (D-26/D-58). Paying that to save ~1,100 image tokens is a losing trade, and a silent one.
- **The fork case is why the window must keep them.** Rewind above a compaction and fork, and the
  wire is rebuilt from the tree — the image comes back, verified on the built `dist`. Had the strip
  been persisted state, that fork would hand the model a placeholder for the picture it is being
  asked about. This works *because* the bytes stayed inline (D-78h).
- **The summariser gets the images already, and that is correct (Joshua, 2026-09-03).** The default
  compactor **is the working model** (D-27/D-38), which understands pictures, and the same-model
  path sends the exact live prefix — so compaction summarises what the model actually saw, and keeps
  the cache reuse (D-29) while doing it.
- **A smaller, text-only compactor is the exception, and it is already handled by construction.**
  `buildCrossModelSummaryInput` renders a `tool` entry as `[tool <name> result]\n<content>` — a
  plain string — and never reads `entry.attachments`. Verified on the built `dist`: a cross-model
  summary input containing an image read is 393 chars with no image part and no base64. It is also
  less lossy than it looks, because the *working* model's own description of the picture is an
  assistant turn in the same transcript: the picture does not cross to the cheap model, the
  understanding does.
- **Known limit, deliberately not built:** the D-44b **forced** over-window retry sends the live
  prefix through `truncateToolOutputsForSummary`, which shrinks only text — so a prefix that
  over-windows *because of* accumulated images fails the retry too. That is a **size** problem, not
  a comprehension one, so the two answers above do not reach it. Left alone on purpose: it fails
  **loudly** (`Request exceeded the model context window`), it takes a great many images to reach,
  and Phase 8 has now twice found that building the mechanism before the problem was the wrong call.
  If it ever bites, the fix is a placeholder swap in the summary input only — the one variant no
  cache or fork objection touches, and exactly what every KiloCode `stripMedia` site does
  (`compaction.ts:405,417`, `compaction-chunks.ts:134,338`, `compaction-payload-recovery.ts:100`,
  all summariser inputs, never the live window).
- **Compaction's summariser** never receives a parts message: it already flattens to text.

### P8e — The other two inputs, and seeing it work (Tier-0/1 + a browser peek) ✅ done (2026-09-03)
- **The MCP bridge stops dropping images on the floor.** `renderMcpContent` rendered
  `[image image/png, ~N bytes — not inlined]` over a picture — one of the three inputs was *already
  arriving* and being discarded. It becomes an attachment on the same path P8b built.
- **The browser renders the image in the transcript** rather than a byte count, and the peek tool
  confirms it — **`harness/peek/peek.mjs shot` is exactly the artifact this whole phase exists for**
  (Claude looks at those screenshots while building JLCode; JLCode's agent cannot). Recorded in
  [`VISUAL-LOG.md`](VISUAL-LOG.md).
- **Deliberately out of scope:** paste/drop upload from the browser stays with the standing
  "file viewer & upload/download chrome" row.
- **Done when:** an MCP server's image reaches the model, and a peek shows the rendered transcript. ✅
- **`entryView`'s shape, the question D-78h left open: metadata + a URL, never a `data:` URI
  (D-78j).** Not a size argument but a **fan-out** one — an `entry` event goes to *every* open tab
  over the multiplexed bus (D-43), so an inline blob is pushed N times per image per turn, again in
  full on every `GET /session/:id`, and is uncacheable inside a JSON body. The route is
  `GET /conversation/:id/attachment/:entryId/:index` — by **conversation**, so history (no session,
  read from disk) and a live thread advertise the identical URL (X-11) — answered from the live
  session first, because persistence is async and the browser can ask before the log is written.
  `Cache-Control: immutable` is honest here: the tree is append-only (D-37).
- **The bridge sniffs, and a drop is never silent.** The server's `mimeType` is a claim, exactly
  like a filename (D-78b), so `classifySample` decides from a 12 KB decoded head. A mislabelled
  body, an oversized one, or a text-only model each produce a line naming the reason, next to the
  server's own text blocks. **`ToolContext.acceptsImages`** carries the capability, because a
  bridged tool is built once per instance and shared by sessions whose models differ per folder —
  the one place P8b's "settle it once in the factory" could not reach.
- **Verified:** +11 tests (`images-p8e.test.ts`), the MCP half against a **real stdio child** so the
  base64 makes a round trip through JSON-RPC. Both silent-failure guards were mutation-checked:
  blanking the conversation id on the multiplexed bus fails the SSE parity test, and trusting the
  server's `mimeType` fails the mislabelled-bytes test. Also asserted: the transcript JSON contains
  no base64 at all (< 4 KB for a turn holding a 30 KB screenshot), a cold `GET /conversation/:id`
  advertises the same URL, and a text-only tool entry ships with **no `attachments` key**.
  **851 Tier-0/1 green, 68 files.**
- **Peeked** (VISUAL-LOG "P8e"): both inputs render in the transcript, images stay visible while
  the block is collapsed, and both refusals read their reason. One fix while looking — `.tool-image`
  is a flex column, whose default `align-items: stretch` blew a 24×16 PNG up to 320px.

### P8f — Live validation (paid tier) ✅ done (2026-09-03)
- One real vision call: the model describes what is in a photograph. Recorded into the
  request-keyed cache so it replays free, the way P6c's Fable tests do.
- **Done when:** a live model looks at an image and says what it sees. ✅
- **Joshua's design, and his spend** — a cat, and the reply has to contain the word. A keyword on a
  photograph is deliberately blunt: it cannot pass by accident (the fake driver's stand-in says
  "I can see the image", never "cat") and it cannot fail for a reason that isn't the feature. The
  subject is his 36 KB `test/fixtures/cat.jpg`, not a `peek.mjs shot` as the row originally guessed —
  a screenshot needs a fuzzy assertion where an animal needs one word.
- **`anthropic/claude-fable-5` answered:** *"It shows a fluffy brown tabby cat with yellow-green
  eyes looking at the camera."* Every clause of that is true of the photo. **Two calls, $0.033
  total**, then free forever from the committed fixture (7.4 s live → 27 ms replayed).
- **Built as `test/vision-live.test.ts`,** driving the *whole* chain rather than hand-feeding the
  wire: the model chooses to call `read_file`, P8a classifies by magic bytes, P8b flushes the bytes
  into the following `user` message, and Fable describes the picture. It also asserts the old bug as
  an **absence** — no U+FFFD anywhere in the tool result.
- **Two things keep it free, and both are load-bearing.** `turnTimestamps: false`, for the reason
  TESTING.md already records (Joshua, 2026-08-09) — a wall clock in the request re-keys the cache
  every run. And the **path is relative**, fenced by a sandbox on `test/fixtures/`: it appears three
  times in the request (the tool-call arguments, the tool result, the attachment label), so an
  absolute temp path would key the fixture to one checkout. The image bytes are part of the key too,
  so **`cat.jpg` must never be re-encoded** — noted in TESTING.md beside the timestamp rule.
- **Caching measured, not just researched.** D-78 argued from documentation that an image does not
  cost the prefix cache; the second call read **1,721 of 2,132 prompt tokens from cache** (D-26), so
  a turn that carries a picture still lands on a warm prefix. What that shows is the prefix *above*
  the image caching normally — the image's own turn was written fresh, as expected.

## Phase 9 — Per-thread model switching + background sub-agents (X-56), post-v1

Designed 2026-10-13…20 in Joshua's one-question-at-a-time round. **Decisions: D-87 (switching),
D-88 (sub-agents), D-89 (brakes).** The question-by-question record — every edge case Joshua ruled
on — is DECISIONS **"X-56 — settled design"**; read it before building any slice, it is the spec
these slices implement. Joshua delegated the phasing ("I trust the phases to you"): **re-cut these
slices if the build shows a better seam**, but never in a way that stalls progress — record the
re-cut here and keep going.

**Suited to the ratchet** ([`pipelines/ratchet.md`](pipelines/ratchet.md)) — settled design,
ordered slices, expensive defects — **if Joshua asks for it**; P9g is its stop point (paid tier).

**Order and why.** 9a/9b (switching) are independent of agents, smaller, and useful the day they
ship — build them first. 9c is the agent core **with its brakes inside it**: depth, the width cap,
and the human-only budget reset ship in the same slice as `spawn_agent`, because pushes go straight
to `npx` and an unbraked tree must never be the runnable build. Until 9e, children appear **flat** in
the rail as ordinary sessions — usable, just not nested.

### P9a — The switch entry, headless (Tier-0) ✅ *(2026-11-04, D-90 — eleven review rounds)*

- New conversation entry kind **`model-switch`** `{ configId, snapshot: { name, model } }` in
  `src/conversation/types.ts`; fold rule: the nearest switch above the leaf governs.
- `Session` resolves its config **per request** from the governing entry's id against the live
  config store (`src/config/store.ts`); none → today's config. A missing id → refuse to send with a
  typed error the UI can turn into the inline picker.
- Wire (`src/conversation/wire.ts`): drop `reasoning_details` above the newest switch, as across a
  compaction. `pinnedProvider()` stops at a switch entry exactly as it stops at a compaction (D-49).
- `adoptLatestConfig` (`src/server/server.ts`, D-82a) **skips** a branch that has a switch entry.
- Server: `GET` configs grouped by key — **fingerprint (last 4) + names + models, never the key**;
  `POST` a switch for a session (`configId`, plus an explicit cross-key acknowledgement the server
  requires when the key differs). Busy session → recorded **pending** in memory, written at the next
  idle point; a second pick replaces the pending one.
- Tests: fold/fork reverts; binding ignored once switched and followed again on a fork above the
  first switch; deleted-config refusal; reasoning dropped + pin reset; cross-key POST refused
  without the acknowledgement; pending applied at idle; no key bytes in the configs response.

### P9b — The picker in the browser (Tier-0 + peek) ✅ *(2026-11-05, D-91 — five review rounds)*

- A model chip/picker in the thread pane header: groups by key, current group first, heading =
  fingerprint + config names; same-group pick is one click; cross-group → **inline** confirm naming
  both fingerprints, every time. No cost or fit lines.
- Pending state shown on the chip while busy. Deleted-config state: composer disabled, inline "this
  thread's model no longer exists — pick one" with the picker open.
- Transcript marker at the switch entry from its snapshot ("switched to Sol (gpt-5.6-sol)").
- Overlaps **X-19** (switching only; preset editing stays X-19's). Mind **X-46** (chip tail-cut).
- **Peek** (VISUAL-LOG): same-key switch, cross-key confirm, pending-while-busy, deleted config.

### P9c — Agent core: tree storage, spawn/message, and the brakes (Tier-0, one Tier-1) ✅ *(2026-11-07, D-92 — seven review rounds; closes H-10)*

> **Re-cut at build (D-92):** (1) parent links live in a new `AgentCoordinator`
> (`src/session/agents.ts`), not in `SessionManager`. (2) The Tier-1 run is written
> (`test/agents-live.test.ts`) but **not recorded**: recording costs money, so it moves to **P9g**
> (`JLCODE_LIVE=1 npx vitest run test/agents-live.test.ts`, model `openai/gpt-4o-mini`, override with
> `JLCODE_AGENTS_MODEL`). Until then it skips.

- Storage: entries gain an **agent id**; `ConversationStore` folds several roots per file, each with
  its own `activeLeaf` records; a session loads only its agent's subtree. One `AppendLog` per file
  already serializes the writers (D-37).
- `SessionManager` (`src/session/manager.ts`) gains parent links; spend rolls up (D-33); Stop/Kill
  reach the subtree (D-34).
- Tools: **`spawn_agent(task, model?)`** (returns the name at once; parent ends its turn),
  **`send_message(to, text)`**, **`list_models`** (same-key configs, name + model). Live
  same-key validation; error lists the allowed names.
- Inbound message = attributed user-side entry, **written to the receiver's log when sent**
  (pending) so "owes a reply" survives a crash; starts a turn or rides the queue. Completion notice
  to the parent when a child goes idle.
- Permissions: child inherits the parent's mode/approval; its approval prompts go to the human (in
  the child's view; the parent's "waiting for you" flag lights too).
- **Brakes in the same slice (D-89):** tool-round reset only on human-typed input
  (`session.ts` — today `send()` resets unconditionally); `--agent-depth` (default 3); 
  `--agent-concurrency` (default 4) with a **queued** session state and a FIFO start when a running
  agent idles. Root's config governs, read live. Config fields + `config set` flags + `config which`
  readback + `config model` carry (D-82) — mirror how `commands.toolRounds` and
  `commands.watchdogMinutes` are threaded today.
- Tests: fake driver (`src/session/fake.ts`) runs parent + children end to end; interleaved writes
  fold back correctly per agent; depth refusal; the fifth agent queues and starts when one idles;
  agent messages don't reset the budget, a human one does; cross-key model refused; a message to a
  busy child lands at its next tool-loop pass. One Tier-1 cached run of a real model spawning and
  messaging a child, so the tool descriptions are proven legible.

### P9d — Addressed questions, stricter children, the off switch (Tier-0) ✅ *(2026-11-09, D-93 — two review rounds)*

- Question tool takes **`to: user|parent`**; default = whoever started the current turn; `parent` on
  a root refused. An outstanding question is answered only by its addressee or the human; others
  queue. (Rename `ask_user` → something like `ask` is this slice's call.)
- `spawn_agent` optional **`mode`**: tighter than the parent only; looser refused.
- **Tool-rounds off:** `config set --tool-rounds off` (root governs) and the pause card's third
  button "Continue, don't ask again in this thread" — a logged entry covering the thread's subtree.
  Reverses D-79's "cannot be disabled"; the spend cap remains.
- Tests: default-addressee rule; wrong-sender answer queues instead of answering; human always
  answers; looser `mode` refused; off switch survives restart via the log.

### P9e — The rail and the transcript cards (Tier-0 + peek) ✅ *(2026-11-10, D-94 — two review rounds)*

- Sub-agents **nest under their parent in the existing rail** (no new pane): name, model, status
  dot (running / queued / idle / finished / waiting for you); disclosure arrow; collapsed parent
  shows its most urgent child.
- Clicking a sub-agent opens it in the main pane with its own model picker (P9b) and composer —
  typing there is human input (resets that agent's budget).
- Parent transcript renders agent traffic as compact linked cards: spawned / → sent / ← received /
  finished, styled apart from the human's messages.
- **Peek**: a three-level tree with a child waiting on approval lighting a collapsed parent.

### P9f — Lifecycle: close, `list_agents`, Wake, boot (Tier-0 + peek) ✅ *(2026-11-10, D-96 — three review rounds)*

- **Closed** flag (human and agent alike): grey, sinks below open siblings, children fold; click
  reopens; >~5 closed siblings fold into an "N closed" row. Root threads close into history as
  today; history shows roots with nested children. Closing unloads the session; a message to a
  closed agent reopens it.
- **`list_agents(show_closed?)`** and agent-side close of its own children.
- Boot: nothing auto-starts. Derived states **interrupted / owes-a-reply / quiescent** from the log.
  **Wake** on any rail entry resumes interrupted (Retry-like) and owing agents in that subtree,
  skipping closed and quiescent; the root's **`wake_agents`** does the same for its tree. Woken
  turns don't reset budgets.
- Tests: state derivation from crafted logs; Wake scope and skips; reopen-on-message; `list_agents`
  filtering. **Peek**: closed sinking + the "N closed" fold, Wake after a server restart.

### P9f2 — A parent changes a child's mode (X-58, Tier-0 + small peek) ✅ *(2026-11-12, D-97 — two review rounds)*

- **Tool:** `set_agent_mode(to, mode)` on the caller's **direct children only**.
  - Any mode up to the caller's own; above it is refused. No approval card (Joshua, X-58).
  - Recorded on the `AgentRecord`, so a revival keeps it. The revival ceiling (`stricter()` against the parent's mode then) still applies.
  - Takes effect at the child's next model call or idle point, without breaking a turn in flight, and the child's next request reflects the new tool set.
  - The child is told in its log (a wire-visible note), so it knows it may now do the work.
- **Rail and pane:** the child's mode shows the new value live.
- **Tests:**
  - loosening up to the ceiling, and refusal above it;
  - tightening;
  - non-child refused;
  - survives close and revival;
  - takes effect at the next call, not mid-batch;
  - H-10 holds.

### P9g — Live validation (paid tier — **ask Joshua which level first**) ✅ *(2026-11-12 — approved by Joshua; $0.0082 spent; three review rounds)*

> **Done.** `test/agents-live.test.ts` (P9c) and `test/agents-p9g-live.test.ts` (scenarios a–e) are
> recorded: 60 fixtures, all on `openai/gpt-4o-mini` plus `openai/gpt-4.1-nano` as the sibling. They replay free in
> `npm test`. There is **no skip gate**: a stale fixture fails loudly ("stale fixture … re-record (paid)"), so editing a
> tool description or the system prompt means re-recording, at about a cent. What the models did is in the 2026-11-12
> resume block; X-59 and X-60 came out of it.

**Also record P9c's Tier-1 fixture** (`test/agents-live.test.ts`, see the P9c re-cut).

A real tree on a cheap model: spawn on a same-key sibling config, a mid-task correction landing, a
child question routed to its parent, a cross-model switch mid-thread and back via fork, and a child
spawned in ask then loosened by its parent (`set_agent_mode`, P9f2). Record what
the models actually did with the tool descriptions.

## Phase 9 follow-ups — X-59, X-60, X-57 (planned 2026-11-19, run as the ratchet; plan reviewed in five rounds, R5 CLEAN) ✅ **all three shipped 2026-11-19**

Joshua asked for these three, **in this order**, through the ratchet (`pipelines/ratchet.md`). Each
slice has its own implementer, its own review loop and its own commit, and is pushed before the
next slice starts. **Next free ids at the start: D-100, X-61, H-26.** **Baseline: 1295 green across 90
test files** (2026-11-19, on `942a171`).

**Joshua's calls (2026-11-19):**
- X-57: picking the current row cancels a pending pick, with no new UI.
- Paid re-recording of the P9c/P9g live fixtures is approved for X-59 and X-60, capped at **$1
  in total** across the run. Expected spend is about 1¢ per re-record.

**The paid step (X-59, X-60).** Both slices change bytes that the recorded requests hash: tool
descriptions and tool results for X-59, notice text for X-60. So `test/agents-live.test.ts` and
`test/agents-p9g-live.test.ts` fail with "stale fixture" until they are re-recorded. A slice
cannot commit red, so each of these slices runs this way:
1. **Implement.** The implementer builds, adds Tier-0 tests, and runs `npm run build && npm test`.
   The *only* allowed failures are the stale-fixture misses in those two files. It lists them by
   test name.
2. **Review the code** in the normal loop, with the same allowance, until a round comes back CLEAN.
3. **The coordinator re-records.** Subagents never run the paid tier. The command is
   **one file per command**: `JLCODE_LIVE=1 npx vitest run test/agents-live.test.ts`, then the same for
   `test/agents-p9g-live.test.ts`. **Snapshot**
   `git status --porcelain --untracked-files=all test/fixtures/llm-cache` before each command (scoped
   to that path, because the tree holds Joshua's untracked files). A file's writes are only the entries
   added since its snapshot. Use that set for both spend and pre-retry deletion, so the second file never
   counts or deletes the first file's fixtures.
   - Spend is the sum of `usage.costUsd` over the new fixture files.
   - Running total is kept against the $1 cap.
   - A live run can fail on model nondeterminism (the assertions are weak properties). A failed run has already written its responses to the cache, so a plain re-run replays the same failure for $0.
   - So before a retry, delete the **untracked** fixtures that the failed file's command wrote, found by `git status` as above. Count their `costUsd` toward the cap anyway.
   - At most one retry per file per re-record. Two failures in a row → stop and report.
   - **Diagnose before retrying.** Read the failed run's recorded calls first. Retry only when the failure is model variance unrelated to the slice. If the slice's change steered the model wrong (e.g. a lenient match accepted a mistaken `model` and the child landed on the wrong config), that is a product finding: stop, report, and don't spend the retry.
4. **Prune orphans.** These are tracked fixtures that no test reads any more.
   - X-59 adds a test-helper-only switch to `test/helpers/live.ts`: `JLCODE_CACHE_LOG=<file>`. It appends one line per cache access, `hit|miss|write` and the address, through a wrapper around `LlmCache` in the helper. `src/` is untouched.
   - **Baseline first, per slice.** Before the slice's re-record, the coordinator takes two logged runs and saves the results:
     - a full `npm test`, giving the **baseline orphan set** (tracked fixtures that nothing reads);
     - `npx vitest run test/agents-live.test.ts test/agents-p9g-live.test.ts`, giving the **agent files' addresses**.
   - Which tree each baseline runs on:
     - **X-59:** `942a171` plus *only* the helper change. Before the X-59 implementer starts, the coordinator applies that change itself, so the baseline is free of product changes. It stays uncommitted and goes into X-59's commit.
     - **X-60:** the committed, re-recorded X-59 tree, re-taken at X-60's start.
   - The baseline is known to hold 4 orphans from `e6c09ca` (P6c Fable/BLUEJAY), plus one passing miss in `fable-live` case (b). That miss is **G-01**, whose grant is unspent.
   - After a re-record, take one more logged full `npm test`. It is the green check, and it gives "orphans now". Prune = (orphans now) − (baseline orphans). That set must be a subset of the two agent files' baseline addresses. If it is not, stop: it is a method bug, not a deletion.
   - **Never touch** the baseline orphans or G-01's fixtures. The 4 old orphans are filed as **H-26**, not pruned here.
5. **A final fresh reviewer runs on the re-recorded tree.** It checks that the suite is green and reads the new recordings
   for the slice's **success criterion** (below). Wording changes from this review cost another
   re-record. That is fine under the cap, but the reviewer should ask for one only on a real defect.

### X-59 — the model passes the wrong thing as `spawn_agent`'s `model` ✅ *(2026-11-19, D-100 — one code round CLEAN, recorded review CLEAN; re-record $0.0089)*

**Problem** (DECISIONS X-59): gpt-4o-mini passed `"default"` and once a raw slug (`openai/gpt-4.1-nano`),
where `pickConfig` (`src/session/agents.ts`) wants a config *name*. Each mistake cost a billed
recovery call.

**Build — be lenient where the meaning is unambiguous, and say so:**
- **A model id among same-key configs.** After name matching (exact, then case-insensitive, then config `id`, as `byName` does today) fails, try a case-insensitive `c.model` match among `same`.
  - Exactly one hit → use it.
  - Several, and one of them is the caller's own config (`c.id === session.config.id`, the identity `listModels` marks "(your own)") → use the caller's own.
  - Several otherwise → refuse, naming the matching config names ("… is the model of several configs: "A", "B" — pass one name").
- **"default" is *not* made lenient** (plan review R4). In P9g (a) the model was asked for the *other* config. Mapping "default" to its own config would silently hide that mistake, where today's refusal let it recover. Instead:
  - The descriptions stop using the word "default". The `model` parameter's `(default: your own)` becomes "omit it for your own model", and the `mode` parameter's `(default: your own mode)` becomes "omit it for your own mode", for one consistent wording.
  - A refused `"default"` (case-insensitive, with no config by that name) gets a specific refusal: `"default" is not a model config name — omit \`model\` to use your own model ("<own name>"), or pass one of: <allowed>.`
  - If the caller's own config is gone, the hint drops the `("<own name>")` part and keeps the `allowed` list.
  - The refusal costs one recovery call, as today. The D-row records why "default → own" was rejected: it would let P9g (a) hide a wrong pick.
- **Order:** same-key name match (today's `byName`) → same-key model-id match → the existing refusals: cross-key via `elsewhere`, which also matches by model id and reports the first match; then the "default" refusal; then not-found.
- **Cross-key.** A slug that matches only another key's config keeps the existing cross-key refusal. Extend `elsewhere` to match by model too, so the error stays specific.
- **Descriptions** (`src/tools/agent-tools.ts`). Leniency is announced **only** in the tool descriptions. `spawn_agent`'s success text (`Started sub-agent "…" on <name> (<model>)[ in <mode> mode].`) is unchanged. `test/agents.test.ts` asserts the exact cross-key sentence and the `- opus — … (your own)` row, so a format change updates those. `spawn_agent`'s `model` parameter and the sentence in its description say a config **name** from list_models is canonical, and an unambiguous model id also works. `list_models`'s description says the same. Keep them short.
  - `listModels()`'s output format may stay as it is. If the implementer changes it, it must be for clarity (name first, id labelled), not churn.
- **Tier-0 tests:** name, case-insensitive name, unique slug, ambiguous slug refused with names, ambiguous slug including own → own, "default" refused with the omit-it hint, a same-key config named "default" is picked, slug on another key → cross-key refusal, unknown → unchanged refusal.
- **`JLCODE_CACHE_LOG`** in `test/helpers/live.ts`, for the prune step above. It is test-only and has no product effect. The coordinator writes it before the implementer starts, as described above.
- **P9g scenario (a)'s assertion** `calls(b.root, "spawn_agent").some((a) => a.model?.toLowerCase() === "nano")` in `test/agents-p9g-live.test.ts` assumes a slug is refused and then retried as "nano". With a slug accepted, (a) would fail on re-record. Widen it to accept the name *or* the NANO slug. The existing `child.config.model === NANO` check stays as the outcome check.
- The ambiguous-model-id refusal lists **same-key** configs only.

**Success criterion for the recording:** in the new P9g recording, no `spawn_agent` call is
refused for a slug. A "default" refusal may still occur; record it if it does. Also update both
live files' header comments with the re-record date. If the model still sends a slug, it is accepted.

### X-60 — the finished notice makes the parent ask for results it already has ✅ *(2026-11-19, D-101 — three code rounds, R3 CLEAN; recorded review CLEAN; re-record $0.0029)*

**Problem** (DECISIONS X-60): `notifyParent` (`src/session/agents.ts`) always says "It does not send
its results on its own — ask it with send_message if you need them". In scenarios (a), (b) and (e)
the root then asked again, costing about 3 extra calls per tree.

**Build:**
- The coordinator counts the messages a child delivered to its parent **since its last notice**.
  - Count in `send`, after `deliver`, keyed on the **resolved target** (`target === sender.parent`). `resolve` also accepts the parent's *name*, so testing the string `"parent"` would miss those.
  - Keep the count on the in-memory member. It is reset when a notice goes out.
  - A child's `ask(to: parent)` question is not results and does not count.
  - Why "since its last notice", not "this turn": `settled` (and so the notice) fires only when no queued turn opened. A turn that drains straight into the next one therefore carries its count forward, and so do the H-17(b)/(c) paths that skip `settled`. The wording says exactly what is counted.
- **Exact notice text.** It is `[Sub-agent "<name>" <what><still>. <clause>]`. `<what>` and `<still>` are unchanged from today:
  - `<what>` is `has finished its turn and is idle`, `stopped on an error and is idle`, or `was stopped by the user`.
  - `<still>` is empty or ` (N of its own sub-agent(s) is/are still working)`.
- `<clause>` **replaces** today's "It does not send its results on its own — ask it with send_message if you need them." in **all three** outcomes:
  - sent 1: `It has sent you 1 message since its last notice, above.`
  - sent N≥2: `It has sent you N messages since its last notice, above.`
  - sent 0: `It has not sent you anything since its last notice — ask it with send_message if you need its results.`
- The clause always comes after `<still>`, so `agentCard`'s regexes in `web/src/agents.ts` keep parsing.
- The count resets on **every** notice, including a parked stopped one. `deliver` still writes that one into the parent's log, so "since its last notice" stays true.
- A restart loses the in-memory count, and so does a close and reopen (`revive` builds a fresh `Member`). That is acceptable: the notice falls back to the 0 case, which keeps today's ask-it hint. Note both in the D-row.
- `spawn_agent`'s description ("it does not send its results unless asked, so say in `task` what to report back with send_message, or ask it afterwards") stays true and stays as it is.
- **Tier-0 tests:** a notice after a child sent 0, 1 and 2 messages; reset between notices; the parent addressed **by name** counts; ask-to-parent not counted; a message to its own child not counted. (A sibling is unreachable through `resolve`, so there is nothing to test there.)

**Success criterion for the recording:** in scenarios (a), (b) and (e), the root sends no "please
provide/send the results" message to a child whose notice said it had sent messages.

### X-57 — a pending model pick can't be cancelled (UI, Tier-0 + peek, free) ✅ *(2026-11-19, D-102 — two code rounds, R2 CLEAN; peeked)*

**Joshua's call:** while a pick is pending, clicking the row the thread is already on cancels the pending pick.

**Build:**
- **Session.** Add a public `cancelPendingSwitch(): boolean` on `Session` (`src/session/session.ts`). It wraps `clearPendingSwitch` and is true when something was pending. It emits `model-switch-pending: null` as today.
- **Server.** Add `DELETE /session/:id/model/pending` (`src/server/server.ts`).
  - 200 with `stateOf(session)` plus `cancelled: boolean`.
  - It is not an error when nothing was pending. The pick may have landed already, and the answer must let the browser show that.
  - Calling `flushDurable` is harmless but unnecessary. `app.delete` has a precedent (`/conversation/:id`).
- **Browser** (`web/src/model-picker.ts`, `App.tsx`).
  - `planPick` returns `{kind: "cancel-pending"}` when the row is current **and** a pick is pending; plain `current` stays a no-op otherwise. Thread `pendingConfigId` into the plan.
  - On cancel-pending, send the DELETE and apply the returned state. If `cancelled` is false, that can mean the switch landed, was dropped with an error, or was cancelled in another tab.
    - Say "the switch had already happened" **only** when the browser's `inViewConfigId` *before* the click differed from the pending target and the returned one equals it. The pending target can already be the in-view row when the reader moved branches mid-turn; there the row shows no pending tag, only the title.
    - Otherwise say "nothing was pending any more".
  - While a pick is pending, the current row's title says clicking it cancels the pending switch.
- **D-91 amendment.** D-91 says "picking the current row is a no-op". Record that X-57 amends it in a new D-row. SPEC doesn't repeat the sentence (checked).
- **Tier-0 tests:** `planPick`'s cancel-pending; the DELETE route (pending → cancelled + event; nothing pending → `cancelled: false`; unknown session → 404); session `cancelPendingSwitch` leaves the queue and the turn alone; a pending pick cancelled → nothing lands at the idle point; **cap-blocked idle-but-pending** (`status` idle, `atIdlePoint` false): cancel returns true and nothing lands when the cap is raised; the notice helper's before/after rule, including target-already-in-view with nothing cancelled → "nothing was pending any more".
- **Peek** (VISUAL-LOG "X-57"): a busy thread, a pick shows `→ X · pending`, the current row is clicked and the suffix goes away, and when the turn ends the model is unchanged.

**Out of scope for all three:** H-24(c), the same cancel semantics for the *mode* toggle. It is noted as related, not built.

## Phase 10 — Background processes through the file tools (X-36, D-104; planned 2026-11-25, run as the ratchet) ✅ *(2026-11-26)*

Joshua designed this over nine questions on 2026-11-25. **D-104 is the spec**; SPEC §10/§26/§7 carry
the summary. Each slice has its own implementer, review loop and commit, and is pushed before the
next starts. **Next free ids at the start: D-105, X-62, H-30** (D-105, D-106, H-30 and H-31 taken during planning; next free **D-107, X-62, H-32**). **Baseline: 1346 green across 91 test
files** (2026-11-25, on `69cc25a` plus this plan).

**Joshua's calls (2026-11-25):** all of D-104; paid re-recording of whatever fixtures a slice
invalidates, **up to $5 in total** across the phase (grant **G-02**, TESTING.md), Fable included.
Subagents run on the session's default model (Fable is not available *as a Claude Code subagent*).

### Plan review R1 — folded in (binding on the slices below; where it and a slice's text differ, this wins)

**Must-fixes:**
1. **Close kills explicitly (P10a).** Today close kills tasks only through `session.stop("hard")` →
   `stopNow` → `tasks.killAll("stop")` (`AgentCoordinator.close`'s `!m` branch and `unload`). P10a adds
   `Session.disposeProcesses()`, called from both close paths after the stop. It kills every task
   with no background filter, marks the registry disposed (later appends are no-ops, so a late
   `data` event can't hit ENOENT and throw), closes the fds, and removes only that registry's own
   directories, swallowing errors. P10b's Stop change must not touch it; P10b tests that close and
   `close_agent` still kill a background task.
2. **Kill: `tree-kill` on Windows only (P10a; D-105).** `tree-kill` on POSIX walks `ps`/`pgrep`
   rather than the process group, races, misses reparented grandchildren, and its spawn has no
   `error` listener, so a host without `ps` crashes the server. POSIX keeps `detached: true` and the
   synchronous `process.kill(-pid)` group kill. win32 uses `tree-kill` (`taskkill /T /F`). Everyone
   gets `windowsHide: true`. Unit-test the platform branch with the platform mocked.
3. **`write_file(process:)` gating can't be bypassed (P10b).** `mode-gate.ts` decides from `args`, and
   ignored arguments would still steer it (`path: "x.md"` passes Plan mode; `command: "git status"`
   hits `PLAN_GIT_ALLOW` and auto-safe's allowlist). When `args.process` is set on `write_file`, check
   that **first**: deny in Ask and Plan, allow in Code; policy `read-only` deny, `manual` prompt,
   `auto-safe` **always prompt** (no allowlist), `full-auto` allow. Nothing consults `args.path` or
   `args.command` for it. Tier-0 tests for both bypass shapes. (`gate.ts` is only `AllowAllGate`.)
4. **Stop-killed processes don't start a turn (P10c).** A Stop never starts a turn (`notifyParent`'s
   `openTurn: false`; `deliver` parks while `stopping`). Notices for processes killed with reason
   `"stop"` are queued but parked (no `startNext`); they ride with the next turn. The person's
   per-task Kill, a timeout, and a natural exit wake as D-104 says. Tier-0 test: "Stop and kill
   processes" on an idle session leaves it idle with the notice queued.
5. **Prune baseline at slice start (paid step).** Before the implementer starts each paid slice, the
   coordinator takes the logged baseline **on the committed tree**: the full run's orphan set, plus
   the addresses of the files it expects to re-record (`agents-p9g-live`, `title-live`,
   `vision-live`). Prune set must be ⊆ those addresses, else stop (method bug).

**Gaps, with the answers:**
- **G1 Fence read/write (P10a).** `Sandbox` gains read-only roots and `resolve(input, access)`.
  `fenceEscapes` passes `tool.kind === "read" ? "read" : "write"`; read tools (`read_file`, `list_dir`,
  `grep`, `file_url`) resolve with "read"; `run_command`'s `cwd` is "write". `restoreRoots` leaves
  read-only roots alone.
- **G2 One owner (P10a).** A `ProcessStore` built in `runServe`, passed through
  `SessionFactoryDeps`. It owns the base (`processesDir` in `JlcodePaths`), the set of directories it
  owns, an unref'd 60 s heartbeat, and the startup sweep (before `listen`). **One heartbeat per
  `processes/<conversation-id>/`** (not per process), written at creation. The sweep treats a
  directory with no heartbeat as live if the directory's own mtime is under 10 minutes; it removes
  conversation directories it emptied. Close deletes only its own process directories, then `<conv>/`
  if empty. The registry's id comes from inside the Session (`this.conversation.id`); a sub-agent's
  is `root~agent`, so each child has its own directory, matching D-104's ownership.
- **G3 No data dir (P10a).** A Session built without a store (tests, direct `new Session`) uses a
  per-session `mkdtemp` under `os.tmpdir()`, **never** `resolvePaths()`.
- **G4 Memory flat (P10a).** Drop `InternalTask.output`; keep per-stream line counters in memory.
  The watchdog's 4 KB tail reads the end of `combined.log`.
- **G5 Reading logs (P10a).** The process path skips `classifyFile` (ANSI is not binary) and streams
  to find the window rather than reading a multi-GB file whole. A trailing `\n` ends a line rather
  than starting an empty one, so `offset: -1` is the last real line; same rule for files. `offset: 0`
  stays an error.
- **G6 Write ordering (P10a).** Synchronous `fs.writeSync` on open fds, so a read or result never
  precedes the bytes. Close fds before removing a directory (Windows EBUSY).
- **G7 Truncation note (P10a).** `MAX_OUTPUT` is bytes and can cut mid-line; the note's `offset` is
  the first line not shown in full. Untruncated foreground results stay byte-identical.
- **G8 Listing and notices are background-only (P10b/P10c; D-105).** Foreground tasks never appear in
  `list_dir(processes: true)` and never send a notice; their ids stay readable by `read_file`.
- **G9 Kill and stray paths (P10b).** `delete_file(process:)` is allowed in every mode and under every
  policy, with no approval. When `process` is set on `write_file`/`delete_file`, `fenceEscapes` and
  `preview` skip `path`.
- **G10 Stdin errors (P10b).** Handle `error`/EPIPE on `child.stdin` → "the process has closed its
  input". The registry gains `write` and `end` beside `kill`. (Every task already has a stdin pipe;
  a stdin-reading foreground command waits until the watchdog — correct, H-30 closed by D-106.)
- **G11 "Stop and kill processes" (P10b).** The hard scope plus processes, fanned down the subtree
  through `AgentCoordinator.stop` as Stop already is; a flag on `POST /session/:id/stop`.
- **G12 Notice bypasses the inbox (P10c).** `receive` persists to `store.inbox` and a reload
  re-queues it, with read calls for ids the new registry doesn't know. The process notice skips inbox
  recording (as the `mode` kind does via `setModeFromParent`), `from` is the process id, and it opens a
  turn only through `drainQueue`'s `admit` path.
- **G13 Stop item enabled when idle (P10c).** `StopControl` is disabled unless the session is
  working; "Stop and kill processes" must be enabled whenever the session or its subtree has a running
  background process.
- **G14 Old ids after restart (P10a).** The new registry is empty; `read_file(process: <old>)` returns
  the ordinary unknown-id error naming what is readable. The files stay readable by path until swept.
- **Small:** the watchdog arms on every `task-start`, so skip it with a `background` flag on
  `TaskView`; `pauseForApproval`'s preview context lacks `conversationId`; `run_command`'s close/error
  handlers report `[killed by …]` from the registry's reason, not the signal; the web's `agentCard`
  must handle the new `InboundMeta` kind. **P10c changes no hashed bytes** (no live test starts a
  background process) and should need no paid step; P10a and P10b will.

### Plan review R2 — folded in (binding; wins over R1 and the slice text where they differ)

**Must-fixes:**
1. **A disposed registry emits no notices (P10a/P10c).** `disposeProcesses` turns notice generation
   off **before** it kills, so a child's late `close` after `unload` can't push a notice into the
   unloaded session's queue (which `withInbox` would then turn into an inbox item on a quick reopen,
   pointing at deleted files). Every queue → inbox derivation (`withInbox`, the constructor's inbox →
   queue mapping) excludes the process-notice kind. Tier-0: close a child with a running background
   task, reopen it inside the writes-pending window, assert no process notice.
2. **Notices come from `finish` only, and Stop doesn't drop them (P10c).** The notice is emitted only
   from `finish` (the child's `close`), never from `kill`'s synchronous `task-update`. Hard Stop's
   queue clear (`stopNow`'s `dropInbound`, and `forceStoppedRest`) **keeps** process-notice entries:
   they report facts and ask nothing, so they are parked, not dropped. Tier-0: a background process
   exits mid-turn, a hard Stop lands before the next model call, the notice is still queued after.
3. **One line-count rule for live logs (P10a).** For process output, N counts **complete** lines
   only. A trailing partial line is shown, marked "(line N+1 still being written)", and the
   continuation offset points at it; once the process has ended it counts normally. Reads, footers,
   listings and negative offsets all use this rule (the in-memory counters count `\n`). Ordinary
   files keep G5's rule.

**Nits taken:**
- `reqInt` accepts `-?\d+`; `offset === 0` is the error (not `< 1`).
- `file_url` is **not** a read tool for logs (its route re-fences against the workspace and
  `classifyFile` refuses ANSI): drop it from G1.
- A write aimed inside `processes/` never offers "remember this root": skip `suggestedRoot`/`addRoot`
  for anything under `processesDir`.
- The read-only root is added by the **Session** (the factory's `Sandbox` exists before the
  conversation id is minted).
- Dispose deletes the heartbeat and drops the directory from the store's owned set, then removes
  `<conv>/` if empty.
- G3's temp dir is created on the first task and removed on dispose.
- `read_file`/`write_file`/`delete_file` drop `path` from `required` (and `list_dir` when
  `processes` is set), or models send junk paths.
- Read-classified MCP tools also read the process directory without a prompt — intended (D-104).
- G13's browser needs a field: `SubtreeSummary`/`stateOf` gain a running-background-process count.
- D-106 specifics: the shell tool's `close` still calls `handle.finish(code)` after an early resolve,
  discarding its content; `watchdogCheck` never re-arms a backgrounded task; the post-await
  `status !== "running"` check stays before backgrounding; the watchdog prompt text and
  `required: ["kill"]` change; the per-call `timeout` stays armed after backgrounding. No cached
  test reaches the watchdog, so D-106 costs nothing from G-02.
- H-27's post-turn title window can also let a parked Stop-killed notice open a turn; noted on H-27.

### Plan review R3 — folded in (binding; wins over R1/R2 and the slice text where they differ)

**Must-fixes:**
1. **"Parked" is a per-entry flag, and every drain respects it (P10c).** Before Phase 10 a hard Stop
   emptied the queue and code relies on that (`stopNow`'s "nothing held to drain"); with notices
   kept, `advance`'s tail (`applyPendingSwitch()` → `drainQueue`), `runLoop`'s final-exit drain,
   `switchModel`'s held drain and `afterRecovery` could open a paid turn on a kept notice. So:
   `QueuedMessage.parked`. It is set when a notice is queued for a process killed with reason
   `"stop"`, and `stopNow` sets it on **every** entry it keeps. `drainQueue` opens a turn only if at
   least one queued entry is **not** parked; `startNext`, `afterRecovery` and the held drain all go
   through it. Parked entries still ride the next turn the person or a real delivery opens
   (`openTurn`/`flushPendingUser`). Tier-0: a background process exits mid-turn, a model pick is
   pending, a hard Stop lands → the session ends idle, the notice is queued, no turn opened.
2. **P10b's watchdog test stops at the log.** It asserts the backgrounded task exited 0 with "got …"
   in its log. "The notice arrives after a watchdog background" moves to P10c's tests.

**Nits taken:**
- **Partial line, pinned:** the partial line shows only when the window reaches line N (N may be 0 —
  a `read -p "Name: "` prompt is all partial) and doesn't count toward `limit`; `offset: -k` counts
  complete lines; `offset: N+1` while running is legal and returns "no new lines yet · running"
  (not the files' past-the-end error), so a tail cursor can poll.
- `forceStoppedRest` never touches the queue; R2's mention of it is void. The only clear is `stopNow`.
- `stopNow` emits the **kept** entries in its `queue` event (else the browser's next text-keyed
  `setQueue` drops them); `dropInbound` gets only the dropped subset; `setQueue`'s `dropInbound` skips
  the process kind (no `inbox-dropped` records for ids never recorded; D-101's handler untouched).
- **"Stop and kill processes" on an idle pane** kills the processes and fans that down the subtree,
  **without** the hard `stopNow` queue clear (which would drop parked todo nudges or a message held
  for a missing model). While a turn runs, it is the hard Stop plus the kill.
- `KillReason` gains `"agent"` for `delete_file(process:)`; `finish` suppresses the notice for it.
- **Background tasks end on `exit`:** a `cmd &` whose daemon keeps the pipe open never fires `close`.
  For background tasks, `finish` runs on `exit` and the fds close after the streams drain or a short
  grace. Foreground keeps today's `close` behaviour (filed as **H-31**, not changed here).

### Plan review R4 — folded in (binding; wins over R1–R3 and the slice text where they differ)

**Must-fixes:**
1. **Wake ignores parking (P10c).** A parked notice has `inbound`, so `restState` reads "owes-reply" and
   the rest UI offers Wake; `Session.wake` then calls `drainQueue({ admitted: true, woken: true })`.
   `drainQueue({ woken: true })` **ignores the parked gate**: Wake is an explicit act by the person or the
   root. `restState` stays as is. Tier-0: a Stop-killed notice leaves an idle session "owes-reply"; Wake
   opens one turn that carries it.
2. **A background task's end waits for its output, then seals (P10a/P10c).** On `exit`, wait for both
   streams' `end`, capped at a short grace (about 1–2 s); only then run `finish` (status, line counts,
   notice). After the grace the task's sink is **sealed**: every append for that task is a no-op, its
   listeners are detached and `child.stdout`/`child.stderr` `destroy()`ed, and only then are its fds
   closed. (A daemon's late `data` would otherwise `writeSync` to a closed fd — EBADF thrown in a stream
   handler crashes the server — or to a reused fd, corrupting another file.) Tier-0:
   `sh -c 'echo last; (sleep 5; echo late) &'` in the background → "last" is in the log before the
   notice, "late" is never written, nothing throws.

**Nits taken:**
- R3's test needs a branch whose model is **missing** (`applyPendingSwitch()` returns `held` only for
  `queue.length > 0 && modelMissing`), or it passes without the flag.
- "Stop and kill processes" fans down and **each session decides by its own status**: running → hard
  Stop plus kill; idle → kill only.
- G13 is outdated: `StopControl`'s `active` already includes `slice.tasks.length > 0`. P10c leaves
  background tasks **out** of plain Stop's `active` and enables only the new item for them.
- D-106's flipped task was started with foreground handling: attach both `exit` and `close` listeners
  and choose by the task's `background` flag when the event fires.
- The "was stopped" child notice (`deliver(..., { openTurn: false })`) gets `parked` too, so
  `afterRecovery` can't open a paid turn on it (pre-existing; the flag lands in P10c, so fix it there).

### Plan review R5 — folded in (binding; wins over R1–R4 and the slice text where they differ)

R4 and R5 both found defects in *how a task ends*. Rather than patch each path, the end of a task is
**one lifecycle in `TaskRegistry`**, and every path calls into it:

- **States:** `running` → (`exited`: the child's `exit` has fired) → `ending` (draining, grace timer
  armed) → `finished` (status, counts and notice done) → `sealed` (appends are no-ops, listeners
  detached, streams `destroy()`ed, fds closed and the handles cleared). Each step is guarded by its
  flag and **idempotent**; nothing outside the registry closes an fd or deletes a directory.
- **Entry points:** the child's `exit` and `close` events (both always attached; record `exited` on
  `exit`), the grace timer (`unref()`'d), D-106's flip, `disposeProcesses`, and the foreground
  path. `close` for a foreground task runs finish → seal. `exit` for a background task arms the
  drain-with-grace, which then runs finish → seal. **A flip to background on a child that has already
  exited** (`exited` set, or `child.exitCode`/`signalCode` non-null — H-31's `cmd &` is the likely
  case) starts the background end sequence at once. Tier-0: foreground `sh -c 'echo x; sleep 30 &'`,
  watchdog answers background → the task ends, exit 0 (the notice assertion is P10c's).
- **Dispose** seals every task and clears every pending grace timer; a grace or `close` arriving after
  dispose touches no fd and no directory. Tier-0: dispose during the grace window, let the grace
  expire → nothing throws, `closeSync` is called once per fd (spy on it).
- **Dispose kills tasks that have exited but not finished** (still in their grace): that re-signals
  the group and takes down a lingering daemon. Intended; comment it.
- **The per-call `timeout` timer is cleared at `finished`**, whichever path got there (today only
  `close` clears it).
- **"Stop and kill processes" on an idle pane kills with reason `"stop"`**, so its notices are parked.
- **Wording:** when every queued inbound entry is parked, `describeStatus` and the web's `agentCard`/
  rest dot say "has process notices waiting" instead of "owes a reply", so a pane the person just
  stopped doesn't invite the Wake they declined. Wake still works on it (R4).

### Plan review R6 — folded in (binding; wins over R1–R5 and the slice text where they differ)

**Must-fix — `close` always ends a task.** A spawn failure (`cwd` gone after the fence check, EMFILE
now that each task opens three log fds) emits `error` then `close(-2)` and **never `exit`**, with `pid`
undefined. So: **`close` runs finish → seal in any state, for either flag** (it means every stdio
stream is closed and the child is gone or never started). `error` with no prior `exit` records
"failed to start: <message>" as the outcome; the read footer and the notice show that instead of
"exited -2". Tier-0: `run_command(background: true)` with spawn failing (mock, or a `cwd` removed
after the fence check) → the task is ended (not running) in `list_dir(processes: true)`, every fd is
closed once, and (P10c) a "failed to start" notice is queued.

**Nits taken — the lifecycle, pinned:**
- **Signature:** `TaskRegistry.start(command, child, kill, { background, timeoutMs })` — the registry
  owns the `ChildProcess`, its `exit`/`close`/`error` listeners and the per-call timeout timer (so
  "cleared at finished, whichever path" is possible).
- **Seal detaches only the registry's `data`/`end` listeners on stdout/stderr.** The child's
  `exit`/`close` listeners — `run_command`'s included — stay until `close` fires, so a Stop-killed
  foreground task that is disposed before its `close` still resolves its call (and `settleStopped`
  still writes the tool result).
- **Dispose runs finish (notices already off) then seal**, so `task-end` fires, `disarmWatchdog` runs
  and the timeout timer clears. Dispose kills with reason `"stop"`.
- **A kill after the child exited keeps the recorded exit as the outcome** (re-signal the group for a
  lingering daemon, but a clean `exit 0` isn't relabelled "killed"). `write_file(process:)` treats an
  exited child as ended (error) rather than waiting for EPIPE.
- **The grace doesn't wait when the streams already ended** (track `end` flags from spawn, or
  `readableEnded`); it only caps a drain that is still open.
- **Record the signal at `exit` too**, so an OOM-killed process reads "killed by SIGKILL", not
  "exited null".
- **Names:** `TaskView.status` stays `"running"` until finish (`kill`, `list()` and `watchdogCheck`
  rely on it); the internal "child has exited" flag is called `childExited`, not `exited`.
- **Wording seam:** the "owes a reply" label is `agentStatus` in `web/src/agents.ts` (not `agentCard`),
  read from the `queue` slice once `QueuedMessage` has `parked`; server-side it is `describeStatus` in
  `src/session/agents.ts`.

### Plan review R7 — **CLEAN** (2026-11-25). Notes for the implementer (settle in code):
- Open the three log fds **before** `spawn` (or catch an `openSync` throw in `start`, kill the group and
  return "failed to start"): an EMFILE there is a synchronous throw, not an `error`/`close` event.
- Detect "failed to start" by `child.pid === undefined`, not "`error` before `exit`" (`ChildProcess.kill`
  can raise `error` too).
- `ToolContext.tasks` is optional (`test/shell-tool.test.ts` runs a timeout with `tasks: undefined`):
  keep `runCommandTool`'s own timer/`timedOut` fallback for that path, or drop the bare path and update
  that test deliberately.
- `options.tasks` injection: once the registry needs a conversation id and a directory, build it
  inside the Session (or give an injected one a dir-binding call).
- `TaskView` gains a signal field and a "failed to start" outcome for the footer, listing and notice.

### P10a — process output on disk, and reading it ✅ *(2026-11-26, D-107 — code R1/R2 CLEAN, re-record $0.037)*

- **Store.** `TaskRegistry` (`src/tools/task-registry.ts`) writes each task's output to
  `<data dir>/processes/<conversation-id>/<process-id>/{combined,stdout,stderr}.log` as it arrives,
  instead of only the in-memory string. Every task gets one, foreground included. The registry needs
  the owning session (thread) and conversation; find the right seam (the session constructs tool
  contexts). Each thread sees only its own tasks.
- **Heartbeat and sweep.** The server touches a heartbeat file in each process directory it owns
  about once a minute. At startup it deletes process directories whose heartbeat is older than 10
  minutes and nothing else. Timestamps only, no PIDs.
- **Close deletes.** Closing a thread (including `close_agent`'s subtree close) kills that thread's
  tasks — check what happens today — and deletes their output directories.
- **`read_file(process: id, stream?)`.** `path` is not needed when `process` is set. Combined by default.
  `offset`/`limit` as for files; it reports "lines A–B of N so far · running" (or "· exited 0",
  "· killed"). An unknown or another thread's id is an error naming what *is* readable.
- **Negative `offset` for every `read_file`**, files included: `-N` starts N lines from the end;
  `limit` still counts forward. Past the start clamps to line 1 rather than erroring (decide and test).
- **Foreground truncation carries the id.** `run_command`'s cap note names the process and the
  `read_file(process:, offset:)` call that reads the rest.
- **Fence.** Read-only access to the conversation's own `processes/<conversation-id>/` by path, with no
  out-of-fence prompt. Writes there and other conversations' directories stay fenced.
- **Cross-platform kill.** Replace `killGroup`'s negative-PID kill with the `tree-kill` package
  (D-45), and spawn with `windowsHide: true`. Untestable on Windows here: unit-test the call shape
  with the platform mocked, and say so in the report.
- **Tests:** Tier-0 for the store, the sweep (two fake owners, one stale), the read paths, negative
  offsets on files, the fence exception, truncation id. The definitions change, so expect the
  cached-live misses below.

### P10b — background launch, write, kill, list ✅ *(2026-11-26, D-108 — code R1 FIX → R2 CLEAN, re-record $0.042)*

- **`run_command(background: true)`** returns at once: the id, the command, and the exact calls —
  `read_file(process: "…")`, `write_file(process: "…", content: "…")`, `delete_file(process: "…")`.
  No watchdog for background tasks (the D-34 watchdog keeps foreground). The per-call `timeout`
  still applies.
- **`write_file(process: id, content, close?)`** appends exactly `content` to stdin; other arguments are
  ignored except `close: true` (EOF). **Gated as `run_command`** — mode and approval — not as a file
  write; get this right in `mode-gate.ts` / `gate.ts` and the approval card (the card should read
  as stdin to a process, not a file write). Writing to an ended process is an error. Background
  tasks need a stdin pipe; foreground stays as today.
- **`delete_file(process: id)`** kills the tree (through P10a's kill). No approval. Its result says
  how the process ended.
- **`list_dir(processes: true)`** (`path` optional then): the one-line how-to, then id · command ·
  running/ended (exit) · runtime · lines per stream. An ended process appears in exactly one listing,
  then drops off (still readable). Track "shown" per process.
- **The watchdog can background a command (D-106).** `decide_kill` gains `action: "kill" | "keep" |
  "background"` (bare `kill: true/false` still works). "background" resolves the pending `run_command`
  call at once with the background-launch text (id + calls, "moved to the background after N min"),
  flips the task to background (listed, notice on exit, watchdog off), and leaves the process and its
  files untouched. The registry needs a way to hand a running foreground task over and let
  `run_command`'s promise resolve early; the later `close` must not try to resolve it again. Tier-0
  tests: background via the watchdog, then `write_file(process:)` feeds a stdin-waiting command
  (e.g. `read x; echo got $x`) to completion: exit 0 and "got …" in its log (the notice is P10c's).
- **Stop.** Stop no longer kills background tasks; foreground still dies. Add a server action for
  "Stop and kill processes" (the browser item is P10c).
- **Tool descriptions** state all of this briefly, so a model that has never seen it can use it.
- **Tests:** Tier-0 for each path, gating included (ask mode, manual approval). Fake-driver commands
  for the peek in P10c (`bg:`, `stdin:` or similar).

### P10c — the completion notice and the browser ✅ *(2026-11-26, D-109 — code R1 CLEAN → R2 FIX → R3 CLEAN, no re-record)*

- **Notice.** A background process that exits on its own, or is killed by the person, a timeout or
  "Stop and kill processes", queues an inbound entry like a sub-agent's (D-88, a new `InboundMeta`
  kind) that wakes an idle agent and is read at the next model call mid-turn (D-52). It says how it
  ended, the runtime, and the read calls. None when the agent killed it with `delete_file`.
- **Browser.** The notice renders as a card (P9e style). The background tasks panel shows the
  process id and marks background ones; its Kill already works and must produce a notice. Stop's
  dropdown gains "Stop and kill processes". **Peek it** (VISUAL-LOG), on the reviewer's own ports.
- **README:** if how a user drives JLCode changed (it did: the Stop dropdown), update it.

### The paid step (every slice that changes hashed bytes)

Same method as Phase 9 follow-ups (above), adapted:
1. The implementer's only allowed failures are cached-live misses ("live-cache MISS with
   JLCODE_LIVE unset"), listed by test name.
2. Review until CLEAN with that allowance.
3. **The coordinator re-records**, one file per command (`JLCODE_LIVE=1 npx vitest run <file>`),
   snapshotting `git status --porcelain --untracked-files=all test/fixtures/llm-cache` before each.
   Spend = sum of `usage.costUsd` over the new fixtures, kept against G-02's $5. One retry per file,
   only after reading the failed recording shows plain model variance; a slice-caused steer is a
   product finding — stop and report.
4. **Prune** the orphans this slice created: the before/after orphan-set diff with `JLCODE_CACHE_LOG`
   (H-29's script doesn't exist yet). Never touch H-26's four old orphans or G-01's fixtures.
5. A fresh reviewer checks the re-recorded tree is green and the recordings still show the behaviour
   each test is for.

## X-53 — prompt-cache TTL as a model-config option, default 1 hour (D-112; run as the ratchet, one slice)

Joshua, 2026-12-03: *"Add it as a configuration option where not supplied defaults to 1 hour. Implement this with
the ratchet."* The evidence is D-112 (live probes + offline replay in `harness/cache-ttl/`): always-1h beat every
adaptive rule, including one with perfect foresight. So: **a fixed per-config setting, no adaptive logic.**

**Baseline:** `npm run build && npm test` → 1505 green (2026-12-03). **Next free ids:** D-113, X-64, H-34.
**Stop point:** the slice committed and pushed. No paid tier inside the slice.

### X-53a — the setting, the wire, the usage field (Tier-0) ✅ *(2026-12-03, D-113 — R1 CLEAN; 1517 green; no re-record)*
1. **The field.** `cacheTtl?: "5m" | "1h"` on a model config (`src/config/types.ts`). **Absent means `"1h"`.**
   Registered in the field registry (`src/config/fields.ts`) with a plain-language explanation (what it trades:
   1h writes cost 2× base input vs 1.25×, and survive pauses up to an hour; no effect on non-Claude models), in the
   advanced group, so the X-62 manager dialog and every other registry-driven surface (e.g. `config set`, if the
   registry drives it) get it without bespoke code. Invalid values are refused the way the registry refuses others.
2. **The plumbing.** The effective config's TTL reaches the wire through the request the client is handed. It must
   **not** enter `requestSignature` (`src/llm/cache.ts`) — it cannot change the model's output, and D-24's recorded
   responses must stay valid — and must **not** leak onto the wire as an unknown top-level field when the client
   spreads the request into the body. Every call that re-sends a thread's prefix (main turns, sub-agent turns under
   their own config, compaction, any side call that shares the prefix) uses that thread's TTL: a 1h lookup does
   **not** match a 5m entry (D-112, measured), so mixing them on one prefix forfeits the cache. A call with no
   config to consult uses the default, 1h.
3. **The wire** (`src/llm/cache-breakpoints.ts`). `"1h"` → every marker is `{"type":"ephemeral","ttl":"1h"}`.
   `"5m"` → `{"type":"ephemeral"}`, **byte-identical to today**. One TTL per request (Anthropic requires 1h markers
   before 5m ones; a single TTL satisfies it by construction). Non-Anthropic models: unchanged — no markers.
4. **Usage.** Parse `prompt_tokens_details.cache_write_tokens` (`mapUsage`, `src/llm/stream.ts`) into `Usage` and
   persist it with the entry beside `cachedTokens`. Spend still prefers OpenRouter's `cost`; the fallback pricer is
   out of scope (note it if it is now wrong).
5. **Tests (Tier-0):** both TTLs on the wire; absent → 1h; 5m byte-identical to the pre-change output; non-Anthropic
   untouched; TTL absent from `requestSignature` and from the top level of the body; the registry entry (and the
   manager's coverage guard, if any); `cache_write_tokens` parsed and persisted; a sub-agent / compaction path uses
   its thread's TTL.
6. **Docs:** SPEC/ARCHITECTURE wherever prompt caching (D-26) is described; nothing in README unless how Joshua
   runs JLCode changed.

## X-18 + X-66 — copy a reply's markdown; live threads survive a restart (run as the ratchet, two slices)

Joshua, 2026-12-03: *"go ahead with X-18 then X-66"*, then *"Use the ratchet"*. X-50(1) (every view writes
the URL, a pasted link opens a peek) pairs with X-66 but is **not** in scope; it is next in line.

**Baseline:** `npm run build && npm test` → 1517 green (2026-12-03). **Next free ids:** D-114, X-67, H-34.
**Stop point:** both slices committed and pushed. No paid tier: both are Tier-0 + a peek.

### X-18a — copy a reply's markdown source (UI, Tier-0 + peek) ✅ *(2026-12-03 — R1 CLEAN; 1529 green)*
1. A **copy** button in an assistant reply's `.msg-tools` row, beside the 🔊, shown when there is reply
   text. *Built:* gated on `entry.text.trim()`, not the 🔊's `plainText` check, so a reply that is only
   markdown punctuation (`---`) still offers 📋 — its source is still worth copying. It copies **`entry.text`, the raw markdown source**, never the rendered
   HTML or `innerText`. That is the whole point: selecting the rendered reply loses the markdown.
2. `navigator.clipboard.writeText`, with a fallback for a non-secure context (D-40 `serve` on a LAN address
   over plain http has no `navigator.clipboard`): a hidden textarea + `document.execCommand("copy")`. Brief
   visible confirmation on the button (e.g. ✓ for ~1.5 s); a failure says so rather than looking copied.
3. Reasoning notes are out of scope (the row asks for the reply). Streaming replies are out of scope: the
   button sits on the settled entry, like the 🔊.
4. Tests (Tier-0): the button exists only with reply text; it hands `entry.text` verbatim (markdown intact,
   e.g. `**bold**`, a fenced block) to the clipboard; the fallback path. Peek it, VISUAL-LOG entry.

### X-66a — root threads remember open/closed; boot reopens the open ones (server + peek) ✅ *(2026-12-03, D-114 — R1 FIX (marks crossed folders) → R2 CLEAN; 1543 green)*
Spec: the X-66 row in DECISIONS (Joshua's answers b, c, d and *sub-agents follow their parent*).
1. **A persisted open/closed mark on root threads**, written at the moment it changes, never at shutdown
   (it must survive a crash): **open** when a root is created or materialized (`materialize`, history open,
   a peek's first send), **closed** when it is x'd (`POST /session/:id/close` on a root). Newest wins.
   Prefer somewhere boot can read **without loading every tree** (the store's index already carries
   per-conversation records); the implementer picks and records it as **D-114**.
2. **Migration:** a root with no mark counts as **closed**. Nothing run before this change reappears.
3. **At boot (`serve`)**: reopen every root whose mark is open **and** whose `workingDir` is the folder
   `serve` was started in, at rest, through the same path as `materialize` (its open sub-agents come with
   it; nothing auto-starts, P9f/D-96). **Eager is the default call** (simpler: no dormant roster state,
   so no new path to the D-85a focus bug); it runs so that it **never blocks or fails boot**: each thread
   in its own try/catch, a thread that won't load (missing/corrupt file, missing model config — D-111
   placeholder rules apply) is logged and left in history, and its mark is left alone. If the implementer
   finds eager genuinely costly, lazy is allowed by Joshua, but then it must obey D-85a (never focus a
   session whose descriptor hasn't landed).
4. **Sub-agents follow their parent:** no change to their own closed flags; x-ing a root takes the subtree
   out of live (already true), reopening it brings back its open agents (already true via `loadTree`).
5. Tests (Tier-0): mark written on create/open/close; absent mark = closed; boot reopens only open roots
   of this folder; a broken thread doesn't stop the others or boot; a root's open sub-agents return and
   closed ones don't; a "crash" (no clean shutdown) still restores. **Peek after a real restart**: start,
   make two threads, x one, restart `serve`, see the other under live, open it, send to it — no bounce
   into an invalid state (Joshua's report on X-66 c). VISUAL-LOG entry.
6. Docs: SPEC/ARCHITECTURE where the live roster and closing are described; README only if how Joshua
   drives JLCode changed (it likely deserves one line: live threads survive a restart).

## X-50(1) — the URL names the conversation; a pasted link opens it (run as the ratchet, one slice)

Joshua, 2026-12-03: *"go ahead with X-50(1) with the ratchet"*. Spec: the X-50 row in DECISIONS, including the
2026-12-03 widening, and D-85a's rule (never hand the pane to a session whose descriptor has not landed).
**Baseline:** `npm run build && npm test` → 1543 green (2026-12-03). **Next free ids:** D-115, X-67, H-37.
**Stop point:** the slice committed and pushed. No paid tier: Tier-0 + a peek.

### X-50(1)a — every view writes a conversation link; a link opens its conversation, live or not (UI, Tier-0 + peek) ✅ *(2026-12-03, D-115 — R1–R4 FIX (four variants of "a restart lands on another thread silently") → R5 CLEAN; 1587 green)*
1. **The URL carries the conversation, not the session.** Whatever the main pane shows writes it: focusing a live
   session writes that session's conversation id; opening a history peek (a sub-agent's included, `root~agent`)
   writes the peeked id. Today only `focus()` writes, and it writes the session id, so a peek leaves the previous
   thread's link in the bar. A live session with no conversation yet (fresh, nothing sent) writes what it can
   until it has one, then updates. The builder picks the parameter name (e.g. `?c=`) and records it.
2. **Load resolves the link.** A live session already on that conversation → focus it. Otherwise → open a **peek**
   of it, read-only until the first send makes it live (the existing `promotePeek` path, so D-85a's descriptor
   rule holds). A sub-agent id peeks the agent, like clicking it in history. The thread need not be in this
   folder's history list or loaded in the rail; it needs a row to peek, so build one from what the server returns
   (`GET /conversation/:id`, or a small server addition if that is not enough — say which).
3. **A miss says so.** A link to a conversation that cannot be loaded (deleted, never existed) shows a visible
   notice and falls back; it never silently opens a different thread. Same for an old `?session=` link: honour it
   when it still names a live session, otherwise say it is gone rather than land on `sessions[0]`.
4. **X-66 pairing:** after a restart the reopened roots are new sessions on the same conversations, so a link
   taken before the restart lands on the live thread. Check it.
5. **Tests (Tier-0):** the resolution logic as a pure function (live match, peek, sub-agent, miss, legacy
   `?session=` hit and miss); the URL written on focus, on peek, and when a fresh session gains a conversation.
   **Peek** in a real browser: a history click updates the bar; pasting that URL into a fresh tab opens the peek;
   sending from it goes live; a bogus id shows the notice. VISUAL-LOG entry.

## X-69 — waiting on output, from a background process or a file (run as the ratchet, three slices)

Joshua, 2026-12-17: *"Build it with the ratchet."* Split confirmed by Joshua (a/b/c below). **Spec:** DECISIONS
"X-69 — waiting on output, for processes and files: settled design (2026-12-17)", the X-69 backlog row, and the
D-104…D-109 rules it refines (process reads, footers, notices). **Baseline:** `npm run build && npm test` → 1628 green
(2026-12-17). **Next free ids:** D-118, X-70, H-44. **Stop point:** all three slices committed and pushed. No paid tier:
Tier-0 + a peek for (c).

### X-69a — waits on a background process (Tier-0) ✅ *(2026-12-17, D-119 — R1–R6 FIX (four rounds on lines still being written, settled by the continuation rule) → R7 CLEAN; 1703 green; live fixtures re-recorded $0.0745)*
`read_file(process:)` gains `wait` (seconds or `"forever"`, no cap), `until`, `iuntil`. Every end cause in the design's
table that applies to processes (match, new output, process ended, timed out, inbound message — named in the result —
and Stop), the start-point defaults (bare wait = after the current end; a pattern = from line 1; a negative offset
resolved once), a pattern without `wait` = `wait: 0`, per-line matching on ANSI-stripped text including the partial
line, the window ending at the match (`limit` = lines ending at it; head dropped over budget), the burst settle, the
no-match footer (never the whole log), a wait that saw its process end replacing that process's completion notice, the
skipped-lines note per process and stream, every refusal in the design's table, and the tool description. Includes
the plumbing a tool needs to be interrupted by Stop and by an inbound message (there is none today: `ToolContext` has
no signal). `path:` waits are refused in this slice with a clear "not yet" error that (b) removes.

### X-69b — waits on a file being appended to (Tier-0) ✅ *(2026-12-18, D-120 — R1–R4 FIX (plain reads of a followed file, the agent's own edits, a cut UTF-8 character) → R5 CLEAN; 1759 green; live fixtures re-recorded ≈$0.084)*
The design's *Files* section: waits on `path:`, waiting for a file to appear (fence re-checked when it does),
truncation / replacement (inode, shrink, end fingerprint) / deletion ending the wait, binary refused at start and on
appearance, the complete-lines rule in wait mode with unchanged non-wait reads, streaming reads sharing
`process-read.ts`'s scan (remembering the last byte position), `stream` with `path` refused, and the skipped-lines
note for files once waited on. Reuses (a)'s interrupt plumbing and result wording.

### X-69c — the pane shows an active wait (UI, Tier-0 + peek) ✅ *(2026-12-18, D-121 — R1 FIX (Stop disabled during any tool round, fixed at the root) → R2 FIX (a false "looks hung" flash after a long tool round) → R3 CLEAN; 1794 green; peeked, VISUAL-LOG)*
While a wait lasts, the pane's status line says what is being waited on, the pattern and for how long ("waiting on p3
for /listening on/i · 2m", "waiting on logs/app.log for new lines · 40s", "waiting for report.json to appear · 12s").
Uncluttered: the status line, not a new panel. Peek in a real browser; VISUAL-LOG entry.

## X-05 — the Cloudflare fleet proxy (designed 2026-12-20, D-122; nothing built)

**Spec:** SPEC §18 and D-122 (a)–(l). **Next free ids at design time:** D-123, X-70, H-50 (X-70 then taken by agent adapters: next D-123, X-71, H-50). Slices in order; each
leaves something that runs. (a) and (b) are main-app work at the free tiers; (c)–(d) live in `proxy/` and test
locally against the Workers runtime (Miniflare / `@cloudflare/vitest-plugin`, still no network, still free).
**Deploying** needs Joshua's Cloudflare account and a GitHub OAuth app he registers — his step, with a written
checklist from (c).

**Run as the ratchet** (Joshua, 2026-12-20), **slice 0 first: the plan itself.** **Stop point:** X-05d committed
and pushed; deploying (outward-facing) and X-05e are not in the run. Free tiers only.

### X-05·0 — the plan: a settled design, reviewed until clean (docs only) ✅ *(2026-12-21 — R1–R8 FIX → R9 CLEAN; docs only; D-123)*
An implementer turns D-122 + SPEC §18 into **DECISIONS "X-05 — fleet proxy: settled design"**, concrete enough that
(a)–(d) need no design calls of their own: the inventory of every root-absolute URL/cookie/link in the main app
(from the code, not memory); the wire protocol between connector and DO (or the library chosen for it, with why);
the proxy's routes (sign-in, OAuth callback, pairing start/poll/approve, `/i/<instanceId>/…`, fleet page, rename,
revoke); the DO's SQLite schema; the status summary's shape; the pairing flow step by step; the connector's
lifecycle (connect, reconnect, cancel, batching, chunking); security of many instances framed under one origin
(cookies, CSRF, clickjacking, token handling); the free-tier budget arithmetic; how each slice is tested without
network or a paid tier. It may sharpen the slice texts below; it must not contradict D-122 without flagging it.
Fresh reviewers check it against the code and Cloudflare's docs until a round is CLEAN.

### X-05a — JLCode serves under any path prefix (main app, Tier-0 + peek) ✅ *(2026-12-22, D-124 — R1 CLEAN; 1825 green; peeked, VISUAL-LOG)*
Per DECISIONS "X-05 — fleet proxy: settled design" §1 (the inventory is there, file + symbol): every URL the web
client and server hand out becomes document-relative — `fetch`/`EventSource` in `web/src/api.ts`, Vite `base: "./"`,
the favicon, `attachmentUrl`, a `renderMarkdown` hook that makes root-absolute `href`/`src` in agent output relative
(minted `file_url` links D-118 and old ones alike), the auth guard's one-hit redirect and login page, the cookie with
no `Path` and the login route at `POST /login`; `/assets/*` misses 404 instead of the SPA fallback; `CSP: sandbox` on
file and attachment responses; an SSE `: keepalive` comment after 25 s idle on both event streams; the D-115
`replaceState` wrapped in `try/catch`; the event bus (`openBus`, and `openEvents` where used) **re-opened when
`readyState === CLOSED`** with backoff (1 s doubling to 30 s, jitter, reset on open) — browsers never retry an
`EventSource` that got an HTTP error, so an offline instance's `502` would otherwise kill the bus until a manual
reload (the unused `openEvents` is converted or deleted, never blindly re-opened); `<a download>` stripped by the
markdown hook. The server never learns its prefix. Tests: a source scan + a prefix-stripping test proxy (`/x/y/` → the app, `/x/y` → redirect)
that records escapes, which must be zero, plus the bus re-open (backoff unit test; `502` then `200` through the
proxy); `peek up --prefix /x/y/` for a real-browser look. Useful on its own: a
self-hoster or a service rarely gives JLCode its own domain.

### X-05b — instance identity, pairing and the connector (main app, Tier-0 against a fake relay) ✅ *(2026-12-22, D-125 — R1 CLEAN; 1893 green)*
Per the settled design §2, §6–§8. The library search is done (custom framing, §2): `src/fleet/protocol.ts` (the
codec, dependency-free, shared with `proxy/`), `src/fleet/connector.ts` on `ws`, the status summary from
`manager.subscribe()`, `jlcode fleet pair <url>` / `fleet unpair` / `fleet` (device-code shape; `Config.fleet` in the
config store, carried by `normalize`), an instance id per (machine, workspace), `serve --fleet` and `--name`.
Requests answered by `app.fetch(req, {[RELAYED]: true})`; streamed bodies with 50 ms coalescing, 256 KiB chunks and a
1 MiB credit window; cancel; keepalive; backoff and stop conditions. Settled calls: relayed requests skip an outward
`serve`'s password guard; a reconnect carries a per-process nonce (`X-JLCode-Process`) so a blip replaces its own
old socket, while a second `serve` of the same workspace gets 409, stays local and retries every 60 s. Tests
against a fake relay (`ws` server speaking the codec), §11.

### X-05c — the relay: Worker + a Durable Object per person (`proxy/`, local Workers runtime) ✅ *(2026-12-22, D-126 — R1–R2 FIX → R3 CLEAN; root 1894 + proxy 109 green; interop with the real connector through wrangler dev)*
Per the settled design §2–§5, §9–§10, §12. `proxy/` with its own `package.json` and `wrangler.jsonc`: the Worker
(route, cookie check, Origin check, GitHub OAuth via `arctic` limited to the required `ALLOWED_GITHUB_IDS`), the `Person` DO (SQLite roster, hibernatable machine
and browser sockets, relay of `/i/<instanceId>/<pass>/…` authorized by the per-instance pass and never the cookie,
every relay response sandboxed (`CSP: sandbox` without `allow-same-origin`) with CORS for the opaque origin, a
response-header **allowlist** (no `Clear-Site-Data`/`NEL`/`Set-Cookie` from a machine) and credit, sign-out-everywhere
cutting live sockets and streams, cancel via the relay stream's `cancel()` or a 60 s stalled reader, dead machine
sockets treated as absent (60 s liveness alarm; a liveness-gated head check — never a response timeout, turns take
minutes), validation of machine-supplied text,
SSE relays ended at the pass's expiry, the in-flight guard (off by default — a fair-share knob for shared proxies;
wall time with any relayed request in flight, pending turns included, counted in memory and persisted on the liveness
alarm and when the last relay ends, never per frame; at the cap every new relay gets 503 before any frame is sent)) and the `Pairing` registry DO (typed codes
only, atomic claim); static assets with `_headers` (`frame-ancestors 'none'`) and `not_found_handling: "none"`;
`/auth/dev` for local runs only. Tests on **`@cloudflare/vitest-plugin`** (the renamed `vitest-pool-workers`): two
people never see each other's machines; a revoked token is refused and its socket closed; a dropped browser
cancels the relayed request; the cookie never reaches a machine and never relays; a relay URL opened top-level is
sandboxed; a pass for one instance fails on another; machine-sent `Clear-Site-Data`/`NEL` never reach the browser. Run by root
`npm run test:proxy`, not by `npm test`; this slice and X-05d commit only with both green. Ships
`proxy/DEPLOY.md` (§12).

### X-05d — the fleet page (`proxy/`, peek) ✅ *(2026-12-22, D-127 — R1 FIX (clicks lost to rebuilds) → R2 CLEAN; root 1894 + proxy 140; peeked Chromium + Firefox, VISUAL-LOG)*
Per the settled design §3, §6, §10: static assets; instance tabs with awaiting-input badges (from the agent-neutral
status core) framing the selected instance's page in a **sandboxed** iframe at a freshly minted pass — one live iframe at a
time, unmounted after 5 min hidden, a "pass expires soon / expired — Reload" bar near 12 h; an offline instance
shows a placeholder (no pass, no frame) until it comes online, and a capped guard shows "fleet relay paused until
HH:MM" the same way; the roster socket reconnects with backoff and falls
back to "Sign in with GitHub" when `/fleet/state` says 401; `/?i=…&c=…` opens an instance at a
conversation (one way); back + dropdown on a phone; rename an instance; forget an
offline one; revoke a machine ("paired <date> from <place>" shown); offline instances greyed with last-seen; the
pairing page takes a typed code, never one from the URL; machine-supplied text rendered as text only; the frame area picks its renderer by
instance `kind` (iframe only, for now — X-70). Peek against `wrangler dev` with `DEV_SIGNIN` and a real
`serve --fleet` under the fake LLM, desktop and phone viewports, confirming JLCode works inside the sandbox
(settled design §11), including offline → online recovery of `/events` with no remount by the fleet page and
Firefox/Safari where available (Chromium pre-verified in X-05·0 R3); VISUAL-LOG entry.

### X-05f — JLCode looks right on a phone, proxied or not (main app, Tier-0 + peek) — **X-71** ✅ (2026-12-22, D-128 — R1 FIX → R2 CLEAN; root 1920 + proxy 140; peeked 360/390/1280, root + prefix + fleet frame, VISUAL-LOG)
Added by Joshua 2026-12-22, in the run after X-05d (the run's stop point moves to X-05f pushed): *"I would indeed
like JLCode to look correct on a phone regardless if it is viewed through a proxy or not."* Found by the X-05d peek:
inside a 390 px frame JLCode keeps its desktop layout — the session rail takes half the width and the topbar wraps.
A responsive layout for JLCode's own page (`web/src/`, `styles.css`), the same at the root, under a prefix and in
the fleet's sandboxed frame: a narrow breakpoint where the rail collapses behind a toggle (or becomes a drawer), the
topbar fits on one line or folds its secondary controls into a menu, the composer, transcript, approval/ask forms,
todo panel, model picker and model manager dialog are usable at ~360–430 px wide with touch-sized targets, and
nothing scrolls sideways (H-48 is the same class — fix it here if it falls out). No change to desktop layout. The
fleet page (X-05d) is not touched. Design calls (breakpoint, what folds where) are the implementer's, recorded as a
D- row. Tests: Tier-0 for any state/logic added (e.g. the rail toggle); **peek at phone viewports** (e.g. 390×844
and 360×740) and desktop, at the root and through the fleet frame, screenshots + VISUAL-LOG entry.

### X-05e — notifications from the proxy (later)
One ntfy-style push per awaiting-input event, configured once per account, quiet while that instance's tab is in
view (SPEC §19).

## Hardening / known issues (discovered defects — separate from the phase plan)

- **H-52 — compaction saves cut-off summaries, and the page never shows that it ran.** Found 2026-12-22 (Joshua: "I have never had a compact actually work"; thread `cv_16ee0aa92b15`); **OPEN — fix soon.** Investigated, nothing built. Replay itself works: after two earlier compactions the next request fell 785k → 13k and 359k → 15k tokens.
  **Defects.** (a) `compact()` sends `max_tokens: COMPACTION_MAX_TOKENS` (4096) and never looks at `finishReason`, so a cut-off summary is saved as if whole: 3 of the 4 compactions on Joshua's machine ended `length` at exactly 4096, two of them losing whole sections (Next Steps, Critical Context, Relevant Files). (b) An empty summary returns `false` with no error, and before the spend and journal lines, so the call's cost and existence are lost. (c) The transcript filter (`web/src/App.tsx`, both the live pane and the peek) drops `compaction` entries, so nothing marks the cut. (d) `doCompact` sets `working: true`, but `compactNow` runs with the session `idle` and emits no status, so on success nothing clears it (read from the code, not yet seen in a browser). (e) For the same reason a message or a second click is accepted while a manual compaction runs, and can race it. (f) `compact()` calls `driver.streamChat` once, with none of the backoff `oneAssistantTurn` has (D-57/D-95): a single 429 ends the compaction. On an `openai/flex`-only config, where "try again later" is routine (787 mid-stream 429s in Joshua's journals, up to 25 in a row), that is a common way to fail. In `auto` or from the card, the failure also clears `needsCompaction`, so the turn goes ahead uncompacted.
  **Joshua's calls (2026-12-22).** *No arbitrary limit — trust the model:* drop the cap (ordinary turns already send no `max_tokens` unless the config sets one); the prompt may still ask for concision. *If the reply is cut off, call again to continue it, and keep going until it is done.* *A widget is on screen the entire time a compaction runs.* *Flex's "try again later" must be backed off and retried, not fail the compaction.*
  **Fix, proposed.**
  - *Knowing it is done:* the finish reason. `stop` = the model ended its reply; `length` = cut off, continue. Anything else (`tool_calls`, `content_filter`, `error`) is a failure, shown and not saved. Trap: `accumulate()` (`src/llm/stream.ts`) **starts** at `"stop"`, so a stream that drops with no finish event reads as done; compaction must require a finish event that actually arrived, and treat its absence as an interruption.
  - *Continuing:* resend the same prefix and instruction (still cached, D-29/D-81), then the partial summary as an assistant message, then an ephemeral user message: continue exactly where you stopped, repeat nothing. Join the parts, and save one entry only once the last part ends `stop`. No fixed count of continuations. End with a visible error, tree untouched, when a part adds no text (all reasoning, so another call would repeat it), a spend cap is reached (check before every call), Stop is pressed, or the request no longer fits the window: near a full window `length` can mean the *window* ran out, and continuing only makes the input longer.
  - *Backoff:* the same policy as an ordinary turn, on **every** call, continuations included. Move `oneAssistantTurn`'s attempt loop into a shared helper rather than copying it: a 429 retries with no attempt cap (`Retry-After` honoured, 30 s ceiling), other transient errors up to `maxAutoRetries`, facts (400/401/402) fail at once. A stream that ends with no finish event counts as transient. A retry repeats only the part that failed, from its start; finished parts are kept, never paid for twice. Recheck the spend cap before each attempt. Stop cuts the wait short. A 429 can also arrive mid-stream (`midStreamError`). If it does fail in the end, keep `needsCompaction` set and say so.
  - *Accounting:* spend and an `llm` journal record for every call, before any early return, with its finish reason and part number.
  - *Widget:* explicit compaction started / progress / ended events plus a field in the session state, so a reload or a second tab shows it too. Covers every path (manual, auto, card, forced over-window). Shows elapsed time, the summary text as it streams, "continuing, part N", "provider busy, retrying in N s (attempt M)" while backing off, and Stop. Ends as success or as an error that stays up. The same flag suppresses H-49's false "looks hung" banner, so fix the two together.
  - *Afterwards:* a "context compacted" divider in the transcript at the cut, summary expandable, older messages still above it. Hold the session busy during a manual compaction so messages queue instead of racing it.
  - *Tests (Tier 0):* `length` → `length` → `stop` joins into one entry; no finish event, empty text, a cap between parts and Stop each leave the tree alone and say why; a message sent mid-compaction waits; a 429 before the first part, between parts and mid-stream each back off and finish with no text lost or doubled; Stop during a backoff ends it at once; the widget appears and clears on every path. Then peek with the fake driver. **Also** update SPEC §15 and D-28 (both say "~4K cap") in the same commit.
- **H-51 — the empty pane's "+ New session" sits on the bottom edge.** Found 2026-12-22 by the X-05f implementer; **OPEN, pre-existing, low** (desktop too, not phone-specific). With every session closed, `.empty { margin: auto }` inside the column-flex `.empty-pane` takes all the free space, so the message is centred and the button is pushed to the foot of the pane instead of sitting under it. Fix: drop the auto margin there (the pane already centres with `justify-content`), or wrap the two in one centred group.
- **H-50 — `npm install` reports audit vulnerabilities and an esbuild install-scripts warning.** Found 2026-12-22 by the X-05b implementer while adding `ws`; **OPEN, pre-existing, low; not investigated.** `npm install` prints "21 vulnerabilities (2 low, 9 moderate, 7 high, 3 critical)" and "esbuild@0.28.1 (postinstall) … not yet covered by allowScripts". Fix: run `npm audit` to see which are runtime deps reachable from `dist` (most are likely dev-only), bump or override those; approve esbuild's install script (`npm install-scripts approve esbuild`) or confirm the build doesn't need it.
- **H-49 — a pre-send compaction shows the "looks hung" banner, and its Retry errors.** Found 2026-12-18 by the X-69c R3 review; **OPEN, pre-existing, low.** A compaction at the start of a turn runs with `working` true and no tool round, so after 20 s the banner offers Retry, which throws "No model request is in flight" (`streaming` is false during compaction). Mid-turn compaction no longer shows it since D-121. Fix: carry a "compacting" flag to the slice (or emit a status) and suppress the banner while it is set, or make the banner's Retry a no-op with a clearer message.
- **H-48 — a long unbroken user message scrolls the transcript sideways.** Found 2026-12-18 by the X-69c implementer, confirmed by R1; **✅ FIXED 2026-12-22 by X-05f (D-128)** — `.bubble { overflow-wrap: anywhere }`, the user bubble's 85% cap moved to `.msg-inner`, tables and code blocks scroll in place. Was: pre-existing, cosmetic. `"x".repeat(400)` (or a long JSON `wait:` message) gives `.thread` a horizontal scrollbar (scroll width 3204 vs 900). Fix: `overflow-wrap: anywhere` on the message bubble text.
- **H-47 — a small followed log is refused while its writer is mid-character.** Found 2026-12-18 by the X-69b R5 review. **OPEN, low.** On a file of 8 KB or less whose last bytes are a cut UTF-8 character, `classifyFile` (whole file = sample, so no trim) refuses a plain read — including a windowed read at the offset a wait just offered ("a.log is not UTF-8 text, 9 B") — until the character is complete. Waits are unaffected. Fix: for a followed file, classify with the cut tail trimmed (the plain read's held-back note then covers it), or skip the classification and use the wait's text check.
- **H-46 — a line wider than the char cap gives a cursor that never moves.** Found 2026-12-18 by the X-69b R3/R5 reviews; **OPEN, pre-existing.** A plain windowed read whose first line alone exceeds the char cap returns `"[lines 1-0 of N — continue with offset 1]"`, so following the cursor loops forever. Followed reads and waits already clip such a line and move on. Fix: show the line clipped (with the excerpt wording waits use) and offer the next offset.
- **H-45 — symlink check-then-read race on file reads.** Found 2026-12-17 by the X-69b R1 review; **OPEN, pre-existing.** The fence resolves and checks a path, then the read opens it again by name; a symlink swapped in between reads outside the workspace. Applies to plain reads and waits. Fix: open once after the fence check and verify the fd with `fstat` against the checked identity (dev+ino), then read through that fd.
- **H-44 — a plain read of a FIFO blocks the server.** Found 2026-12-17 by the X-69b R1 review; **OPEN, pre-existing.** `classifyFile` opens the path to sample it, and opening a FIFO with no writer blocks the event loop. Waits never open a FIFO (X-69b). Fix: `stat` first and refuse anything that is not a regular file (FIFO, socket, device) with a clear message.
- **H-43 — spend caps do not survive a restart.** Found 2026-12-15 by the X-64b implementer; **OPEN, pre-existing.** No cap is ever written: not the root's, not (since X-64b, D-117) a sub-agent's. A server restart, or a root closing into history, leaves every thread uncapped, and nothing tells the person. With per-agent caps there are more of them to lose. Fix: persist each thread's own cap with its conversation (or the tree file for agents), restore it on load; at minimum, say on the reopened pane that its cap was dropped.
- **H-41 — `loadOpenBelow` has no cycle guard.** Found 2026-12-15 by the X-64a R3 review. **OPEN.** The spend walks now carry a `seen` set (D-116), but the revive walk that loads a tree's open agents does not: a corrupt or hand-edited tree file whose *open* records form a parent cycle, or repeat an id, would load sessions recursively. Closed records are safe. Fix: the same `seen` set, plus a test with an open cycle.
- **H-42 — `peek shot` has no output path.** Found 2026-12-15 by the X-64a implementer. **OPEN, low.** It always writes into `harness/visual/`, so reviewers' throwaway shots land in the tree and must be moved by hand. Fix: an `--out <path>` flag.
- **H-40 — X-50(1)a leftovers, all below "silent wrong thread".** Found 2026-12-03 by the X-50(1)a R5 review. **OPEN.**
  (a) A waiting notice is dropped if its fallback session is closed while a peek covers it (`waitingNoticeStep`'s drop
  rule); closing the peek then lands on another thread unannounced — the reader was looking at their own thread the whole
  time, so judged low. (b) Two restarts that each reopen nothing leave the slot waiting on an empty pane until the next
  thread is made. (c) A second restart overwrites the waiting notice with one naming the hidden fallback, and a restart that
  *does* bring the thread back leaves "did not come back" stale. (d) The comment in the roster handler's `behind-peek`
  branch says HISTORY's notice is avoided, yet `createSession().catch(flushWaitingNotice)` sends it there on that path.
  (e) A sub-agent link was peeked Tier-0 and by a reviewer, never by the fake driver (it does not spawn agents).
- **H-39 — a peek promotion caught by a server restart hangs on "sending".** Found 2026-12-03 by the X-50(1)a R2 review,
  pre-existing. **OPEN.** `promotePeek` holds the peek until the new session's descriptor lands (D-85a). If the server
  restarts between the POST's answer and the `session-added` frame, that session id is gone; X-66 reopens the conversation
  under a new id, but nothing maps the pending promotion to it and `relinkOnRoster` deliberately leaves a pending promotion
  alone. Fix: on a post-restart roster, a `promoting` id absent from it re-resolves by the peek's conversation. The window
  is tiny (POST answer → bus frame); see `nextFocus`'s docstring in `web/src/session-state.ts`.
- **H-38 — conversation ids reach a file path unchecked (path traversal).** Found 2026-12-03 by the X-50(1)a implementer,
  confirmed live by R1, pre-existing. **OPEN — fix soon.** Hono decodes `%2F` in `:id`, and `ConversationStore.filePath`
  does `path.join(dir, id + ".jsonl")`, so `GET /conversation/..%2F..%2Fx` loads any `*.jsonl` the process can read that
  carries a header record (R1 read one from outside the data dir). Every `:id` route that reaches the store is exposed.
  X-50(1)a's client refuses malformed pasted ids (`isConversationId`), which keeps links from triggering it but is not a
  defence. Fix: validate the id shape in the store (reuse `isConversationId`'s rule) and 400 on the routes.

- **H-37 — the command watchdog can stay silent past its interval.** Found 2026-12-03 (Joshua: a thread on an
  `openai/flex`-only config ran a 60-min command past the 30-min mark with no watchdog ask in its journal; served by a
  Nov-17 npx build). **Visibility ✅ (2026-12-03); root cause and fix OPEN.** The ask (`askWatchdog`) is an out-of-band
  `streamChat` with **no timeout**, and its only trace was the `llm` record written *after* it returns. So a question
  that hangs (stalled stream, a queued Flex endpoint) looks exactly like a timer that never fired, and a thrown question
  was swallowed as "keep" and quietly re-armed for another full interval. Unconfirmed which one this was: no journal
  entry, spend unmoved, one HTTPS connection to OpenRouter open. **Done:** every step now writes a `[watchdog]` journal
  `note`: *armed* (due time + interval), *fired/asking*, *answered "<action>"* (ms), *failed* (error, kept), *no
  decide_kill call*, *unparseable arguments*, *skipped* (task already ended/backgrounded), *not applied* (ended while
  deciding). An "asking" note with nothing after it is the signature of a pending call. **Still to do:** bound the ask
  (an `AbortSignal` timeout, treated like any failure: keep + re-arm, journalled) and decide whether a stuck ask should
  also surface in the UI. **Testing:** free tier: `test/watchdog-journal.test.ts` pins the trail for kill, a throw,
  a reply with no decision, and a hung stream (fake driver, 40 ms interval). Add the timeout's case there when it
  lands. Live check (paid, so ask Joshua first): on a Flex config `config set <n> --command-watchdog 1`, run a
  ~5-min `sleep`, and read `/conversation/<id>/journal` for armed → asking → answered within a minute or two.
  **Confirmed cause of a failed ask (2026-12-24, seen live; fix OPEN, Joshua: not now).** The new journal trail caught
  it on a sub-agent (`cv_512c6eb9c465~ag_94f8f865f016`, `openai/gpt-6.1-sol:online`, `openai/flex` only): armed 20:37:11Z,
  fired on time at 21:07:11Z, then failed after 774 ms with OpenRouter 400 *"No tool output found for function call
  call_…"*, kept, re-armed for another 30 min. The command was a test in an endless loop, so the sub-agent stayed stuck,
  and its parent with it (a `read_file` `wait: "forever"` on a file that sub-agent writes). **Why:** `askWatchdog` sends
  `this.wire()` plus a user message, but the watched `run_command` is by definition still pending, so the history has an
  assistant tool call with no tool result (the D-84 shape; H-20(e) had already noted it). OpenAI rejects that, so there
  the ask should fail **every** time, not now and then: re-arming never helps, and the watchdog can't stop anything. Other
  providers not checked. It may also explain the 2026-12-03 silence: that build swallowed a thrown ask without a trace,
  which fits "no journal entry, spend unmoved" (guess, not confirmed). **Fix idea:** in the ask's own copy of the messages,
  give every unanswered call in the batch a placeholder result ("still running"), never written to the log; and surface a
  failed ask in the UI, since "keep" on error hides a dead watchdog. The timeout above is still wanted, but would not have
  helped here. **Testing:** the fake driver accepts any history, which is why the free tier missed this: make it reject
  an unanswered tool call, then pin the ask with one pending call and with several.
- **H-36 — small X-66a leftovers.** Found 2026-12-03 by the X-66a R2 review. **OPEN.** (a) Under a stalled index (D-46)
  `flushDurable` swallows the rejection, so a root created and x'd in this process can still have its index row queued;
  reopening it reads the index from disk, `ownFolder` says "not ours", and no open mark is written, so after the retry lands
  the last mark is the queued close and it isn't restored. Only under a fault already on screen. Guard: also count a root as
  this folder's while its file has queued writes. (b) Boot is O(live roots × index size): `restoreLive` → `materialize` →
  `ownFolder` → `workingDirOf` re-folds the whole index per root, though `liveRoots` already filtered by folder; pass a flag.
- **H-35 — two `serve`s in the same folder both restore the same live threads.** Found 2026-12-03 by the X-66a R1 review.
  **OPEN.** No per-folder lock, and the port fallback makes an accidental second `npx … serve` easy; each process then holds
  its own in-memory copy over one log — the cross-process form of the X-14 hazard. Before X-66 the second started empty.
  Nothing is written until a send in both. Wants a per-folder (or per-data-dir) lock or a "already served at <url>" refusal.
- **H-34 — spend lost on reload.** Found 2026-12-03 by the X-66a implementer, confirmed pre-existing by R1. **OPEN.**
  `Session`'s constructor re-seeds `spendUsd` from usage on assistant entries only, so spend that never becomes an entry
  (auto-title, compaction summary, watchdog decide-kill) drops out on any reload — a restored thread's chip fell from
  $0.0072 to $0.0038. Also: a thread opened under D-111's placeholder config shows $0 (no pricing). Same family as H-18.

- **H-33 — a sub-agent's reply lands on whatever branch is in view, not the branch that spawned it.**
  Found 2026-12-03 (Joshua's question, confirmed by reading the code — not reproduced). **OPEN —
  observation; Joshua is still thinking, design not settled. Don't build without his call.** The agent
  tree is per *session*, not per branch: `deliver()` (`src/session/agents.ts`) puts a child's message or
  finished notice in the parent session's one inbox (`Session.receive`), recording no branch. If the
  parent's turn is still running it arrives on the pinned branch (D-54) — correct. If the parent is idle
  (it spawned, ended its turn, and Joshua went up the tree and forked), `openTurn()` pins the new turn to
  `activeLeaf`, so the notice opens a turn **on the fork**, which may hold no record of the spawn; the
  fork can even `send_message` the child, since membership is per session. The spawning branch never
  hears back.
  *Why it's not a simple fix (Joshua):* "the branch that spawned it" is only a definite target when the
  fork is *above* the spawn. A fork *below* the spawn leaves two (or more) branches that both hold the
  spawn, and no right answer. Options raised, none chosen:
  (1) definite target → that branch; ambiguous → the active branch;
  (2) the child replies to the last branch that talked to it — but a fork made after that point is
  ambiguous again;
  (3) tell the child the parent has split and let **it** choose where its message goes;
  (4) further out (an X item when it firms up): agents fork themselves or their children, then address a
  specific child fork, or a specific fork of themselves. Related: X-14 (several live forks of one
  conversation), D-54, D-88, SPEC §27.
  *Same root, second symptom: Wake (folded in 2026-12-03, from filing X-64).* Wake decides per agent
  from its log, `restStateOf(conversation, activeLeaf, …)`, so it judges and resumes **the branch in
  view**, not the branch that was running when Stop landed. Stop an agent mid-turn, switch it to another
  fork, press Wake: the fork is judged (probably *quiescent*, so nothing happens) and the cut-off turn on
  the original branch is never resumed. Switch to a fork that itself ends in a cut-off turn and Wake
  resumes that one instead. Whatever H-33 settles for "which branch does a message belong to" should
  answer "which branch does a Wake resume" the same way, e.g. Stop records the branch it cut off.

- **H-32 — test files leak temp dirs.** Found 2026-11-26 by the P10c implementer. **OPEN.** A full
  `npm test` leaves `jlcode-intr-*`, `jlcode-spend-*` and `jlcode-auth-*` dirs in the system temp dir
  (from `interruption.test.ts` and others; predates Phase 10). Phase 10's own `jlcode-processes-*`
  leaks were fixed in P10a. Add `afterEach` cleanup per file.

- **H-31 — a foreground command whose daemon keeps stdout open never returns.** Found 2026-11-25 by
  Phase 10's plan review R3. **OPEN.** `run_command` resolves on the child's `close`, which waits for
  every holder of the stdio pipes; `cmd &` (or a daemon that doesn't detach its stdio) keeps the turn
  waiting until the watchdog. P10's background tasks end on `exit` plus a drain grace instead; the
  same could apply to foreground. Changes nothing hashed.

- **H-30 — a foreground command that reads stdin waits until the watchdog.** Found 2026-11-25 by Phase 10's
  plan review. **CLOSED — by design (Joshua, D-106).** Waiting on input is correct for a foreground
  command; the watchdog's "background" answer (P10b) is how it gets unstuck, then `write_file(process:)`
  feeds it. Don't refile.

- **H-29 — fixture pruning should be mark-and-sweep.** Suggested by Joshua 2026-11-22. **OPEN, build when
  pruning matters.** X-59/X-60 pruned by diffing orphan sets before and after, per file, with the
  baseline subtracted. That works but it's fiddly. The simpler rule: **mark** = run the whole free tier
  with `JLCODE_CACHE_LOG` on and collect every `hit`/`write` address; **sweep** = delete every tracked
  `test/fixtures/llm-cache/**` file not marked. Make it one script (e.g. `npm run fixtures:prune`, dry
  run by default and listing what it would delete). Guards: refuse to sweep if the run wasn't green
  or if any fixture-reading test was skipped (its fixtures would look unused); and keep a
  `keep` list for fixtures a pending grant will replace (today, G-01's stale case (b)). Once it exists,
  H-26 becomes a single run.

- **H-28 — the peek tool can't find Chrome on this machine.** Found 2026-11-19 building X-57. **OPEN.**
  `harness/peek/peek.mjs` crashes with an unhandled `spawn google-chrome ENOENT` when only Playwright's
  chromium (`~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome`) is installed. The workaround is a
  `google-chrome` symlink on `PATH`. Fix: a Chrome-path env override plus a Playwright-cache fallback, and
  a clear error in place of the unhandled one. One first `shot` also timed out once on `Page.navigate`
  (20s), and the retry worked.

- **H-27 — a Stop can let a parked notice open a turn.** Found 2026-11-19 by the X-60 review (R2). **OPEN.**
  `runLoop`'s final-answer exit never re-checks `stopScope`. `status` is already `idle` across the
  post-loop `await this.maybeAutoTitle()`. So a hard Stop that lands in that window lets the trailing
  `drainQueue()` open a turn on a parked "was stopped by the user" notice, and a Stop must not start a
  turn (`notifyParent`). Seen only through the test driver's `hold:`, which ignores the abort signal. A
  real driver aborts and takes `settleStopped()`, so the live window is just the title call. X-60's
  hard-Stop test asserts over queue ∪ log, so it holds either way.
  *(2026-11-25, Phase 10 plan review R2: a parked Stop-killed **process** notice (P10c) has the same window.)*
  *(2026-11-26, P10c: `QueuedMessage.parked` now gates `drainQueue`, so the trailing drain no longer opens
  a turn on a **parked** entry in this window — the "was stopped" notice included. What remains is an
  unparked entry arriving there, which would have opened a turn anyway. Re-check before closing.)*

- **H-26 — four tracked fixtures nothing reads.** Found 2026-11-19 by the X-59 prune baseline (a
  `JLCODE_CACHE_LOG` full run). `3abceaf5…`, `9628d417…`, `a4214762…` and `d1a5a89b…` came from
  `e6c09ca` (P6c Fable/BLUEJAY). They are deliberately left in place, next to G-01's stale fable-live
  case (b), until that grant is spent. Prune them then, by the same method. **OPEN.**

- **H-25 — a turn that throws can't leave a session silently stuck.** Found 2026-11-17 in a real
  session (a sub-agent hung on a `config.json` mid hand-edit). **Built 2026-11-17 (D-99), closing H-11.**
  These leftovers are **OPEN**:
  - (a) A throw from `tool.execute` fails the whole turn, with the calls answered `FAILED_CALL`. An `isError`
    tool result would let the model carry on. That was H-11's original suggestion.
  - (b) `Session.emit` doesn't isolate listener throws. The backstop now contains them, but they still
    end a turn.
  - (c) Some live config reads are still unguarded: the spawn tools' `pickConfig`/`listModels`, the
    server's `branchKey`, `/configs`, and the constructor's `syncGoverningConfig` for a resumed switched
    thread whose id was never read. They fail visibly, as a tool error or an HTTP error, not silently.
  - (d) `drainQueue`'s head check (`modelMissing` / `heldForMissingModel`) can throw for an id that was
    never read. The message stays queued, but the log line is the generic "agent turn failed to start".
  - (e) A message requeued after a failed opening is not re-driven by itself. It waits for the next
    trigger (a settle, a send, a model pick, Wake, Retry). That is visible but passive.
  - (f) On `approve`'s deny path the status reads `awaiting-approval` with no card for one microtask.
    Every caller awaits, so nothing observes it.
  - (g) The coordinator's `configStoreFailing` streak flag is shared across trees. This costs only extra
    log lines.

- **H-24 — small P9f2 leftovers.** Found 2026-11-12 by the P9f2 build and review loop; **OPEN.**
  - (a) A note held for a child is lost on restart or on close. The mode itself survives on the record.
  - (b) A person's mode toggle on a parent doesn't cascade to looser children (pre-existing). `modeLanded`'s doc should say the invariant covers agent-made changes.
  - (c) A held parent change isn't visible in the child's pane. Clicking the already-selected mode silently cancels it and its note.
  - (d) When `capBelow` overrides a held *loosening* of a grandchild, the note says "capped" even though the agent moved up (ask → plan).
  - (e) A note landed by `flushPendingUser` can become a branch's tip if the next step isn't a model call. `restStateOf` then reads owes-reply rather than interrupted (Wake still resumes it).
  - (f) `capBelow` doesn't write capped descendants' records, so a later loosening plus a restart revives them looser than the cap they were told about. That direction is harmless.
  - (g) `list_agents` doesn't show each child's mode.

- **H-23 — small P9f leftovers.** Found 2026-11-10 by the P9f build and review loop; **OPEN.**
  - (a) History doesn't nest trees spawned before P9f (no index `tree` marker), and history's nested rows show a neutral dot.
  - (b) A hard-stopped session still unwinding can append after its agent is reopened (pre-existing race). Relatedly, `unload` snapshots spend at the Stop, so an in-flight call settling afterwards reaches `offline` only on the next reopen or restart.
  - (c) The in-memory tool-round count restarts at 0 after a server restart.
  - (d) A `finishReason: "length"` reply that carries tool calls reads as interrupted, so Wake re-sends it.
  - (e) A woken drain whose `queue[0]` is a person's queued message runs it as non-human.
  - (f) The Wake summary notice isn't scrolled into view, and `rest` flickers between owes-reply and quiescent while completion notices drain.
  - (g) `wakeAgents` reports "Woken" even when the wake's turn rejects.
  - (h) `GET /conversation/:id/agents` and `POST /conversation/:id/open` don't validate ids (same as `/conversation/:id`).
  - (i) `close_agent`'s description doesn't say it drops messages queued to that agent.
  - (j) `closeChild` on a recorded-but-unloaded child marks nothing dirty, so the rail's closed list is stale until the next change.
  - (k) A Stop-cut batch holding a successful `spawn_agent` reads quiescent, so Wake won't resume the calls the Stop cancelled. Arguably intended, but `yieldedAt` should say so.
  - (l) After a failed `editFork`, `activeLeaf` can sit on an interior entry that reads interrupted; Wake would fork from it.
  - (m) Stop draws in its red style on an idle root whose child waits on an approval card (unverified whether that's the resting style).
  - (n) At materialize, `treeSpendUsd` can fold every open child's log before `loadTree`, so each child log is read twice.
  - (o) `subtree().spendUsd`, the rail's subtree figure, still counts only loaded descendants.
  - (p) An agent reopened onto an already-faulted tree file isn't paused by the fault that fired before its listener existed (same as a revived root).

- **H-22 — small P9e leftovers.** Found 2026-11-10 by the P9e build and review loop; **OPEN** — (a) and (k) fixed 2026-11-10 by P9f (D-96).
  - (a) **No tree-wide Stop from an idle root.** `StopControl` is live only while the pane's own session works. A root that yielded after spawning is idle, so the Stop that fans down to its working subtree (D-34) can't be clicked from the root's pane. P9f should consider it alongside Wake.
  - (b) Nothing in the rail marks the focused sub-agent when it sits under a folded parent.
  - (c) An inbound user entry with forked siblings loses its ‹i/n› branch arrows when drawn as a card.
  - (d) The root blips "idle" when it yields after a spawn, even while its children work.
  - (e) The server-side `subtree.waiting` is still sent but the rail doesn't use it. The browser's `waitsForYou` deliberately also counts the cap and a persistence fault (D-94), and its doc comment should say so.
  - (f) A long breadcrumb wraps the pane's topbar onto two rows.
  - (g) `agentCard`'s spawn regex drops the tail of a config name that itself contains " (".
  - (h) A `spawn_agent` cut off by Stop renders as "spawn refused".
  - (i) `attentionOf` silences a sub-agent at rest even on a turn the person typed in that child's pane.
  - (j) `folded` keeps ids after a parent loses its children.
  - (k) A stopped sub-agent reads "idle". P9f's derived states should surface it.
  - (l) The live list's overflow scrollbar renders as a light native bar on the dark theme (seen in `p9e-tree-expanded.png`).

- **H-21 — small P9d leftovers.** Found 2026-11-09 by the P9d review loop; **OPEN.**
  - (a) A parent reply is matched to the child's *current* parent-addressed question, not to the question it was written about. So a reply about Q1 (already answered by the person) can answer a newer Q2.
  - (b) `retry` re-derives `turnByHuman` from the last user entry. That can be a mid-turn flushed inbound message or a todo nudge, which flips the default addressee. A todo-nudge-opened turn counts as agent-opened.
  - (c) Switching the pause off and then on again mid-run leaves `toolRounds` far past the budget, so the card fires every round until Continue's doublings catch up.
  - (d) An unbraked loop re-reads the root config from disk every round past the budget.
  - (e) A soft Stop mid-batch can still send a child's `ask(to: parent)`; it ends cleanly on resume (the H-17(a) family).
  - (f) A parent-addressed question can sit unnoticed: if the parent's turn ends without replying, nothing lights the parent for the person.
  - (g) "Don't ask again" does not release a sub-agent already paused on its own card.
  - (h) A child spawned with no `mode` revives at the parent's *current* mode, which can be looser than when it ran. A parent tightened later doesn't pass that on to running children.
  - (i) There is no undo for "don't ask again" short of editing the log.
  - (j) A person's send while an answered turn sits `queued` abandons the rest of its batch, as with P9c's cap resume.

- **H-20 — small P9c leftovers.** Found 2026-11-07 by the P9c review loop; **OPEN.** (a) On load,
  the tree header is read first-vs-last inconsistently. (b) A `retryPersistence` whose fault was
  replaced mid-retry reports `recovered: true` (the returned state does show the new fault). (c) Its
  failure message reads `failure.message`, which is undefined for a non-`Error` throw. (d)
  `POST /session/:id/persistence` checks the status before `await c.req.json()`, so a concurrent
  recovery makes the second request a 500 instead of a 409 (the approve/answer routes share the
  shape; pre-existing). (e) The watchdog ask builds a D-84-shaped request (pre-existing). (f) A
  tree-wide persistence fault is recovered per member, one card each — P9e's UI should offer one.
  (g) A comment on `startRecovery` should say the resume must *start synchronously* (an `await`
  before `runLoop` would open a second-loop gap).

- **H-19 — the width cap and human turns.** Found 2026-11-07 by the P9c review loop; **OPEN.** (a)
  Human resumes (approve, answer, continue) bypass `admit`, so a human can push a tree one over
  `agentConcurrency`, by design for now (D-92). (b) A human `/queue` into a session that is itself
  `queued` waits behind the cap. (c) A human `/queue` made during a persistence fault waits at idle
  after recovery until the next send (`afterRecovery` drains only for inbound agent messages). (d)
  `maybeAutoTitle` runs outside the width count.

- **H-18 — tree spend is incomplete.** Found 2026-11-07 by the P9c review loop; **OPEN** — (a) **fixed 2026-11-10 by P9f** (D-96: closed/unloaded agents count via a per-tree offline tally). (b) is **partly** fixed: entry-recorded spend now survives restart for closed agents, but spend that leaves no entry (title ask, watchdog ask) is still lost for every member, the root included. (a) A
  closed child's spend drops out of `treeSpendUsd`, so closing an agent frees spend-cap headroom.
  (b) Spend that is held only in memory is lost from the tree total after a restart.

- **H-17 — Stop and settle edges in the agent tree.** Found 2026-11-07 by the P9c review loop
  (rounds 1–7); **OPEN** — (f) fixed 2026-11-10 by P9f (D-96). None strands a session or breaks the H-10 invariant; each is a wrong
  notice, a missed event, or a Stop that doesn't land where expected. (a) A soft Stop on the
  compaction or stall card, or on a non-resume queued turn, does not end it. (b) A Stop or a
  persistence fault during the tail title ask skips `settled`. (c) A queued drain that bails emits no
  `settled`. (d) The card-stop tail calls `applyPendingSwitch` without `drainQueue`. (e) A Stop that
  lands mid-spawn gets an inaccurate `spawn_agent` result. (f) Closing a child sends its parent a
  "stopped" notice. (g) A re-park at the spend cap emits no cap-reached event. (h) `toolRounds++`
  counts a round that was never sent. (i) A soft Stop under a fault, after a cap raise under the
  same fault, is overridden on recovery (the order of the person's actions is lost).

- **H-16 — UI rot seen during P9b, not P9b's own.** Found 2026-11-05 by the P9b implementer and reviewers;
  **OPEN** — (a) fixed 2026-11-10 by P9e (D-94: the reducer folds every `status`). (a) After approving from the card, the rail keeps saying "waiting…" while the session is
  idle: `status` moves only through a state fold, and none follows the approval. (b) X-46 in the
  **rail**: an untitled live row reads `anthropic/claud…`, because the rail never got `fitModelLabel`.
  (c) The disabled Send button looks the same as the enabled one. (d) Any edit refusal closes the edit
  box and loses the draft (`Message` calls `setEditing(false)` before `onEdit`). (e) The approval card
  still renders while the reader views a sibling branch mid-turn.

- **H-15 — small P9b leftovers.** Found 2026-11-05 by the P9b review loop; **OPEN.** (a) A message
  *queued* on a branch whose config was deleted mid-turn is held server-side (`heldForMissingModel`)
  with nothing in the UI saying why. (b) `roster` / `session-added` frames fold full state without
  calling `supersedeViewRead`, so a view re-read issued before an SSE reconnect could land after the
  fresh roster. (c) `ModelPicker` never clears `error` after a later successful `/configs` fetch.
  (d) `seedsRef` entries leak if the promoted session's descriptor never arrives. (e) In the deleted
  state the chip's popover and the inline card's picker can both be open, each with its own confirm
  (harmless, since the server checks each acknowledgement).

- **H-14 — two keys sharing their last four characters look identical.** Found 2026-11-05 (P9b R2);
  **OPEN.** The fingerprint is P9a's last-four design, so the cross-key confirm can read "key …abcd
  from key …abcd", and the `expectFrom` stale-confirm check can't tell the two apart. It fails safe
  in practice (the server still compares the real keys for the cross-key gate), but the wording should
  say so, or the fingerprint should widen when two keys collide.

- **H-13 — the null-"from" confirm blames a deleted config when the folder was only unbound.**
  Found 2026-11-05 (P9b R5); **OPEN.** On an idle, unswitched thread whose folder binding is removed,
  or whose `--config` pin no longer resolves, `branchKey` and `branchConfigId` are undefined. No group is
  current, yet the next send still runs the held config (`syncGoverningConfig` keeps what it has).
  A same-key pick then confirms with "its model config is gone". That fails safe (an extra confirm,
  never a silent key change), but it should either treat the held config as current or word the
  sentence neutrally.

- **H-12 — nothing pushes a config change to an idle tab.** Found 2026-11-05 (P9b); **OPEN.** A
  config deleted, a key rotated, or a folder re-bound by the CLI while a tab sits idle reaches that
  tab only on its next send/retry/edit/compact (a 409; the typed text is restored), on the next
  picker open (`/configs` is refetched), or on reload. The server's `expectFrom` check keeps a stale
  confirm from acknowledging a key change the person didn't see; this is about the display.

- **H-11 — a resume that throws after marking itself `running` strands the session.** Found
  2026-11-04 by the P9a review loop (rounds 8–10); **CLOSED 2026-11-17 by H-25 (D-99):** a backstop
  in `advance` behind a `turnGen` check, with open calls answered `FAILED_CALL`, plus a guarded config
  read. The `isError` conversion it proposed is still open as H-25(a).
  - **Symptom.** A throw from `tool.execute` inside `approve()`, or from `compact()` internals
    inside `resolveCompaction()`, leaves `status: "running"` with no loop behind it; Stop waits for
    a loop that doesn't exist and send refuses "busy" — stuck until restart. Unreachable with today's
    tools (native tools return `err(...)`, MCP `call` and `compact` catch their own errors). Related,
    new with P9a on **switched** threads: `syncGoverningConfig` → `lookupConfig` → `loadConfig` throws
    on a malformed `config.json` inside `runLoop` (same stuck `running`), and `stateOf` →
    `modelMissing` → `loadConfig` throws (so `GET /session/:id/state` 500s while the file is bad).
    `Session.emit` does not isolate listener throws, which is the practical trigger for the
    concurrency half below.
  - **Why it isn't a one-liner.** P9a round 8 tried a `settleAfterThrow` (idle + release pin on any
    throw) and round 9 showed it (a) idled a *newer* concurrent turn — two loops alive — and (b) left
    an approved tool's call unanswered with status idle, so the next send dropped it and sent
    unanswered `tool_calls` (D-84's rejected shape). Reverted. A real fix needs the settle inside
    `advance()` behind a `turnGen` check, `doExecute` turning a thrown `tool.execute` into an
    `isError` tool result, and `loadConfig` failures in the resolve path mapped to a typed refusal.

- **H-10 — a Stop from a question or approval card leaves the card's tool call unanswered.** Found
  2026-11-04 by the P9a review loop (round 6); pre-existing, unchanged by P9a; **CLOSED 2026-11-07 by
  P9c (D-92):** a structural invariant — no user entry appended and no turn at rest over an unanswered
  `tool_use` — enforced by `closeDanglingCalls` in the stop, flush and turn-open paths. Soft or
  hard Stop while `awaiting-input`/`awaiting-approval` settles `idle` with the `tool_use` still on
  the branch and no result; the next `send` clears `pendingToolCalls` and appends a user message
  under it — the dropped-call shape D-79 forbids, and the unanswered-`tool_calls` request D-84 found
  every backend rejecting. Fix shape: a Stop answers each outstanding call with an error tool result
  ("stopped by the user") before settling.

- **H-09 — the config id the CLI prints is not one the CLI accepts.** Found 2026-11-01 by an agent
  registering a folder on Joshua's behalf; **OPEN, nothing built.**
  - **Symptom.** `config model openai/gpt-6.1-sol:online --name …` replied
    `Created  OmegaMusic-Sol-6.1-Flex  cfg_9721feb3`; the very next `config set cfg_9721feb3
    --provider openai/flex` failed with `No model config matching "cfg_9721feb3"` — via the generic
    `ERROR cli crashed` path (`cli.ts:102`), stack trace and all. The same call by **name** worked.
    The help text says `config set <name|id>`, so the id is an advertised handle.
  - **Cause.** `shortId()` (`src/config/describe.ts:26`) trims every printed id to 12 characters —
    the real id was `cfg_9721feb3e30e` — while `findModelConfig()` (`src/config/operations.ts:110`)
    matches ids **exactly**. Every surface that prints an id prints the trimmed one: `config list` /
    `which` (`commands.ts:246,289`) and every `config model` outcome line and picker row
    (`model-command.ts:211,286,379,446,477-478`). Hand-written ids of ≤12 chars (`cfg_mm_fable`)
    survive the trim, which is likely why it went unnoticed. Affects every command taking
    `<name|id>`: `use`, `set`, `clone`, `remove`, `model --config`.
  - **Fix options (not chosen).** (a) Accept a **unique id prefix** in `findModelConfig`, refusing
    an ambiguous one by listing the matches — keeps the compact display and makes any copied id
    work. (b) Print full ids. (a) looks the better fit. Either way, add a Tier-0 test that feeds a
    printed id straight back into `config set`. Separately, "no such config" should be a clean
    one-line error, not a logged crash with a stack.

- **H-08 — a poisoned `project_root` on a shared MCP server bypasses the workspace fence entirely.**
  Found 2026-08-11 by P7c, driving the real `file_utils` server; **FIXED 2026-08-11 (D-73)** —
  an escaping path on a bridged tool is now *remember-this-root or deny*, never allow-once, and a
  plain approve is refused with the reason rather than silently treated as remember. Re-run live:
  the old answer is refused, and the follow-up call fails at the server with
  `Relative path 'hostname' requires a project_root`, because the root never lands. +3 Tier-0 tests
  built from the single-session repro. Peeked in Chrome (VISUAL-LOG "H-08"), which needed a new
  `peek --mcp <file>` — the MCP surfaces had never been peekable, since children spawn before the
  listen. **The two options below were not taken, and why is worth keeping:**
  - **Symptom, reproduced end to end.** A session read `/etc/hostname` with **no pause at all**,
    `status: idle`, under any approval policy — and **it takes only one session**: setting an
    escaping `project_root` (which *does* pause) and then asking for a bare `hostname` in the very
    next call of the same session is the whole exploit. That fact is what re-ranks the fixes below.
  - **Scope, corrected by Joshua 2026-08-11 — a JLCode instance is project-local.**
    `session-factory.ts:66` builds every session's sandbox from `[deps.cwd, ...folderRoots[cwd]]`,
    the instance's launch directory, so **all sessions in one instance already share one root**
    (`/chat`'s `dir` only filters history). So the cross-session half of this is a *wrong file in
    the same project*, not a cross-project leak, and the first draft of this row over-weighted it.
    The escalation is the serious half, it escapes the project outright, and it does not need a
    second session.
  - **Two correct-alone mechanisms compounding**, which is why neither side caught it:
    1. **D-47e, flagged at the time and now demonstrated:** one MCP child per **instance**, shared
       by every session. `file_utils` remembers `project_root` in per-process memory (its SPEC
       §"session-level state" says each process is "unique to one agent/session" — an assumption
       JLCode quietly breaks). So session A setting a root silently re-points session B.
    2. **The bridge classifies a *slashy* argument as a path** (D-47b, "unknown slashy field ⇒
       treated as a path"). A bare `hostname` has no slash, so it is not a path, so the fence never
       evaluates it. The fence sees the **argument**; the server resolves the **root**.
  - **The chain:** A calls with `project_root: "/etc"` → the fence *does* pause on A (`/etc` is
    slashy and escapes) → allow-once → `/etc` is now the remembered root for the whole instance →
    B asks for `"hostname"` → not slashy, not a path, no pause → the server resolves it against
    `/etc` and returns the file. **Allow-once granted for one call in one session became a
    standing grant for every session, on a path nobody ever saw.**
  - **Milder version, no approval needed at all:** with A's legitimate `project_root` set to a
    subdirectory, B's relative `inner.txt` silently resolved to *A's* copy rather than B's —
    confirmed. So this is a correctness bug before it is a security bug.
  - **Fix options, re-ranked once the single-session repro landed:**
    (b) **Treat server-side root state as fence state — this is the fix.** An escaping root is
        **never allow-once**: deny or remember-root only, so a widened fence is a thing the user
        chose and can see, rather than a silent standing grant. Optionally, once a session has set a
        root on a server, stop trusting the slashy heuristic for that server and treat unclassified
        strings as paths (fail-closed), with D-48's learn-on-pause absorbing the noise — that is
        option (c) scoped to servers where a root is actually in play, instead of everywhere.
    (a) **One MCP child per session** — *does not fix the above*, since the exploit fits in one
        session. It fixes the milder correctness bug (B's relative path resolving against A's root)
        and it is what `file_utils`' own SPEC assumes. Worth doing on its own merits, and it becomes
        **required** the moment sessions stop sharing a root — i.e. D-36 (worktree isolation) and
        X-14 (sessions on different forks), which is precisely the crack D-47e named. Spawn lazily
        on a session's first call so a session that never touches MCP pays nothing, keeping what
        D-47e actually cared about.
    (c) Fail-closed on *every* unclassified argument everywhere: safest, noisiest, and (b)'s scoped
        version gets most of it for far less friction.
  - **Not a `file_utils` defect.** Its SPEC is explicit that containment is the host's job and that
    each process belongs to one agent. JLCode is the party that broke that assumption.

- **`readOnlyHint` gap (minor, found by P7c 2026-08-11).** All six `file_utils` tools bridge as
  `[command, presumed]`, including `read_file_range`, which is genuinely read-only — the server
  advertises no `readOnlyHint`, and D-47b classifies conservatively when it is absent. Correct
  behaviour, mildly annoying result: every anchor *read* needs an approval in manual mode. Two
  independent fixes and they compose: teach it once through D-48's learn-on-pause, and/or add
  `readOnlyHint: true` to that tool upstream (a second small PR to `JEL-LL/file_utils`).

- **H-07 — the browser's TTS jams: an utterance that fails leaves the UI stuck "speaking" forever.**
  On Joshua's unfiled observed-items list as one line ("TTS jamming intermittently") from
  2026-08-06; **reproduced and FIXED 2026-08-08 (D-70)**, shipped with X-13 because auto-read makes
  an intermittent jam constant.
  - **Symptom.** The per-message 🔊 turns to ◼ and stays there with nothing being read. Clicking the
    same message again clears it, which is why it read as a shrug rather than a bug — and why it
    looked intermittent: it depends on which terminal event the engine happened to pick.
  - **Cause.** `toggleSpeak` (`web/src/App.tsx`) registered `u.onend` and **no `onerror`**. Chrome
    fires `error` **instead of** `end` on every failure path, and those paths are ordinary, not
    exotic: `interrupted` whenever one reply replaces another, `synthesis-failed` on a cold engine,
    `not-allowed` with no user gesture. Any of them left `speakingId` latched, and the single
    `speakingId` invariant is what the whole feature rests on.
  - **Observed** (real Chrome, VISUAL-LOG "X-13"). Twenty replies each replacing the last:
    **19 ended `error: "interrupted"` with no `end` event**, and one was accepted by `speak()` and
    **never started at all** (~5% dropped outright — the "intermittent" in one number). The
    deterministic case is simpler: click 🔊 once on a cold engine and wait — **five fresh browsers,
    five permanently latched buttons**, every one `error: "synthesis-failed"` with `speakingId`
    still set fifteen seconds later.
  - **The fix — one owner, and every exit accounted for.** `web/src/tts.ts` owns `speechSynthesis`
    for the whole client; the 🔊 button and auto-read are both callers, so the UI's idea of
    "speaking" and the engine's cannot drift. Every terminal event is handled; our own cancels are
    told apart by a **generation counter** rather than an error code (the replaced utterance's
    `interrupted` arrives *after* the replacement is registered); `speak()` **never shares a task
    with `cancel()`**; and two watchdogs — no `start` within 4s, no `end` within a generous estimate
    — reset the channel even when the engine says nothing at all. Re-measured in the same rig:
    **0/5 latched**, cleared at 61ms by the `onerror` handler, with neither watchdog needed. That
    ordering matters: the fix addresses the cause, and the watchdogs are the backstop.
  - **Deliberately not done: chunking.** It is the usual hedge against Chrome's ~15s cutoff on long
    utterances, which **could not be reproduced here** (an 1,800-character utterance ran past 40s
    with no cutoff). Chunking would pay a certain ~300ms gap at every sentence boundary — the
    measured `start` latency, once per chunk — against a bug this container cannot demonstrate. A
    periodic `resume()`, free on a healthy engine, hedges it instead. **If Joshua ever hears a reply
    cut off at about fifteen seconds, chunking is the fallback and `tts.ts` is where it goes.**
  - **Coverage.** `test/web-tts.test.ts` — the fake engine is built to the *measured* behaviour
    (error instead of end, asynchronous `start`, a `speaking` flag that lies), so each test is a
    state the old shape could enter and never leave.

- **H-05 — a fork or branch-switch *during a running turn* re-parents the in-flight reply; the
  pointer moves even when the edit is rejected.** Found 2026-07-28 by inspection + a scratch
  repro, after Joshua asked what happens if you edit a message while the model is working.
  **FIXED 2026-07-31** — see the fix section at the end of this entry for what shipped.
  - **Symptom.** Pencil-edit an earlier message mid-stream: the browser shows
    *"Session is busy; queue the message instead."* and then the model's reply **disappears** from
    the transcript. After a reload the transcript can show a single orphaned assistant message
    where the conversation used to be.
  - **Cause — two independent holes.**
    (a) `Session.editFork` (`src/session/session.ts:686`) moves `activeLeaf` to the edited entry's
    parent **before** calling `send()`, and `send()`'s busy guard (`:766`) throws *after* the move.
    The route catches the throw and returns 400 (`src/server/server.ts:576`), but nothing rolls the
    pointer back. (b) `POST /session/:id/rewind` → `setActiveLeaf` (`:676`) has **no** busy guard at
    all, so the branch arrows move the pointer under a running loop — and that path *feels* passive,
    which is what makes it the likelier way to trip this. The UI disables neither affordance while
    working (`web/src/App.tsx:1262`, `:1301`). Either way the running loop appends its
    assistant/tool entries via `pushEntry`'s **default** parent — whatever `activeLeaf` happens to
    be when the stream finishes (`:1070`, `:1117` → `conversation/tree.ts:27`).
  - **Observed** (scratch repro against `dist/` with a driver parked mid-stream). Editing the
    *first* user message left `activeLeaf = null`, so the reply attached to the **root** as a second
    top-level branch and the replayed path became one lone assistant message with the entire
    conversation off-path. The arrow case recorded a reply generated from branch **B** as a child of
    branch **A**, yielding a path with two assistant turns back to back and the prompting user
    message stranded on the other branch. The session then settles to `idle` and keeps building on
    the corrupted branch.
  - **Why it looks like data loss.** `editFork` mutates the field directly instead of going through
    `setActiveLeaf`, so **no `active-leaf` event is emitted**. The client's reducer only advances its
    leaf when `entry.parent === s.activeLeaf` (`web/src/session-state.ts:139`), so the reply is
    folded into `entries` but never rendered while the streaming overlay retires. On disk the
    entries carry the wrong `parent`, and `load()` rebuilds `activeLeaf` from the last entry record
    (`persist/conversation-store.ts:162`) — so a reload faithfully restores the damaged shape.
    Nothing is actually lost (append-only), and the orphan renders as a sibling so ‹1/2› navigates
    back; you just have to know that's what happened.
  - **Not affected.** The in-flight call is never aborted (only `stop("hard")` touches
    `abortController`), and there is never more than one turn in flight — one loop, one leaf per
    session, and `send()` does refuse while running.
  - **The fix — Joshua's call: pin the turn's parent at turn start** (D-54). `send()` records the
    active leaf in `Session.turnLeaf` before the first append; `pushEntry` defaults to that pin and
    advances it, so the turn's entries chain off each other regardless of later pointer moves. The
    pin outlives an approval / ask_user / compaction pause and a spend-cap block — all of which
    resume the *same* turn — and is released when the loop settles (an `advance()` wrapper owns
    that). It is also the leaf every wire build for the turn walks (`buildRequest`, `compact`,
    the watchdog, auto-title), so a mid-turn switch can't re-shape the request in flight.
    Alongside it: `appendEntry` moves `activeLeaf` only when the append continues the branch it
    points at (`load()` mirrors the rule, tolerating pre-fix logs whose edit-fork moved the pointer
    silently); `editFork` checks busy **before** mutating and routes the move through
    `setActiveLeaf`, which now accepts `null` for a fork of the first message. The guard-only
    variant (reject mid-turn navigation) was considered and is explicitly *not* what shipped.
  - **UI.** The affordances stay enabled — the point is to *allow* reading another branch mid-turn.
    One change was needed: `assistant-start` now carries the pinned `parent`, and the browser draws
    the streaming overlay only while the branch in view is the one the turn belongs to. Without it
    the live text trailed the reader onto whatever sibling they switched to.
  - **Coverage.** `test/fork-rewind.test.ts` gained the parked-driver shape from the repro (park the
    stream, act, release, assert the parent): the arrow case, the rejected-edit case, the pin
    surviving an ask_user pause (asserting the *replayed* branch too), and the persistence replay.
    Plus store-level tests for both replay rules and a reducer test for the overlay's branch.
  - **Why it mattered beyond the bug: X-14.** Joshua wants **multiple agents running on different
    forks at the same time**. Pinning the turn's parent is the correctness floor under that — the
    invariant "a turn's entries belong to the branch that turn started on" is exactly what has to
    hold once more than one live session can touch one conversation tree. **X-14 is unblocked**;
    its remaining questions (tree copy vs shared instance, rail/UI, spend roll-up) are untouched.

- **H-04 — streamed `reasoning_details` were appended, not merged; every signed thinking block
  was stored malformed.** Found 2026-07-28 (the *second* `Invalid signature` report, after H-02's
  provider pin was already working); **FIXED 2026-07-28.**
  - **Cause.** OpenRouter streams `reasoning_details` as **deltas keyed by `index`**: the text
    arrives in pieces and the `signature` lands in a final fragment carrying no text.
    `accumulate()` did `reasoningDetails.push(...ev.value)` — appending fragments. One real turn
    was stored as four blocks, all `index: 0`: `text:"I"`, `text:" should just confirm…"`,
    `text:" being asked."`, and a fourth holding only a 380-char `signature`. Replaying that
    sends four partial thinking blocks plus an orphan signature covering content that was never
    reassembled, so the provider rejects it.
  - **Why the H-02 pin didn't save it.** The journal (added by D-49) showed the pin *working* —
    call 1 Bedrock, call 2 pinned to Bedrock and honored — and call 3 still failing. Same
    provider, same block, accepted then rejected. That ruled routing out and pointed at the
    payload. **Both defects were real and independent**: H-02 is a genuine cross-provider hazard,
    H-04 was corrupting the blocks regardless of where they were sent.
  - **Fix.** `ReasoningAssembler` in `src/llm/stream.ts` folds fragments by `index` —
    content fields (`text`/`data`/`summary`) concatenate, envelope fields
    (`type`/`format`/`signature`/`id`) take the latest. Details with **no** `index` keep the old
    one-entry-each behaviour (other providers don't fragment), and non-object details pass
    through untouched. Still opaque per D-14: reassembling a stream the way the protocol defines
    is not interpreting it.
  - **Verified.** +6 Tier-0 tests using the fragment shapes taken verbatim from the failing
    conversation — merge-into-one-signed-block, distinct indices stay separate in first-seen
    order, encrypted `data` concatenation, un-indexed passthrough, opaque non-objects, and
    fragments delivered as one whole-array delta. Both replayed Fable tests (the D-14 verbatim
    round-trip) still pass. **275 Tier-0/1 green.**
  - **Known limitation:** conversations recorded *before* this fix still hold fragmented
    reasoning on disk and will keep failing on resume — the log is append-only and is not
    rewritten. Start a new conversation.

- **H-03 — Ctrl-C didn't stop `serve` while a browser tab was open; and it skipped the flush.**
  Found 2026-07-28 (Joshua: *"control c doesn't kill the server, it just appends ^C"*);
  **FIXED 2026-07-28.**
  - **Cause.** The SIGINT handler was `() => server.close(() => resolve(0))`. `server.close()`
    stops *new* connections and then waits for in-flight ones — and the multiplexed SSE bus
    (§11, D-43) is a request that never ends, so the callback never fired. The `^C` on screen
    was ordinary terminal echo; the signal arrived and was handled, the handler just never
    finished. Joshua confirmed the mechanism independently: closing the tab let Ctrl-C work.
  - **Second, quieter defect.** That handler bypassed the durability flush `POST /shutdown`
    ran via `closeServer` — so on the occasions Ctrl-C *did* exit (no tab open), queued
    conversation/journal records could be dropped and MCP children left unreaped.
  - **Fix.** One teardown for both paths in `src/server/shutdown.ts`: flush the store, journal
    and MCP children, then `server.close()` **followed by `closeAllConnections()`** to drop the
    held-open SSE streams so close can complete. Idempotent, so a repeated signal can't start
    two teardowns; a **second Ctrl-C exits immediately** without waiting for the flush, so a
    stalled write (D-46) can never produce a process the user can't kill from their terminal.
    Banner updated to say so.
  - **Verified.** +5 Tier-0 tests over a stub server that reproduces the hold-open behaviour
    (flush-before-close ordering, completion despite a held connection, shutdown still
    completing when the flush throws, idempotency, and tolerance of a server without
    `closeAllConnections`). Plus an out-of-band real-process repro: `serve` + a live SSE
    stream + `SIGINT` hung before the fix and exits after it, and the same for
    `POST /shutdown`. **269 Tier-0/1 green.**

- **H-02 — OpenRouter re-routes mid-conversation; replayed reasoning signatures then fail.**
  Found 2026-07-28 in real use (Opus 5 via OpenRouter); **FIXED 2026-07-28 (D-49).**
  - **Symptom.** Two turns succeed, the third dies with
    `400 … messages.1.content.5: Invalid signature in thinking block`, naming
    `Claude Platform on AWS` with `Amazon Bedrock` in `previous_errors`. Message *1* is the
    **first** assistant turn — a block signed two turns earlier.
  - **Cause.** `ChatRequest` carried no `provider` field, so OpenRouter chose a backend per call.
    Anthropic `thinking` blocks carry a signature only the minting deployment can verify, and
    D-14 replays `reasoning_details` verbatim — correctly. The bug was never the replay; it was
    that the replay *target* moved. Nothing recorded which backend served a turn, so the switch
    was invisible until it failed.
  - **Fix.** The reported backend is captured from the stream (`chunk.provider`), stored on the
    `AssistantEntry`, and folded back out of the replayed window by `pinnedProvider()`; later
    requests send `provider:{order:[pin],allow_fallbacks:false}`. Derived, not stored as state —
    so old logs don't pin, forks follow their own branch, and a compaction `replayCut` releases
    the pin (no signatures survive a summary). The journal now records `provider`/`pinnedTo`, so
    a re-route is visible at the turn it happens instead of two turns later.
  - **Verified.** +15 Tier-0 tests — `pinnedProvider` fold (first-turn-wins, no-provider logs,
    release-at-cut, re-pin after cut, per-branch on a fork), stream capture/accumulate,
    cache-hit round-trip (a hit would otherwise drop the pin), and session end-to-end
    (no pin on call 1, binding pin on 2+, unmoved by a later turn reporting elsewhere).
    **264 Tier-0/1 green.** Live-checked against OpenRouter that chunks carry `provider`, that
    `order` takes the reported display name verbatim, and that an unroutable pin 404s rather
    than silently falling back.
  - **Known cost:** a pinned conversation gives up OpenRouter's failover. Deliberate — a
    failover would reject the history anyway (D-49).

- **H-01 — `AppendLog` write failures are silent; open fds are unbounded.** Found 2026-07-24;
  **FIXED 2026-07-24 (D-46).** Both weaknesses in `src/persist/append-log.ts` are closed:
  - **Silent dropped writes → a blocking, recoverable pause.** `append()` no longer swallows
    write errors, and `flush()` no longer awaits a *swallowed* tail (it now **rejects** while a
    write is stalled, so read-your-writes can't report success after a failure). A failed record
    stays at the **head** of the queue with later appends stalled behind it — draining past a
    failure was the real corruption risk (record N+1 landing with a `parent` that never wrote →
    dangling tree on load). The store raises a fault, `server.ts` stops discarding the promise,
    and the session enters **`awaiting-persistence`**, reusing the hard-stop unwind so a running
    turn settles at its existing safe points. The browser shows a blocking banner with **Retry**
    (fix the disk → the queued records land in order) plus an explicit, confirm-gated discard.
  - **Unbounded open descriptors → none retained.** Each record now opens/writes/fsyncs/closes
    under `await using` (`Symbol.asyncDispose`), so no fd outlives its write. Measured: the extra
    open/close is within run-to-run noise of the ~140ms fsync that dominates. Verified the test
    discriminates — the old shape leaks +60 fds across 60 conversation logs, the new one +0.
  - **Not at risk (unchanged):** interleaved/garbled JSONL (one serialized queue per file);
    a crash-torn *last* line is still dropped by the tolerant loader parse.
  - **Verified:** +13 Tier-0 tests — `append-log` fault/stall/retry/discard/fd-growth (failure
    injected for real via a read-only dir → EACCES, not an fs mock), `persistence-fault`
    store→session→HTTP round trip incl. refusing new work while stopped and a coherent tree
    after recovery, and the `web-session-state` fold. **206 Tier-0/1 green.**
  - *Note: the separate `test/append-log.test.ts` **flake** was root-caused earlier to fsync
    latency and fixed with a realistic timeout — unrelated to the defects above.*

## X-40 — switch model, keep the key (designed and **built** 2026-09-10)

Sized from Joshua's question round; the decisions and their rationale are **D-82 / D-82a**, three
build-time calls are **D-82b**, and the user-visible surface is **SPEC §4**. This section is the
build plan as written *before* the build, kept intact because it is still the shortest description
of what the command does; **everything in it shipped.** Where it lives:
`src/config/model-command.ts` (the command, the four pickers, the report),
`src/config/operations.ts` (the pure derive/find-or-create/walk-up/MRU operations),
`src/config/describe.ts` (the window + threshold lines, shared with `config which` so the two
cannot disagree), `src/llm/models.ts` (prices and limits off the same daily fetch),
`src/server/session-factory.ts` + `src/session/session.ts` (`createSessionRetarget` →
`Session.adoptConfig`), and `src/server/server.ts` (the re-resolve at the top of a user turn).
Tests: `test/config-model-switch.test.ts`, `test/serve-config-switch.test.ts`, plus the new catalog
cases in `test/model-catalog.test.ts`.

**The problem.** Putting a folder on a different model takes `config add` (which prompts for a key
it has no way to know is the one this folder already uses) plus `config use`, with the key copied
out of `config.json` by hand. The key is the one thing that must not move, and it was the one thing
the old path made you move.

**The command.** `jlcode config model [<slug>] [flags]` — under the existing `config` namespace, not
promoted to top level.

- **Derive, don't create from nothing.** Take the key from the config this directory resolves to;
  find-or-create a sibling for the target model. Identity is the pair **(key, model)**.
- **Three outcomes, named distinctly:** created a new config · switched back to an existing one ·
  already on that model, no change.
- **Name:** directory basename + model minus vendor prefix → `JLCode — claude-sonnet-5`.
- **Carried:** effort, mode, approval, system addendum, sampling, watchdog, toolRounds, environment
  — and **every non-default one is printed**, so what you are now running under is stated.
- **Re-derived, never carried:** `pricing`, `compaction.contextLength`, `compaction.thresholdTokens`,
  `acceptsImages`. Catalog-known mismatches (effort on a non-reasoning model, `max_tokens` above the
  output cap) are **warned about by name, not clamped**.
- **Also printed:** price per Mtok, against what the outgoing model cost.
- **Slug resolution:** OpenRouter catalog, exact match wins, else substring. Offline → accept the
  literal string with a warning, as `config set` already does.
- **Bindings walk up** to the nearest bound ancestor and rewrite *that* binding. `resolveForCwd` is
  exact-path today (`src/config/operations.ts:233`); the walk-up belongs to this command, **not** to
  `resolveForCwd` itself — changing that would silently rebind folders that currently resolve to
  nothing across `which`, `serve` and `chat`.
- **Unbound folder → prompt for name and key inline**, through a create-and-bind helper shared with
  `config add`, which gains **`--use`** so the same thing is one scriptable line.

**Pickers.** Every ambiguity is a numbered list you answer with a number — never an error you retype
past. Four sites: a short name matching several models · a key+model tie between two configs · an
argument that matches both a model and a config name · and the bare `config model`, which lists the
models already set up under this folder's key, **most-recently-used first** (so the back-and-forth
round trip is always `1`) with a final **`other…`** entry that searches the whole catalog and
presents the matches as a second picker.

**Every prompt has a flag**, `--key` included — bad form, and it exists anyway. A non-interactive
run (no TTY) refuses and **names the flag that would have answered the prompt**, so an agent driving
JLCode learns the invocation iteratively by being told rather than by reading source. This is also
how the Tier-0 tests drive the real code path instead of a branch around it.

**New state.** A per-folder recently-used list of config ids, reordered on each switch (it is what
makes the picker's ordering possible). Prune entries whose config was removed by `config remove`.

**The server side (D-82a).** The server notices — the CLI knows nothing about it. It already
re-reads config per new thread (`src/server/serve-command.ts:58-63`); add a re-resolve **at the top
of each user turn**. Explicitly *not* per LLM call: an `ask_user` or approval pause lands mid-cycle,
where the assistant message above it carries signed reasoning from the outgoing model, and switching
there hands model B model A's signed thinking — the shape D-28/D-38 forbid. A thread that no longer
fits the new model's window gets the **ordinary over-window error**; no compact-on-switch, no
per-thread refusal, no provenance-marker machinery. A server started with `--config <name>` is
pinned and says so itself rather than being warned about from outside.

**Tests (Tier 0, free).** Find-or-create returns the same config twice for one (key, model) · the
three outcomes are distinguishable · the four model-specific fields do not survive a switch while
the carried ones do · walk-up binds the ancestor, not the cwd · a non-TTY run refuses naming the
missing flag · the recently-used list orders the picker and survives a `config remove`. Tier 1 is
not obviously needed — nothing here talks to a model — beyond the existing catalog fixture for slug
resolution.

## X-42 — talking to OpenAI directly, without OpenRouter (**sized 2026-09-10, not designed, nothing built**)

Answering Joshua's *"how big of an undertaking would it be?"* — sizing before designing, per **D-75**.
The row and its two durable findings are **DECISIONS X-42**; this section is the breakdown. **Nothing
here is a commitment**: it is written so that picking the row up later starts from measurement rather
than from a fresh read of the LLM layer.

**Headline: ~a day for a correct, shippable path — and the client is only ~2 hours of it.**

**Why the client half is small.** `LlmDriver` (`src/llm/types.ts`) is a one-method interface and
`OpenRouterClient` (`src/llm/client.ts`) is 78 lines behind it. Session, streaming accumulation,
tools, compaction and spend all talk to the interface, never to OpenRouter. And the wire format is
already the right one — `src/llm/types.ts` opens by calling itself OpenAI-compatible. **This is a
sibling class, not an abstraction layer.**

### Tier 1 — the client (~2 hours)

Four wire deltas, and the mapping stays **inside the client** (see the cache trap below):

- Base URL; drop `HTTP-Referer` / `X-Title`.
- **Drop `usage: {include: true}`** — an OpenRouter extension; OpenAI 400s on unrecognized body args.
  This is the one guaranteed must-fix, and **worth confirming with a single `curl` before writing
  anything**, since the whole "same protocol" premise rests on how strict that endpoint actually is.
- Guard `req.provider` off the body, same reason.
- Map `reasoning: {effort}` → `reasoning_effort`. `{enabled:false}` has no clean equivalent (nearest
  is `"minimal"` on gpt-5) — a small honesty question for the `none` effort setting, not a blocker.

**Three things that look like blockers and are already handled by accident:**

| Looks like a problem | Why it isn't |
|---|---|
| Prompt caching (D-26/D-58) | `supportsCacheControl()` gates on `anthropic/`\|`claude`, so a `gpt-*` model gets **zero breakpoints — which is correct**: OpenAI caches automatically above 1024 tokens, no markers wanted. And `mapUsage` already reads `prompt_tokens_details.cached_tokens`, which is native OpenAI. **Cache reporting works on day one, for free.** |
| `reasoning_details` / D-14 | Chat-completions never returns it from OpenAI, so the opaque round-trip no-ops. (Encrypted reasoning lives in the Responses API — a different endpoint, and not part of this row.) |
| Provider pinning (D-49/H-02) | Pins come from a top-level `provider` field in the stream chunks. OpenAI sends none, so none is ever recorded and none is ever sent. |

### Tier 2 — the catalog (~3–4 hours, and the reason this isn't a two-hour job)

OpenAI's `GET /models` returns `{id, object, created, owned_by}`. **No `context_length`, no
`pricing`, no `architecture.input_modalities`, no `supported_parameters`.** Five things in
`src/llm/models.ts` go dark at once:

| What | Consequence |
|---|---|
| `resolveWindow` | 128k `FALLBACK_CONTEXT_WINDOW` for everything — gpt-5 is 400k, so it compacts ~3x too early |
| `parsePrices` | And OpenAI sends no `usage.cost` either, so **both** spend paths go blind → $0.00 |
| `imageSupport` | Every model answers `"unknown"` |
| `supportsReasoning` / `maxCompletionTokens` | X-40's switch warnings go quiet |
| `modelIds()` | `config model <slug>` searches a list of bare ids with nothing behind them |

Every one has a hand-edit override already in the schema (`compaction.contextLength`, `pricing`,
`acceptsImages`) — **which is why this is a day and not a week**. But shipping on the overrides alone
gives a first OpenAI config that silently compacts early and reports $0.00 spend, and that is
**exactly the D-58/H-06 shape** this repo keeps getting bitten by: a run that looks correct, errors
nowhere, and is merely wrong and expensive. So the honest version bundles a small **static table**
(~15–20 models: window, price, modalities) merged with the live id list, behind a `ProviderCatalog`
seam — plus a standing staleness chore, which should be stated out loud rather than discovered.

### Tier 3 — config schema and UX (~2 hours)

`openRouterKey` is the field name, touched in `src/config/store.ts`, `src/config/operations.ts`
(×3), `src/config/commands.ts`, `src/config/model-command.ts` (×3), `src/server/server.ts`, and both
command entry points — plus ~40 test files that build fixture configs.

**Cheapest correct move:** add `provider?: "openrouter" | "openai"` (absent = openrouter, so every
existing config keeps working — **D-68**'s pass-through loader already carries unknown fields), add an
optional `apiKey`, and have `normalizeModelConfig` coalesce the legacy name. Two lines in the loader,
**no test churn**, and the misnamed field dies on its own schedule instead of costing a 40-file rename
up front. Then: the `config add` prompt wording and a provider question, `config model`'s catalog
search, the `--key` help text, and `hasKey` on `/config`.

### Tier 4 — tests (~1 hour)

`test/helpers/live.ts` resolves the key from `OPENROUTER_API_KEY` or the first stored config; a live
OpenAI tier needs a provider-aware sibling and its own fixture set. Tier-0/1 coverage of the new
client is cheap — the `test/llm-client.test.ts` pattern (injected `fetch`, assert the body) transfers
directly, and asserting **what is *absent* from the body** (`usage`, `provider`) is the test that
matters most.

⚠ **The cache trap, and it costs real money.** `requestSignature` (`src/llm/cache.ts`) hashes the
`ChatRequest`, **not** the wire body — so the effort→`reasoning_effort` rename is invisible to the
D-24 fixture cache **as long as it happens at the wire boundary**, exactly where D-58 put the cache
breakpoints and for the same reason. Lift it into `buildRequest()` instead and every committed
Tier-3 fixture invalidates at once and must be re-recorded live. Same trap D-81 sprang.

### The thing to know before adding a `provider` field

The `provider` field on `ChatRequest` and the whole D-49 pinning machine are OpenRouter-shaped
concepts that become dead weight on one of two drivers. That is fine and not worth refactoring — but
it is the seam where a **third** provider stops being cheap. **Direct OpenAI is a day precisely
because it is the same protocol; direct Anthropic would not be** — the Messages API is a genuinely
different wire format (system as a top-level field, content blocks end to end,
`tool_use`/`tool_result` rather than `tool_calls`, native `thinking` blocks). KiloCode's own split is
the precedent D-78a already cites: `anthropic-messages.ts` and `openai-chat.ts` are two
implementations, not one parameterized one. A `provider` enum on `ModelConfig` will read like a
portability promise; it is worth writing down here that it is not one.
## X-43 — showing Joshua a file the model never read ✅ *(designed and built 2026-09-10, shipped in `982b207`)*

Decision and rationale: **D-83**. The failure that prompted it: `cv_e794cbe415ca`, where a screenshot
the model had never seen was announced as one it had captured, over a broken image icon.

**The shape.** `file_url` takes paths, fences them, and mints a token. The tool result hands the agent
back URLs to paste into its own markdown; the bytes stay on disk and never enter the wire.

```
agent:  file_url(paths: ["reports/chart.png"])
tool:   /conversation/cv_ab12/file/fu_9f3c/0   (image/png, 96 KB)
agent:  ![chart](/conversation/cv_ab12/file/fu_9f3c/0)
browser: GET that path -> re-resolve under fenceRoot -> 200 image/png
```

The token is minted by the tool because **the entry id does not exist yet** — ids are assigned at
append time (`newId("e")`), so a tool cannot address its own result the way `entryView` addresses an
attachment. One token per call, `<index>` picks the file within it.

**Build steps.**

1. `src/tools/file-url.ts` — the tool. `kind:"read"`, `mutates:false`, `pathArgs:["paths"]` so the
   fence check happens at the existing enforcement point (D-19). Per path: resolve, stat, classify
   with `classifyFile` (D-78b — bytes decide, never the extension), hash, refuse binaries by name.
2. `src/tools/types.ts` — `ToolResult.files?: SharedFile[]`, and `ToolContext.conversationId?` so the
   tool can write the conversation half of the URL.
3. `src/conversation/types.ts` — the tool `Entry` carries `files?: SharedFile[]`, beside `attachments`.
4. `src/session/session.ts` — `appendToolResult` puts `files` on the entry; the context gains the id.
5. `src/server/server.ts` — `GET /conversation/:id/file/:token/:index`. Live session first, disk
   second (same as the attachment route). Re-resolve under the **recorded** `fenceRoot`, re-classify
   the bytes, serve with `nosniff`. Missing, moved or now-binary → 404, per Joshua's call.
6. `src/tools/registry.ts` — add to `defaultTools`.
7. Tests (Tier 0): mint + URL shape, fence escape refused, binary refused at mint, the three
   content types, and a route test for serve / 404-when-gone / traversal.

**Deliberately not in this slice.** No `entryView` change (the URL lives in the tool's own text, so
the transcript needs nothing new); no rewriting of relative paths in markdown (D-83 rejects it); no
URL from `write_file`; no stale-content UX beyond the 404.

**Still open, and adjacent.** The web client sends **no `Content-Security-Policy` at all**, so
markdown may already fetch images from any origin — an exfiltration channel that got sharper the day
`browser_snapshot` started pulling untrusted page content into the context. `img-src 'self' data:`
would close it, and `file_url` is what makes that affordable, since the legitimate case then has a
same-origin path. **Filed as X-44** (2026-09-13), alongside **X-45**, the per-tool MCP block list
that would let `browser_run_code_unsafe` be removed rather than merely prompted for.

## Later (post-v1; see DECISIONS "Deferred" X-01…X-18)

> **Convention (Joshua's call, 2026-08-09): nothing leaves this list.** A row that
> ships is struck and tagged with the decision that closed it, so the list still
> answers *what's left* at a glance while staying the index of everything ever
> deferred — including the ones already done, which is where a year-from-now
> question starts. The filed-and-fixed entries above carry the reasoning.

**Still open:**
*Filed 2026-12-03:*
~~a pull-out terminal from the bottom of the screen, opened in the workspace folder (X-63)~~ ✅ ·
**two prices in the top bar: the thread's own spend, and it plus everything under it, which the cap then means (X-64)** ·
**a switch to turn the tool-round pause off before starting work, not only after it has paused you (X-65)** ·
**threads not x'd stay under "live" across a server restart or crash (X-66)** ·
*Filed 2026-09-13 off Joshua's observed-items list — ten rows, nothing built:*
**an old `?session=` link opens the wrong thread (X-50(1) — the other half, X-50(2), shipped); widened 2026-12-03: a history peek writes the URL too, and a pasted link opens a peek of a thread that isn't live** ·
**the TTS control cluster — question-block 🔊, pause, speed, play-from-here, control placement, a heard mark (X-51)** ·
**auto-safe is manual with extra steps: its allowlist has no editing surface (X-49)** ·
**a composer note is swallowed when the pause is an `ask_user` question — reverses D-51 (X-47)** ·
**`run_command` cannot say *why* it is running what it is running (X-48)** ·

the unexplained full-prefix cache break in `cv_3281bc4bdbce`, residue of D-81 (X-52) ·
how long a finished command took (X-54) ·
the model chip still tail-cuts in the rail — X-29/D-71's surviving surface, **peek before fixing** (X-46) ·
*Filed 2026-09-13 alongside X-43:*
**no `Content-Security-Policy`, so assistant prose is an exfiltration beacon (X-44)** ·
**MCP config can disable a server but not one of its tools (X-45)** ·
*Older:*
**a direct provider connection — OpenAI without OpenRouter; sized ~a day, catalog is the cost (X-42)** ·
recovering a thread that no longer fits its window: summarize what fits, replay the rest as a user message (X-41) ·
**copy an assistant reply's markdown to the clipboard (X-18)** ·
**multiple live sessions on different forks of one conversation (X-14)** ·
**reasoning notes default-open, a browser-side UI preference (X-16)** ·
agent-facing background commands — start/poll/tail/kill (X-36) ·
**the model reading images — sized, phased, in build (X-37 → Phase 8, D-78)** ·
symbol navigation over MCP, route sized, home undecided (X-34) ·
Notifications (external push, P-02) ·
agent-directed minimize/expand (X-08) · **agent orchestration / sub-threads (§27, D-35) — designed as X-56, build plan Phase 9 (with per-thread model switching)** ·
**workspace isolation via git worktrees (§27, D-36)** · remote control / fleet view (§18) ·
browser-driven app testing · VS Code webview · response-caching product feature (§21) ·
file viewer & upload/download chrome.

**Shipped since:**
~~the 5-minute cache TTL is the wrong one for a thread that shells out (X-53)~~ ✅ D-112/D-113 ·
~~the Remember button's path chip is dark-on-dark, and mermaid asked the OS for a theme (X-55)~~ ✅ D-85 ·
~~promoting a peek repaints as a hang — X-50's second half (X-50(2))~~ ✅ D-85a ·
~~switch model in a folder and keep its key — `config model` (X-40)~~ ✅ D-82/D-82a/D-82b ·
~~a `write_file` preview instead of raw JSON (X-23)~~ ✅ D-63 ·
~~a context-usage meter beside the spend chip (X-24)~~ ✅ D-61 ·
~~per-user-turn timestamps so the model knows the date (X-25)~~ ✅ D-64 ·
~~a blip when a session needs attention (X-26)~~ ✅ D-65 ·
~~a settable compaction threshold, e.g. 171.5k (X-27)~~ ✅ D-62 ·
~~TTS auto-read when the agent hands the turn back (X-13)~~ ✅ D-70 ·
~~auto-read the workspace's `AGENTS.md` into the system prompt (X-15)~~ ✅ D-69 ·
~~auto-re-title a thread as it drifts (X-17)~~ ✅ D-66 ·
~~the agent's shared todo list (X-31)~~ ✅ D-74 ·
~~a visible, configurable command watchdog + a per-call `timeout` (X-33)~~ ✅ D-76 ·
~~`run_command` `cwd` + an `apply_edits` refusal that names the sibling file (X-35)~~ ✅ D-76.

**Closed without a fix:**
~~the model seeing its own output budget (X-32)~~ — no fix (D-75): the ceiling could be stamped, but
a live meter cannot exist, since the only channel to a generating model is a prompt already sent.

---

## Milestones
- **M1 — "Talk to a client":** Phases 0–2 (selected config → real conversation, headless).
- **M2 — "Does real work":** Phase 3 (sandboxed tools under mode/approval).
- **M3 — "Real product":** Phases 4–5 (persistent, forkable, in the browser).
- **M4 — "Fable-proof at scale":** Phase 6 (compaction, O-02 resolved). ✅ **done (2026-07-24)** —
  P6a trigger detection + P6b safe-harbor engine + P6c trigger-mode UX / cross-model path / live
  Fable validation.
