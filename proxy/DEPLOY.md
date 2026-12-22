# Deploying the JLCode fleet proxy

The fleet proxy is a Cloudflare Worker with two Durable Objects (`Person`, one per signed-in
person, and `Pairing`, the pending pairings). It runs on the **Workers Free** plan. Design:
DECISIONS "X-05 — fleet proxy: settled design" (§3 routes, §4 identity, §10 budget, §12 this
checklist).

You need a Cloudflare account and a GitHub account. Nothing here is run by JLCode's own build or
tests; those never touch Cloudflare.

## 1. Install and log in

```sh
npm --prefix proxy ci
cd proxy
npx wrangler login
```

## 2. Register a GitHub OAuth app

GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**:

- **Homepage URL:** `https://<worker>.<account>.workers.dev` (or your custom domain). The worker
  name is `jlcode-fleet` (`wrangler.jsonc` → `name`) unless you change it; `wrangler deploy`
  prints the exact URL.
- **Authorization callback URL:** **`https://<host>/auth/github/callback`** — exactly this path.

Keep the client id and generate a client secret. The proxy asks for no scopes: it reads only the
public profile (numeric id, login, avatar), and discards GitHub's access token right after.

## 3. Secrets and who may sign in

```sh
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
```

`SESSION_SECRET` signs session cookies and relay passes. Rotating it signs everyone out.

**Who may sign in — open by default.** The shipped `wrangler.jsonc` sets
`"ALLOWED_GITHUB_IDS": "*"`: any GitHub account may sign in and pair machines, and each person sees
only their own machines and instances (every person has their own Durable Object; one person's
fleet is invisible to everyone else). To make the proxy **private**, replace `"*"` with numeric
GitHub ids:

- your **numeric** GitHub id — open `https://api.github.com/users/<your-login>` and copy the
  `"id"` field (a number, not your login; ids survive renames);
- comma-separated for other people: `"ALLOWED_GITHUB_IDS": "1234567,7654321"`.

Someone not listed then sees "this proxy is private — your GitHub id is …", which is the id to
add. If the var is removed altogether the proxy refuses every route with `503 not configured` —
it never guesses.

**Never set `DEV_SIGNIN`** in `wrangler.jsonc` or as a secret. It enables `/auth/dev`, a sign-in
without GitHub for local testing; the proxy also refuses it on any host but `localhost` /
`127.0.0.1`, but don't rely on that.

## 4. Deploy

```sh
npx wrangler deploy
```

The Durable Object migration (`new_sqlite_classes: ["Person", "Pairing"]`) ships in
`wrangler.jsonc`. Open the printed URL: you should see "Sign in with GitHub".

## 5. Optional: a custom domain

Workers → your worker → **Settings → Domains & Routes**. If you add one, update the OAuth app's
homepage and callback URLs to it (the callback must match the host people sign in on). Relay
responses name the proxy's own origin in `frame-ancestors`, computed per request, so both hosts
work while both are live.

## 6. Pair machines

On each machine:

```sh
jlcode fleet pair https://<host>
jlcode serve --fleet
```

`pair` prints `https://<host>/pair` and a code; open the page, sign in, **type** the code, check
the machine name and where the request came from, and approve. The CLI then names the account
that approved — if it isn't you, run `jlcode fleet unpair`.

## 7. The free-plan budget and the in-flight guard

The free plan gives the whole account 100,000 DO requests/day, 13,000 GB-s/day of Durable Object
duration (≈ 29 hours a day of one awake object) and 100,000 Worker requests/day. Duration runs out
first: a person's object is awake while a relayed request is in flight — a watched instance's event
stream, or a long turn waiting to finish.

**The shipped config turns the in-flight guard on: `"GUARD_HOURS_PER_DAY": "8"`.** It caps, per
person per UTC day, the wall time with any relayed request in flight. Size it as **≈ 28 ÷ the
number of heavy users** hours a day (8 suits three or so; `"14"` for two). At a person's cap their
fleet page shows "fleet relay paused until HH:MM", and relays resume at 00:00 UTC. Removing the var
turns the guard off (nothing is measured). A proxy private to one person can drop it: one person
cannot exceed the plan's duration (24 h × 450 GB-s/h = 10,800 < 13,000).

**When the account's free allowance runs out anyway** (many heavy users, a generous guard),
Cloudflare stops serving the Durable Objects: **everyone's relay pauses until 00:00 UTC.** The
remedy is **Workers Paid** (about $5/month, far larger allowances), or a smaller
`GUARD_HOURS_PER_DAY`.

Watch the account's Workers & Durable Objects usage for the first week against the design's §10
estimate (≈ 9,800 DO requests and ≈ 7,300 GB-s on one heavy person's day), and adjust the guard.
Also confirm on this first deploy (design, *Open questions* 1 and 4): that keepalive pings answered
by the WebSocket auto-response are not billed, that idle hibernated sockets bill no duration, and
that a long idle SSE relay is not cut (JLCode sends a keepalive every 25 s; its event bus re-opens
by itself if it is).

## Local development (no Cloudflare account)

```sh
cd proxy
cat > .dev.vars <<'EOF'
SESSION_SECRET=dev-only-not-secret
GITHUB_CLIENT_ID=unused
GITHUB_CLIENT_SECRET=unused
ALLOWED_GITHUB_IDS=1001
GUARD_HOURS_PER_DAY=
DEV_SIGNIN=1
EOF
# Keeps wrangler's logs and registry out of ~/.config/.wrangler:
XDG_CONFIG_HOME=$(mktemp -d) npx wrangler dev   # http://localhost:8787, local mode
```

Even in local mode `wrangler dev` fetches real geolocation data for `request.cf` from Cloudflare,
so the pairing page's "request from" shows where your machine really is. With
`CLOUDFLARE_CF_FETCH_ENABLED=false` it skips that fetch and uses Miniflare's fixed stand-in
("Austin, US") instead — what the X-05d peek and `proxy/scripts/interop.mjs` do, so no
screenshot or log carries your real location.

Sign in at `http://localhost:8787/auth/dev?id=1001&login=you`, then
`jlcode fleet pair http://localhost:8787` (plain `http://` is accepted for localhost only) and
`jlcode serve --fleet`. `.dev.vars` is gitignored; `DEV_SIGNIN` belongs only there.

Tests: `npm run test:proxy` from the repo root (free; runs inside `workerd`, no network).
