/**
 * Read/write the config store. The file is precious and holds secrets, so
 * writes are atomic (temp → rename) and the file is chmod 600 (D-13, SPEC §12).
 * There is no schema library (minimize deps, D-25) — the loader defensively
 * normalizes an unknown JSON blob into a well-formed Config.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from "node:fs";
import path from "node:path";
import type { JlcodePaths } from "../paths.js";
import { resolvePaths } from "../paths.js";
import { CONFIG_VERSION, type AuthConfig, type Config, type FleetConfig, type ModelConfig } from "./types.js";

export function defaultConfig(): Config {
  return { version: CONFIG_VERSION, modelConfigs: [], folderBindings: {}, autoSafeAllowlist: [] };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Coerce an unknown entry into a ModelConfig, dropping ones missing essentials.
 *
 * **Pass-through, not a whitelist (D-68).** Everything the loader does not
 * actively police is carried over verbatim, because the alternative bit twice in
 * one day: X-17's `autoRetitle` and X-25's `environment` were each written to
 * disk, silently dropped on load, and their opt-outs did nothing — a setting
 * that looks stored and never reaches a session. Only the fields below earn
 * their coercion (an entry with no `id`/`name` is unusable; a missing mode or
 * approval has a documented default), and the ones this once *cast* rather than
 * checked — `sampling`, `pricing`, `compaction`, `environment` — were never
 * validated anyway, so listing them bought nothing but the trap.
 */
function normalizeModelConfig(raw: unknown): ModelConfig | undefined {
  const r = asRecord(raw);
  if (typeof r.id !== "string" || typeof r.name !== "string") return undefined;
  const now = new Date().toISOString();
  return {
    ...(r as Partial<ModelConfig>),
    id: r.id,
    name: r.name,
    openRouterKey: typeof r.openRouterKey === "string" ? r.openRouterKey : "",
    model: typeof r.model === "string" ? r.model : "",
    systemPromptAddendum:
      typeof r.systemPromptAddendum === "string" ? r.systemPromptAddendum : undefined,
    defaultMode: (r.defaultMode as ModelConfig["defaultMode"]) ?? "code",
    defaultApproval: (r.defaultApproval as ModelConfig["defaultApproval"]) ?? "manual",
    createdAt: typeof r.createdAt === "string" ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : now,
  };
}

function normalize(raw: unknown): Config {
  const r = asRecord(raw);
  const modelConfigs = Array.isArray(r.modelConfigs)
    ? r.modelConfigs.map(normalizeModelConfig).filter((c): c is ModelConfig => c !== undefined)
    : [];
  const bindings = asRecord(r.folderBindings);
  const folderBindings: Record<string, string> = {};
  for (const [dir, id] of Object.entries(bindings)) {
    if (typeof id === "string") folderBindings[dir] = id;
  }
  const rootsRaw = asRecord(r.folderRoots);
  const folderRoots: Record<string, string[]> = {};
  for (const [dir, list] of Object.entries(rootsRaw)) {
    if (Array.isArray(list)) folderRoots[dir] = list.filter((x): x is string => typeof x === "string");
  }
  // The per-folder MRU model-config list (X-40). Same defensive shape as
  // `folderRoots` above: anything that isn't a list of strings is dropped rather
  // than trusted, since this one drives a picker the user answers with a number.
  const recentsRaw = asRecord(r.folderRecents);
  const folderRecents: Record<string, string[]> = {};
  for (const [dir, list] of Object.entries(recentsRaw)) {
    if (Array.isArray(list)) folderRecents[dir] = list.filter((x): x is string => typeof x === "string");
  }
  const auth = normalizeAuth(r.auth);
  const fleet = normalizeFleet(r.fleet);
  return {
    version: typeof r.version === "number" ? r.version : CONFIG_VERSION,
    modelConfigs,
    folderBindings,
    folderRoots,
    folderRecents,
    autoSafeAllowlist: Array.isArray(r.autoSafeAllowlist)
      ? r.autoSafeAllowlist.filter((c): c is string => typeof c === "string")
      : [],
    ...(auth ? { auth } : {}),
    // Listed, because this function rebuilds the document field by field: a
    // block it doesn't name is dropped on the next save (the D-68 trap) — and a
    // dropped pairing is a machine that silently leaves the fleet.
    ...(fleet ? { fleet } : {}),
    prefs: r.prefs as Config["prefs"],
  };
}

/** Coerce the outward-serve auth block (D-40); dropped unless all fields present. */
function normalizeAuth(raw: unknown): AuthConfig | undefined {
  const r = asRecord(raw);
  if (typeof r.passwordHash !== "string" || typeof r.salt !== "string" || typeof r.cookieSecret !== "string") {
    return undefined;
  }
  return {
    passwordHash: r.passwordHash,
    salt: r.salt,
    cookieSecret: r.cookieSecret,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : new Date().toISOString(),
  };
}

/** Coerce the fleet pairing block (X-05b). Dropped unless the essentials a
 *  connector needs are present; anything else in it is carried verbatim
 *  (pass-through, as D-68 settled for model configs), and an instance entry
 *  without an id is dropped — a fresh one is simply made at the next serve. */
function normalizeFleet(raw: unknown): FleetConfig | undefined {
  const r = asRecord(raw);
  if (typeof r.url !== "string" || typeof r.token !== "string") return undefined;
  const instances: FleetConfig["instances"] = {};
  for (const [dir, entry] of Object.entries(asRecord(r.instances))) {
    const e = asRecord(entry);
    if (typeof e.id === "string" && e.id) {
      instances[dir] = { ...e, id: e.id, createdAt: typeof e.createdAt === "string" ? e.createdAt : "" };
    }
  }
  return {
    ...(r as Partial<FleetConfig>),
    url: r.url,
    token: r.token,
    account: typeof r.account === "string" ? r.account : "",
    pairedAt: typeof r.pairedAt === "string" ? r.pairedAt : "",
    instances,
  };
}

/** Load the config, returning a fresh default if the file does not exist. */
export function loadConfig(paths: JlcodePaths = resolvePaths()): Config {
  let text: string;
  try {
    text = readFileSync(paths.configFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return defaultConfig();
    throw err;
  }
  return normalize(JSON.parse(text));
}

/** Persist the config atomically with restrictive permissions. */
export function saveConfig(config: Config, paths: JlcodePaths = resolvePaths()): void {
  mkdirSync(paths.configDir, { recursive: true });
  const tmp = path.join(paths.configDir, `.config.json.${process.pid}.tmp`);
  const text = JSON.stringify(config, null, 2) + "\n";
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, paths.configFile);
  try {
    chmodSync(paths.configFile, 0o600);
  } catch {
    // best effort (e.g. Windows) — permissions are advisory there
  }
}
