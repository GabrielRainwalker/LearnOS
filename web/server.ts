/**
 * Local web server for Learning_OS (S-110/S-221).
 *
 * It binds 127.0.0.1 only, requires a random session token on every request
 * (query `t` or `X-Learning-OS-Token`) and rejects foreign `Host` headers as a
 * DNS-rebinding guard. Route handlers live in `web/routes/<group>.ts` tables;
 * this module keeps startup, the token/Host checks and the dispatcher.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveDataDir } from "../src/state/data-dir.ts";
import { type FeatureToggle, SqliteLearnerStore } from "../src/state/learner-store.ts";
import { activeProfile, profilePaths } from "../src/state/profiles.ts";
import { readCodeVersion } from "./code-version.ts";
import type { ModelRef } from "./config.ts";
import { type PiRecord, PiRpc } from "./pi-rpc.ts";
import { PageRenderCache } from "./render.ts";
import { routes as assetRoutes } from "./routes/assets.ts";
import { checkModelsFileOnStart, checkStartupModel, routes as configRoutes } from "./routes/config.ts";
import {
  exportOnExit,
  launchedByLauncher,
  routes as lifecycleRoutes,
  mirrorOutputToLog,
  openBrowser,
  removeWebInstance,
  writeWebInstance,
} from "./routes/lifecycle.ts";
import {
  isRecord,
  parseWebState,
  type RouteContext,
  type RouteEntry,
  readJsonBody,
  refuse,
  type ServerContext,
  sendJson,
  routes as sessionRoutes,
  visibilityOf,
  WEB_STATE_FILE,
  type WebRoute,
  type WebState,
  writeSse,
} from "./routes/session.ts";
import { INBOX_FOLDER, inboxReferences, pruneInbox, routes as uploadRoutes } from "./routes/uploads.ts";
import { routes as viewsRoutes } from "./routes/views.ts";
import { VIDEO_EMBED_ORIGIN } from "./views/estudar.ts";

export {
  type BrowserOpenCommand,
  browserOpenCommand,
  instanceAlive,
  launchedByLauncher,
  mirrorOutputToLog,
  openBrowser,
  parseWebInstance,
  RESTART_EXIT_CODE,
  readWebInstance,
  removeWebInstance,
  WEB_INSTANCE_FILE,
  type WebInstance,
  webInstancePath,
  writeWebInstance,
} from "./routes/lifecycle.ts";
export {
  awaitingProduction,
  HELPER_CANCEL_FILE,
  parseWebState,
  type SourceVisibility,
  visibilityOf,
  WEB_STATE_FILE,
  WEB_STATE_STALE_MS,
  type WebRoute,
  type WebRouteAccess,
  type WebRouteClosure,
  type WebState,
} from "./routes/session.ts";
export {
  INBOX_FOLDER,
  INBOX_MAX_AGE_MS,
  inboxFileName,
  inboxReferences,
  inboxTimestamp,
  MAX_UPLOAD_BYTES,
  pruneInbox,
  sanitiseUploadName,
  type UploadKind,
  uploadKindFor,
  writeInboxFile,
} from "./routes/uploads.ts";
export {
  loadMapView,
  type MapView,
} from "./routes/views.ts";

const LOOPBACK = "127.0.0.1";
const DEFAULT_WORKSPACE = "examples/learner-workspace";
const MODEL_READY_TIMEOUT_MS = 15_000;

/** S-271 — the opt-out switch "Continuar rodando quando eu fechar o navegador". */
export const KEEP_RUNNING_FEATURE = "feature.keepRunningOnClose";
const KEEP_RUNNING_LABEL = "Continuar rodando quando eu fechar o navegador";
const DEFAULT_IDLE_EXIT_MS = 20_000;

function idleExitMsFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env.LEARNING_OS_IDLE_EXIT_MS?.trim();
  if (raw === undefined || raw.length === 0) return DEFAULT_IDLE_EXIT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_IDLE_EXIT_MS;
}

function ensureLearnerDatabase(learnerDbPath: string): void {
  const store = new SqliteLearnerStore(learnerDbPath);
  store.close();
}

