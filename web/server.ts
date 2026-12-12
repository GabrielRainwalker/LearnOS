/**
 * Local web server for Learning_OS (S-110).
 *
 * It binds 127.0.0.1 only, requires a random session token on every request
 * (query `t` or `X-Learning-OS-Token`) and rejects foreign `Host` headers as a
 * DNS-rebinding guard. The browser never reaches SQLite or the harness: every
 * action goes through Pi in RPC mode, so the same hooks, tools and refusals as
 * the TUI apply.
 *
 * Routes:
 * - POST /api/input  {text} -> RPC prompt, 202/503;
 * - POST /api/abort        -> Pi's RPC `abort`, cancels the running command (S-181);
 * - POST /api/shutdown      -> runs "Exportar ao sair" (S-165) and stops Pi and
 *                              the server; the launcher's tray uses it (S-202);
 * - GET  /api/version       -> S-217 the commit the server loaded versus the one
 *                              on disk now (`stale`), and whether the launcher can
 *                              restart it;
 * - POST /api/restart       -> S-217 runs "Exportar ao sair", stops Pi and exits
 *                              with code 75 so the launcher starts it again;
 * - GET  /api/events        -> Server-Sent Events (`event: pi`, `event: pi_exit`,
 *                              `event: visibility` while the harness state changes);
 * - GET  /api/widget        -> last `setWidget`/`setStatus` Pi reported (S-111);
 * - GET  /api/commands      -> the commands Pi reports for the palette (S-175);
 * - GET  /api/ui-pending    -> dialogs Pi is still waiting on, oldest first (S-180);
 * - POST /api/ui-response   -> answers one pending dialog and unblocks Pi (S-180);
 * - GET  /api/source/<sourceId>/page/<n>.png -> rendered page, only while visible (S-113);
 * - GET  /api/figure/<assetId>               -> original figure, only while visible (S-113);
 * - GET  /api/scan   -> 200 while NAPS2 is configured, 404 otherwise (S-115);
 * - POST /api/scan   -> runs NAPS2 and sends `/scan <file>` to Pi, only in a
 *                       closed attempt awaiting production (S-115);
 * - POST /api/upload {name, kind, base64} -> one file under `<data>/inbox`,
 *                       answers `{ path }`; the page sends the command (S-198);
 * - GET  /api/notebook/export -> the Caderno daily Markdown files as a zip,
 *                              refused with 423 while the notebook is closed (S-150);
 * - GET  /api/view/<area>   -> read-only JSON for one menu area (S-112);
 * - GET  /api/view/map?course=<id> -> the S-71 tree plus its SVG layout (S-114);
 * - GET  /api/view/provas.<tab> -> "Provas e concursos" (S-133); `provas.banco`
 *                              and `provas.simulado` take `?id=<bank|exam>`;
 * - GET  /api/view/exam.current -> the question card while a simulation runs
 *                              (S-134); 409 when the named session is not an
 *                              active simulation;
 * - GET  /api/view/study.current -> the study flow's chapter, phase, item and
 *                              slots (S-140); 409 without an active session;
 * - /api/config/*            -> S-131 configuration routes: Pi's model catalog,
 *                              the live/default model, API keys in Pi's auth.json
 *                              and the known optional feature toggles;
 * - GET  /vendor/katex/*     -> S-143 read-only KaTeX assets from the installed
 *                              package (`node_modules/katex/dist`), fonts included;
 * - GET  /fonts.css          -> S-191 the self-hosted font stylesheet, with each
 *                              `url()` carrying the session token;
 * - GET  /fonts/*.woff2      -> S-191 read-only font files from `web/public/fonts/`;
 * - GET  static files under web/public with `Cache-Control: no-store`.
 *
 * `POST /api/input` and `POST /api/scan` reach Pi; the `config` routes only edit
 * Pi's own configuration files and the learner `settings` table. Every other
 * non-GET method answers 405.
 * The views open SQLite with `readOnly`, so the web never writes state.
 *
 * No runtime dependency: node builtins only.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildMap, type MapMark, type MapNode } from "../src/core/map.ts";
import { figureVisible, isProductionPhase, type PromptFigureVisibility } from "../src/core/policy.ts";
import type { Phase } from "../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../src/packs/catalog.ts";
import { resolveDataDir } from "../src/state/data-dir.ts";
import { SqliteLearnerStore } from "../src/state/learner-store.ts";
import { readNotes } from "../src/state/notebook.ts";
import { activeProfile, PROFILE_NAME, type ProfilePaths, profilePaths } from "../src/state/profiles.ts";
import { exportBundle } from "../src/state/sync.ts";
import { readCodeVersion } from "./code-version.ts";
import {
  authFilePath,
  type CatalogView,
  checkModelsJson,
  keyHint,
  knownProvider,
  knownProviderIds,
  type ModelRef,
  mergeAuth,
  mergeCatalog,
  mergeDefaultModel,
  modelsFilePath,
  readSyncSettings,
  settingsFilePath,
  writeJsonAtomic,
} from "./config.ts";
import { layoutMap, type MapLayout } from "./map-layout.ts";
import { PiProcessExitedError, type PiRecord, PiRpc, type UiResponsePayload } from "./pi-rpc.ts";
import { PageRenderCache } from "./render.ts";
import { naps2Binary, scanOutputDir, scanPage } from "./scanner.ts";
import { VIDEO_EMBED_ORIGIN } from "./views/estudar.ts";
import {
  CadernoClosedError,
  type DisciplinesView,
  ExamNotActiveError,
  isProvasView,
  isViewArea,
  loadView,
  readSimulation,
  resolveShippedProfilePath,
  StudyNotActiveError,
  type ViewAction,
} from "./views.ts";

const LOOPBACK = "127.0.0.1";
const MAX_BODY_BYTES = 1_000_000;
/** S-166 — an edital PDF is larger than an ordinary JSON body, and it is a file upload. */
const MAX_EDITAL_BYTES = 25_000_000;
/** S-198 — the generic upload ceiling is 300 MB per file (ADR-019 decision 3). */
export const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
/** Base64 costs a third more; the JSON body is capped before decoding. */
const MAX_UPLOAD_BODY_BYTES = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 1024;
/** S-198 — an inbox file older than this and unreferenced is removed at start. */
export const INBOX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** S-198 — the destination of a dropped file. */
export const INBOX_FOLDER = "inbox";
const DEFAULT_WORKSPACE = "examples/learner-workspace";

/**
 * S-157 — the only origins an iframe may load. It is the embed origin the
 * video card builds, so the policy and the player cannot disagree; no wildcard
 * and no foreign host.
 */
export const VIDEO_FRAME_HOSTS: readonly string[] = [VIDEO_EMBED_ORIGIN];

export const CONTENT_SECURITY_POLICY = `frame-src ${VIDEO_FRAME_HOSTS.join(" ")}; object-src 'none'`;

/** S-113: the harness publishes its state here, inside the active profile. */
export const WEB_STATE_FILE = ".web-state.json";
/** A state file older than this is hidden, even if it says otherwise. */
export const WEB_STATE_STALE_MS = 10 * 60 * 1000;

/**
 * S-206 — after a restart Pi needs a moment to read `auth.json` and the model
 * catalog; a `set_model` sent too early answers "Model not found". The server
 * waits for `get_state` to answer and for `get_available_models` to list the
 * pending model, for at most this long.
 */
const MODEL_READY_TIMEOUT_MS = 15_000;
const MODEL_READY_POLL_MS = 150;

/** S-181: the cross-process cancel flag the helper wrapper consumes once. */
export const HELPER_CANCEL_FILE = ".helper-cancel";
/** It is short-lived, so a stale click never cancels a later command. */
const HELPER_CANCEL_TTL_MS = 30_000;

/**
 * S-202 — `<data>/web-instance.json`. The launcher reads it to find the live
 * server (port + token) and to open the tokenised URL. It is the only place the
 * token is stored on disk, and it is removed on a clean exit.
 */
export const WEB_INSTANCE_FILE = "web-instance.json";

/**
 * S-217 — the only exit code that asks the launcher to start the server again.
 * Any other code keeps S-202's behaviour: a balloon saying it stopped.
 */
export const RESTART_EXIT_CODE = 75;

/**
 * S-217 — the tray launcher starts the server with a log file in the
 * environment (S-202); `npm run web` does not. The instance file records the
 * same fact, so the launcher flag survives a `readWebInstance`.
 */
export function launchedByLauncher(env: NodeJS.ProcessEnv): boolean {
  const log = env["LEARNING_OS_WEB_LOG"];
  return typeof log === "string" && log.trim().length > 0;
}

export interface WebInstance {
  port: number;
  token: string;
  pid: number;
  startedAt: string;
  /**
   * S-217 — true when the tray launcher started this server. Only then may the
   * page ask `/api/restart`, because only then is something watching exit 75.
   */
  launcher?: boolean;
}

/** The instance file inside a data directory. */
export function webInstancePath(dataDir: string): string {
  return join(resolve(dataDir), WEB_INSTANCE_FILE);
}

/**
 * Whether the pid recorded in an instance file still exists. A pid we may not
 * signal (EPERM) counts as alive: the process is there, it just belongs to
 * another user (a launcher for another account must not steal its instance).
 */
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
    raw = JSON.parse(text);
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

/** `icacls` is the Windows way to say 0600: inheritance off, this user full. */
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

/**
 * Writes the instance atomically with mode 0600 (POSIX) and a single-user ACL
 * (Windows). A previous file is replaced, so a stale instance never blocks a
 * new one.
 */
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

/**
 * S-202 — the browser opener. Windows goes through `rundll32`, never `cmd`:
 * S-193 showed that `cmd /c start` treats `&` as a command separator, and the
 * tokenised URL must reach the browser intact. macOS uses `open`, Linux
 * `xdg-open`; no argument is ever shell-parsed.
 */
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

/**
 * S-202 — when the launcher starts the server, `<data>/logs/web.log` keeps its
 * stdout and stderr so the tray can show the last lines after a crash. The
 * console (or the test runner) still receives every write.
 */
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

const PAGE_ROUTE = /^\/api\/source\/([^/]+)\/page\/(\d+)\.png$/;
const FIGURE_ROUTE = /^\/api\/figure\/([^/]+)$/;
/** S-170 — `/note edit` and `/note delete` change the day's file. */
const NOTE_MUTATION = /^\/note[ \t]+(?:edit|delete)(?:[ \t]|$)/;

