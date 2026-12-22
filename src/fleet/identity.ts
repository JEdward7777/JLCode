/**
 * Who this instance is on the fleet (X-05b, settled design §8 *Identity*): an
 * instance id per (machine, workspace), kept in `Config.fleet.instances` under
 * the workspace's absolute path (keyed as `folderBindings` is), and a default
 * name `host · folder`.
 */
import os from "node:os";
import path from "node:path";
import type { Config, FleetConfig } from "../config/types.js";
import type { JlcodePaths } from "../paths.js";
import { loadConfig, saveConfig } from "../config/store.js";
import { randomId } from "./protocol.js";

/** `<hostname up to the first dot> · <basename(cwd)>`. */
export function defaultInstanceName(cwd: string, hostname = os.hostname()): string {
  const host = hostname.split(".")[0] || hostname;
  return `${host} · ${path.basename(cwd) || cwd}`;
}

/** This workspace's instance id, made on first use. `config` is returned
 *  changed only when an id was made — the caller saves it then. */
export function ensureInstanceId(
  config: Config & { fleet: FleetConfig },
  cwd: string,
): { config: Config & { fleet: FleetConfig }; instanceId: string; created: boolean } {
  const existing = config.fleet.instances[cwd];
  if (existing) return { config, instanceId: existing.id, created: false };
  const instanceId = randomId(16);
  return {
    config: {
      ...config,
      fleet: {
        ...config.fleet,
        instances: { ...config.fleet.instances, [cwd]: { id: instanceId, createdAt: new Date().toISOString() } },
      },
    },
    instanceId,
    created: true,
  };
}

/** What `serve` needs to join the fleet. */
export interface ServeFleet {
  url: string;
  token: string;
  instanceId: string;
  name: string;
}

/**
 * `serve`'s fleet decision (§8 *Flags*): nothing at all without `--fleet`; with
 * it, the pairing and this workspace's instance id (made and saved on first
 * use), or an error when there is no pairing — an explicit request that cannot
 * be honoured fails loudly, as D-56 treats an explicit port.
 */
export function fleetForServe(
  flags: Record<string, string | boolean>,
  paths: JlcodePaths,
  cwd: string,
): { fleet?: ServeFleet; error?: string } {
  if (flags.fleet === undefined) return {};
  const current = loadConfig(paths);
  if (!current.fleet) return { error: "--fleet: not paired — run `jlcode fleet pair <url>` first." };
  const { config, instanceId, created } = ensureInstanceId({ ...current, fleet: current.fleet }, cwd);
  if (created) saveConfig(config, paths);
  const name = typeof flags.name === "string" && flags.name.trim() ? flags.name.trim() : defaultInstanceName(cwd);
  return { fleet: { url: current.fleet.url, token: current.fleet.token, instanceId, name } };
}
