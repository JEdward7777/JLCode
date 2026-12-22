/**
 * The proxy's bindings (`wrangler.jsonc`; DECISIONS "X-05 — fleet proxy:
 * settled design" §4, §10, §12). Secrets are Worker secrets, never in
 * `wrangler.jsonc`; locally they come from `.dev.vars` (gitignored) or, in
 * tests, from `vitest.config.ts`.
 */
import type { Person } from "./person";
import type { Pairing } from "./pairing";

export interface Env {
  PERSON: DurableObjectNamespace<Person>;
  PAIRING: DurableObjectNamespace<Pairing>;
  /** HMAC key for session cookies and relay passes. Rotating it signs everyone out. */
  SESSION_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Required: a comma list of numeric GitHub ids, or `*` for open sign-up.
   *  Unset (or blank) = the proxy refuses every route with `503` (§4). */
  ALLOWED_GITHUB_IDS?: string;
  /** `"1"` enables `/auth/dev` on a localhost host only. Never set it deployed. */
  DEV_SIGNIN?: string;
  /** The in-flight guard's daily cap in hours (§10). Unset = off. */
  GUARD_HOURS_PER_DAY?: string;
}

declare global {
  // `import { env } from "cloudflare:workers"` is typed by this.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Cloudflare {
    interface Env {
      PERSON: DurableObjectNamespace<Person>;
      PAIRING: DurableObjectNamespace<Pairing>;
      SESSION_SECRET?: string;
      GITHUB_CLIENT_ID?: string;
      GITHUB_CLIENT_SECRET?: string;
      ALLOWED_GITHUB_IDS?: string;
      DEV_SIGNIN?: string;
      GUARD_HOURS_PER_DAY?: string;
    }
  }
}

/** What a DO method answers the Worker with: a status and a JSON body. */
export interface Reply {
  status: number;
  body: unknown;
}

/**
 * A DO's RPC surface as the Worker calls it: every method async. Typed by hand
 * because the runtime's generated `Rpc` stub types turn `unknown` into `never`
 * and recurse too deep on these shapes.
 */
export type RpcOf<T, K extends keyof T> = {
  [P in K]: T[P] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
} & { fetch(request: Request): Promise<Response> };

/** A verified session cookie's claims (§4), handed from the Worker to the DO,
 *  which checks `epoch` against its own. */
export interface SessionClaims {
  ownerKey: string;
  epoch: number;
}