/**
 * S-143 — KaTeX is a web-only dependency. The browser never reaches a CDN: the
 * server exports the package's `dist` folder under this prefix, after the same
 * session-token and Host checks as every other route. Only the asset kinds a
 * font-aware stylesheet needs are served.
 */
const KATEX_PREFIX = "/vendor/katex/";
const KATEX_DIST = fileURLToPath(new URL("../node_modules/katex/dist/", import.meta.url));
const KATEX_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * S-191 — the approved design's fonts are self-hosted, so the stylesheet and the
 * font files need the same treatment as KaTeX: a font request is a subresource
 * and never carries the page token, so the stylesheet is served with `?t=` on
 * every `url()` and the files are read only from `web/public/fonts/`.
 */
const FONTS_STYLESHEET = "/fonts.css";
const FONTS_PREFIX = "/fonts/";
const FONT_TYPES: Readonly<Record<string, string>> = {
  ".woff2": "font/woff2",
};

/**
 * S-116 — the route table the UAT audit enumerates.
 *
 * Every route the server answers is listed here exactly once. A `read` route
 * never changes pedagogical state; a `pi` route only forwards a command to Pi,
 * which applies the same hooks, tools and refusals as the TUI. `gated` means the
 * reply is source material and is refused while the harness reports the source
 * hidden; `view` means the JSON payload already applies the closure (the
 * Biblioteca view lists ids and counts only while hidden); `none` carries no
 * source material.
 *
 * This table is descriptive: the dispatcher below keeps its ordering and
 * answers exactly as before. `tests/uat/web-routes.test.ts` probes every row.
 *
 * S-131 adds the `config` access class: loopback-only, token-gated routes under
 * `/api/config/` that edit Pi's `auth.json`/`settings.json` and the learner
 * `settings` table, never the pedagogical tables. They are the single documented
 * exception to "every non-GET route answers 405".
 */
export type WebRouteAccess = "read" | "pi" | "config";
export type WebRouteClosure = "gated" | "view" | "none";

export interface WebRoute {
  method: "GET" | "POST" | "DELETE";
  /** Path template; `:name` is one URL segment. `/*` is the static fallback. */
  pattern: string;
  access: WebRouteAccess;
  closure: WebRouteClosure;
}

/** Every route of the local web server, in dispatch order. */
export const WEB_ROUTES: readonly WebRoute[] = [
  { method: "GET", pattern: "/api/events", access: "read", closure: "none" },
  { method: "GET", pattern: "/api/version", access: "read", closure: "none" },
  { method: "GET", pattern: "/api/widget", access: "read", closure: "none" },
  { method: "GET", pattern: "/api/commands", access: "read", closure: "none" },
  { method: "GET", pattern: "/api/ui-pending", access: "read", closure: "none" },
  { method: "POST", pattern: "/api/ui-response", access: "pi", closure: "none" },
  { method: "GET", pattern: "/api/scan", access: "read", closure: "none" },
  { method: "POST", pattern: "/api/scan", access: "pi", closure: "none" },
  { method: "POST", pattern: "/api/upload", access: "pi", closure: "none" },
  { method: "GET", pattern: "/api/source/:sourceId/page/:page.png", access: "read", closure: "gated" },
  { method: "GET", pattern: "/api/figure/:assetId", access: "read", closure: "gated" },
  { method: "GET", pattern: "/api/config/models", access: "config", closure: "none" },
  { method: "POST", pattern: "/api/config/model", access: "config", closure: "none" },
  { method: "POST", pattern: "/api/config/key", access: "config", closure: "none" },
  { method: "DELETE", pattern: "/api/config/key", access: "config", closure: "none" },
  { method: "GET", pattern: "/api/config/features", access: "config", closure: "none" },
  { method: "POST", pattern: "/api/config/features", access: "config", closure: "none" },
  { method: "POST", pattern: "/api/input", access: "pi", closure: "none" },
  { method: "POST", pattern: "/api/abort", access: "pi", closure: "none" },
  { method: "POST", pattern: "/api/concurso/edital", access: "pi", closure: "none" },
  { method: "GET", pattern: "/api/concurso/profile", access: "read", closure: "none" },
  { method: "GET", pattern: "/api/notebook/export", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/exam.current", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/study.current", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/provas.perfis", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/provas.bancos", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/provas.banco", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/provas.simulados", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/provas.simulado", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/provas.desempenho", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/map", access: "read", closure: "view" },
  { method: "GET", pattern: "/api/view/:area", access: "read", closure: "view" },
  // S-143: the canonical asset of the KaTeX prefix route (see `KATEX_PREFIX`);
  // the handler serves the whole `dist` tree, fonts included.
  { method: "GET", pattern: "/vendor/katex/katex.min.css", access: "read", closure: "none" },
  // S-191: the font stylesheet is rewritten per request so its `url()`s carry
  // the token; the font files themselves are covered by the static fallback.
  { method: "GET", pattern: "/fonts.css", access: "read", closure: "none" },
  { method: "GET", pattern: "/*", access: "read", closure: "none" },
];

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const FIGURE_TYPES: Readonly<Record<string, string>> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

export type SourceVisibility = "visible" | "hidden";

/** Shape of `.web-state.json` (S-113). Missing fields make the gate fail closed. */
export interface WebState {
  phase: string | null;
  sourceVisibility: SourceVisibility;
  sessionId: string | null;
  targetId: string | null;
  updatedAt: string;
}

export interface WebServerOptions {
  /** TCP port; 0 (the default) asks the kernel for a random free port. */
  port?: number | undefined;
  /** Folder Pi runs in; the extension loads as in the TUI. */
  workspace?: string | undefined;
  /** Learner data root; defaults to `LEARNING_OS_DATA_DIR` or the platform default. */
  dataDir?: string | undefined;
  /** Static root, defaults to `web/public/` next to this file. */
  publicDir?: string | undefined;
  /** Profile directory holding `.web-state.json`; defaults to the active profile. */
  profileDir?: string | undefined;
  /** Pi executable; defaults to `LEARNING_OS_PI_BIN` or `pi`. */
  piBin?: string | undefined;
  /** Environment for Pi; defaults to `process.env`, keys included. */
  env?: NodeJS.ProcessEnv | undefined;
  /**
   * S-206 — how long a restarted child gets to answer `get_state` and list a
   * pending model. The production default is 15 s; tests shorten it.
   */
  modelReadyTimeoutMs?: number | undefined;
  /**
   * S-217 — the repository root whose `.git/HEAD` names the loaded code. The
   * default is this file's parent directory; tests point it at a temp checkout.
   */
  repoRoot?: string | undefined;
  /**
   * S-217 — true when the tray launcher started this server. Defaults to a
   * non-empty `LEARNING_OS_WEB_LOG`, which only the launcher sets.
   */
  launcher?: boolean | undefined;
  /**
   * S-217 — how to leave the process with `RESTART_EXIT_CODE`. Tests capture
   * the code instead of ending the test runner.
   */
  exitProcess?: ((code: number) => void) | undefined;
}

export interface RunningWebServer {
  server: Server;
  pi: PiRpc;
  port: number;
  token: string;
  /** `http://127.0.0.1:<port>/?t=<token>` — the URL printed once at startup. */
  url: string;
  close(): Promise<void>;
}

interface StaticFile {
  path: string;
  contentType: string;
}

function defaultPublicDir(): string {
  return fileURLToPath(new URL("./public/", import.meta.url));
}

/** S-217 — the repository whose version the server reports. */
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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function writeSse(res: ServerResponse, event: string, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

async function readJsonBody(req: IncomingMessage, limitBytes = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > limitBytes) throw new Error("request body is too large");
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text);
}

/**
 * S-193 — Windows resets a socket when the server answers while the client is
 * still sending the body, so a 405/403/401 becomes a network error instead of
 * the refusal. Every early reply discards whatever body is left first.
 *
 * The drain is capped at `limitBytes`: a normal client gets to finish, but a
 * caller refused for a missing token cannot upload without bound. Returns true
 * when the cap was hit, so the caller destroys the request after replying.
 */
async function drainRequestBody(req: IncomingMessage, limitBytes = MAX_BODY_BYTES): Promise<boolean> {
  if (req.destroyed || req.readableEnded) return false;
  let size = 0;
  try {
    for await (const chunk of req) {
      // The refusal below never reads the body; this only lets the client finish.
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > limitBytes) return true;
    }
  } catch {
    // A client that aborted mid-body already stopped; the answer still ends.
  }
  return false;
}

/** S-193 — the reply goes first, then an over-limit request is cut. */
function cutAfterReply(req: IncomingMessage, res: ServerResponse): void {
  if (res.writableFinished) req.destroy();
  else res.once("finish", () => req.destroy());
}

/** S-193 — a refusal that arrives before any handler reads the request body. */
async function refuse(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): Promise<void> {
  const cut = await drainRequestBody(req);
  sendJson(res, status, body);
  if (cut) cutAfterReply(req, res);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * S-180 — the three response shapes Pi documents. Anything else is refused
 * before the bridge sees it; `cancelled` wins when more than one field is sent.
 */
function uiResponsePayload(body: Record<string, unknown>): UiResponsePayload | null {
  if (body["cancelled"] === true) return { cancelled: true };
  if (typeof body["confirmed"] === "boolean") return { confirmed: body["confirmed"] };
  if (typeof body["value"] === "string") return { value: body["value"] };
  return null;
}

/**
 * S-170 — the Caderno payload carries the stable id so the page can send
 * `/note edit <id>` or `/note delete <id>` through `/api/input`. The view shape
 * (S-150) is unchanged: the ids are merged here, in the same order `readNotes`
 * produced the notes the view already lists.
 */
function attachNoteIds(view: unknown, notesDir: string, options: { query?: string; targetId?: string }): void {
  if (!isRecord(view) || !Array.isArray(view["notes"])) return;
  const stored = readNotes(notesDir, {
    ...(options.query === undefined ? {} : { query: options.query }),
    ...(options.targetId === undefined ? {} : { targetId: options.targetId }),
    limit: view["notes"].length,
  });
  view["notes"].forEach((note, index) => {
    if (isRecord(note)) note["id"] = stored[index]?.id ?? null;
  });
}

/** Reads a JSON file that may legitimately be missing; malformed counts as missing. */
async function readOptionalJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * S-215 — reads `models.json` once, keeping the raw text. The text is what lets
 * the check report the line and column of a parse error, which `JSON.parse`
 * alone cannot do after it has swallowed the failure.
 */
async function readModelsFile(path: string): Promise<{ text: string | null; value: unknown }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { text: null, value: undefined };
  }
  try {
    return { text, value: JSON.parse(text) };
  } catch {
    return { text, value: undefined };
  }
}

