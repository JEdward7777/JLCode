/** Every test starts from empty storage and fresh Durable Objects (in-memory
 *  state, test timing overrides and patched env included). */
import { afterEach } from "vitest";
import { reset } from "cloudflare:test";

afterEach(async () => {
  await reset();
});