function readStoredFeatureValue(learnerDbPath: string, key: string, ensure: boolean): string | null {
  if (ensure) ensureLearnerDatabase(learnerDbPath);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(learnerDbPath, { readOnly: true });
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value?: unknown } | undefined;
    if (row?.value === undefined || row.value === null) return null;
    return String(row.value);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function writeStoredFeatureValue(learnerDbPath: string, key: string, enabled: boolean): void {
  ensureLearnerDatabase(learnerDbPath);
  const db = new DatabaseSync(learnerDbPath);
  try {
    const sql = "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
    db.prepare(sql).run(key, enabled ? "true" : "false");
  } finally {
    db.close();
  }
}

function keepRunningOnClose(learnerDbPath: string): boolean {
  const stored = readStoredFeatureValue(learnerDbPath, KEEP_RUNNING_FEATURE, false);
  return stored === "true" || stored === "1";
}

function listWebFeatures(learnerDbPath: string): FeatureToggle[] {
  const store = new SqliteLearnerStore(learnerDbPath);
  let features: FeatureToggle[];
  try {
    features = store.listFeatureToggles();
  } finally {
    store.close();
  }
  const stored = readStoredFeatureValue(learnerDbPath, KEEP_RUNNING_FEATURE, false);
  if (stored === null) return features;
  const enabled = stored === "true" || stored === "1";
  return [...features, { key: KEEP_RUNNING_FEATURE, label: KEEP_RUNNING_LABEL, enabled }];
}

/**
 * S-271 — the opt-out switch reuses the existing features table without adding
 * a key to the learner store allow-list; other keys keep their own path.
 */
async function handleFeatureToggleRoute(ctx: RouteContext): Promise<void> {
  const { req, res, learnerDbPath } = ctx;
  if (req.method === "GET") {
    sendJson(res, 200, { features: listWebFeatures(learnerDbPath) });
    return;
  }
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "expected a JSON object" });
    return;
  }
  if (!isRecord(body)) {
    sendJson(res, 400, { error: "expected a JSON object" });
    return;
  }
  const feature = body.key;
  const enabled = body.enabled;
  if (typeof feature !== "string" || feature.trim().length === 0 || typeof enabled !== "boolean") {
    sendJson(res, 400, { error: "key and enabled are required" });
    return;
  }
  if (feature === KEEP_RUNNING_FEATURE) {
    try {
      writeStoredFeatureValue(learnerDbPath, feature, enabled);
    } catch {
      sendJson(res, 500, { error: "could not save feature" });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }
  const store = new SqliteLearnerStore(learnerDbPath);
  try {
    if (!store.setFeatureToggle(feature, enabled)) {
      sendJson(res, 400, { error: `unknown feature '${feature}'` });
      return;
    }
    sendJson(res, 200, { ok: true });
  } finally {
    store.close();
  }
}

const FEATURE_ROUTE_TABLE: readonly RouteEntry[] = (["GET", "POST"] as const).map((method) => ({
  method,
  match: "/api/config/features",
  handler: handleFeatureToggleRoute,
  classification: { access: "config", closure: "none" },
}));

/**
 * S-157 — the only origins an iframe may load. It is the embed origin the
 * video card builds, so the policy and the player cannot disagree.
 */
export const VIDEO_FRAME_HOSTS: readonly string[] = [VIDEO_EMBED_ORIGIN];
export const CONTENT_SECURITY_POLICY = `frame-src ${VIDEO_FRAME_HOSTS.join(" ")}; object-src 'none'`;

export interface WebServerOptions {
  /** TCP port; 0 (the default) asks the kernel for a random free port. */
  port?: number | undefined;
  workspace?: string | undefined;
  dataDir?: string | undefined;
  publicDir?: string | undefined;
  profileDir?: string | undefined;
  piBin?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  modelReadyTimeoutMs?: number | undefined;
  repoRoot?: string | undefined;
  launcher?: boolean | undefined;
  exitProcess?: ((code: number) => void) | undefined;
}

export interface RunningWebServer {
  server: ReturnType<typeof createServer>;
  pi: PiRpc;
  port: number;
  token: string;
  url: string;
  close(): Promise<void>;
}

function defaultPublicDir(): string {
  return fileURLToPath(new URL("./public/", import.meta.url));
}