function staticFile(publicDir: string, pathname: string): StaticFile | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const file = resolve(publicDir, relative);
  if (file !== publicDir && !file.startsWith(publicDir + sep)) return null;
  const contentType = CONTENT_TYPES[extname(file).toLowerCase()];
  if (contentType === undefined) return null;
  return { path: file, contentType };
}

async function serveStatic(res: ServerResponse, publicDir: string, pathname: string): Promise<void> {
  const file = staticFile(publicDir, pathname);
  if (file === null) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  let content: Buffer;
  try {
    content = await readFile(file.path);
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": content.length,
    "Content-Type": file.contentType,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(content);
}

/**
 * S-143 — one asset of the vendored KaTeX `dist`, read-only. The path is
 * resolved under the package folder and the extension is on the whitelist, so
 * the route can serve the stylesheet's fonts without becoming a file browser.
 *
 * The stylesheet is the one response this route rewrites: KaTeX points at its
 * fonts with relative `url(fonts/…)`, and a subresource request does not carry
 * the page token, so the token is appended here. The file on disk is untouched.
 */
async function serveKatex(res: ServerResponse, pathname: string, token: string): Promise<void> {
  const root = resolve(KATEX_DIST);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname.slice(KATEX_PREFIX.length));
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (decoded.length === 0 || decoded.includes("\0") || decoded.includes("\\")) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const file = resolve(root, decoded);
  if (file !== root && !file.startsWith(root + sep)) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const contentType = KATEX_TYPES[extname(file).toLowerCase()];
  if (contentType === undefined) {
    sendJson(res, 404, { error: "not found" });
    return;
  }

  if (contentType.startsWith("text/css")) {
    let css: string;
    try {
      css = await readFile(file, "utf8");
    } catch {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const withToken = css.replace(
      /url\(fonts\/([^)]+)\)/g,
      (_match: string, font: string) => `url(fonts/${font}?t=${encodeURIComponent(token)})`,
    );
    sendContent(res, withToken, contentType);
    return;
  }

  // S-170 — `contrib/mhchem.mjs` imports `../katex.mjs` relatively. A module
  // subresource carries no page token, so append it to every relative script
  // import here, exactly as the stylesheet's font URLs are rewritten above.
  if (contentType.startsWith("text/javascript")) {
    let script: string;
    try {
      script = await readFile(file, "utf8");
    } catch {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    const encoded = encodeURIComponent(token);
    const withToken = script.replace(
      /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"'?]+\.m?js)(["'])/g,
      (_match: string, before: string, specifier: string, quote: string) =>
        `${before}${specifier}?t=${encoded}${quote}`,
    );
    sendContent(res, withToken, contentType);
    return;
  }

  await sendFile(res, file, contentType);
}

/**
 * S-191 — the font stylesheet with every relative `url()` carrying the session
 * token, since the browser fetches the fonts itself and a subresource request
 * has no token of its own. The file on disk is untouched.
 */
async function serveFontsStylesheet(res: ServerResponse, publicDir: string, token: string): Promise<void> {
  let css: string;
  try {
    css = await readFile(join(publicDir, FONTS_STYLESHEET.slice(1)), "utf8");
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const encoded = encodeURIComponent(token);
  const withToken = css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (whole: string, quote: string, url: string) => {
    if (/^(?:data:|https?:|\/\/)/i.test(url)) return whole;
    const separator = url.includes("?") ? "&" : "?";
    return `url(${quote}${url}${separator}t=${encoded}${quote})`;
  });
  sendContent(res, withToken, "text/css; charset=utf-8");
}

/**
 * S-191 — only the woff2 files inside `web/public/fonts/`, read-only. The
 * whitelist and the folder check keep the route from becoming a file browser.
 */
async function serveFont(res: ServerResponse, publicDir: string, pathname: string): Promise<void> {
  const root = resolve(publicDir, "fonts");
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname.slice(FONTS_PREFIX.length));
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  if (decoded.length === 0 || decoded.includes("\0") || decoded.includes("\\") || decoded.includes("/")) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const file = resolve(root, decoded);
  if (file !== root && !file.startsWith(root + sep)) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const contentType = FONT_TYPES[extname(file).toLowerCase()];
  if (contentType === undefined) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  await sendFile(res, file, contentType);
}

function sendContent(res: ServerResponse, content: string, contentType: string): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(content),
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(content);
}

/** The profile directory when the caller does not pass one (`LEARNING_OS_PROFILE_DIR` wins). */
export function activeProfileDir(env: NodeJS.ProcessEnv = process.env): string {
  const pinned = env["LEARNING_OS_PROFILE_DIR"]?.trim();
  if (pinned) return resolve(pinned);
  const dataDir = resolveDataDir(env);
  return profilePaths(dataDir, activeProfile(dataDir)).dir;
}

/**
 * S-114: the visual map of one course. `tree` is exactly `buildMap`'s output
 * (S-71), so the drawing cannot disagree with `/map` in the TUI; `layout` only
 * places those nodes and edges. Marks come from the same read-only view the
 * Disciplinas area uses.
 */
export interface MapView {
  area: "map";
  courseId: string;
  title: string;
  discipline: string;
  tree: MapNode[];
  layout: MapLayout;
  actions: ViewAction[];
}

/** The map of a course, or `null` when the catalog has no such course. */
export function loadMapView(paths: ProfilePaths, courseId: string, catalog?: CatalogSet): MapView | null {
  const set = catalog ?? loadCatalogSet(paths.catalogDir);
  const course = set.courses.find((candidate) => candidate.courseId === courseId);
  if (course === undefined) return null;

  const disciplines = loadView(paths, "disciplines", { catalog: set }) as DisciplinesView;
  const marks = new Map<string, MapMark>();
  for (const group of disciplines.disciplines) {
    for (const line of group.targets) marks.set(line.targetId, line.mark);
  }

  const byId = new Map(set.targets.map((target) => [target.targetId, target]));
  const selection = course.targets.flatMap((targetId) => {
    const target = byId.get(targetId);
    return target === undefined ? [] : [target];
  });
  const tree = buildMap(selection, marks);

  return {
    area: "map",
    courseId: course.courseId,
    title: course.title,
    discipline: course.discipline,
    tree,
    layout: layoutMap(tree),
    actions: [{ label: "mapa textual", command: `/map --course ${course.courseId}` }],
  };
}

/** Parses `.web-state.json`; anything unexpected counts as absent (hidden). */
export function parseWebState(text: string): WebState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const visibility = record["sourceVisibility"];
  const updatedAt = record["updatedAt"];
  if (visibility !== "visible" && visibility !== "hidden") return null;
  if (typeof updatedAt !== "string" || Number.isNaN(Date.parse(updatedAt))) return null;
  return {
    phase: typeof record["phase"] === "string" ? record["phase"] : null,
    sourceVisibility: visibility,
    sessionId: typeof record["sessionId"] === "string" ? record["sessionId"] : null,
    targetId: typeof record["targetId"] === "string" ? record["targetId"] : null,
    updatedAt,
  };
}

/**
 * The decision for one request. A missing state, no session, `hidden`, or a file
 * older than ten minutes all answer `hidden`: the gate fails closed.
 */
export function visibilityOf(state: WebState | null, now: number = Date.now()): SourceVisibility {
  if (state === null) return "hidden";
  if (state.sourceVisibility !== "visible") return "hidden";
  if (state.sessionId === null) return "hidden";
  const updated = Date.parse(state.updatedAt);
  if (!Number.isFinite(updated) || now - updated > WEB_STATE_STALE_MS) return "hidden";
  return "visible";
}

/**
 * S-115: the scanner is allowed only while the harness awaits a production —
 * a fresh state file, a session, the source hidden and a production phase. The
 * phase string is validated against the core policy, never trusted as free text.
 */
export function awaitingProduction(state: WebState | null, now: number = Date.now()): boolean {
  if (state === null) return false;
  if (state.sourceVisibility !== "hidden") return false;
  if (state.sessionId === null) return false;
  if (state.phase === null || !isProductionPhase(state.phase as Phase)) return false;
  const updated = Date.parse(state.updatedAt);
  if (!Number.isFinite(updated) || now - updated > WEB_STATE_STALE_MS) return false;
  return true;
}

/** S-198 — the four footer kinds the generic upload route accepts. */
export type UploadKind = "pdf" | "image" | "profile" | "ics";

const UPLOAD_EXTENSIONS: Readonly<Record<UploadKind, readonly string[]>> = {
  pdf: [".pdf"],
  image: [".png", ".jpg", ".jpeg"],
  profile: [".json"],
  ics: [".ics"],
};

/** The kind when the request's `kind` and the name's extension agree, else null. */
export function uploadKindFor(name: string, kind: string): UploadKind | null {
  if (!Object.hasOwn(UPLOAD_EXTENSIONS, kind)) return null;
  const extension = extname(basename(String(name ?? ""))).toLowerCase();
  const accepted = UPLOAD_EXTENSIONS[kind as UploadKind];
  return accepted.includes(extension) ? (kind as UploadKind) : null;
}

/** A file name that cannot escape the inbox and keeps a recognisable extension. */
export function sanitiseUploadName(name: string): string {
  const base = String(name ?? "")
    .split(/[\\/]/u)
    .at(-1)
    ?.normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
  const extension = extname(base ?? "").toLowerCase();
  const stem = (base ?? "").slice(0, (base ?? "").length - extension.length);
  const clean = stem
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/\.+/gu, ".")
    .replaceAll(/^-+|-+$/gu, "");
  if (clean === "" || clean === "." || clean === "..") return `arquivo${extension}`;
  return `${clean.slice(0, 160)}${extension}`;
}

/** `yyyymmdd-hhmmss` in UTC, the prefix that orders the inbox. */
export function inboxTimestamp(at: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  return (
    `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}-` +
    `${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`
  );
}

