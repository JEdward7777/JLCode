/**
 * `jlcode serve` — start the minimal dev HTTP endpoint. Binds localhost by
 * default (D-19/§20 posture). Uses the OpenRouter client for the selected
 * config, or the fake echo driver when JLCODE_FAKE_LLM=1 (offline, no spend).
 */
import { resolvePaths } from "../paths.js";
import { createLogger } from "../logger.js";
import { getVersion } from "../version.js";
import { loadConfig, saveConfig } from "../config/store.js";
import { resolveForCwd, findModelConfig, projectInstructionsEnabled } from "../config/operations.js";
import { summarizeProjectInstructions } from "../workspace/instructions.js";
import { OpenRouterClient } from "../llm/client.js";
import type { LlmDriver } from "../llm/types.js";
import type { ModelConfig } from "../config/types.js";
import { ModelCatalog, describeWindowSource } from "../llm/models.js";
import { fakeAgentDriver } from "../session/fake.js";
import { applyCompactorFit, computeBudget, describeThresholdSource } from "../session/compaction.js";
import { createSessionFactory, createSessionRetarget, resolveWindows } from "./session-factory.js";
import { ProcessStore } from "../tools/process-store.js";
import { McpManager, mcpSettingsFiles } from "../mcp/client.js";
import { ConversationStore } from "../persist/conversation-store.js";
import { DebugJournal } from "../persist/debug-journal.js";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { parseArgs, flagString } from "../util/args.js";
import { readSecret } from "../util/prompt.js";
import { createServer } from "./server.js";
import { startNodeServer } from "./node-adapter.js";
import { TerminalStore } from "../terminal/terminal.js";
import { createShutdown } from "./shutdown.js";
import { randomBytes } from "node:crypto";
import {
  createAuthGuard,
  generatePassword,
  hashPassword,
  randomToken,
  type AuthGuard,
  type AuthSecrets,
} from "./auth.js";
import type { AuthConfig } from "../config/types.js";
import { startConnector, type Connector } from "../fleet/connector.js";
import { fleetForServe } from "../fleet/identity.js";

const DEFAULT_PORT = 4517;
const DEFAULT_HOST = "127.0.0.1";

/** The built browser client (dist/web), relative to this compiled module
 *  (dist/server/serve-command.js → ../web). Undefined if not built yet. */
function staticDir(): string | undefined {
  const dir = fileURLToPath(new URL("../web", import.meta.url));
  return existsSync(dir) ? dir : undefined;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);

