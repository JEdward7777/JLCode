# JLCode

A from-scratch coding agent (a KiloCode replacement) built to be simple to
maintain: per-client model configurations, its own OpenRouter connection, and
explicit **Ask / Plan / Code** modes.

The agent runs on the machine that holds your code; **you drive it from a
browser over HTTP** — see [How you drive it](#how-you-drive-it) below.

> **Status:** see the "Current status — resume here" block at the top of
> [`harness/ROADMAP.md`](harness/ROADMAP.md) — that block is the single source of
> truth for what is built, and it is updated at every milestone.

The design lives in [`harness/`](harness/) — start with
[`harness/SPEC.md`](harness/SPEC.md) (what), then
[`harness/ARCHITECTURE.md`](harness/ARCHITECTURE.md) (how) and
[`harness/DECISIONS.md`](harness/DECISIONS.md) (why). Agent operating notes are
in [`CLAUDE.md`](CLAUDE.md).

## Run it with npx

JLCode is **not on the npm registry**; install straight from this repo. npm
clones it, runs `prepare` (compiles TypeScript *and* builds the browser client),
then runs the `jlcode` bin:

```bash
npx github:JEdward7777/JLCode help
```

First-time setup — just serve, and set the model up in the browser:

```bash
npx github:JEdward7777/JLCode serve               # → http://127.0.0.1:4517
```

Then **open <http://127.0.0.1:4517/> in a browser** — that is the interface. With
no model configured yet, the thread shows what to do: get an OpenRouter API key at
<https://openrouter.ai/keys>, press **Set up a model**, paste the key, choose a
model and press **Create**. The first config made for a folder becomes its default.

Or set it up from the terminal first:

```bash
# The OpenRouter key is read from stdin (or $JLCODE_ADD_KEY) — never from argv.
npx github:JEdward7777/JLCode config add --name work --model anthropic/claude-sonnet-5 --use
```

(`--use` binds the current directory to the config it just made; without it,
`config use work` is the separate step that does the same thing.)

### Getting the *latest* code, not the first copy npx ever fetched

**npx caches by spec string, not by resolved commit.** `github:JEdward7777/JLCode`
keeps serving whatever it downloaded the first time, out of
`~/.npm/_npx/<hash>/node_modules/jlcode` — so a fix that is pushed is still not a
fix you are running. The reliable launch, and the one in daily use here, hands
npx a throwaway cache so it always resolves the current `main`:

```bash
npm_config_cache=$(mktemp -d) npx github:JEdward7777/JLCode serve
```

The trade is that every launch re-clones and rebuilds (tens of seconds) and
leaves a temp dir behind in `/tmp`. The alternatives are to clear the cache entry
by hand (`rm -rf ~/.npm/_npx/<hash>`) or to pin an exact revision, which is
worth doing when you want a *known* build rather than the newest one:

```bash
npx github:JEdward7777/JLCode#main serve     # branch, tag, or commit SHA
```

If you are working on JLCode itself, skip npx entirely and run the build
directly — no clone, no cache, no round trip:

```bash
node /path/to/JLCode/dist/cli.js serve
```

### On Windows

`VAR=value command` is POSIX shell syntax and does **not** work in PowerShell or
`cmd` — the variable has to be set as its own statement first. The throwaway-cache
launch above becomes:

```powershell
# PowerShell
$env:npm_config_cache = Join-Path $env:TEMP ("jlcode-" + [guid]::NewGuid())
npx github:JEdward7777/JLCode serve
```

```bat
:: cmd.exe
set "npm_config_cache=%TEMP%\jlcode-%RANDOM%"
npx github:JEdward7777/JLCode serve
```

npm creates the cache directory itself, so neither form needs to make it first.
Note that `$env:` / `set` persist for the rest of that shell session — open a new
shell (or set it back) when you want npm's normal cache again. The same pattern
applies to every other `VAR=1 npx …` line in this README, `JLCODE_FAKE_LLM=1`
included.

Two Windows differences worth knowing: config and data land under `%APPDATA%` and
`%LOCALAPPDATA%` rather than the XDG paths (see [Locations](#locations)), and the
`chmod 600` that protects `config.json` on POSIX has no real effect on Windows —
your OpenRouter key sits in a file with ordinary user permissions, so treat the
account it lives in as the security boundary.

To try it without spending money or configuring a key, use the built-in fake
echo driver:

```bash
JLCODE_FAKE_LLM=1 npx github:JEdward7777/JLCode serve
```

## How you drive it

**JLCode has no TUI and no editor plugin.** `jlcode serve` starts a local HTTP
server that hosts a pre-built React client and streams the conversation to it:

- **Down: SSE.** Tokens, reasoning, tool-call events, approval requests, spend
  updates and question forms stream over `GET /events` (one multiplexed bus
  per instance, resumable via `Last-Event-ID`).
- **Up: POST.** Discrete actions — send a message, approve/deny/**edit** a tool
  call, answer a question, switch branch, change mode/approval. (D-18)

Because the transport is plain HTTP, *where the UI runs is your choice*: the
same machine, another machine on the LAN, or your phone through a reverse proxy.
The agent, the sandbox fence, and your files stay put. On a phone-width screen the
page lays itself out for touch: the session rail becomes a drawer behind ☰, and the
top bar's secondary controls fold behind ⋯.

What the browser gives you: streaming markdown chat with a reasoning
disclosure, a left rail of concurrent sessions, live Ask/Plan/Code + approval
controls, edit-before-approve on tool calls, out-of-fence prompts, whole-tree
spend with a settable cap, branch/rewind arrows with pencil edit-fork, a
per-turn debug-journal drawer, lazy-loaded Mermaid diagrams, an MCP status
drawer, and a **todo list you share with the agent**. Every tool call leaves its result in the transcript — collapsed to the
tool, its arguments and a size hint, expandable to the full output — so you can
check the model's work instead of taking its summary on faith. An approval card
is also a chance to talk: anything you type in the composer while one is up rides
along with **Approve**/**Deny** and joins the transcript, so you can redirect the
run without waiting for the queue to drain at the next turn boundary. When the agent
**asks you a question**, its suggested answers are buttons — but they are only
suggestions: every question also has a text box for saying something it didn't think
of, and a **Skip** for saying nothing at all. A skipped question goes back as *"the
user declined — none of these"*, not as the closest option, so the agent can't quietly
proceed on an answer you never gave. The **todo list** sits between the transcript and the
composer: the agent keeps it as it works, and you can edit it — add, reword, re-order,
tick, delete — with **edit** and **Save**. A finished item can carry a short **note**
(*done — commit 6173b82*); the agent writes those as it strikes things off, and the ✎ on
a row lets you write one yourself. Saving is the whole commit, and it tells the agent
exactly what changed — added, reworded, struck, removed — so it need not re-read the
whole list to find out; it never starts a turn on your behalf. The list is per branch and outlives compaction, so it is the one thing a
long thread cannot forget. Each thread names
itself **early in the first exchange** and then keeps that name — naming it early is
what makes it nearly free, since the question rides a prefix the model has already been
paid to read. **Rename it yourself with the ✎ on its rail card and it stays put** — your
name is never overwritten, including after a restart. (`jlcode config set work
--auto-retitle on` brings back re-naming as a thread wanders, at one extra model call
each time the thread roughly doubles or gets compacted.) The tab title reads
`<thread> — <project folder>`, so two instances in two projects stay tellable apart.

**Your own terminal** is one key away: **F4**, or `terminal` in the top bar (behind ⋯ on a
phone), slides a real shell up from the bottom, in the workspace folder. It is yours — the agent
never sees it. Each thread has its own. Press F4 again and it is only hidden: what runs in it
keeps running until you ✕ the thread or stop the server (except, as in any terminal, a job left
behind by a shell that had already exited, or one started with `setsid`). Typing `exit` closes the
panel; opening it again gives you a new shell. Which threads have it open, and the last
screen of each, are remembered across reloads and server restarts (the running programs are not).
**Ctrl+Shift+C** copies the selection and **Ctrl+Shift+V** pastes (Cmd+C / Cmd+V on a Mac);
Ctrl+C goes to the shell. Drag the panel's top edge to resize it. The terminal has not been tried
on Windows.

When a session hands the turn back — a finished answer, an approval, a question,
a spend cap — and you are looking somewhere else, you get **a short blip and a
`●` on the tab title**. It stays quiet for the session you already have on
screen, several sessions settling at once share one note, and the `●` clears when
you look at the tab. The switch is *blip on attention* under **NOTIFICATIONS** at
the foot of the rail; it is on by default, but browsers only allow sound after a
click, so the first click you make in the tab is what actually arms it (toggling
it on plays the blip once, which is how you know it got through).

Under it is the louder neighbour: **read replies aloud**. With it on, the session
you have on screen *speaks* its reply the moment the turn comes back — or, if it
paused, tells you why: the question it is asking, the command it wants to run,
the context window filling up. It is **off by default**, since a voice starting
up unannounced is a fright rather than a notification. Only the session in view
ever speaks, so several running at once can never talk over each other — a
background one blips instead, which is the same division the two switches make
everywhere. Start typing and it stops mid-sentence, as does answering the thing
it just read to you or switching to another session; the ◼ beside the message (or
in the rail, for a pause) stops it by hand. Each reply still has its own 🔊 if you
would rather ask for one at a time. Same autoplay rule as the blip: the browser
wants a click first, so turning it on says *"Auto-read is on."* back at you —
which is also how you find out the machine has a voice installed at all.

When a turn fails, **↻ Retry** sits on the error. A failed attempt writes nothing
to the thread, so retrying re-sends exactly what was sent before — go top up your
OpenRouter credits, come back, click it, and the answer lands under the message
you already sent, with no "continue" typed in to restart things. The same button
appears if a running request goes quiet for 20s: that one abandons the model
request only, leaving background commands and your queued messages alone (Stop is
still there for everything else). Blips you never see — a rate limit or a 5xx is
re-sent automatically, with the backoff shown as it happens.

The agent can start a command **in the background** and carry on while it runs. The
running-commands panel above the composer lists it with a `background` tag, its
process id and a **Kill**. **Stop leaves background processes running**: it ends
the turn and any foreground command, nothing more. To end them too, pick **Stop and
kill processes** from Stop's ▾ menu. It covers this thread and its sub-agents, and
it works even when the thread is idle and only processes are running. When a
background process ends, the agent gets a short notice saying how it ended. The
notice shows in the transcript as a *process ended* card. If the process exited on
its own, or was killed by you or by its timeout, the notice starts a turn. A notice
caused by Stop waits quietly for the next turn: the rail reads *process notices
waiting*, and **Wake** delivers it if you want. Closing a thread kills its
processes.

On a long piece of work JLCode eventually stops and asks: *"50 model turns on
this message without finishing — still getting somewhere?"* with a **Continue**
button that doubles the budget and picks up exactly where it paused. Nothing is
lost when it asks — every tool call it made has already run — and typing a new
message instead is just as good an answer. A second button, **Continue, don't ask
again in this thread**, switches the question off for that thread and every
sub-agent it starts — it is written to the thread's log, so it holds after a
restart. Set where it first asks, or switch it off everywhere, per config:

```sh
jlcode config set work --tool-rounds 80     # ask after 80 model turns (default 50)
jlcode config set work --tool-rounds off    # never ask; the spend cap is the only brake
jlcode config set work --tool-rounds default
```

For a tree of sub-agents, "off" is read from the config of the thread you started.

Past threads are in the rail too, under **HISTORY** below the live ones — filtered
to the folder you're serving, with an *all folders* toggle. Clicking one **peeks**
at it: the transcript renders read-only from disk, with branch arrows to walk it,
while whatever was running keeps running behind you. Nothing is created by
looking — **typing is what picks the thread back up**, from the branch you're
looking at, and the card moves up into LIVE. That also means a browser tab left
open across a restart heals itself: the session it knew is gone, but the thread
is right there in the list. A past row takes the same ✎ to rename it and an ✕ to
drop it from the list; the ✕ only hides it — the conversation stays on disk, so
an oops is one hand-edited flag in `index.jsonl` away from coming back. Open a
session and never type in it and it doesn't join the list at all. Screenshots of
each slice are in [`harness/VISUAL-LOG.md`](harness/VISUAL-LOG.md).

MCP tools pass the same gate and fence as native ones. JLCode can't take a
third-party server's word for what its tools do, so it assumes the worst — the
tool writes, a slashy argument is a path — and when one of those guesses is what
made it stop, the approval card asks you to settle it (*does this tool write?*,
*is this field a path?*). The answers are written back into your
`mcp_settings.json`, so each question is asked once. If your approval policy
would have let the call run unattended, nothing is asked (D-48).

### When it compacts

A long thread is summarized in place before it overflows the model's context
window — the meter beside the spend chip shows how full the window is, with a
mark where that happens. The window is read live from OpenRouter, so normally
you set nothing. To condense at a size you pick instead (matching KiloCode's
171.5k, say):

```bash
jlcode config set work --compaction-threshold 171500   # "none" puts it back
jlcode config which                                    # window + where it fires
```

Unset, the threshold stays derived — the window minus a ~20k buffer. A value at
or above the window is refused rather than quietly never firing, and if you
configure a *smaller* summarizer model the effective threshold tightens to what
that model can actually read.

### Trying another model without moving the key

A model config binds a key *and* a model, so "run this project on Sonnet
instead" used to mean adding a second config — which prompts for a key it cannot
know you already have — and then copying that key out of `config.json` by hand.
`config model` does it in one line:

```bash
jlcode config model claude-sonnet-5   # slug: exact wins, else a catalog search
jlcode config model                   # or pick from the models already on this key
```

It takes the key from the config this directory resolves to and **finds or
creates** the sibling holding the new model, so switching back and forth reuses
the two rows instead of growing a new one each time. It says which of three
things happened — created one, switched back to one, or you were already there —
prints every non-default setting it carried over (effort, mode, approval,
addendum, sampling, watchdog…), and re-derives the ones that describe the *old*
model: price, context window, compaction threshold, and whether it can see
images — and drops any `provider` routing, since an endpoint named for one model
means nothing to another. Anything the catalog says the new model invalidates — an effort setting
on a model with no reasoning, a `max_tokens` above its output cap — is **warned
about, not silently changed**.

Ambiguity is always a numbered list you answer with a number. Every prompt also
has a flag (`--model`, `--config`, `--name`, `--key`), and with no terminal to
ask on it refuses by naming the flag that would have answered it — so a script,
or an agent driving JLCode, learns the invocation by being told.

The binding it rewrites is the nearest bound **ancestor**, so running it from a
subdirectory moves the project, not the folder you happened to be standing in.
And a running `serve` picks the change up **at your next message** — no restart,
and nothing to tell the server. (A server started with `--config <name>` is
pinned and says so on its banner.)

**Switching one thread from the browser.** `config model` moves the whole
folder. To move just the thread in front of you, click the **model chip** in the
thread's header. It lists every config, grouped by key and showing only each
key's last four characters. Your thread's own key comes first.
- **A model on the same key** switches with one click.
- **A model on a different key** first asks, inline and every time, naming both
  keys.
- **While the thread is busy**, the pick shows as pending on the chip and takes
  effect when the current turn ends. Changed your mind? Click the model you're
  already on, and the pending pick is cancelled.

From then on that thread (and anything forked below the switch) keeps its model,
whatever the folder's binding later says. The transcript marks the point:
*switched to Sol (openai/gpt-5.6-sol)*. If a thread's config is later deleted,
the composer locks and the picker opens in place, so you can choose another.

### Managing model configs in the browser

Open the model chip in a thread's header and click **⚙ Manage models…** (the
same gear sits on the "pick a model" card of a thread whose config was deleted).
The dialog lists every config grouped by key — only each key's last four
characters ever reach the browser — and marks this folder's default.
- **New config** starts on `config add`'s defaults; **Clone** copies another
  config's settings *and its key* (the key is copied on the server, by reference).
- **The key**, on any config: keep it, use the key from another config, or enter
  a new one. A new key can also replace the old one on every other config that
  shared it (rotating a client's key in one go).
- **Every setting** is editable, each with an **(i)** explaining it; the advanced
  ones (prompt, sampling, routing and pricing, compaction, commands and agents)
  sit under **Advanced settings**. Blank means "the default", which the field
  names. The model field searches OpenRouter's catalog (context, price, images),
  or takes any slug you type.
- **Make folder default** is `jlcode config use` for the folder the server runs in.
- **Delete** asks first. A thread switched to the deleted config stops at its next
  message with the "pick a model" card (a turn already running finishes). Deleting
  this folder's default asks which config takes over. **Any config can go** — the
  last one too, so someone leaving a shared machine can remove every key they put
  there. With none left, threads show the setup card until one is added. A server
  started with `--config` on the deleted one falls back to the folder's default.

It edits the same `config.json` the CLI does, so either works and an open thread
picks up an edit the way it picks up a `jlcode config set`.

### Pinning a model to one endpoint

OpenRouter can serve one model from several endpoints (a model card might offer
`openai/flex` at a lower price, for instance). To pin one, name the endpoint:

```sh
jlcode config set Sol --provider openai/flex      # comma-separate several
jlcode config set Sol --provider none             # back to the default
```

That writes OpenRouter's `provider` object into the config, with fallbacks off
— `{"only":["openai/flex"],"allow_fallbacks":false}` — and prints it back. For
anything beyond a list of endpoints (`sort`, `data_collection`, fallbacks on),
edit the block in `config.json` by hand: it is sent exactly as written, and a
later `--provider` changes only `only`, keeping your other keys.

When it is set it replaces JLCode's automatic pin, which otherwise keeps a
thread on whichever backend answered first so replayed reasoning stays valid.
Change it mid-thread and a backend may reject that replay; that is the cost of
switching. `jlcode config which` shows the block, or says it is being ignored
if it isn't a non-empty object.

### Sub-agents

The model can hand work to **sub-agents**: other agents that run in the
background, in the same workspace, with the same permissions. They can use the
same model or another config on the **same key**. A sub-agent's approvals come
to you, never to the agent that started it. The parent gets one notice when a
child and everything under it is done, its own sub-agents and background
processes included, or at once if the child fails. A dev server a child leaves
running therefore holds that notice back. Until then the parent isn't woken
unless the child messages it, so a long, expensive thread can hand work off and
stay idle. If you stop or close the last piece of work yourself, the parent
isn't woken: it reads the notice on its next turn. The two talk by message. Stop
or close a thread and everything it started stops with it. Its spend counts
toward the thread's spend cap.

A parent can also **change a sub-agent's mode** after starting it (`set_agent_mode`),
say from ask to code once the child needs to write, without a card and never
looser than the parent's own mode. The child keeps its context, is told before
its next step, and the new mode shows on its rail row and its pane's mode toggle.

In the browser, sub-agents **nest under the thread that started them** in the
live list, named `agent-1`, `agent-2`, …, each with its model and a status dot:
working, queued (waiting for a free slot), idle, finished (dimmed), or waiting
for you. The arrow beside a thread folds its sub-agents away. A folded thread
shows the most urgent agent below it, and its card turns yellow when one of them
needs you, such as an approval three levels down. A question an agent put to its
parent shows as a ring and doesn't light anything, because that question is the
parent's to answer. Click a sub-agent to open it like any thread, with its own
model picker and composer. What you type there counts as you, so it starts that
agent's "still working?" budget over. In a thread's transcript, agent traffic
shows as compact cards (spawned, → sent, ← received, finished) rather than as
your own messages. Each card's agent name links to that agent.

Two limits keep a tree of agents from running away. Both come from the config
of the thread **you** started:

```sh
jlcode config set work --agent-depth 2          # levels below your thread (default 3; 0 = never)
jlcode config set work --agent-concurrency 2    # agents running at once (default 4; "off" = no cap)
jlcode config which                             # states both
```

Past the depth, a spawn is refused and the agent does the work itself. Past the
concurrency cap, nothing is refused: the extra agent waits, queued, until one
finishes. Messages between agents never reset the "still working?" budget; only
something you type does.

An agent can start a sub-agent **stricter** than itself — an Ask-mode
researcher under a Code-mode parent — but never looser. A sub-agent with a
question can put it to you or to its parent agent; by default it asks whoever
started its current turn. A question to the parent is answered by the parent's
reply; anyone else's message waits until it is answered. You can always answer
any question yourself from the sub-agent's thread.

**Closing and reopening.** The ✕ on a sub-agent closes it: it stops, leaves
memory, and turns into a grey row sunk below its open siblings (its own
sub-agents fold away with it). More than five closed siblings fold into one
"N closed" row that opens in place. Click a closed agent to reopen it. A
message to a closed agent reopens it too, so nothing is lost. An agent can close
its own sub-agents and list them (`list_agents`, closed ones left out unless it
asks). Closing the thread you started puts it in history as before, and history
nests its sub-agents under it.

**Threads you haven't x'd survive a restart — or a crash.** `serve` puts them back
under LIVE for the folder it was started in, at rest; x a thread when you're done
with it and it stays in history.

**After a restart, nothing starts on its own.** Open a thread from history with
**open live** (no message needed) and its sub-agents come back with it, each
showing how it was left: **interrupted** (cut off mid-turn), **owes a reply**
(another agent messaged it and got no answer), or idle/finished. A **wake**
button appears on any entry with cut-off agents in it. It resumes them, the way
Retry would, for that entry and everything below it. Finished and closed agents
stay asleep. The thread you started can also do this itself with `wake_agents`.
A Wake counts as agent traffic, not as you: it waits for a free slot under the
concurrency cap and doesn't reset any "still working?" budget. Stop also stays
available on a thread that has gone idle while its sub-agents work.

### It knows what day it is

Every message you send arrives stamped with the time you sent it, so the model
writes today's date into a changelog instead of a date from its training data —
and, coming back to a thread the next morning, can see that a night went by. The
stamp is read from the conversation log, which has always recorded it, so old
threads have it too. It costs nothing in cache: each turn's stamp is fixed when
you send it and never changes afterwards.

If you would rather JLCode never say what day it is:

```bash
jlcode config set work --turn-timestamps off   # "on" puts it back
jlcode config which                            # states which it is
```

### It reads your project's `AGENTS.md`

Drop an `AGENTS.md` in a repo and JLCode follows it — no config, no flag. That is
how a project's harness auto-integrates: the rules live in the repo, next to the
code they describe, and every session in that folder starts having read them.
`CLAUDE.md` counts too, and the first of the two found wins, looked for in the
folder you launched in and then up to the repo root. Nothing else is read: two
deliberate filenames beat five, since a stale rules file from another tool should
never quietly become your system prompt. Your model config's own `--system` text is appended *after* it, so
a client-specific instruction still overrules the project's.

Every surface says what it loaded, because injected text nobody can see is
injected text nobody can debug:

```bash
jlcode config which          # → project instructions: AGENTS.md (2.1 KB)
jlcode serve                 # same line in the startup banner
```

Two things worth knowing. It is read **once, when a thread starts** — that keeps
the prompt cache warm (a file re-read every turn would re-bill the entire prefix
every turn), so an edit takes effect in your *next* thread, not the one already
running. And that applies to the agent too: JLCode can rewrite its own
`AGENTS.md` with its own tools, and is told plainly that the rewrite lands next
session. Files over 32 KB are truncated, out loud, since those bytes ride along
on every single request.

```bash
jlcode config set work --project-instructions off   # "on" puts it back
```

### Serving scope and auth

The bind address declares the exposure, and auth follows from it (D-40):

```bash
jlcode serve                                  # 127.0.0.1 — loopback, no password
jlcode serve --host 0.0.0.0 --generate-password   # outward — password required
```

A loopback bind is auth-free so local development needs no ceremony. A
non-loopback bind **requires** a password, provisioned one of three ways:
`--generate-password` (makes and prints one), `--password-prompt` (typed
interactively, off argv), or `--password <pw>` (discouraged). The password is
stored hashed; sessions use an httpOnly signed cookie that survives a restart.
A single-use sign-in URL is always printed so the first login is one click.

**Behind a reverse proxy, any path works.** Every URL JLCode hands out is
relative, so it can be mounted under a prefix (`https://host/tools/jlcode/`)
as well as at a root. The proxy strips the prefix before forwarding, and
redirects the bare prefix to the same path with a trailing slash
(`/tools/jlcode` → `/tools/jlcode/`). JLCode itself needs no setting for it.

Other flags: `--port <n>` (default `4517`, or `$JLCODE_PORT`) and
`--config <name>` to pin a config regardless of the directory binding.

**A busy port isn't fatal — for the default.** With no `--port`, `serve` walks
up from `4517` to the first free port (through `4526`, then any port the OS
offers) and prints where it actually landed, so a second instance in another
workspace just starts. A port you *asked* for is bound as asked: if `--port
4000` (or `$JLCODE_PORT`) is taken, `serve` says so and exits rather than
quietly answering somewhere else.

### Fleet (in progress)

One page to watch and answer every running JLCode — your phone included — through
a small Cloudflare proxy you (or a friend) host. The machine side, the proxy and its fleet page are built
(notifications from the proxy come later):

```bash
jlcode fleet pair https://<your-proxy>   # once per machine: type the printed code on the proxy's /pair page
jlcode serve --fleet                     # every launch that should show up (--name <text> to rename it)
jlcode fleet                             # show the pairing and this workspace's instance
jlcode fleet unpair                      # leave the fleet
```

`serve --fleet` dials out to the proxy and still serves locally as usual; an
unreachable proxy is retried, never fatal. **The proxy's relay lives in
[`proxy/`](proxy/)** — [`proxy/DEPLOY.md`](proxy/DEPLOY.md) is the checklist for hosting
it on Cloudflare's free plan (and for running it locally with `wrangler dev`). Its fleet
page — the proxy's `/` — shows one tab per instance with a badge for anything waiting on
you, and the selected instance's own JLCode page beneath (sandboxed, one at a time); on a
phone the list comes first, then back + a dropdown. Rename or forget instances and revoke
machines from its **Fleet** panel. `/?i=<instance>&c=<conversation>` opens an instance at a
conversation.

### Talking to it without a browser

The same server is a plain JSON API — handy for scripts and for driving tests:

```bash
curl -s     http://127.0.0.1:4517/health
curl -s     http://127.0.0.1:4517/chat -H 'content-type: application/json' -d '{"text":"hello"}'
# reuse the returned sessionId to continue the thread:
curl -s     http://127.0.0.1:4517/chat -H 'content-type: application/json' -d '{"text":"and again","sessionId":"<id>"}'
curl -s     http://127.0.0.1:4517/conversation/<id>/journal   # the verbose debug record
curl -sX POST http://127.0.0.1:4517/shutdown                  # stop the server
```

There is also `jlcode chat`, a terminal REPL against the selected config. It is
a thin conversation harness — **the tool loop is server-side only**, so use
`serve` for real work.

## Commands

```
info, paths     Resolve and create the config/data dirs, then print them
config …        Manage model configurations (list/which/use/model/clone/add/set/remove)
mcp …           MCP servers (list/import/path) — reads KiloCode's mcp_settings format
chat            Terminal conversation with the selected config (no tools)
serve           Start the HTTP server + browser client
fleet …         Fleet proxy pairing (pair <url> / unpair / no argument = status)
version         Print the version
help            Show this help (ends with the path to your config.json)
```

## Requirements

- Node.js **≥ 20** (developed on 24).
- Any OS Node runs on. Development and the visual checks happen on Linux, so the
  Windows paths above are written from the code's platform branches rather than
  from daily use — if something there is wrong, it is a bug worth reporting.

## Develop

```bash
npm install       # install the toolchain (TypeScript, Vite, Vitest)
npm run build     # compile src → dist  and  web → dist/web
npm test          # Tier-0/1 tests (offline, free)
npm run typecheck # type-check without emitting
npm start -- info # run the local build
```

Tests are tiered by cost — the default run is free and offline. Paid tiers hit
live models; see [`harness/TESTING.md`](harness/TESTING.md) before running them.

## Locations

JLCode keeps nothing in your project. Config and data live in OS-level stores,
overridable by env:

| Env | Default (Linux/macOS) | Default (Windows) | Holds |
|-----|-----------------------|-------------------|-------|
| `JLCODE_CONFIG_DIR` | `~/.config/jlcode` | `%APPDATA%\jlcode` | `config.json` (model configs, bindings, auth) |
| `JLCODE_DATA_DIR` | `~/.local/share/jlcode` | `%LOCALAPPDATA%\jlcode` | conversations, logs, the terminals' last screens |
| `JLCODE_PORT` | `4517` | `4517` | `serve` port — set, it's binding (no scan-on-busy) |
| `JLCODE_LOG_LEVEL` | `info` | `info` | `error` \| `warn` \| `info` \| `debug` |
| `JLCODE_FAKE_LLM` | unset | unset | `1` = offline echo driver, no spend |
| `JLCODE_FAKE_LLM_DELAY_MS` | `0` | `0` | ms between fake stream events, so a turn can be watched mid-flight |

The data dir also holds `models.json`, a cached copy of OpenRouter's model list
(refetched daily) — it is what tells JLCode how big each model's context window
is, and therefore when to compact. Delete it and it comes back on the next
`serve`.

`config.json` holds your OpenRouter keys and is written `chmod 600` — which is
real protection on Linux and macOS and effectively none on Windows, where the
file keeps ordinary user permissions.

## License

MIT.