/** `<yyyymmdd-hhmmss>-<sanitised name>`, the leaf name inside the inbox. */
export function inboxFileName(name: string, at: Date = new Date()): string {
  return `${inboxTimestamp(at)}-${sanitiseUploadName(name)}`;
}

/** First free name for the inbox, so two files with the same name never collide. */
function uniqueInboxPath(folder: string, name: string): string {
  const extension = extname(name);
  const base = extension.length > 0 ? name.slice(0, -extension.length) : name;
  for (let index = 0; index < 1000; index += 1) {
    const candidate = join(folder, index === 0 ? name : `${base}-${index}${extension}`);
    if (!existsSync(candidate)) return candidate;
  }
  return join(folder, name);
}

/** S-198 — writes one uploaded file and returns its inbox path. */
export function writeInboxFile(dataDir: string, name: string, bytes: Buffer, at: Date = new Date()): string {
  const folder = join(dataDir, INBOX_FOLDER);
  mkdirSync(folder, { recursive: true });
  const path = uniqueInboxPath(folder, inboxFileName(name, at));
  writeFileSync(path, bytes);
  return path;
}

/** The source origins (inbox leaf names) the evidence store still references. */
export function inboxReferences(evidenceDb: string): Set<string> {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(evidenceDb, { readOnly: true });
    const rows = db.prepare("SELECT origin FROM sources WHERE origin IS NOT NULL AND origin <> ''").all() as Record<
      string,
      unknown
    >[];
    return new Set(rows.map((row) => String(row["origin"])));
  } catch {
    return new Set();
  } finally {
    db?.close();
  }
}

/**
 * S-198 — removes inbox files older than 30 days that no source references.
 * A file the evidence store still names as its origin stays, however old; a
 * recent file stays because the import may still be running.
 */
export function pruneInbox(inboxDir: string, referenced: ReadonlySet<string>, now: number = Date.now()): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(inboxDir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (referenced.has(name)) continue;
    const path = join(inboxDir, name);
    try {
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      if (now - stat.mtimeMs <= INBOX_MAX_AGE_MS) continue;
      rmSync(path, { force: true });
      removed.push(name);
    } catch {
      // A file that disappeared between the listing and the stat is already gone.
    }
  }
  return removed;
}

/** One accepted upload: the decoded bytes and the leaf name the inbox will use. */
interface DecodedUpload {
  kind: UploadKind;
  name: string;
  bytes: Buffer;
}

/**
 * S-198 — validates one `{ name, kind, base64 }` payload. Returns a refusal
 * message instead of throwing; nothing is written until this succeeds.
 */
function decodeUpload(
  name: string,
  kind: string,
  base64: string,
): { upload: DecodedUpload } | { error: "kind" | "name" | "data" | "size" } {
  const uploadKind = uploadKindFor(name, kind);
  if (uploadKind === null) return { error: "kind" };
  const base = basename(name).trim();
  if (base.length === 0) return { error: "name" };
  if (base64.trim().length === 0) return { error: "data" };
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0) return { error: "data" };
  if (bytes.length > MAX_UPLOAD_BYTES) return { error: "size" };
  return { upload: { kind: uploadKind, name: base, bytes } };
}

/** S-166 — a plain file/draft id from the uploaded edital's name. */
function editalSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
}

/** One URL path segment after decoding; null for anything that could escape a folder. */
function safeSegment(value: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (decoded.length === 0 || decoded.includes("\0") || decoded.includes("/") || decoded.includes("\\")) return null;
  if (decoded === "." || decoded === "..") return null;
  return decoded;
}

/** One asset row: the file under `figuresDir` and its source (`bank:<id>` for a bank). */
interface FigureAssetFile {
  assetId: string;
  file: string;
  sourceId: string | null;
  /** S-196 — the ADR-009 class; only an original source figure may be a prompt. */
  figureClass: string | null;
  /** S-196 — the page the locator names, when it names one. */
  page: number | null;
}