export async function runServe(args: string[]): Promise<number> {
  const { flags } = parseArgs(args);
  const paths = resolvePaths();
  const cwd = process.cwd();
  const fake = process.env.JLCODE_FAKE_LLM === "1";

  // Re-read on every new thread so `jlcode config set/use` takes effect live.
  // `--config <name>` pins a specific config regardless of the cwd binding.
  // The pin is resolved to an **id** once, at start, so renaming the pinned
  // config in the model manager (X-62) doesn't unpin the running server — and
  // deleting it there hands the server back to the folder default (D-111).
  const pinned = flagString(flags, "config");
  const pinnedId = pinned ? findModelConfig(loadConfig(paths), pinned)?.id : undefined;
  if (pinned && !pinnedId) {
    process.stderr.write(`--config ${pinned} matches no model config. Drop --config to start without one and add it in the browser.\n`);
    return 1;
  }

  // The fleet (X-05b, settled design §8). `--fleet` without a pairing fails
  // loudly — an explicit request that cannot be honoured, as D-56 treats an
  // explicit port. An unreachable proxy is not fatal: that is the connector's
  // to retry while this instance serves locally. Without `--fleet` none of the
  // fleet code runs.
  const fleetSetup = fleetForServe(flags, paths, cwd);
  if (fleetSetup.error) {
    process.stderr.write(`${fleetSetup.error}\n`);
    return 1;
  }
  const fleet = fleetSetup.fleet;
  const resolveConfig = () => {
    const cfg = loadConfig(paths);
    return (pinnedId ? cfg.modelConfigs.find((c) => c.id === pinnedId) : undefined) ?? resolveForCwd(cfg, cwd);
  };
  const makeDriver = (config: ModelConfig): LlmDriver =>
    fake
      ? fakeAgentDriver()
      : new OpenRouterClient({
          apiKey: config.openRouterKey,
          referer: "https://github.com/JEdward7777/JLCode",
          title: "JLCode",
        });

  // A fully-wired session: driver + native tools + sandbox (fenced to cwd plus
  // any remembered roots) + the mode∩approval gate from the config
  // (D-07/D-08/D-19). "Remember this root" persists to folderRoots[cwd].
  // MCP servers (D-47): one child per enabled server for the whole instance,
  // started before we listen so every session sees the same tool set. A server
  // that fails is reported here and simply contributes no tools.
  const mcp = await McpManager.start({ workspace: cwd });
  for (const problem of mcp.problems) process.stderr.write(`mcp: warning: ${problem}\n`);
  for (const status of mcp.statuses()) {
    if (status.state === "failed") process.stderr.write(`mcp: ${status.name} failed to start — ${status.error ?? ""}\n`);
  }

  // The context window for the compaction budget (D-44c, H-06). Fetched once and
  // cached for a day; a failure here is reported and non-fatal, because a
  // labelled fallback window still lets compaction fire — having *no* window is
  // the defect. Skipped under the fake driver so offline tests never touch the
  // network (they get the fallback, which is a real window).
  const catalog = new ModelCatalog({ file: paths.modelsCacheFile });
  const log = createLogger({ dir: paths.logsDir });
  // Process output on disk (D-104, R1 G2): one owner per server. The sweep runs
  // here, before we listen — it deletes only the output of conversations whose
  // heartbeat went stale (another server, long gone), never a live one's.
  const processes = new ProcessStore(paths.processesDir);
  processes.sweep();
  const factoryDeps = {
    paths,
    cwd,
    makeDriver,
    mcpTools: () => mcp.tools(),
    catalog,
    resolveBinding: resolveConfig,
    logger: log,
    processes,
  };
  const newSession = createSessionFactory(factoryDeps);
  // How a `jlcode config model` switch reaches a thread that is already open
  // (X-40, D-82a): the server re-resolves at the top of each user turn and hands
  // the session the new config through this. Pinned with `--config`, the pin is
  // what `resolveConfig` returns, so a switch simply doesn't apply — the server
  // says so itself on the banner rather than being warned about from outside.
  const retargetSession = createSessionRetarget(factoryDeps);

  const store = new ConversationStore(paths.conversationsDir);
  const debugJournal = new DebugJournal(paths.logsDir);

  // No model config for this folder is a normal start (D-111): someone new
  // to the machine adds theirs in the browser. The banner says what to do.
  const config = resolveConfig();
  if (config && !fake && !config.openRouterKey) {
    process.stderr.write(`Config "${config.name}" has no OpenRouter key. Re-add it.\n`);
    return 1;
  }

  // Learn this model's window before the first session is built. `ensureKnown`
  // refetches out of turn when the id is missing, so a preset for a model
  // released since the cache was written doesn't quietly get the fallback.
  if (config && !fake) {
    const { error } = await catalog.ensureKnown(config.model);
    if (error) process.stderr.write(`models: could not refresh the catalog — ${error}\n`);
  }
  // Where compaction will actually fire under that window (X-27). Same math the
  // sessions run, so the banner cannot drift from the behaviour — and a
  // configured threshold that had to be refused says so here, at start, rather
  // than by never compacting.
  const modelLines = config ? describeModel(config, catalog) : [
    `no model config for this folder yet — open the browser and follow the setup notice`,
    `  (or in a terminal: jlcode config add --name <name> --model <slug> --use — it asks for the key; get one at ${OPENROUTER_KEYS_URL})`,
  ];

  // A port you asked for (--port or $JLCODE_PORT) is bound as asked and fails
  // loudly if it's taken; the default is free to walk to the next open one
  // (see startNodeServer). Joshua's call: an explicit port is usually explicit
  // because something else — a bookmark, a proxy — expects it there.
  const requestedPort = flagString(flags, "port") ?? process.env.JLCODE_PORT;
  const port = Number(requestedPort ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write(`Invalid port ${JSON.stringify(requestedPort)} — expected an integer 0-65535.\n`);
    return 1;
  }
  // Bind seam (D-40): localhost by default; --host selects the bind scope. An
  // outward (non-loopback) bind requires auth (provisioned just below).
  const host = flagString(flags, "host") ?? DEFAULT_HOST;
  const outward = !LOOPBACK.has(host);

  // P5f auth (D-40): outward binds are guarded by a hashed password. Password
  // provisioning, three ways: --password <pw> (discouraged), --password-prompt
  // (read interactively), --generate-password (make one and print it). If none
  // is given but a password is already stored, reuse it. A one-hit setup URL is
  // always printed so first login is frictionless even for a chosen password.
  let auth: AuthGuard | undefined;
  let oneHitToken: string | undefined;
  let generatedPassword: string | undefined;
  if (outward) {
    const provided = flagString(flags, "password");
    const wantGenerate = flags["generate-password"] === true;
    const wantPrompt = flags["password-prompt"] === true;

    let plaintext: string | undefined;
    if (wantGenerate) plaintext = generatePassword();
    else if (provided) plaintext = provided;
    else if (wantPrompt) plaintext = await readSecret("Set server password: ");

    const current = loadConfig(paths);
    let secrets: AuthSecrets | undefined = current.auth;
    if (plaintext) {
      const { salt, hash } = hashPassword(plaintext);
      secrets = {
        passwordHash: hash,
        salt,
        cookieSecret: current.auth?.cookieSecret ?? randomBytes(32).toString("hex"),
        updatedAt: new Date().toISOString(),
      };
      saveConfig({ ...current, auth: secrets as AuthConfig }, paths);
      if (wantGenerate) generatedPassword = plaintext; // only echo one we made
    }
    if (!secrets) {
      process.stderr.write(
        `Binding ${host} (outward) requires a password. Provision one with:\n` +
          `  --generate-password        generate & print a password\n` +
          `  --password-prompt          type one interactively\n` +
          `  --password <pw>            pass one on the CLI (discouraged)\n`,
      );
      return 1;
    }
    oneHitToken = randomToken();
    auth = createAuthGuard({ secrets, oneHitToken });
  }
  // The pull-out terminals (X-63): the person's shells, one per thread.
  const terminals = new TerminalStore({
    dir: paths.terminalsDir,
    cwd,
    onError: (context, err) => log.warn(context, { err }),
  });
  // eslint-disable-next-line prefer-const
  let closeServer = (): void => {};
  const { app, manager, restoreLive } = createServer({
    resolveConfig,
    newSession,
    retargetSession,
    // The per-thread picker's list (X-56, D-87), re-read per request like
    // `resolveConfig`, so a config added or removed from the CLI shows up live.
    listConfigs: () => loadConfig(paths).modelConfigs,
    store,
    debugJournal,
    terminals,
    workingDir: cwd,
    version: getVersion(),
    onShutdown: () => setTimeout(() => closeServer(), 100),
    staticDir: staticDir(),
    auth,
    logger: log,
    // Live MCP status for the browser panel (P7b) — re-read per request so
    // answers learned mid-session show up without a restart.
    mcpStatus: () => ({ servers: mcp.statuses(), problems: mcp.problems, files: mcpSettingsFiles(cwd) }),
    // The model manager dialog (X-62): the same store the CLI edits.
    modelManager: {
      load: () => loadConfig(paths),
      save: (c) => saveConfig(c, paths),
      cwd,
      ...(pinnedId ? { pinnedId } : {}),
      catalog,
      offline: fake,
    },
    // Persist a live mode/approval switch as the config's new default (Joshua's
    // call: the header controls both re-gate now and stick for next launch).
    persistDefaults: (configName, patch) => {
      const current = loadConfig(paths);
      const idx = current.modelConfigs.findIndex((m) => m.name === configName);
      if (idx < 0) return;
      const mc = current.modelConfigs[idx]!;
      const configs = current.modelConfigs.slice();
      // A trigger-mode switch persists into compaction settings: `auto` sets the
      // auto flag; the other four are recorded as the first (active) trigger mode.
      const compaction =
        patch.triggerMode === undefined
          ? mc.compaction
          : {
              ...(mc.compaction ?? { auto: false }),
              auto: patch.triggerMode === "auto",
              triggerModes: [patch.triggerMode],
            };
      configs[idx] = {
        ...mc,
        defaultMode: patch.mode ?? mc.defaultMode,
        defaultApproval: patch.approval ?? mc.defaultApproval,
        ...(compaction ? { compaction } : {}),
        updatedAt: new Date().toISOString(),
      };
      saveConfig({ ...current, modelConfigs: configs }, paths);
    },
  });
  // Threads not x'd come back live (X-66, D-114), at rest, before we listen:
  // the first roster frame a browser gets already lists them. A thread that
  // won't load is named here and stays in history; boot goes on regardless.
  const reopened = restoreLive();
  for (const f of reopened.failed) {
    process.stderr.write(`live thread ${f.conversationId} could not be reopened (${f.error}) — it is still in history\n`);
  }
  let server;
  try {
    server = await startNodeServer((req) => app.fetch(req), { host, port, fallback: !requestedPort });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    process.stderr.write(
      code === "EADDRINUSE"
        ? `Port ${port} is already in use. Pick another with --port <n>, or drop --port to let JLCode find a free one.\n`
        : `Could not listen on ${host}:${port} — ${(err as Error).message}\n`,
    );
    await mcp.close();
    return 1;
  }
  // The bound port may not be the one we asked for (the default walks past a
  // busy port), so every URL we print below comes from the socket, not the flag.
  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;
  if (boundPort !== port) process.stderr.write(`port ${port} is in use — using ${boundPort} instead\n`);
  // On the fleet only once the local socket is up: a relayed request is
  // answered by the same app, in-process (§8 *Where it plugs in*).
  const connector: Connector | undefined = fleet
    ? startConnector({
        app,
        manager,
        fleet,
        name: fleet.name,
        version: getVersion(),
        log: (line) => process.stderr.write(`${line}\n`),
      })
    : undefined;
  // One teardown for both `/shutdown` and Ctrl-C (H-03) — see shutdown.ts for
  // why the sockets have to be forced closed as well as flushed.
  const { shutdown, isShuttingDown } = createShutdown({
    server,
    // The fleet socket closes first, so a `/shutdown` relayed through the
    // proxy also tears it down cleanly.
    flush: async () => {
      await connector?.close();
      return Promise.all([store.flush(), debugJournal.flush(), mcp.close(), terminals.closeAll()]);
    },
    onError: (err) => {
      log.error("shutdown: unwritten records were lost", { err });
      process.exitCode = 1;
    },
  });
  closeServer = () => shutdown(() => process.exit(process.exitCode ?? 0));

  const base = `http://${host}:${boundPort}`;
  const oneHitUrl = oneHitToken ? `${base}/?token=${oneHitToken}` : undefined;
  const client = staticDir() ? `open ${base}/  in your browser` : `browser client not built — run \`npm run build\``;
  // Auth banner (D-40): outward binds print the one-hit sign-in URL (always, even
  // for a chosen password — Joshua's call) and any generated password.
  const authLines = auth
    ? [
        ``,
        `AUTH ON (outward bind) —`,
        ...(generatedPassword ? [`  password: ${generatedPassword}`] : []),
        `  one-hit sign-in URL (sets the session cookie on first load):`,
        `    ${oneHitUrl}`,
      ]
    : [];
  process.stderr.write(
    [
      `JLCode dev server${config ? ` — ${config.name} (${config.model})` : ""}${fake ? " [fake]" : ""}` +
        (pinned
          ? `\n  pinned with --config ${pinned} — \`jlcode config model\` will not move this server (deleting that config hands it back to the folder's)`
          : `\n  follows this folder's config — \`jlcode config model\` applies at the next user turn`),
      ...modelLines,
      `listening on ${base}  (pid ${process.pid})`,
      ...(reopened.restored.length > 0
        ? [`  ${reopened.restored.length} live thread${reopened.restored.length === 1 ? "" : "s"} reopened at rest (x one to close it)`]
        : []),
      `  ${client}`,
      ...authLines,
      ...(fleet ? [``, `fleet: ${fleet.url} as "${fleet.name}" (instance ${fleet.instanceId.slice(0, 8)})`] : []),
      ``,
      `  curl -s ${base}/health`,
      `  curl -sX POST ${base}/shutdown        # stop the server (no UI button; curl-only)`,
      `  curl -s ${base}/chat -H 'content-type: application/json' -d '{"text":"hello"}'`,
      `  # reuse the returned sessionId to continue the thread:`,
      `  curl -s ${base}/chat -H 'content-type: application/json' -d '{"text":"and again","sessionId":"<id>"}'`,
      `  curl -s ${base}/session/<id>`,
      ``,
      `Ctrl-C to stop (press it again to skip the flush and exit immediately).`,
      ``,
    ].join("\n"),
  );

  return new Promise<number>((resolve) => {
    const onSignal = (signal: NodeJS.Signals) => {
      // A second Ctrl-C means "stop waiting" — a stalled flush must never leave
      // the user in a process they can't kill from the terminal they started it in.
      if (isShuttingDown()) {
        process.stderr.write(`\n${signal} again — exiting without finishing the flush.\n`);
        process.exit(process.exitCode ?? 1);
      }
      process.stderr.write(`\n${signal} — flushing and stopping…\n`);
      shutdown(() => resolve(typeof process.exitCode === "number" ? process.exitCode : 0));
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
}

/** Where someone without an OpenRouter key gets one — named in the banner and
 *  the browser's setup notice (D-111). */
export const OPENROUTER_KEYS_URL = "https://openrouter.ai/keys";

/** The banner's model lines: the window, where compaction fires, and the
 *  project instructions — all of which need a config to say. */
function describeModel(config: ModelConfig, catalog: ModelCatalog): string[] {
  const windows = resolveWindows(config, catalog);
  const bufferTokens = config.compaction?.bufferTokens;
  const startupBudget = applyCompactorFit(
    computeBudget(windows.window, { bufferTokens, thresholdTokens: config.compaction?.thresholdTokens }),
    windows.compactorWindow,
    bufferTokens,
  );
  return [
    // Name the window and where it came from. `fallback` is a guess and says
    // so — H-06 survived a month precisely because nothing ever stated this.
    `context window ${windows.window.toLocaleString()} tokens (${describeWindowSource(windows.source)})`,
    `compacts above ${startupBudget.threshold.toLocaleString()} tokens — ${describeThresholdSource(startupBudget)}` +
      (startupBudget.refusedThreshold !== undefined
        ? `\n  ⚠ compaction.thresholdTokens ${startupBudget.refusedThreshold.toLocaleString()} is not below the window — ignored`
        : ""),
    // What this workspace tells the agent about itself (X-15f). Injected text
    // that nothing ever names is text nobody can debug — and a truncated file
    // has to say so somewhere a person actually looks.
    `project instructions: ${summarizeProjectInstructions(projectInstructionsEnabled(config), process.cwd())}`,
  ];
}