function defaultRepoRoot(env: NodeJS.ProcessEnv): string {
  const pinned = env["LEARNING_OS_CODE_ROOT"]?.trim();
  if (pinned !== undefined && pinned.length > 0) return pinned;
  return fileURLToPath(new URL("../", import.meta.url));
}

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (provided === undefined) return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  if (expectedBytes.length !== providedBytes.length) return false;
  return timingSafeEqual(expectedBytes, providedBytes);
}

function requestToken(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers["x-learning-os-token"];
  if (typeof header === "string") return header;
  const query = url.searchParams.get("t");
  return query ?? undefined;
}

function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `${LOOPBACK}:${port}` || host === `localhost:${port}`;
}

/** The profile directory when the caller does not pass one (`LEARNING_OS_PROFILE_DIR` wins). */
export function activeProfileDir(env: NodeJS.ProcessEnv = process.env): string {
  const pinned = env["LEARNING_OS_PROFILE_DIR"]?.trim();
  if (pinned) return resolve(pinned);
  const dataDir = resolveDataDir(env);
  return profilePaths(dataDir, activeProfile(dataDir)).dir;
}

const ROUTE_TABLES: readonly (readonly RouteEntry[])[] = [
  sessionRoutes,
  lifecycleRoutes,
  [...configRoutes.filter((entry) => entry.match !== "/api/config/features"), ...FEATURE_ROUTE_TABLE],
  uploadRoutes,
  viewsRoutes,
  assetRoutes,
];

const ALL_ROUTES: readonly RouteEntry[] = ROUTE_TABLES.flatMap((entries) => entries);

/** Every audited route of the local web server, derived from the route tables. */
export const WEB_ROUTES: readonly WebRoute[] = ALL_ROUTES.filter((entry) => entry.classification.audited !== false).map(
  (entry): WebRoute => ({
    method: entry.method,
    pattern: entry.classification.pattern ?? (typeof entry.match === "string" ? entry.match : String(entry.match)),
    access: entry.classification.access,
    closure: entry.classification.closure,
  }),
);

function matchRoute(pattern: string | RegExp, pathname: string): Record<string, string> | null {
  if (pattern instanceof RegExp) return pattern.test(pathname) ? {} : null;
  if (pattern === "/*") return {};
  if (!pattern.includes(":")) return pathname === pattern ? {} : null;
  const patternParts = pattern.split("/");
  const pathParts = pathname.split("/");
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < patternParts.length; index += 1) {
    const expected = patternParts[index] ?? "";
    const actual = pathParts[index] ?? "";
    if (!expected.startsWith(":")) {
      if (expected !== actual) return null;
      continue;
    }
    const suffixAt = expected.indexOf(".");
    if (suffixAt === -1) {
      if (actual.length === 0) return null;
      params[expected.slice(1)] = actual;
      continue;
    }
    const name = expected.slice(1, suffixAt);
    const suffix = expected.slice(suffixAt);
    if (!actual.endsWith(suffix)) return null;
    const value = actual.slice(0, -suffix.length);
    if (value.length === 0) return null;
    params[name] = value;
  }
  return params;
}

