/**
 * S-221 — server lifecycle, instance file, browser opener and the
 * version/restart/shutdown routes.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isProductionPhase } from "../../src/core/policy.ts";
import type { Phase } from "../../src/core/types.ts";
import { activeProfile, PROFILE_NAME, profilePaths } from "../../src/state/profiles.ts";
import { exportBundle } from "../../src/state/sync.ts";
import { readCodeVersion } from "../code-version.ts";
import { readSyncSettings, writeJsonAtomic } from "../config.ts";
import { readSimulation } from "../views/index.ts";
import {
  cutAfterReply,
  drainRequestBody,
  isRecord,
  type RouteContext,
  type RouteEntry,
  type ServerContext,
  sendJson,
} from "./session.ts";

/**
 * S-202 — `<data>/web-instance.json`. The launcher reads it to find the live
 * server (port + token) and to open the tokenised URL. It is the only place the
 * token is stored on disk, and it is removed on a clean exit.
 */
export const WEB_INSTANCE_FILE = "web-instance.json";

/**
 * S-217 — the only exit code that asks the launcher to start the server again.
 */
export const RESTART_EXIT_CODE = 75;

/** S-217 — the tray launcher starts the server with a log file in the environment. */
export function launchedByLauncher(env: NodeJS.ProcessEnv): boolean {
  const log = env["LEARNING_OS_WEB_LOG"];
  return typeof log === "string" && log.trim().length > 0;
}

export interface WebInstance {
  port: number;
  token: string;
  pid: number;
  startedAt: string;
  launcher?: boolean;
}

/** The instance file inside a data directory. */
export function webInstancePath(dataDir: string): string {
  return join(resolve(dataDir), WEB_INSTANCE_FILE);
}

