/**
 * The proxy's tests run inside `workerd` through Miniflare
 * (`@cloudflare/vitest-plugin`, settled design §11): routes through the Worker,
 * DO internals via `runInDurableObject`, GitHub mocked with `@msw/cloudflare`.
 * No network, no Cloudflare account. Run from the repo root with
 * `npm run test:proxy` — deliberately not part of the root `npm test`.
 */
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Test-only values; the deployed proxy takes these as Worker secrets/vars.
        bindings: {
          SESSION_SECRET: "test-session-secret-not-a-real-one",
          GITHUB_CLIENT_ID: "test-client-id",
          GITHUB_CLIENT_SECRET: "test-client-secret",
          ALLOWED_GITHUB_IDS: "1001,1002,1003",
          DEV_SIGNIN: "1",
          // Tests start with the guard off (the shipped config turns it on);
          // the guard tests switch it on per DO.
          GUARD_HOURS_PER_DAY: "",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    testTimeout: 20_000,
  },
});
