/**
 * Spawns the installed Pi in RPC mode (Pi 1.5.2: `pi --mode rpc`) and speaks its
 * JSONL protocol over stdin/stdout.
 *
 * Protocol references quoted in docs/specs/S-110.md:
 * - start: `pi --mode rpc --no-session` (docs/rpc.md, "Start RPC mode");
 *   `--approve` makes the workspace's project package load: RPC cannot show
 *   Pi's trust prompt, so with the default `defaultProjectTrust: "ask"` the
 *   Learning_OS extension would otherwise be skipped (docs/security.md,
 *   "Project trust without an interactive prompt"). The server is loopback-only
 *   behind a session token, and the workspace is chosen by whoever starts it.
 * - command: `{"id": "...", "type": "prompt", "message": "..."}` and its
 *   `{"id": "...", "type": "response", "command": "prompt", "success": true,
 *   "data": {"disposition": "started"}}` response (docs/rpc-commands.md, "prompt");
 * - events: session records on stdout (docs/json.md), one JSON object per LF.
 *
 * S-130: the child always loads this repository's package through
 * `--extension <repo root>` unless the workspace's `.pi/settings.json` already
 * lists the repository. The environment is the caller's, resolved with
 * `launchEnv` (data and Poppler directories, no key is ever introduced), and
 * is never logged. Records are split only on LF, as RPC framing requires:
 * Node's `readline` is not used because it also splits on U+2028 and U+2029.
 */
