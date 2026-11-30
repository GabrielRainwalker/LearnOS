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
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { extensionArgs, launchEnv, readLocalConfig } from "./launch.ts";
import { resolvePiCommand } from "./pi-command.ts";

const RPC_ARGS = ["--mode", "rpc", "--no-session", "--approve"] as const;
const NEWLINE = 0x0a;
const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));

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

export interface PiRpcOptions {
  /** Working folder Pi uses. The extension loads exactly as it does in the TUI. */
  workspace: string;
  /** Overrides the binary; otherwise `LEARNING_OS_PI_BIN` (tests) or `pi`. */
  bin?: string | undefined;
  /** Environment for the child. Defaults to `process.env`, keys included. */
  env?: NodeJS.ProcessEnv | undefined;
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
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #eventListeners = new Set<(record: PiRecord) => void>();
  readonly #exitListeners = new Set<() => void>();
  readonly #pending = new Map<string, PendingCommand>();
  #buffer: Buffer = Buffer.alloc(0);
  #nextId = 0;
  #exited = false;

  constructor(options: PiRpcOptions) {
    const env = launchEnv(
      options.env ?? process.env,
      readLocalConfig(REPO_ROOT, readNullableFile),
      process.platform,
      homedir(),
    );
    const args = [...RPC_ARGS, ...extensionArgs(REPO_ROOT, readPiSettings(options.workspace))];
    const resolutionEnv = options.bin === undefined ? env : { ...env, LEARNING_OS_PI_BIN: options.bin };
    const command = resolvePiCommand(args, resolutionEnv, process.platform, existsSync, readJsonFile);
    this.#child = spawn(command.file, command.args, {
      cwd: options.workspace,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });

    this.#child.stdout.on("data", (chunk: Buffer) => this.#consume(chunk));
    this.#child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trimEnd();
      if (text.length > 0) process.stderr.write(`pi: ${text}\n`);
    });
    this.#child.on("error", (error: Error) => {
      process.stderr.write(`pi: failed to start: ${error.message}\n`);
      this.#handleExit();
    });
    this.#child.on("exit", () => this.#handleExit());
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
    return (await this.#command({ type: "prompt", message: text })) as PromptResult;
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

  /** S-131: the model the session is actually using, when Pi reports one. */
  async getState(): Promise<Record<string, unknown> | undefined> {
    return this.#command({ type: "get_state" });
  }

  #command(payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    if (this.#exited) return Promise.reject(new PiProcessExitedError());
    this.#nextId += 1;
    const id = `web-${this.#nextId}`;
    const accepted = new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
    });
    return this.#write(`${JSON.stringify({ id, ...payload })}\n`)
      .then(() => accepted)
      .catch((error: unknown) => {
        this.#pending.delete(id);
        throw error;
      });
  }

  /** Closes stdin for an orderly shutdown, and kills Pi only if it does not exit. */
  async dispose(): Promise<void> {
    if (this.#exited) return;
    let timer: NodeJS.Timeout | undefined;
    const exited = new Promise<void>((resolve) => {
      const off = this.onExit(() => {
        if (timer !== undefined) clearTimeout(timer);
        off();
        resolve();
      });
      timer = setTimeout(() => {
        this.#child.kill("SIGKILL");
      }, 2000);
    });
    if (this.#child.stdin.writable) this.#child.stdin.end();
    await exited;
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
    else this.#emitEvent(typed);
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

  #handleExit(): void {
    if (this.#exited) return;
    this.#exited = true;
    for (const pending of this.#pending.values()) pending.reject(new PiProcessExitedError());
    this.#pending.clear();
    for (const listener of this.#exitListeners) listener();
    this.#exitListeners.clear();
  }
}
