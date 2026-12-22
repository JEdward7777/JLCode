#!/usr/bin/env node
/**
 * `npm run test:proxy` (repo root) calls this first: install `proxy/`'s own
 * dependencies with `npm ci` only when `proxy/package-lock.json` changed since
 * the last install here (or nothing is installed yet) — not on every run
 * (settled design §11). The lockfile's hash is kept beside the install.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const proxy = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = join(proxy, "package-lock.json");
const stamp = join(proxy, "node_modules", ".jlcode-lock-sha256");
const want = createHash("sha256").update(readFileSync(lock)).digest("hex");
const have = existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : "";

if (have !== want) {
  console.error("proxy/: package-lock.json changed (or nothing installed) — npm ci");
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const run = spawnSync(npm, ["ci", "--no-audit", "--no-fund"], { cwd: proxy, stdio: "inherit" });
  if (run.status !== 0) process.exit(run.status ?? 1);
  writeFileSync(stamp, `${want}\n`);
}