import { type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { extensionArgs, launchEnv, readLocalConfig } from "./launch.ts";
import { resolvePiCommand } from "./pi-command.ts";

const RPC_ARGS = ["--mode", "rpc", "--no-session", "--approve"] as const;
const NEWLINE = 0x0a;
const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
/** S-174 — never wait forever for a running agent to settle before a restart. */
const SETTLE_TIMEOUT_MS = 30_000;
/**
 * S-175 — an older Pi (or a test double) that does not know `get_commands`
 * never answers. The palette can open with an empty list instead of hanging.
 */
const GET_COMMANDS_TIMEOUT_MS = 3_000;

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readNullableFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readPiSettings(workspace: string): unknown {
  const path = join(workspace, ".pi", "settings.json");
  if (!existsSync(path)) return undefined;
  try {
    return readJsonFile(path);
  } catch {
    return undefined;
  }
}

export interface PiRecord {
  type: string;
  [key: string]: unknown;
}

export interface PromptResult {
  disposition?: string;
  [key: string]: unknown;
}

/**
 * S-180 — the four extension-UI methods that block Pi until the client answers
 * (docs/rpc-extension-ui.md). `notify`, `setStatus`, `setWidget` and friends are
 * fire-and-forget and never enter the pending map.
 */
export type UiDialogMethod = "confirm" | "select" | "input" | "editor";

/** A dialog Pi is waiting on, as delivered by `extension_ui_request`. */
export interface PendingUiDialog {
  id: string;
  method: UiDialogMethod;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
}

/** The body of an `extension_ui_response`; exactly one shape per answer. */
export type UiResponsePayload = { confirmed: boolean } | { value: string } | { cancelled: true };

interface TrackedUiDialog {
  dialog: PendingUiDialog;
  timer: NodeJS.Timeout | null;
}

function isUiDialogMethod(value: unknown): value is UiDialogMethod {
  return value === "confirm" || value === "select" || value === "input" || value === "editor";
}

/** Keeps only the documented dialog fields; a fire-and-forget request yields null. */
function uiDialogFromRecord(record: PiRecord): PendingUiDialog | null {
  const id = record["id"];
  const method = record["method"];
  if (typeof id !== "string" || !isUiDialogMethod(method)) return null;

  const dialog: PendingUiDialog = { id, method };
  if (typeof record["title"] === "string") dialog.title = record["title"];
  if (typeof record["message"] === "string") dialog.message = record["message"];
  if (typeof record["placeholder"] === "string") dialog.placeholder = record["placeholder"];
  if (typeof record["prefill"] === "string") dialog.prefill = record["prefill"];
  if (typeof record["timeout"] === "number" && Number.isFinite(record["timeout"])) dialog.timeout = record["timeout"];
  const options = record["options"];
  if (Array.isArray(options)) {
    dialog.options = options.filter((option): option is string => typeof option === "string");
  }
  return dialog;
}

/**
 * S-271 — the spawner and kill call are injectable so the process-tree paths
 * can be tested on any platform without starting real children.
 */
export type PiChildSpawner = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

function defaultSpawner(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  return spawn(command, [...args], options);
}

export interface PiRpcOptions {
  /** Working folder Pi uses. The extension loads exactly as it does in the TUI. */
  workspace: string;
  /** Overrides the binary; otherwise `LEARNING_OS_PI_BIN` (tests) or `pi`. */
  bin?: string | undefined;
  /** Environment for the child. Defaults to `process.env`, keys included. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Platform override for tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform | undefined;
  /** Spawner override for tests; defaults to `node:child_process.spawn`. */
  spawnChild?: PiChildSpawner | undefined;
  /** Kill signal override for tests; defaults to `process.kill`. */
  killProcess?: ((pid: number, signal: NodeJS.Signals) => void) | undefined;
  /** Grace period before the tree is force-killed; defaults to 2 s. */
  stopGraceMs?: number | undefined;
}

interface PendingCommand {
  resolve(data: Record<string, unknown> | undefined): void;
  reject(error: Error): void;
}

export class PiProcessExitedError extends Error {
  constructor() {
    super("pi process has exited");
    this.name = "PiProcessExitedError";
  }
}

export class PiRpc {
  #child: ChildProcessWithoutNullStreams;
  readonly #spawnCommand: { file: string; args: string[] };
  readonly #workspace: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #platform: NodeJS.Platform;
  readonly #spawner: PiChildSpawner;
  readonly #killProcess: (pid: number, signal: NodeJS.Signals) => void;
  readonly #stopGraceMs: number;
  readonly #eventListeners = new Set<(record: PiRecord) => void>();
  readonly #exitListeners = new Set<() => void>();
  readonly #pending = new Map<string, PendingCommand>();
  /**
   * S-180 — dialogs that Pi is blocked on. The map survives a page reload, so a
   * page opened later can still answer; it is cleared by the answer, by Pi's own
   * timeout or by the child exiting.
   */
  readonly #pendingUi = new Map<string, TrackedUiDialog>();
  #buffer: Buffer = Buffer.alloc(0);
  #nextId = 0;
  #exited = false;
  #agentRunning = false;
  #suppressExit = false;
  #restarting: Promise<void> | null = null;

  constructor(options: PiRpcOptions) {
    const platform = options.platform ?? process.platform;
    const env = launchEnv(
      options.env ?? process.env,
      readLocalConfig(REPO_ROOT, readNullableFile),
      platform,
      homedir(),
    );
    const args = [...RPC_ARGS, ...extensionArgs(REPO_ROOT, readPiSettings(options.workspace))];
    const resolutionEnv = options.bin === undefined ? env : { ...env, LEARNING_OS_PI_BIN: options.bin };
    this.#spawnCommand = resolvePiCommand(args, resolutionEnv, platform, existsSync, readJsonFile);
    this.#workspace = options.workspace;
    this.#env = env;
    this.#platform = platform;
    this.#spawner = options.spawnChild ?? defaultSpawner;
    this.#killProcess = options.killProcess ?? ((pid, signal) => process.kill(pid, signal));
    this.#stopGraceMs = Math.max(0, options.stopGraceMs ?? 2000);
    this.#child = this.#spawnChild();
  }

  /**
   * S-174 — same executable, arguments, working folder and environment as the
   * constructor. A restart requested while one is running shares that restart.
   */
  restart(): Promise<void> {
    if (this.#restarting !== null) return this.#restarting;
    const tracked = this.#doRestart().finally(() => {
      if (this.#restarting === tracked) this.#restarting = null;
    });
    this.#restarting = tracked;
    return tracked;
  }

  async #doRestart(): Promise<void> {
    if (!this.#exited) {
      await this.#waitForSettle();
      // Pi reads auth.json and the model catalog at startup; an intentional stop
      // must not look like a crash to the SSE clients.
      this.#suppressExit = true;
      try {
        await this.#stop(this.#child);
      } finally {
        this.#suppressExit = false;
      }
    }
    this.#child = this.#spawnChild();
  }

  /** Waits for `agent_settled` only when a prompt started an agent run. */
  async #waitForSettle(): Promise<void> {
    if (!this.#agentRunning || this.#exited) return;
    await new Promise<void>((resolveSettle) => {
      let timer: NodeJS.Timeout | undefined;
      let off = (): void => undefined;
      const finish = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        off();
        resolveSettle();
      };
      off = this.onEvent((record) => {
        if (record.type === "agent_settled") finish();
      });
      timer = setTimeout(finish, SETTLE_TIMEOUT_MS);
      timer.unref();
    });
  }

  #spawnChild(): ChildProcessWithoutNullStreams {
    // S-271 — elsewhere Pi leads its own process group so stopping it kills the
    // whole tree; Windows uses taskkill /T /F instead.
    const child = this.#spawner(this.#spawnCommand.file, this.#spawnCommand.args, {
      cwd: this.#workspace,
      env: this.#env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      ...(this.#platform === "win32" ? {} : { detached: true }),
    }) as ChildProcessWithoutNullStreams;
    this.#exited = false;
    this.#buffer = Buffer.alloc(0);

    child.stdout.on("data", (chunk: Buffer) => {
      if (child === this.#child) this.#consume(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trimEnd();
      if (text.length > 0) process.stderr.write(`pi: ${text}\n`);
    });
    child.on("error", (error: Error) => {
      process.stderr.write(`pi: failed to start: ${error.message}\n`);
      this.#handleExit(child);
    });
    child.on("exit", () => this.#handleExit(child));
    return child;
  }

  /** Closes stdin, then kills the child's whole process tree if it does not exit in time. */
  async #stop(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolveStop) => {
      let timer: NodeJS.Timeout | undefined;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        child.off("exit", finish);
        resolveStop();
      };
      child.once("exit", finish);
      timer = setTimeout(() => {
        this.#killTree(child);
        finish();
      }, this.#stopGraceMs);
      if (child.stdin.writable) child.stdin.end();
    });
  }

  /**
   * S-271 — on Windows a `.cmd` shim or `cmd /c` leaves the real `node`
   * grandchild alive after `child.kill`; `taskkill /T /F` ends the tree.
   * Elsewhere the child leads its own group, so the negative pid kills it all.
   */
  #killTree(child: ChildProcessWithoutNullStreams): void {
    const pid = child.pid;
    if (this.#platform === "win32") {
      if (typeof pid !== "number" || pid <= 0) return;
      try {
        const killer = this.#spawner("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          shell: false,
          windowsHide: true,
        });
        killer.on("error", () => undefined);
        killer.unref();
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // The child may already be gone.
        }
      }
      return;
    }
    if (typeof pid === "number" && pid > 0) {
      try {
        this.#killProcess(-pid, "SIGKILL");
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      }
    }
    try {
      child.kill("SIGKILL");
    } catch {
      // The child may already be gone.
    }
  }

  get exited(): boolean {
    return this.#exited;
  }

  /** Registers an event listener (any stdout record that is not a response). */
  onEvent(listener: (record: PiRecord) => void): () => void {
    this.#eventListeners.add(listener);
    return () => {
      this.#eventListeners.delete(listener);
    };
  }

  /** Registers an exit listener; it fires immediately if Pi already exited. */
  onExit(listener: () => void): () => void {
    if (this.#exited) {
      queueMicrotask(listener);
      return () => undefined;
    }
    this.#exitListeners.add(listener);
    return () => {
      this.#exitListeners.delete(listener);
    };
  }

  /** Sends the RPC `prompt` command and waits for its matching response. */
  async prompt(text: string): Promise<PromptResult> {
    this.#agentRunning = true;
    try {
      const result = (await this.#command({ type: "prompt", message: text })) as PromptResult;
      if (result.disposition !== "started") this.#agentRunning = false;
      return result;
    } catch (error) {
      this.#agentRunning = false;
      throw error;
    }
  }

  /**
   * S-181 — sends the documented RPC `abort` (docs/rpc-commands.md) so a long
   * extension command can be cancelled from the web. It is fire-and-forget: the
   * call resolves when the line reaches Pi's stdin, because an older Pi may not
   * answer this command and the browser must not hang on it. A cancelled run
   * still reports its outcome through the ordinary event stream.
   */
  abort(): Promise<void> {
    if (this.#exited) return Promise.reject(new PiProcessExitedError());
    return this.#write(`${JSON.stringify({ type: "abort" })}\n`);
  }

  /**
   * S-131: switches the running Pi through the documented `set_model` command
   * (docs/rpc-commands.md). The caller still writes the default separately.
   */
  async setModel(provider: string, modelId: string): Promise<Record<string, unknown> | undefined> {
    return this.#command({ type: "set_model", provider, modelId });
  }

  /**
   * S-131: `get_available_models` lists the models whose providers already have
   * credentials. `models.json` is merged on top by the web config catalog.
   */
  async getAvailableModels(): Promise<unknown[]> {
    const data = await this.#command({ type: "get_available_models" });
    const models = data?.["models"];
    return Array.isArray(models) ? models : [];
  }

  /**
   * S-175: `get_commands` lists extension commands, prompt templates and skills
   * (docs/rpc-commands.md). A Pi that does not answer this command yields an
   * empty list after a short wait, never a stuck request.
   */
  async getCommands(): Promise<unknown[]> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), GET_COMMANDS_TIMEOUT_MS);
      timer.unref();
    });
    try {
      const data = await Promise.race([this.#command({ type: "get_commands" }), timeout]);
      const commands = data?.["commands"];
      return Array.isArray(commands) ? commands : [];
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * S-232 — starts a fresh Pi conversation (docs/rpc-commands.md, `new_session`).
   * It waits for the current agent run to settle first; abort is not used.
   * Pi answers `data.cancelled: true` when a `session_before_switch` handler
   * refuses the switch.
   */
  async newSession(): Promise<Record<string, unknown> | undefined> {
    await this.#waitForSettle();
    return this.#command({ type: "new_session" });
  }

  /** S-131/S-232: the session state Pi reports (`sessionFile`, `sessionId`, model…). */
  async getState(): Promise<Record<string, unknown> | undefined> {
    return this.#command({ type: "get_state" });
  }

  /**
   * S-180 — the dialogs Pi is still waiting on, oldest first. A page opened
   * after the request sees them through `GET /api/ui-pending`.
   */
  pendingUi(): readonly PendingUiDialog[] {
    return [...this.#pendingUi.values()].map((entry) => ({ ...entry.dialog }));
  }

  /**
   * S-180 — answers one dialog by writing `extension_ui_response` to Pi's stdin.
   * Only an id that is pending is accepted; anything else throws, so a stale or
   * forged answer never reaches Pi.
   */
  respondUi(id: string, payload: UiResponsePayload): void {
    const entry = this.#pendingUi.get(id);
    if (entry === undefined) throw new Error(`unknown dialog request: ${id}`);
    this.#forgetUi(id);
    this.#write(`${JSON.stringify({ id, type: "extension_ui_response", ...payload })}\n`).catch(() => undefined);
  }

  #forgetUi(id: string): void {
    const entry = this.#pendingUi.get(id);
    if (entry === undefined) return;
    this.#pendingUi.delete(id);
    if (entry.timer !== null) clearTimeout(entry.timer);
  }

  #trackUi(record: PiRecord): void {
    const dialog = uiDialogFromRecord(record);
    if (dialog === null) return;
    const entry: TrackedUiDialog = { dialog, timer: null };
    // Pi auto-resolves a timed dialog; the entry only lives as long as Pi waits.
    if (dialog.timeout !== undefined && dialog.timeout > 0) {
      entry.timer = setTimeout(() => {
        this.#forgetUi(dialog.id);
      }, dialog.timeout);
      entry.timer.unref();
    }
    this.#pendingUi.set(dialog.id, entry);
  }

  #command(payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    if (this.#exited) return Promise.reject(new PiProcessExitedError());
    this.#nextId += 1;
    const id = `web-${this.#nextId}`;
    const accepted = new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
    });
    // Pi may answer before the write callback fires (Windows pipes): keep an early refusal handled until it is awaited below.
    accepted.catch(() => undefined);
    return this.#write(`${JSON.stringify({ id, ...payload })}\n`)
      .then(() => accepted)
      .catch((error: unknown) => {
        this.#pending.delete(id);
        throw error;
      });
  }

  /** Closes stdin for an orderly shutdown, and kills Pi only if it does not exit. */
  async dispose(): Promise<void> {
    if (this.#restarting !== null) {
      try {
        await this.#restarting;
      } catch {
        // The restart failed; dispose still stops whatever child is current.
      }
    }
    if (this.#exited) return;
    await this.#stop(this.#child);
  }

  #write(data: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.#child.stdin.writable) {
        reject(new PiProcessExitedError());
        return;
      }
      this.#child.stdin.write(data, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  #consume(chunk: Buffer): void {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    let newline = this.#buffer.indexOf(NEWLINE);
    while (newline !== -1) {
      const line = this.#buffer.subarray(0, newline).toString("utf8").replace(/\r$/, "");
      this.#buffer = this.#buffer.subarray(newline + 1);
      if (line.trim().length > 0) this.#handleLine(line);
      newline = this.#buffer.indexOf(NEWLINE);
    }
  }

  #handleLine(line: string): void {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return; // not a protocol record; stdout diagnostics are not our data
    }
    if (typeof record !== "object" || record === null) return;
    const typed = record as PiRecord;
    if (typeof typed.type !== "string") return;

    if (typed.type === "response") this.#handleResponse(typed);
    else {
      if (typed.type === "agent_settled") this.#agentRunning = false;
      if (typed.type === "extension_ui_request") this.#trackUi(typed);
      this.#emitEvent(typed);
    }
  }

  #handleResponse(record: PiRecord): void {
    const id = record["id"];
    if (typeof id !== "string") return; // e.g. a parse-error response without an id
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    if (record["success"] === false) {
      const message = typeof record["error"] === "string" ? record["error"] : "pi rejected the command";
      pending.reject(new Error(message));
      return;
    }
    const data = record["data"];
    pending.resolve(typeof data === "object" && data !== null ? (data as Record<string, unknown>) : undefined);
  }

  #emitEvent(record: PiRecord): void {
    for (const listener of this.#eventListeners) listener(record);
  }

  #handleExit(child: ChildProcessWithoutNullStreams): void {
    if (child !== this.#child) return;
    if (this.#exited) return;
    this.#exited = true;
    this.#agentRunning = false;
    for (const pending of this.#pending.values()) pending.reject(new PiProcessExitedError());
    this.#pending.clear();
    // S-180 — Pi can no longer accept answers for dialogs it was waiting on.
    for (const entry of this.#pendingUi.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    this.#pendingUi.clear();
    // S-174: an intentional stop for a restart is not an exit for the clients.
    if (this.#suppressExit) return;
    for (const listener of this.#exitListeners) listener();
    this.#exitListeners.clear();
  }
}