/** Whether the pid recorded in an instance file still exists. */
export function instanceAlive(instance: Pick<WebInstance, "pid">): boolean {
  if (!Number.isInteger(instance.pid) || instance.pid <= 0) return false;
  try {
    process.kill(instance.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Parses `web-instance.json`; anything unexpected counts as stale. */
export function parseWebInstance(text: string): WebInstance | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const port = raw["port"];
  const token = raw["token"];
  const pid = raw["pid"];
  const startedAt = raw["startedAt"];
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (typeof token !== "string" || token.length === 0) return null;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) return null;
  const launcher = raw["launcher"];
  if (launcher !== undefined && typeof launcher !== "boolean") return null;
  return launcher === undefined ? { port, token, pid, startedAt } : { port, token, pid, startedAt, launcher };
}

export function readWebInstance(dataDir: string): WebInstance | null {
  try {
    return parseWebInstance(readFileSync(webInstancePath(dataDir), "utf8"));
  } catch {
    return null;
  }
}

function restrictWindowsAcl(path: string): void {
  const user = process.env["USERNAME"]?.trim();
  if (user === undefined || user.length === 0) return;
  try {
    spawnSync("icacls", [path, "/inheritance:r", "/grant:r", `${user}:F`], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // The launcher still works if the ACL tool is unavailable.
  }
}

export function writeWebInstance(dataDir: string, instance: WebInstance): string {
  const path = webInstancePath(dataDir);
  writeJsonAtomic(path, instance);
  if (process.platform === "win32") {
    restrictWindowsAcl(path);
  } else {
    try {
      chmodSync(path, 0o600);
    } catch {
      // The write already used 0600; a filesystem without modes is harmless.
    }
  }
  return path;
}

/** Removes the instance file, but only when it belongs to this server's token. */
export function removeWebInstance(dataDir: string, token?: string): void {
  const current = readWebInstance(dataDir);
  if (current !== null && token !== undefined && current.token !== token) return;
  try {
    rmSync(webInstancePath(dataDir), { force: true });
  } catch {
    // A file that cannot be removed is replaced by the next start anyway.
  }
}

export interface BrowserOpenCommand {
  command: string;
  args: string[];
}

export function browserOpenCommand(url: string, platform: NodeJS.Platform = process.platform): BrowserOpenCommand {
  if (platform === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  if (platform === "darwin") return { command: "open", args: [url] };
  return { command: "xdg-open", args: [url] };
}

/** Opens the default browser without blocking the server; a missing opener is silent. */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): BrowserOpenCommand {
  const opener = browserOpenCommand(url, platform);
  try {
    const child = spawn(opener.command, opener.args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // The URL is already printed; a missing browser must not stop the server.
  }
  return opener;
}

export function mirrorOutputToLog(path: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const log = createWriteStream(path, { flags: "a", mode: 0o600 });
    log.on("error", () => undefined);
    for (const stream of [process.stdout, process.stderr]) {
      const original = stream.write.bind(stream) as (
        chunk: string | Uint8Array,
        encoding?: unknown,
        callback?: unknown,
      ) => boolean;
      stream.write = ((
        chunk: string | Uint8Array,
        encoding?: BufferEncoding | ((error?: Error | null) => void),
        callback?: (error?: Error | null) => void,
      ): boolean => {
        try {
          log.write(chunk);
        } catch {
          // The console remains the source of truth.
        }
        if (typeof encoding === "function") return original(chunk, undefined, encoding);
        return original(chunk, encoding, callback);
      }) as typeof stream.write;
    }
  } catch {
    // A log that cannot be opened must not stop the server.
  }
}

/**
 * S-202 — "Exportar ao sair" (S-165) before the server goes away.
 */
export function exportOnExit(ctx: ServerContext): boolean {
  let db: DatabaseSync | undefined;
  try {
    if (!existsSync(ctx.learnerDbPath)) return false;
    db = new DatabaseSync(ctx.learnerDbPath, { readOnly: true });
    const settings = readSyncSettings(db);
    if (settings.folder === "" || !settings.autoExport) return false;
    const configured = basename(ctx.profileDir);
    const profile = PROFILE_NAME.test(configured) ? configured : activeProfile(ctx.dataDir);
    exportBundle({
      dataDir: ctx.dataDir,
      profile,
      learnerDb: ctx.learnerDbPath,
      evidenceDb: ctx.evidenceDb,
      backupsDir: join(ctx.profileDir, "backups"),
      folder: settings.folder,
    });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "export failed";
    process.stderr.write(`Learning_OS: exportação ao sair falhou: ${message}\n`);
    return false;
  } finally {
    db?.close();
  }
}

/**
 * S-217 — a study attempt or a simulation is in progress.
 */
export async function sessionInProgress(ctx: ServerContext): Promise<boolean> {
  const state = await ctx.readState();
  if (state === null || state.sessionId === null) return false;
  try {
    const profile = profilePaths(ctx.dataDir, activeProfile(ctx.dataDir));
    if (readSimulation(profile, { sessionId: state.sessionId }).active) return true;
  } catch {
    // No store yet: a fresh profile has no simulation to interrupt.
  }
  return state.phase !== null && isProductionPhase(state.phase as Phase);
}

/** S-217 — the loaded version, the version now on disk, and who may restart. */
export async function versionReport(ctx: ServerContext): Promise<Record<string, unknown>> {
  const onDisk = readCodeVersion(ctx.codeRoot).version;
  return {
    running: ctx.runningVersion,
    onDisk,
    stale: onDisk !== ctx.runningVersion,
    launcher: ctx.launcherControlled,
    busy: await sessionInProgress(ctx),
  };
}

async function handleVersion(ctx: RouteContext): Promise<void> {
  sendJson(ctx.res, 200, await versionReport(ctx));
}

function handleRestart(ctx: RouteContext): void {
  if (!ctx.launcherControlled) {
    sendJson(ctx.res, 409, { error: "feche e rode npm run web de novo" });
    return;
  }
  const exported = exportOnExit(ctx);
  sendJson(ctx.res, 200, { ok: true, exported });
  const stop = (): void => {
    setTimeout(() => {
      void ctx.close().finally(() => ctx.exitProcess(RESTART_EXIT_CODE));
    }, 50);
  };
  if (ctx.res.writableFinished) stop();
  else ctx.res.once("finish", stop);
}

async function handleRestartRoute(ctx: RouteContext): Promise<void> {
  const cut = await drainRequestBody(ctx.req);
  handleRestart(ctx);
  if (cut) cutAfterReply(ctx.req, ctx.res);
}

function handleShutdown(ctx: RouteContext): void {
  const exported = exportOnExit(ctx);
  sendJson(ctx.res, 200, { ok: true, exported });
  const stop = (): void => {
    setTimeout(() => {
      void ctx.close();
    }, 50);
  };
  if (ctx.res.writableFinished) stop();
  else ctx.res.once("finish", stop);
}

async function handleShutdownRoute(ctx: RouteContext): Promise<void> {
  const cut = await drainRequestBody(ctx.req);
  handleShutdown(ctx);
  if (cut) cutAfterReply(ctx.req, ctx.res);
}

export const routes: readonly RouteEntry[] = [
  {
    method: "GET",
    match: "/api/version",
    handler: handleVersion,
    classification: { access: "read", closure: "none" },
  },
  {
    method: "POST",
    match: "/api/restart",
    handler: handleRestartRoute,
    classification: { access: "pi", closure: "none", audited: false },
  },
  {
    method: "POST",
    match: "/api/shutdown",
    handler: handleShutdownRoute,
    classification: { access: "pi", closure: "none", audited: false },
  },
];