export async function startWebServer(options: WebServerOptions = {}): Promise<RunningWebServer> {
  const workspace = resolve(options.workspace ?? DEFAULT_WORKSPACE);
  const publicDir = resolve(options.publicDir ?? defaultPublicDir());
  const dataDir = resolve(options.dataDir ?? resolveDataDir(options.env ?? process.env));
  const requestedPort = options.port ?? 0;
  const token = randomBytes(32).toString("hex");
  const sseClients = new Set<ServerResponse>();
  const env = options.env ?? process.env;
  const modelReadyTimeoutMs =
    typeof options.modelReadyTimeoutMs === "number" && Number.isFinite(options.modelReadyTimeoutMs)
      ? Math.max(0, options.modelReadyTimeoutMs)
      : MODEL_READY_TIMEOUT_MS;
  const profileDir = resolve(options.profileDir ?? activeProfileDir(env));
  const codeRoot = resolve(options.repoRoot ?? defaultRepoRoot(env));
  const runningVersion = readCodeVersion(codeRoot).version;
  const launcherControlled = options.launcher ?? launchedByLauncher(env);
  const exitProcess = options.exitProcess ?? ((code: number): void => process.exit(code));
  const stateFile = join(profileDir, WEB_STATE_FILE);
  const sourcesDir = join(profileDir, "sources");
  const figuresDir = join(profileDir, "figures");
  const evidenceDb = join(profileDir, "evidence.sqlite");
  const learnerDbPath = join(profileDir, "learner.sqlite");
  try {
    pruneInbox(join(dataDir, INBOX_FOLDER), inboxReferences(evidenceDb));
  } catch {
    // A broken inbox must not stop the server from starting.
  }
  const renders = new PageRenderCache(token);
  const pi = new PiRpc({
    workspace,
    bin: options.piBin,
    env: { ...env, LEARNING_OS_DATA_DIR: dataDir },
  });

  let boundPort = requestedPort;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let lastVisibility: "visible" | "hidden" = "hidden";
  const idleExitMs = idleExitMsFromEnv(env);
  let pageCount = 0;
  let sawPage = false;
  let idleTimer: NodeJS.Timeout | null = null;
  let idleExitStarted = false;

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  /** S-271 — a page of any kind counts: the SSE connection is closed only when the page goes. */
  const pageConnected = (): void => {
    pageCount += 1;
    sawPage = true;
    clearIdleTimer();
  };

  const pageDisconnected = (): void => {
    if (pageCount > 0) pageCount -= 1;
    if (pageCount > 0) return;
    if (!sawPage || closing || idleExitStarted || idleTimer !== null) return;
    if (keepRunningOnClose(learnerDbPath)) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (closing || pageCount > 0) return;
      if (keepRunningOnClose(learnerDbPath)) return;
      idleExitStarted = true;
      process.stderr.write("Learning_OS: servidor parado porque nenhuma página estava aberta\n");
      try {
        exportOnExit(runtime);
      } catch {
        // A failed export must never keep the server alive.
      }
      void close().finally(() => exitProcess(0));
    }, idleExitMs);
  };

  const readState = async (): Promise<WebState | null> => {
    try {
      return parseWebState(await readFile(stateFile, "utf8"));
    } catch {
      return null;
    }
  };

  /** Broadcaster for `event: visibility`; hidden revokes every rendered page. */
  const announce = (visibility: "visible" | "hidden"): void => {
    if (visibility === lastVisibility) return;
    lastVisibility = visibility;
    if (visibility === "hidden") renders.wipe();
    for (const client of sseClients) writeSse(client, "visibility", { sourceVisibility: visibility });
  };

  const poll = setInterval(() => {
    if (closing) return;
    void readState()
      .then((state) => {
        if (!closing) announce(visibilityOf(state));
      })
      .catch(() => undefined);
  }, 500);
  poll.unref();

  const widget: { lines: string[]; status: string | null } = { lines: [], status: null };
  const commands: { cache: unknown[] | null } = { cache: null };
  const configState: { pendingModel: ModelRef | null; modelNotice: string | null } = {
    pendingModel: null,
    modelNotice: null,
  };

  const trackExtensionUi = (record: PiRecord): void => {
    if (record["type"] !== "extension_ui_request") return;
    const method = record["method"];
    if (method === "setWidget") {
      const lines = record["widgetLines"];
      widget.lines = Array.isArray(lines) ? lines.filter((line): line is string => typeof line === "string") : [];
      return;
    }
    if (method === "setStatus") {
      const text = record["statusText"];
      widget.status = typeof text === "string" && text.length > 0 ? text : null;
    }
  };

  const removeEvent = pi.onEvent((record: PiRecord) => {
    trackExtensionUi(record);
    for (const client of sseClients) writeSse(client, "pi", record);
  });
  const removeExit = pi.onExit(() => {
    commands.cache = null;
    const clients = [...sseClients];
    sseClients.clear();
    for (const client of clients) {
      writeSse(client, "pi_exit", {});
      client.end();
      pageDisconnected();
    }
  });

  const close = (): Promise<void> => {
    if (closePromise === null) closePromise = doClose();
    return closePromise;
  };

  const runtime: ServerContext = {
    env,
    workspace,
    dataDir,
    profileDir,
    publicDir,
    stateFile,
    sourcesDir,
    figuresDir,
    evidenceDb,
    learnerDbPath,
    token,
    pi,
    renders,
    sseClients,
    widget,
    commands,
    config: configState,
    modelReadyTimeoutMs,
    codeRoot,
    runningVersion,
    launcherControlled,
    exitProcess,
    readState,
    announce,
    pageConnected,
    pageDisconnected,
    isClosing: () => closing,
    close,
  };

  const server = createServer((req, res) => {
    res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${LOOPBACK}:${boundPort}`);
      if (!hostAllowed(req.headers.host, boundPort)) {
        await refuse(req, res, 403, { error: "forbidden host" });
        return;
      }
      if (!tokenMatches(token, requestToken(req, url))) {
        await refuse(req, res, 401, { error: "missing or invalid token" });
        return;
      }

      const ctx: RouteContext = { ...runtime, req, res, url };
      for (const entry of ALL_ROUTES) {
        if (entry.method !== req.method) continue;
        const params = matchRoute(entry.match, url.pathname);
        if (params === null) continue;
        await entry.handler(ctx, params);
        return;
      }
      await refuse(req, res, 405, { error: "method not allowed" });
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "internal error";
      if (!res.headersSent) sendJson(res, 500, { error: message });
      else if (!res.writableEnded) res.end();
    });
  });

  async function doClose(): Promise<void> {
    if (closing) return;
    closing = true;
    clearIdleTimer();
    clearInterval(poll);
    removeEvent();
    removeExit();
    renders.wipe();
    for (const client of sseClients) client.end();
    sseClients.clear();
    const closed = new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
    server.closeAllConnections();
    try {
      await closed;
    } finally {
      try {
        await pi.dispose();
      } finally {
        removeWebInstance(dataDir, token);
      }
    }
  }

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      const onError = (error: Error): void => {
        rejectListen(error);
      };
      server.once("error", onError);
      server.listen(requestedPort, LOOPBACK, () => {
        server.off("error", onError);
        resolveListen();
      });
    });
  } catch (error) {
    removeEvent();
    removeExit();
    clearInterval(poll);
    renders.wipe();
    await pi.dispose();
    throw error;
  }

  const address = server.address();
  if (typeof address === "object" && address !== null) boundPort = address.port;

  const url = `http://${LOOPBACK}:${boundPort}/?t=${token}`;
  void checkStartupModel(runtime).catch(() => undefined);
  void checkModelsFileOnStart(runtime).catch(() => undefined);

  try {
    writeWebInstance(dataDir, {
      port: boundPort,
      token,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      launcher: launcherControlled,
    });
  } catch (error) {
    await close();
    throw error;
  }

  lastVisibility = visibilityOf(await readState());
  return { server, pi, port: boundPort, token, url, close };
}

export interface CliOptions extends WebServerOptions {
  port: number;
  open?: boolean;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { port: 0 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (argument === "--open") {
      options.open = true;
      continue;
    }
    if (argument === "--port" || argument.startsWith("--port=")) {
      const value = argument === "--port" ? argv[index + 1] : argument.slice("--port=".length);
      if (argument === "--port") index += 1;
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`invalid --port value: ${value ?? ""}`);
      }
      options.port = port;
      continue;
    }
    if (argument === "--workspace" || argument.startsWith("--workspace=")) {
      const value = argument === "--workspace" ? argv[index + 1] : argument.slice("--workspace=".length);
      if (argument === "--workspace") index += 1;
      if (value === undefined || value.trim().length === 0) throw new Error("--workspace needs a directory");
      options.workspace = value;
      continue;
    }
    throw new Error(`unknown argument: ${argument}`);
  }
  return options;
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid arguments";
    process.stderr.write(`${message}\nusage: npm run web -- [--open] [--port <number>] [--workspace <dir>]\n`);
    process.exitCode = 1;
    return;
  }

  const logPath = process.env["LEARNING_OS_WEB_LOG"]?.trim();
  const launchedByTray = logPath !== undefined && logPath.length > 0;
  if (launchedByTray) mirrorOutputToLog(logPath);

  const running = await startWebServer(options);
  if (!launchedByTray) process.stdout.write(`${running.url}\n`);
  if (options.open === true) openBrowser(running.url);

  const shutdown = (): void => {
    void running
      .close()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("uncaughtException", (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Learning_OS: erro inesperado: ${message}\n`);
    void running
      .close()
      .catch(() => undefined)
      .finally(() => process.exit(1));
  });
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "failed to start the web server";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
