#!/usr/bin/env node
/**
 * A prefix-stripping reverse proxy that **records escapes** (X-05a).
 *
 * JLCode never learns the path it is mounted under: whoever mounts it strips the
 * prefix and redirects `<prefix>` → `<prefix>/`, and every URL the app hands out
 * is document-relative. This is the smallest such mount — the shape the fleet
 * relay (`/i/<instance>/<pass>/…`) and a self-hoster's nginx both have — with
 * one addition: anything that leaves the prefix is *written down*. A request
 * outside it, a root-absolute `Location`, a cookie scoped to `/` — each is a URL
 * the app handed out that would have reached the host's root instead of JLCode.
 * The count must be zero.
 *
 * One request outside the prefix is the browser's, not the app's: a bare
 * `GET /favicon.ico`, which Chrome asks for on its own when a document with no
 * `<link rel="icon">` is opened top-level (a shared file opened from a link). It
 * is recorded under `implicit`, apart from `escapes`, so it neither hides nor
 * counts as one.
 *
 * Shared by `test/prefix-mount.test.ts` (imported) and `peek up --prefix`
 * (spawned as a CLI, writing escapes to a JSON-lines file `peek state` prints).
 * Plain `node:http`: it is a harness, it streams SSE untouched, and it has to be
 * dumb in exactly the way a real mount is.
 *
 *   node harness/peek/prefix-proxy.mjs --prefix /x/y/ --target http://127.0.0.1:7801 \
 *        [--port 0] [--escapes /tmp/escapes.jsonl] [--ready /tmp/port.txt]
 */
import http from "node:http";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** `/x/y/` or `x/y` → `/x/y`. The empty prefix is refused: that is no mount. */
export function normalizePrefix(prefix) {
  const p = "/" + String(prefix).replace(/^\/+|\/+$/g, "");
  if (p === "/") throw new Error("prefix-proxy: the prefix must name at least one segment");
  return p;
}

/**
 * Start the proxy. `intercept(req, path)` may answer a request itself — return
 * `{ status, headers?, body? }` — before it is forwarded (how a test plays the
 * relay's `502` for an offline instance); `path` is the prefix-stripped path +
 * query. Returns `{ port, origin, base, escapes, implicit, close }`, where `base`
 * is the app's root page (`<origin><prefix>/`), `escapes` grows as they happen,
 * and `implicit` holds the browser's own requests (above). `onEscape` sees both;
 * an implicit one carries `kind: "browser-implicit"`.
 */
export async function startPrefixProxy({ prefix, target, port = 0, host = "127.0.0.1", intercept, onEscape } = {}) {
  const mount = normalizePrefix(prefix);
  const to = new URL(target);
  const escapes = [];
  const implicit = [];
  const escape = (e) => {
    const rec = { at: new Date().toISOString(), ...e };
    (rec.kind === "browser-implicit" ? implicit : escapes).push(rec);
    onEscape?.(rec);
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://proxy.invalid");
    // `<prefix>` → `<prefix>/`, the query kept (D-115's `?c=` links): relative URLs
    // from `/x/y` would resolve against `/x/`, one level too high.
    if (url.pathname === mount) {
      res.writeHead(308, { location: `${mount}/${url.search}` });
      res.end();
      return;
    }
    if (!url.pathname.startsWith(mount + "/")) {
      const browsers = req.method === "GET" && url.pathname === "/favicon.ico";
      escape({ kind: browsers ? "browser-implicit" : "request", method: req.method, url: req.url });
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(`prefix-proxy: ${req.url} is outside ${mount}/ — an escape`);
      return;
    }
    const path = url.pathname.slice(mount.length) + url.search;

    const canned = intercept?.(req, path);
    if (canned) {
      res.writeHead(canned.status, canned.headers ?? { "content-type": "text/plain" });
      res.end(canned.body ?? "");
      return;
    }

    const upstream = http.request(
      { host: to.hostname, port: to.port, method: req.method, path, headers: { ...req.headers, host: to.host } },
      (up) => {
        const loc = up.headers.location;
        if (typeof loc === "string" && /^\/(?![/\\])/.test(loc)) escape({ kind: "location", url: req.url, location: loc });
        for (const c of [].concat(up.headers["set-cookie"] ?? [])) {
          if (/;\s*path\s*=\s*\/\s*(;|$)/i.test(c)) escape({ kind: "cookie-path", url: req.url, cookie: c.split(";")[0].split("=")[0] });
        }
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`prefix-proxy: upstream failed: ${err.message}`);
    });
    // A browser that goes away takes its stream with it (an SSE bus must not
    // outlive its tab here any more than it does without the proxy).
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const bound = server.address().port;
  const origin = `http://${host}:${bound}`;
  return {
    port: bound,
    origin,
    base: `${origin}${mount}/`,
    prefix: mount,
    escapes,
    implicit,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// ---- CLI (`peek up --prefix` spawns this, detached) -------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const escapesFile = flag("escapes");
  const proxy = await startPrefixProxy({
    prefix: flag("prefix") ?? "/x/y",
    target: flag("target") ?? "http://127.0.0.1:7801",
    port: Number(flag("port") ?? 0),
    onEscape: escapesFile ? (rec) => fs.appendFileSync(escapesFile, JSON.stringify(rec) + "\n") : undefined,
  });
  const ready = flag("ready");
  if (ready) fs.writeFileSync(ready, String(proxy.port));
  console.log(`prefix-proxy: ${proxy.base} → ${flag("target") ?? "http://127.0.0.1:7801"}`);
}