/** The file and source of one asset from the profile's evidence database. */
function figureAsset(evidenceDb: string, figuresDir: string, assetId: string): FigureAssetFile | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(evidenceDb, { readOnly: true });
    const row = db
      .prepare("SELECT file, source_id, figure_class, locator FROM assets WHERE asset_id = ?")
      .get(assetId) as Record<string, unknown> | undefined;
    const relative = row?.["file"];
    if (typeof relative !== "string" || relative.length === 0) return null;
    const candidate = resolve(figuresDir, relative);
    if (candidate !== figuresDir && !candidate.startsWith(figuresDir + sep)) return null;
    const sourceId = row?.["source_id"];
    const figureClass = row?.["figure_class"];
    const locator = row?.["locator"];
    return {
      assetId,
      file: candidate,
      sourceId: typeof sourceId === "string" ? sourceId : null,
      figureClass: typeof figureClass === "string" ? figureClass : null,
      page: typeof locator === "string" ? figurePage(locator) : null,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** S-196 — the page a figure locator names (`"p. 12, fig. 2"` → 12). */
function figurePage(locator: string): number | null {
  const match = /^p\.?\s*(\d+)/iu.exec(locator.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * S-196 — the figure named by the item in front of the learner, read from the
 * stores rather than the request. Null unless the active study session's bound
 * item is an active reading item that names this asset of the same source and
 * chapter. Every other book figure stays behind the source gate.
 */
function readingPromptFigure(
  learnerDb: string,
  evidenceDb: string,
  sessionId: string | null,
  asset: FigureAssetFile,
): { promptFigure: PromptFigureVisibility; assetSourceId: string; assetPage: number } | null {
  if (sessionId === null) return null;
  if (asset.figureClass !== "original_source_figure") return null;
  if (asset.sourceId === null || asset.page === null) return null;

  let learner: DatabaseSync | undefined;
  let evidence: DatabaseSync | undefined;
  try {
    learner = new DatabaseSync(learnerDb, { readOnly: true });
    evidence = new DatabaseSync(evidenceDb, { readOnly: true });

    const row = learner
      .prepare("SELECT mode, target_json, current_item_json FROM exercises WHERE session_id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    if (String(row["mode"] ?? "study") !== "study") return null;

    const itemId = currentReadingItemId(row);
    if (itemId === null) return null;

    const item = evidence
      .prepare(
        "SELECT source_id, chapter_ord, prompt_figure FROM reading_items WHERE item_id = ? AND status = 'active'",
      )
      .get(itemId) as Record<string, unknown> | undefined;
    if (item === undefined) return null;
    const promptFigure = item["prompt_figure"];
    const sourceId = item["source_id"];
    if (typeof promptFigure !== "string" || promptFigure === "" || promptFigure !== asset.assetId) return null;
    if (typeof sourceId !== "string" || sourceId !== asset.sourceId) return null;

    const chapter = evidence
      .prepare("SELECT start_page, end_page FROM source_chapters WHERE source_id = ? AND ord = ?")
      .get(sourceId, Number(item["chapter_ord"])) as Record<string, unknown> | undefined;
    if (chapter === undefined) return null;

    return {
      promptFigure: {
        assetId: asset.assetId,
        sourceId,
        startPage: Number(chapter["start_page"]),
        endPage: Number(chapter["end_page"]),
      },
      assetSourceId: asset.sourceId,
      assetPage: asset.page,
    };
  } catch {
    return null;
  } finally {
    learner?.close();
    evidence?.close();
  }
}

/** The bound item id, exactly as `study.current` resolves it. */
function currentReadingItemId(row: Record<string, unknown>): string | null {
  const current = row["current_item_json"];
  if (current !== null && current !== undefined) {
    try {
      const item = JSON.parse(String(current)) as { publicParameters?: Record<string, unknown> };
      const itemId = item.publicParameters?.["itemId"];
      if (typeof itemId === "string" && itemId.length > 0) return itemId;
    } catch {
      // A malformed item falls through to the target's original id.
    }
  }
  try {
    const target = JSON.parse(String(row["target_json"])) as { publicParameters?: Record<string, unknown> };
    const itemId = target.publicParameters?.["itemId"];
    return typeof itemId === "string" && itemId.length > 0 ? itemId : null;
  } catch {
    return null;
  }
}

async function sendFile(res: ServerResponse, path: string, contentType: string): Promise<void> {
  let content: Buffer;
  try {
    content = await readFile(path);
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": content.length,
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(content);
}

/** S-150 — the export is a zip of the daily Markdown files, written by hand. */
interface ZipEntry {
  name: string;
  data: Buffer;
  mtime: Date;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The MS-DOS date/time pair a zip local header stores. */
function dosTimestamp(at: Date): { time: number; date: number } {
  const year = Math.max(1980, at.getFullYear());
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

/** A stored (uncompressed) zip; the notes are already small Markdown files. */
function zipStore(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.data);
    const stamp = dosTimestamp(entry.mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 file names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + entry.data.length;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, central, end]);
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
  // S-217 — the version loaded at start, the repository it came from, and the
  // launcher's exit-code contract. `/api/version` re-reads the disk each time.
  const codeRoot = resolve(options.repoRoot ?? defaultRepoRoot(env));
  const runningVersion = readCodeVersion(codeRoot).version;
  const launcherControlled = options.launcher ?? launchedByLauncher(env);
  const exitProcess = options.exitProcess ?? ((code: number): void => process.exit(code));
  const stateFile = join(profileDir, WEB_STATE_FILE);
  const sourcesDir = join(profileDir, "sources");
  const figuresDir = join(profileDir, "figures");
  const evidenceDb = join(profileDir, "evidence.sqlite");
  // S-198 — start clean: an inbox file older than 30 days that no source still
  // names as its origin is removed. A running import is recent, so it survives.
  try {
    pruneInbox(join(dataDir, INBOX_FOLDER), inboxReferences(evidenceDb));
  } catch {
    // A broken inbox must not stop the server from starting.
  }
  const renders = new PageRenderCache(token);

  const pi = new PiRpc({
    workspace,
    bin: options.piBin,
    // S-181 — the helper wrapper consumes the cancel flag from the same data
    // directory the server writes it to, even when the caller passed one.
    env: { ...env, LEARNING_OS_DATA_DIR: dataDir },
  });

  let boundPort = requestedPort;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let lastVisibility: SourceVisibility = "hidden";

  const readState = async (): Promise<WebState | null> => {
    try {
      return parseWebState(await readFile(stateFile, "utf8"));
    } catch {
      return null;
    }
  };

  /** Broadcaster for `event: visibility`; hidden revokes every rendered page. */
  const announce = (visibility: SourceVisibility): void => {
    if (visibility === lastVisibility) return;
    lastVisibility = visibility;
    if (visibility === "hidden") renders.wipe();
    for (const client of sseClients) writeSse(client, "visibility", { sourceVisibility: visibility });
  };

  // The extension runs in another process; polling is how the server notices a
  // flip even when the browser makes no request. The timestamp is unref'd so
  // tests and the CLI can exit without waiting for it.
  const poll = setInterval(() => {
    if (closing) return;
    void readState()
      .then((state) => {
        if (!closing) announce(visibilityOf(state));
      })
      .catch(() => undefined);
  }, 500);
  poll.unref();
  // S-111: the last widget panel and status line the extension pushed through
  // Pi's RPC extension-UI subprotocol. The browser asks for it when it opens or
  // reconnects, so it does not have to replay the event stream.
  let widgetLines: string[] = [];
  let statusText: string | null = null;
  // S-175 — the palette is display-only and changes nothing; the list is asked
  // from Pi once and kept until that child restarts.
  let commandsCache: unknown[] | null = null;

  const trackExtensionUi = (record: PiRecord): void => {
    if (record["type"] !== "extension_ui_request") return;
    const method = record["method"];
    if (method === "setWidget") {
      const lines = record["widgetLines"];
      widgetLines = Array.isArray(lines) ? lines.filter((line): line is string => typeof line === "string") : [];
      return;
    }
    if (method === "setStatus") {
      const text = record["statusText"];
      statusText = typeof text === "string" && text.length > 0 ? text : null;
    }
  };

  const removeEvent = pi.onEvent((record: PiRecord) => {
    trackExtensionUi(record);
    for (const client of sseClients) writeSse(client, "pi", record);
  });
  const removeExit = pi.onExit(() => {
    commandsCache = null;
    for (const client of sseClients) {
      writeSse(client, "pi_exit", {});
      client.end();
    }
    sseClients.clear();
  });

  const openEvents = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.writeHead(200, {
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    });
    res.flushHeaders();
    if (pi.exited) {
      writeSse(res, "pi_exit", {});
      res.end();
      return;
    }
    sseClients.add(res);
    const visibility = visibilityOf(await readState());
    writeSse(res, "visibility", { sourceVisibility: visibility });
    // S-206 — a page opened after the startup check still sees its notice.
    if (modelNotice !== null) writeSse(res, "model_notice", { message: modelNotice });
    announce(visibility);
    const remove = (): void => {
      sseClients.delete(res);
    };
    req.on("close", remove);
    res.on("close", remove);
  };

  /**
   * S-175 — the browser asks for the palette list. The payload is exactly the
   * `commands` array from Pi's `get_commands` (extension commands, prompt
   * templates and skills), cached until the child restarts.
   */
  const handleCommands = async (res: ServerResponse): Promise<void> => {
    if (pi.exited) {
      commandsCache = null;
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    try {
      commandsCache = commandsCache ?? (await pi.getCommands());
      sendJson(res, 200, { commands: commandsCache });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        commandsCache = null;
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      const message = error instanceof Error ? error.message : "get_commands failed";
      sendJson(res, 502, { error: message });
    }
  };

  /**
   * S-180 — a page answers one dialog. The bridge accepts only an id Pi is
   * still blocked on; the server never invents an answer of its own.
   */
  const handleUiResponse = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (pi.exited) {
      await refuse(req, res, 503, { error: "pi process has exited" });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid JSON body";
      sendJson(res, 400, { error: message });
      return;
    }
    if (!isRecord(body) || typeof body["id"] !== "string") {
      sendJson(res, 400, { error: "expected a JSON object with an id" });
      return;
    }
    const payload = uiResponsePayload(body);
    if (payload === null) {
      sendJson(res, 400, { error: "expected confirmed, value or cancelled" });
      return;
    }
    const id = body["id"];
    try {
      pi.respondUi(id, payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown dialog";
      sendJson(res, 404, { error: message });
      return;
    }
    sendJson(res, 200, { ok: true, id });
  };

  /**
   * S-181 — cancels the running command through Pi's RPC `abort`. The browser
   * asks only while a command runs; Pi decides whether the extension command
   * observes the abort (the wrapper also checks its own cancel flag).
   */
  const handleAbort = async (res: ServerResponse): Promise<void> => {
    if (pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    // The RPC abort does not always reach an extension command that is between
    // two helper calls, so the button also leaves a short-lived flag the
    // wrapper consumes before its next call.
    try {
      const flag = join(dataDir, HELPER_CANCEL_FILE);
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(flag, new Date().toISOString(), "utf8");
      const timer = setTimeout(() => {
        try {
          rmSync(flag, { force: true });
        } catch {
          // A best-effort cleanup; the wrapper also consumes it once.
        }
      }, HELPER_CANCEL_TTL_MS);
      timer.unref();
    } catch {
      // The RPC abort below is still the primary path.
    }
    try {
      await pi.abort();
      sendJson(res, 202, { ok: true });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      const message = error instanceof Error ? error.message : "pi rejected the abort";
      sendJson(res, 502, { error: message });
    }
  };

  const handleInput = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (pi.exited) {
      await refuse(req, res, 503, { error: "pi process has exited" });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid JSON body";
      sendJson(res, 400, { error: message });
      return;
    }
    if (typeof body !== "object" || body === null) {
      sendJson(res, 400, { error: "expected a JSON object with a text field" });
      return;
    }
    const text = (body as Record<string, unknown>)["text"];
    if (typeof text !== "string" || text.trim().length === 0) {
      sendJson(res, 400, { error: "text must be a non-empty string" });
      return;
    }
    // S-170 — changing a note obeys the same closure as the Caderno view; a
    // new `/note <texto>` keeps working in every phase (S-58).
    if (NOTE_MUTATION.test(text.trim()) && (await notebookClosed())) {
      sendJson(res, 423, { error: "o caderno fecha junto com a fonte" });
      return;
    }
    try {
      const result = await pi.prompt(text);
      sendJson(res, 202, { ok: true, disposition: result.disposition ?? null });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      const message = error instanceof Error ? error.message : "pi rejected the prompt";
      sendJson(res, 502, { error: message });
    }
  };

  /**
   * S-115: the browser asks the server for one scan. The server refuses unless
   * `.web-state.json` says the harness awaits a production, then runs NAPS2 and
   * sends `/scan <file>` through the ordinary prompt path: Pi still validates it,
   * stores it (S-91) and asks for confirmation (S-92).
   */
  const handleScan = async (res: ServerResponse): Promise<void> => {
    // The route does not exist without a configured scanner.
    if (naps2Binary(env) === null) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    if (!awaitingProduction(await readState())) {
      sendJson(res, 409, { error: "O scanner só funciona numa tentativa fechada aguardando produção." });
      return;
    }
    if (pi.exited) {
      sendJson(res, 503, { error: "pi process has exited" });
      return;
    }
    let outDir: string;
    try {
      outDir = scanOutputDir();
    } catch (error) {
      const message = error instanceof Error ? error.message : "temporary folder failed";
      sendJson(res, 500, { error: `Não foi possível preparar a digitalização: ${message}` });
      return;
    }
    const scanned = await scanPage(outDir, { env });
    if (!scanned.ok) {
      sendJson(res, 502, { error: scanned.error });
      return;
    }
    try {
      const result = await pi.prompt(`/scan ${scanned.file}`);
      sendJson(res, 202, { ok: true, file: scanned.file, disposition: result.disposition ?? null });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      const message = error instanceof Error ? error.message : "pi rejected the prompt";
      sendJson(res, 502, { error: message });
    }
  };

  /**
   * S-198 — the generic upload route (ADR-019 decision 3). It writes one file
   * under `<data>/inbox/<yyyymmdd-hhmmss>-<sanitised name>` and answers
   * `{ path }`; the page then sends the ordinary `/library import` or `/scan`
   * command with that path. It never reaches Pi itself.
   */
  const handleUpload = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BODY_BYTES) {
      // Refuse before reading (or writing) anything; a body this large cannot
      // become a legal file, and draining it would keep the connection open.
      sendJson(res, 413, { error: "arquivo maior que 300 MB" });
      cutAfterReply(req, res);
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message.includes("too large");
      sendJson(res, tooLarge ? 413 : 400, {
        error: tooLarge ? "arquivo maior que 300 MB" : error instanceof Error ? error.message : "invalid JSON body",
      });
      return;
    }
    if (!isRecord(body)) {
      sendJson(res, 400, { error: "expected a JSON object with name, kind and base64" });
      return;
    }
    const name = typeof body["name"] === "string" ? body["name"] : "";
    const kind = typeof body["kind"] === "string" ? body["kind"] : "";
    const base64 = typeof body["base64"] === "string" ? body["base64"] : "";
    const decoded = decodeUpload(name, kind, base64);
    if ("error" in decoded) {
      switch (decoded.error) {
        case "kind":
          sendJson(res, 415, { error: "tipo de arquivo não aceito" });
          return;
        case "size":
          sendJson(res, 413, { error: "arquivo maior que 300 MB" });
          return;
        case "data":
          sendJson(res, 400, { error: "base64 must be a non-empty base64 string" });
          return;
        case "name":
          sendJson(res, 400, { error: "name must be a non-empty file name" });
          return;
      }
    }
    try {
      const path = writeInboxFile(dataDir, decoded.upload.name, decoded.upload.bytes);
      sendJson(res, 200, { path });
    } catch (error) {
      const message = error instanceof Error ? error.message : "could not write the file";
      sendJson(res, 500, { error: message });
    }
  };

  /**
   * S-166 — the browser uploads an edital as base64; the server writes it under
   * `<dataDir>/editais/` and sends `/concurso from-edital <file> --id <slug>` to
   * Pi. S-198 generalises the upload, but the edital keeps its own id and .txt
   * allowance because `/concurso from-edital` names the draft by the file.
   */
  const handleEditalUpload = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (pi.exited) {
      await refuse(req, res, 503, { error: "pi process has exited" });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req, MAX_EDITAL_BYTES);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid JSON body";
      sendJson(res, 400, { error: message });
      return;
    }
    if (!isRecord(body)) {
      sendJson(res, 400, { error: "expected a JSON object with filename and data" });
      return;
    }
    const filename = typeof body["filename"] === "string" ? body["filename"].trim() : "";
    const data = typeof body["data"] === "string" ? body["data"] : "";
    const extension = extname(filename).toLowerCase();
    if (filename.length === 0 || (extension !== ".pdf" && extension !== ".txt")) {
      sendJson(res, 400, { error: "filename must end in .pdf or .txt" });
      return;
    }
    if (data.trim().length === 0) {
      sendJson(res, 400, { error: "data must be a non-empty base64 string" });
      return;
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.length === 0) {
      sendJson(res, 400, { error: "data must be a non-empty base64 string" });
      return;
    }

    const base = basename(filename, extname(filename));
    const draftId = editalSlug(base);
    if (draftId.length === 0) {
      sendJson(res, 400, { error: "filename must name a concurso" });
      return;
    }
    const folder = join(dataDir, "editais");
    const file = join(folder, `${draftId}${extension}`);
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(file, bytes);
      const result = await pi.prompt(`/concurso from-edital "${file}" --id ${draftId}`);
      sendJson(res, 202, { ok: true, file, draftId, disposition: result.disposition ?? null });
    } catch (error) {
      if (error instanceof PiProcessExitedError || pi.exited) {
        sendJson(res, 503, { error: "pi process has exited" });
        return;
      }
      const message = error instanceof Error ? error.message : "pi rejected the prompt";
      sendJson(res, 502, { error: message });
    }
  };

  const configAuthPath = authFilePath(env);
  const configSettingsPath = settingsFilePath(env);
  const configModelsPath = modelsFilePath(env);
  const learnerDbPath = join(profileDir, "learner.sqlite");
  /** S-174 — a default model that could not be applied until the key restart. */
  let pendingModel: ModelRef | null = null;

  /**
   * S-150 — the notebook counts as a source (ADR-017 §7). The export applies
   * the same closure as the source view: a fresh visible state with a session,
   * and no active simulation. It answers 423, never a partial file list.
   */
  const notebookClosed = async (): Promise<boolean> => {
    const state = await readState();
    const simulation = readSimulation(
      { learnerDb: learnerDbPath, evidenceDb },
      { sessionId: state?.sessionId ?? null },
    );
    return visibilityOf(state) !== "visible" || simulation.active;
  };

  const handleNotebookExport = async (res: ServerResponse): Promise<void> => {
    if (await notebookClosed()) {
      sendJson(res, 423, { error: "o caderno fecha junto com a fonte" });
      return;
    }

    const notesDir = join(profileDir, "notes");
    const entries: ZipEntry[] = [];
    try {
      for (const name of readdirSync(notesDir).sort()) {
        if (!name.endsWith(".md")) continue;
        const file = join(notesDir, name);
        const stat = statSync(file);
        if (!stat.isFile()) continue;
        entries.push({ name, data: readFileSync(file), mtime: stat.mtime });
      }
    } catch {
      // No notes folder yet: the export is an empty zip, not an error.
    }

    const zip = zipStore(entries);
    res.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Disposition": 'attachment; filename="caderno.zip"',
      "Content-Length": zip.length,
      "Content-Type": "application/zip",
      "X-Content-Type-Options": "nosniff",
      // The page shows the folder path as text; encode it so a Unicode path is
      // never an invalid header.
      "X-Notebook-Folder": encodeURIComponent(notesDir),
    });
    res.end(zip);
  };

  /**
   * S-131: the catalog is the authenticated RPC list plus every provider and
   * model in the user's `models.json`. Pi 1.5.2 has no unauthenticated full
   * listing (`pi --list-models` and `get_available_models` filter by
   * credentials), so a provider/model pair can also be typed by hand.
   */
  const loadCatalogView = async (): Promise<CatalogView> => {
    let rpcModels: unknown[] = [];
    try {
      rpcModels = await pi.getAvailableModels();
    } catch {
      rpcModels = [];
    }
    const modelsFile = await readModelsFile(configModelsPath);
    const view = mergeCatalog(rpcModels, [], modelsFile.value);
    // S-215 — compare only against what Pi itself listed: mergeCatalog also adds
    // every provider declared in `models.json`, which is exactly what hides a
    // provider Pi ignored.
    const listedProviders = new Set<string>();
    for (const entry of rpcModels) {
      if (isRecord(entry) && typeof entry["provider"] === "string") listedProviders.add(entry["provider"]);
    }
    view.modelsJson = checkModelsJson(modelsFile.text, configModelsPath, [...listedProviders]);
    const known = new Set(view.providers.map((provider) => provider.id));
    for (const provider of knownProviderIds()) {
      if (!known.has(provider)) view.providers.push(knownProvider(provider));
    }
    view.providers.sort((a, b) => a.id.localeCompare(b.id));
    const auth = await readOptionalJson(configAuthPath);
    view.providers = view.providers.map((provider) => {
      const credential = isRecord(auth) ? auth[provider.id] : undefined;
      let keyConfigured = false;
      let hint: string | null = null;
      if (isRecord(credential)) {
        const stored = credential["key"];
        if (credential["type"] === "api_key" && typeof stored === "string" && stored.trim().length > 0) {
          keyConfigured = true;
          hint = keyHint(stored);
        } else if (typeof credential["type"] === "string") {
          keyConfigured = true;
        }
      }
      if (!keyConfigured && provider.env !== null) {
        const value = env[provider.env];
        if (typeof value === "string" && value.trim().length > 0) keyConfigured = true;
      }
      return { ...provider, keyConfigured, keyHint: hint };
    });

    try {
      const state = await pi.getState();
      const model = state?.["model"];
      if (isRecord(model)) {
        const provider = model["provider"];
        const id = model["id"];
        if (typeof provider === "string" && typeof id === "string") {
          view.current = { provider, id } satisfies ModelRef;
        }
      }
    } catch {
      // Pi may be starting or gone; the catalog still answers.
    }

    const settings = await readOptionalJson(configSettingsPath);
    if (isRecord(settings)) {
      const provider = settings["defaultProvider"];
      const id = settings["defaultModel"];
      if (typeof provider === "string" && typeof id === "string") view.default = { provider, id };
    }
    return view;
  };

  /**
   * S-206 — the pt-BR notice for a model the child does not know yet. Shown
   * after a restart and at server start; the chosen model is never replaced by
   * another one behind the learner's back.
   */
  const modelNoticeText = (model: ModelRef): string =>
    `o modelo escolhido (${model.provider}/${model.id}) ainda não está disponível; confira a chave em Configurações`;

  /** S-206 — the last notice, replayed to a page that opens after it fired. */
  let modelNotice: string | null = null;

  const announceModelNotice = (message: string | null): void => {
    modelNotice = message;
    if (message === null) return;
    for (const client of sseClients) writeSse(client, "model_notice", { message });
  };

  /** Resolves `undefined` when `work` has not answered by `deadline`. */
  const beforeDeadline = <T>(work: Promise<T>, deadline: number): Promise<T | undefined> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.resolve(undefined);
    return new Promise<T | undefined>((resolve, reject) => {
      const timer = setTimeout(() => resolve(undefined), remaining);
      timer.unref();
      work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  };

  const waitForTurn = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  const listsModel = async (model: ModelRef): Promise<boolean> => {
    const models = await pi.getAvailableModels();
    return models.some((entry) => isRecord(entry) && entry["provider"] === model.provider && entry["id"] === model.id);
  };

  /**
   * S-206 — waits for the restarted child to answer `get_state` and to list the
   * pending model, so `set_model` no longer races the catalog load. Returns
   * false when the deadline passes first; the caller keeps the model pending.
   */
  const waitForModel = async (model: ModelRef): Promise<boolean> => {
    const deadline = Date.now() + modelReadyTimeoutMs;
    let answered = false;
    // `get_state` answering is half of readiness; the catalog is the other half.
    while (!answered && !pi.exited && Date.now() < deadline) {
      const state = await beforeDeadline(pi.getState(), deadline).catch(() => undefined);
      if (state !== undefined) {
        answered = true;
        break;
      }
      if (Date.now() < deadline) await waitForTurn(MODEL_READY_POLL_MS);
    }
    if (!answered) return false;
    while (!pi.exited && Date.now() < deadline) {
      const listed = await beforeDeadline(listsModel(model), deadline).catch(() => undefined);
      if (listed === true) return true;
      if (listed === undefined) return false;
      await waitForTurn(MODEL_READY_POLL_MS);
    }
    return false;
  };

  /**
   * S-174 — a saved or removed key changes what Pi can authenticate, and Pi
   * reads auth.json only at startup. Restart the child with the same arguments,
   * wait for it to load its catalog, apply a model that was waiting for that
   * credential, then publish the new catalog over SSE so the open page
   * refreshes without a reload.
   */
  const restartPi = async (): Promise<void> => {
    await pi.restart();
    // S-175 — a restarted child may load different extensions, prompts or skills.
    commandsCache = null;
    const pending = pendingModel;
    if (pending !== null) {
      if (!(await waitForModel(pending))) {
        // S-206 — keep it pending for the next restart and say why, in pt-BR.
        announceModelNotice(modelNoticeText(pending));
      } else {
        try {
          await pi.setModel(pending.provider, pending.id);
          const settings = await readOptionalJson(configSettingsPath);
          writeJsonAtomic(configSettingsPath, mergeDefaultModel(settings, pending.provider, pending.id));
          pendingModel = null;
          announceModelNotice(null);
        } catch {
          // Still unavailable after the wait: keep it pending for the next restart.
          announceModelNotice(modelNoticeText(pending));
        }
      }
    }
    const catalog = await loadCatalogView();
    for (const client of sseClients) writeSse(client, "models_changed", catalog);
  };

  /**
   * S-206 — the launcher (S-202) starts Pi with the settings' default model. If
   * the child reports a different one, the learner sees the same notice as
   * after a restart; Pi never falls back to another model silently.
   */
  /**
   * S-215 — Pi silently ignores a `models.json` it cannot parse, so the server
   * parses it once at start and says what is wrong. The file is only read; it is
   * never rewritten. The provider check waits for the page's catalog request,
   * which is when Pi has answered `get_available_models`.
   */
  const checkModelsFileOnStart = async (): Promise<void> => {
    const modelsFile = await readModelsFile(configModelsPath);
    for (const issue of checkModelsJson(modelsFile.text, configModelsPath, null).issues) {
      console.error(`models.json: ${issue.text}`);
    }
  };

  const checkStartupModel = async (): Promise<void> => {
    const settings = await readOptionalJson(configSettingsPath);
    if (!isRecord(settings)) return;
    const provider = settings["defaultProvider"];
    const id = settings["defaultModel"];
    if (typeof provider !== "string" || provider.length === 0) return;
    if (typeof id !== "string" || id.length === 0) return;
    const deadline = Date.now() + modelReadyTimeoutMs;
    const state = await beforeDeadline(pi.getState(), deadline).catch(() => undefined);
    if (state === undefined || closing) return;
    const model = state["model"];
    if (isRecord(model) && model["provider"] === provider && model["id"] === id) return;
    announceModelNotice(modelNoticeText({ provider, id }));
  };

  const readConfigBody = async (req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> => {
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: "expected a JSON object" });
      return null;
    }
    if (!isRecord(body)) {
      sendJson(res, 400, { error: "expected a JSON object" });
      return null;
    }
    return body;
  };

  const handleConfig = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const pathname = url.pathname;

    if (pathname === "/api/config/models") {
      if (req.method !== "GET") {
        await refuse(req, res, 405, { error: "method not allowed" });
        return;
      }
      try {
        sendJson(res, 200, await loadCatalogView());
      } catch (error) {
        const message = error instanceof Error ? error.message : "catalog failed";
        sendJson(res, 502, { error: message });
      }
      return;
    }

    if (pathname === "/api/config/model") {
      if (req.method !== "POST") {
        await refuse(req, res, 405, { error: "method not allowed" });
        return;
      }
      const body = await readConfigBody(req, res);
      if (body === null) return;
      const provider = typeof body["provider"] === "string" ? body["provider"].trim() : "";
      const modelId = typeof body["modelId"] === "string" ? body["modelId"].trim() : "";
      const makeDefault = body["makeDefault"];
      if (provider.length === 0 || modelId.length === 0) {
        sendJson(res, 400, { error: "provider and modelId are required" });
        return;
      }
      if (makeDefault !== undefined && typeof makeDefault !== "boolean") {
        sendJson(res, 400, { error: "makeDefault must be a boolean" });
        return;
      }
      try {
        await pi.setModel(provider, modelId);
        if (makeDefault === true) {
          const settings = await readOptionalJson(configSettingsPath);
          writeJsonAtomic(configSettingsPath, mergeDefaultModel(settings, provider, modelId));
        }
        sendJson(res, 200, { ok: true });
      } catch (error) {
        if (error instanceof PiProcessExitedError || pi.exited) {
          sendJson(res, 503, { error: "pi process has exited" });
          return;
        }
        if (makeDefault === true) pendingModel = { provider, id: modelId };
        const message = error instanceof Error ? error.message : "pi rejected the model";
        sendJson(res, 502, { error: message });
      }
      return;
    }

    if (pathname === "/api/config/key") {
      if (req.method === "POST") {
        const body = await readConfigBody(req, res);
        if (body === null) return;
        const provider = typeof body["provider"] === "string" ? body["provider"].trim() : "";
        const provided = typeof body["key"] === "string" ? body["key"].trim() : "";
        if (provider.length === 0 || provided.length === 0) {
          sendJson(res, 400, { error: "provider and key are required" });
          return;
        }
        const view = await loadCatalogView();
        if (!view.providers.some((candidate) => candidate.id === provider)) {
          sendJson(res, 400, { error: `unknown provider '${provider}'` });
          return;
        }
        try {
          const existing = await readOptionalJson(configAuthPath);
          writeJsonAtomic(configAuthPath, mergeAuth(existing, provider, provided));
        } catch {
          sendJson(res, 500, { error: "could not write auth.json" });
          return;
        }
        try {
          await restartPi();
        } catch {
          sendJson(res, 500, { error: "auth.json was saved but Pi did not restart" });
          return;
        }
        sendJson(res, 200, { ok: true, keyHint: keyHint(provided) });
        return;
      }
      if (req.method === "DELETE") {
        const body = await readConfigBody(req, res);
        if (body === null) return;
        const provider = typeof body["provider"] === "string" ? body["provider"].trim() : "";
        if (provider.length === 0) {
          sendJson(res, 400, { error: "provider is required" });
          return;
        }
        const existing = await readOptionalJson(configAuthPath);
        const view = await loadCatalogView();
        const stored = isRecord(existing) && Object.hasOwn(existing, provider);
        if (!stored && !view.providers.some((candidate) => candidate.id === provider)) {
          sendJson(res, 400, { error: `unknown provider '${provider}'` });
          return;
        }
        try {
          writeJsonAtomic(configAuthPath, mergeAuth(existing, provider, null));
        } catch {
          sendJson(res, 500, { error: "could not write auth.json" });
          return;
        }
        try {
          await restartPi();
        } catch {
          sendJson(res, 500, { error: "auth.json was saved but Pi did not restart" });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      await refuse(req, res, 405, { error: "method not allowed" });
      return;
    }

    if (pathname === "/api/config/features") {
      if (req.method === "GET") {
        const store = new SqliteLearnerStore(learnerDbPath);
        try {
          sendJson(res, 200, { features: store.listFeatureToggles() });
        } finally {
          store.close();
        }
        return;
      }
      if (req.method === "POST") {
        const body = await readConfigBody(req, res);
        if (body === null) return;
        const feature = body["key"];
        const enabled = body["enabled"];
        if (typeof feature !== "string" || feature.trim().length === 0 || typeof enabled !== "boolean") {
          sendJson(res, 400, { error: "key and enabled are required" });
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
        return;
      }
      await refuse(req, res, 405, { error: "method not allowed" });
      return;
    }

    await refuse(req, res, 404, { error: "not found" });
  };

  /**
   * S-113: every request for source material reads `.web-state.json` again.
   * There is deliberately no remembered decision: a state file written a moment
   * ago by the extension applies to the very next request.
   */
  const requireVisible = async (res: ServerResponse): Promise<boolean> => {
    const visibility = visibilityOf(await readState());
    announce(visibility);
    if (visibility === "visible") return true;
    renders.wipe();
    sendJson(res, 403, { error: "source is hidden" });
    return false;
  };

  const servePage = async (res: ServerResponse, sourceId: string, page: number): Promise<void> => {
    if (!(await requireVisible(res))) return;
    const pdfPath = join(sourcesDir, sourceId, "original.pdf");
    if (!existsSync(pdfPath)) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    let rendered: string | null;
    try {
      rendered = renders.render(pdfPath, page);
    } catch (error) {
      const message = error instanceof Error ? error.message : "page rendering failed";
      sendJson(res, 500, { error: message });
      return;
    }
    if (rendered === null) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    await sendFile(res, rendered, "image/png");
  };

  const serveFigure = async (res: ServerResponse, assetId: string): Promise<void> => {
    const asset = figureAsset(evidenceDb, figuresDir, assetId);
    if (asset === null) {
      sendJson(res, 404, { error: "not found" });
      return;
    }

    // S-133 / ADR-014: a running simulation hands out only the current
    // question's figures (`figureVisible`). Outside one, a bank figure is item
    // stimulus and the browser shows it; every other figure still follows the
    // S-113 source gate, which fails closed.
    const state = await readState();
    const simulation = readSimulation(
      { learnerDb: learnerDbPath, evidenceDb },
      { sessionId: state?.sessionId ?? null },
    );
    if (simulation.active) {
      const visible = figureVisible({
        phase: simulation.phase,
        mode: "exam_simulation",
        assetId,
        currentQuestionId: simulation.currentQuestionId,
        questionFigureIds: simulation.questionFigureIds,
        approvedStimulus: false,
      });
      if (!visible) {
        sendJson(res, 403, { error: "figure is hidden during the simulation" });
        return;
      }
    } else if (asset.sourceId === null || !asset.sourceId.startsWith("bank:")) {
      // S-196: while the source is closed, the figure the current reading item's
      // own prompt names is part of the question. Nothing else of the book is.
      const reading = readingPromptFigure(learnerDbPath, evidenceDb, state?.sessionId ?? null, asset);
      const promptVisible =
        reading !== null &&
        figureVisible({
          phase: "ClosedAttempt",
          mode: "study",
          assetId,
          currentQuestionId: null,
          questionFigureIds: [],
          approvedStimulus: false,
          promptFigure: reading.promptFigure,
          assetSourceId: reading.assetSourceId,
          assetPage: reading.assetPage,
        });
      if (!promptVisible && !(await requireVisible(res))) return;
    }

    const contentType = FIGURE_TYPES[extname(asset.file).toLowerCase()];
    if (contentType === undefined) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    await sendFile(res, asset.file, contentType);
  };

  // Seed the SSE side with the state at startup; requests still re-read it.
  lastVisibility = visibilityOf(await readState());

  /**
   * S-202 — "Exportar ao sair" (S-165) before the server goes away. The web
   * layer may not import `extensions/`, so the same two steps are performed
   * here through the same store settings row (`sync.folder`,
   * `sync.autoExport`): read, then export the bundle. A failure never blocks
   * closing, exactly like the terminal path.
   */
  const exportOnExit = (): boolean => {
    let db: DatabaseSync | undefined;
    try {
      if (!existsSync(learnerDbPath)) return false;
      db = new DatabaseSync(learnerDbPath, { readOnly: true });
      const settings = readSyncSettings(db);
      if (settings.folder === "" || !settings.autoExport) return false;
      const configured = basename(profileDir);
      const profile = PROFILE_NAME.test(configured) ? configured : activeProfile(dataDir);
      exportBundle({
        dataDir,
        profile,
        learnerDb: learnerDbPath,
        evidenceDb,
        backupsDir: join(profileDir, "backups"),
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
  };

  /**
   * S-217 — a study attempt or a simulation is in progress. The banner is still
   * shown, but the restart asks for confirmation first: the session resumes
   * from where it stopped through `Harness.resume`.
   */
  const sessionInProgress = async (): Promise<boolean> => {
    const state = await readState();
    if (state === null || state.sessionId === null) return false;
    try {
      const profile = profilePaths(dataDir, activeProfile(dataDir));
      if (readSimulation(profile, { sessionId: state.sessionId }).active) return true;
    } catch {
      // No store yet: a fresh profile has no simulation to interrupt.
    }
    return state.phase !== null && isProductionPhase(state.phase as Phase);
  };

  /** S-217 — the loaded version, the version now on disk, and who may restart. */
  const versionReport = async (): Promise<Record<string, unknown>> => {
    const onDisk = readCodeVersion(codeRoot).version;
    return {
      running: runningVersion,
      onDisk,
      stale: onDisk !== runningVersion,
      launcher: launcherControlled,
      busy: await sessionInProgress(),
    };
  };

  /**
   * S-217 — "Reiniciar agora". Only the launcher watches the exit code; without
   * it the page tells the learner to close the server and run `npm run web`.
   */
  const handleRestart = (res: ServerResponse): void => {
    if (!launcherControlled) {
      sendJson(res, 409, { error: "feche e rode npm run web de novo" });
      return;
    }
    const exported = exportOnExit();
    sendJson(res, 200, { ok: true, exported });
    // Let the reply reach the browser before the listener and Pi go away.
    const stop = (): void => {
      setTimeout(() => {
        void close().finally(() => exitProcess(RESTART_EXIT_CODE));
      }, 50);
    };
    if (res.writableFinished) stop();
    else res.once("finish", stop);
  };

  /**
   * S-202 — stops Pi and the server from the page or from the tray. The reply
   * leaves first: the listener closes only after the socket flushed it.
   */
  const handleShutdown = (res: ServerResponse): void => {
    const exported = exportOnExit();
    sendJson(res, 200, { ok: true, exported });
    // Let the reply reach the browser before the listener and its sockets go.
    const stop = (): void => {
      setTimeout(() => {
        void close();
      }, 50);
    };
    if (res.writableFinished) stop();
    else res.once("finish", stop);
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

      if (req.method === "GET" && url.pathname === "/api/version") {
        sendJson(res, 200, await versionReport());
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        await openEvents(req, res);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/widget") {
        sendJson(res, 200, { widget: widgetLines, status: statusText });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/commands") {
        await handleCommands(res);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/ui-pending") {
        sendJson(res, 200, { dialogs: pi.pendingUi() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/ui-response") {
        await handleUiResponse(req, res);
        return;
      }
      if (url.pathname.startsWith("/api/config/")) {
        await handleConfig(req, res, url);
        return;
      }
      if (url.pathname === "/api/scan") {
        // The capability probe lets the page hide the button; the POST below is
        // the only thing that touches the scanner.
        if (naps2Binary(env) === null) {
          await refuse(req, res, 404, { error: "not found" });
          return;
        }
        if (req.method === "GET") {
          sendJson(res, 200, { available: true });
          return;
        }
        if (req.method === "POST") {
          // S-193 — the scan body is never used, so drain it before the reply.
          const cut = await drainRequestBody(req);
          await handleScan(res);
          if (cut) cutAfterReply(req, res);
          return;
        }
        await refuse(req, res, 405, { error: "method not allowed" });
        return;
      }
      const pageMatch = PAGE_ROUTE.exec(url.pathname);
      if (req.method === "GET" && pageMatch !== null) {
        const sourceId = safeSegment(pageMatch[1] ?? "");
        const page = Number(pageMatch[2]);
        if (sourceId === null || !Number.isSafeInteger(page) || page < 1) {
          sendJson(res, 404, { error: "not found" });
          return;
        }
        await servePage(res, sourceId, page);
        return;
      }
      const figureMatch = FIGURE_ROUTE.exec(url.pathname);
      if (req.method === "GET" && figureMatch !== null) {
        const assetId = safeSegment(figureMatch[1] ?? "");
        if (assetId === null) {
          sendJson(res, 404, { error: "not found" });
          return;
        }
        await serveFigure(res, assetId);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/notebook/export") {
        await handleNotebookExport(res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/input") {
        await handleInput(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/abort") {
        // S-193 — the abort carries no body; drain one before the 503/202.
        const cut = await drainRequestBody(req);
        await handleAbort(res);
        if (cut) cutAfterReply(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload") {
        await handleUpload(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/concurso/edital") {
        await handleEditalUpload(req, res);
        return;
      }
      // S-199 — the server resolves a shipped edital profile by name; the page
      // never carries the path the learner used to have to type.
      if (req.method === "GET" && url.pathname === "/api/concurso/profile") {
        const name = url.searchParams.get("name") ?? "";
        sendJson(res, 200, { path: resolveShippedProfilePath(name) });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view/map") {
        const courseId = url.searchParams.get("course");
        if (courseId === null || courseId.trim().length === 0) {
          sendJson(res, 400, { error: "course is required" });
          return;
        }
        try {
          const profile = profilePaths(dataDir, activeProfile(dataDir));
          const view = loadMapView(profile, courseId);
          if (view === null) {
            sendJson(res, 404, { error: `unknown course '${courseId}'` });
            return;
          }
          sendJson(res, 200, view);
        } catch (error) {
          const message = error instanceof Error ? error.message : "view failed";
          sendJson(res, 500, { error: message });
        }
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view/exam.current") {
        try {
          const profile = profilePaths(dataDir, activeProfile(dataDir));
          sendJson(res, 200, loadView(profile, "exam.current"));
        } catch (error) {
          if (error instanceof ExamNotActiveError) {
            sendJson(res, error.status, { error: error.message });
            return;
          }
          const message = error instanceof Error ? error.message : "view failed";
          sendJson(res, 500, { error: message });
        }
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view/study.current") {
        try {
          const profile = profilePaths(dataDir, activeProfile(dataDir));
          sendJson(res, 200, loadView(profile, "study.current"));
        } catch (error) {
          if (error instanceof StudyNotActiveError) {
            sendJson(res, error.status, { error: error.message });
            return;
          }
          const message = error instanceof Error ? error.message : "view failed";
          sendJson(res, 500, { error: message });
        }
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/view/provas.")) {
        const area = url.pathname.slice("/api/view/".length);
        if (!isProvasView(area)) {
          sendJson(res, 404, { error: "unknown area" });
          return;
        }
        try {
          const profile = profilePaths(dataDir, activeProfile(dataDir));
          const id = url.searchParams.get("id") ?? undefined;
          sendJson(res, 200, loadView(profile, area, { id }));
        } catch (error) {
          const message = error instanceof Error ? error.message : "view failed";
          sendJson(res, 500, { error: message });
        }
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/view/")) {
        const area = url.pathname.slice("/api/view/".length);
        if (!isViewArea(area)) {
          sendJson(res, 404, { error: "unknown area" });
          return;
        }
        try {
          const profile = profilePaths(dataDir, activeProfile(dataDir));
          const query = url.searchParams.get("q");
          const targetId = url.searchParams.get("target");
          const options = {
            ...(query === null || query.length === 0 ? {} : { query }),
            ...(targetId === null || targetId.length === 0 ? {} : { targetId }),
          };
          const view = loadView(profile, area, options);
          if (area === "caderno") attachNoteIds(view, profile.notesDir, options);
          sendJson(res, 200, view);
        } catch (error) {
          if (error instanceof CadernoClosedError) {
            sendJson(res, error.status, { error: error.message });
            return;
          }
          const message = error instanceof Error ? error.message : "view failed";
          sendJson(res, 500, { error: message });
        }
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith(KATEX_PREFIX)) {
        await serveKatex(res, url.pathname, token);
        return;
      }
      // S-191 — the stylesheet is rewritten per request; the files themselves
      // answer only from `web/public/fonts/`, so a tokenised URL is enough.
      if (req.method === "GET" && url.pathname === FONTS_STYLESHEET) {
        await serveFontsStylesheet(res, publicDir, token);
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith(FONTS_PREFIX)) {
        await serveFont(res, publicDir, url.pathname);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/restart") {
        // S-217 — no body is used, so drain one before the 200 and the exit.
        const cut = await drainRequestBody(req);
        handleRestart(res);
        if (cut) cutAfterReply(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/shutdown") {
        // S-202 — no body is used, so drain one before the 200 and the close.
        const cut = await drainRequestBody(req);
        handleShutdown(res);
        if (cut) cutAfterReply(req, res);
        return;
      }
      if (req.method === "GET") {
        await serveStatic(res, publicDir, url.pathname);
        return;
      }
      // S-193 — a method the table does not list is refused only after the body
      // the client already started sending is gone.
      await refuse(req, res, 405, { error: "method not allowed" });
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "internal error";
      if (!res.headersSent) sendJson(res, 500, { error: message });
      else if (!res.writableEnded) res.end();
    });
  });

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

  // S-206 — do not block the first page: the child may still be loading the
  // catalog. The notice is stored and replayed to every new SSE client.
  void checkStartupModel().catch(() => undefined);
  // S-215 — a broken models.json is reported at start, not silently ignored.
  void checkModelsFileOnStart().catch(() => undefined);

  /**
   * S-202 — one close, shared by SIGINT/SIGTERM, `/api/shutdown` and the tests.
   * A second caller awaits the same promise instead of returning early while
   * the listener is still shutting down.
   */
  const close = (): Promise<void> => {
    if (closePromise === null) closePromise = doClose();
    return closePromise;
  };

  const doClose = async (): Promise<void> => {
    if (closing) return;
    closing = true;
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
    await closed;
    await pi.dispose();
    removeWebInstance(dataDir, token);
  };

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

  return { server, pi, port: boundPort, token, url, close };
}

export interface CliOptions extends WebServerOptions {
  port: number;
  /** S-202 — open the default browser at the tokenised URL once listening. */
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

  // S-202 — launched by the tray, stdout/stderr go to `<data>/logs/web.log`.
  const logPath = process.env["LEARNING_OS_WEB_LOG"]?.trim();
  const launchedByTray = logPath !== undefined && logPath.length > 0;
  if (launchedByTray) mirrorOutputToLog(logPath);

  const running = await startWebServer(options);
  // The URL carries the token. When the tray launched the server, the token
  // already lives in the instance file and the opened URL; never copy it into
  // the log as well.
  if (!launchedByTray) process.stdout.write(`${running.url}\n`);
  if (options.open === true) openBrowser(running.url);

  const shutdown = (): void => {
    void running.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "failed to start the web server";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
