/**
 * A tiny Node http → web-fetch adapter so we can serve a Hono app without an
 * extra dependency (D-25). The response body is **streamed** chunk-by-chunk, so
 * SSE (text/event-stream, the P5 event bus §11) flushes live and long-lived
 * connections stay open; finite bodies (JSON, static assets) end normally.
 * Node 20+ provides global Request/Response/ReadableStream.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

type FetchHandler = (request: Request) => Response | Promise<Response>;

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handle(fetchHandler: FetchHandler, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const method = req.method ?? "GET";
    const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(key, value);
      else if (Array.isArray(value)) headers.set(key, value.join(", "));
    }
    const hasBody = method !== "GET" && method !== "HEAD";
    const request = new Request(url, { method, headers, body: hasBody ? await readBody(req) : undefined });

    const response = await fetchHandler(request);
    const outHeaders: Record<string, string> = {};
    response.headers.forEach((val, key) => (outHeaders[key] = val));
    res.writeHead(response.status, outHeaders);

    if (!response.body) {
      res.end();
      return;
    }
    // Stream the web ReadableStream to the Node response so SSE flushes live.
    const reader = response.body.getReader();
    let aborted = false;
    res.on("close", () => {
      aborted = true;
      void reader.cancel().catch(() => {});
    });
    // Gone before we listened: neither `close` nor `drain` will come again.
    if (res.destroyed) {
      aborted = true;
      void reader.cancel().catch(() => {});
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done || aborted) break;
      // Wait for a slow reader: an unread terminal flood must not pile up here.
      if (value && !res.write(Buffer.from(value)) && !aborted) {
        await new Promise<void>((resolve) => {
          const go = () => {
            res.off("drain", go);
            res.off("close", go);
            resolve();
          };
          res.on("drain", go);
          res.on("close", go);
        });
      }
    }
    if (!aborted) res.end();
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
}

/** How many consecutive ports the default (unrequested) port scans before
 *  handing the choice to the OS. */
export const PORT_SCAN_COUNT = 10;

/** Bind one port. Rejects (rather than crashing on an unhandled 'error') when
 *  the port is taken, so a caller can decide whether to try the next one. */
function listenOnce(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Start the server, optionally walking past a busy port.
 *
 * With `fallback` (the default port's case — see serve-command), a taken port
 * is not fatal: we try the next {@link PORT_SCAN_COUNT} ports in turn and, if
 * the whole block is occupied, ask the OS for any free port (port 0) so `serve`
 * always comes up. Without it — an explicitly requested `--port`/`$JLCODE_PORT`
 * — EADDRINUSE is reported to the caller, because a port you asked for by name
 * is one you had a reason to want.
 *
 * We bind-and-catch rather than probe-then-bind: a probe would leave a window
 * for another process to claim the port between the check and the real listen.
 */
export async function startNodeServer(
  fetchHandler: FetchHandler,
  options: { host: string; port: number; fallback?: boolean },
): Promise<Server> {
  const server = createServer((req, res) => void handle(fetchHandler, req, res));
  const candidates = options.fallback
    ? [...Array.from({ length: PORT_SCAN_COUNT }, (_, i) => options.port + i), 0]
    : [options.port];

  for (const [index, port] of candidates.entries()) {
    try {
      await listenOnce(server, options.host, port);
      return server;
    } catch (err) {
      const last = index === candidates.length - 1;
      if (last || (err as NodeJS.ErrnoException).code !== "EADDRINUSE") {
        server.close();
        throw err;
      }
    }
  }
  /* c8 ignore next -- unreachable: the loop always returns or throws */
  throw new Error("unreachable");
}
