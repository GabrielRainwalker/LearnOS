/**
 * S-181 — one wrapper for every helper model call.
 *
 * Before this module each helper called `ctx.modelRegistry.complete` directly:
 * no time limit and no progress, so "a slow model" and "a stuck call" looked the
 * same from the other side of the screen. Every helper now goes through
 * `completeWithLimits`, which
 *
 *  - reports the label, the step and the elapsed time through `setStatus`
 *    before the call and while it runs, and clears the status at the end;
 *  - gives the call a time limit that depends on the kind of call: a call that
 *    reads a whole chapter (`generate`, `extract`, `synthesis`) gets 600 s, a
 *    call that answers a short prompt (`solve`, `classify`, `rubric`,
 *    `chapters`) gets 180 s; `LEARNING_OS_HELPER_TIMEOUT_S` overrides both, and
 *    a timeout becomes a refusal the command can show;
 *  - aborts through an `AbortSignal` when the caller is cancelled, and ignores
 *    the result of a call that comes back after the timeout or cancellation.
 *
 * The wrapper is not a tutor (invariant 10): it only carries one completion.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { resolveDataDir } from "../../src/state/data-dir.ts";

/** The environment variable that overrides the default time limit, in seconds. */
export const HELPER_TIMEOUT_ENV = "LEARNING_OS_HELPER_TIMEOUT_S";

/** The kinds of helper call: each reads a different amount of source text. */
export type HelperCallKind = "generate" | "extract" | "synthesis" | "solve" | "classify" | "rubric" | "chapters";

/**
 * A call that reads a whole chapter (`generate`, `extract`, `synthesis`)
 * needs room for the whole section; a call that answers from a short prompt
 * (`solve`, `classify`, `rubric`, `chapters`) does not.
 */
export const HELPER_TIMEOUTS_MS: Readonly<Record<HelperCallKind, number>> = {
  generate: 600_000,
  extract: 600_000,
  synthesis: 600_000,
  solve: 180_000,
  classify: 180_000,
  rubric: 180_000,
  chapters: 180_000,
};

/** 180 s: the default for a call that answers from a short prompt. */
export const DEFAULT_HELPER_TIMEOUT_MS = 180_000;
/** The status key the extension already owns; the helper line replaces it. */
export const HELPER_STATUS_KEY = "learning-os";
/** Cross-process cancel flag: the web writes it, the wrapper consumes it. */
export const HELPER_CANCEL_FILE = ".helper-cancel";

type CompleteCall = ExtensionContext["modelRegistry"]["complete"];
/** One model as the registry hands it to a helper. */
export type HelperModel = Parameters<CompleteCall>[0];
/** The completion request (messages, system prompt, tools) a helper sends. */
export type CompleteRequest = Parameters<CompleteCall>[1];
/** The assistant message a completed call returns. */
export type HelperMessage = Awaited<ReturnType<CompleteCall>>;

/** Which call of a run this is, and roughly how many the run will make. */
export interface HelperCallStep {
  n: number;
  of: number;
}

export interface HelperCallOptions {
  /** Short pt-BR gerund shown in the status line ("gerando itens"). */
  label: string;
  /** The position of this call in the run; omitted for a one-shot helper. */
  step?: HelperCallStep;
  /** Which kind of call this is; picks the 600 s or the 180 s default. */
  kind?: HelperCallKind;
  /** Overrides the environment/default limit for this call. */
  timeoutMs?: number;
  /** Cancels the call; `ctx.signal` is used when this is omitted. */
  signal?: AbortSignal;
}

/** A call that passed its time limit; the command turns it into a refusal. */
export class HelperTimeout extends Error {
  readonly code = "timed_out";

  constructor(timeoutMs: number, kind: HelperCallKind = "solve") {
    const raise = `aumente ${HELPER_TIMEOUT_ENV} (em segundos) para dar mais tempo`;
    const scope =
      kind === "generate" ? "; ou reduza o escopo: menos itens (--n menor) ou um capítulo/seção por vez" : "";
    super(`a chamada ao modelo passou de ${secondsLabel(timeoutMs)}; ${raise}${scope}`);
    this.name = "HelperTimeout";
  }
}

/** A run cancelled by the learner before the next call started. */
export class HelperCancelled extends Error {
  readonly code = "cancelled";

  constructor() {
    super("a chamada ao modelo foi cancelada");
    this.name = "HelperCancelled";
  }
}

/** A module-level cancel flag, set by the command layer when it cannot reach Pi. */
let cancelled = false;
/** When the current run started, so the status clock counts the whole command. */
let runStartedAt = 0;

/** Marks the current helper run as cancelled; checked before every call. */
export function requestHelperCancel(): void {
  cancelled = true;
  try {
    const dir = resolveDataDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, HELPER_CANCEL_FILE), new Date().toISOString(), "utf8");
  } catch {
    // The in-process flag still works when the data directory is not writable.
  }
}

/** Clears the cancel flag and starts a new run clock. */
export function resetHelperCancel(): void {
  cancelled = false;
  runStartedAt = 0;
  consumeCancelFlag();
}

/** Whether the next call would be refused as cancelled. */
export function helperCallsCancelled(): boolean {
  return cancelled || cancelFlagSet();
}

/**
 * The web runs in another process, so `/api/abort` cannot set the module flag.
 * It writes this file instead; the wrapper consumes it once, which makes the
 * cancel reach the next call of the running command and never the next command.
 */
function cancelFlagPath(): string {
  return join(resolveDataDir(), HELPER_CANCEL_FILE);
}

function cancelFlagSet(): boolean {
  try {
    return existsSync(cancelFlagPath());
  } catch {
    return false;
  }
}

function consumeCancelFlag(): boolean {
  if (!cancelFlagSet()) return false;
  try {
    rmSync(cancelFlagPath(), { force: true });
  } catch {
    // A file we cannot remove is retried by the next call.
  }
  return true;
}

/**
 * The limit for one call: `opts.timeoutMs`, else the environment value in
 * seconds, else the kind's default (600 s for bulk reading, 180 s otherwise).
 * An unreadable or non-positive value falls back instead of disabling the limit.
 */
export function helperTimeoutMs(
  env: Readonly<Record<string, string | undefined>> = process.env,
  override?: number,
  kind: HelperCallKind = "solve",
): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) return override;
  const configured = Number(env[HELPER_TIMEOUT_ENV]);
  if (Number.isFinite(configured) && configured > 0) return configured * 1000;
  return defaultTimeoutFor(kind);
}

/** The default limit of a kind, tolerant of a caller that is not typed. */
function defaultTimeoutFor(kind: HelperCallKind | undefined): number {
  if (kind === undefined) return DEFAULT_HELPER_TIMEOUT_MS;
  return HELPER_TIMEOUTS_MS[kind] ?? DEFAULT_HELPER_TIMEOUT_MS;
}

/**
 * Calls the model once with a status line, a time limit and cancellation.
 * Throws `HelperTimeout` or `HelperCancelled`; every other failure is rethrown
 * unchanged, so a command's existing error handling keeps working.
 */
export async function completeWithLimits(
  ctx: ExtensionContext,
  model: HelperModel,
  request: CompleteRequest,
  opts: HelperCallOptions,
): Promise<HelperMessage> {
  const now = Date.now();
  if (opts.step?.n === 1 || runStartedAt === 0) runStartedAt = now;

  const signal = opts.signal ?? ctx.signal;
  if (cancelled || consumeCancelFlag() || isAborted(signal)) throw new HelperCancelled();

  const timeoutMs = helperTimeoutMs(process.env, opts.timeoutMs, opts.kind);
  const statusText = (): string => {
    const parts = [opts.label];
    if (opts.step !== undefined) {
      const of = opts.step.of > 0 ? opts.step.of : opts.step.n;
      parts.push(`chamada ${opts.step.n} de ~${of}`);
    }
    parts.push(clockLabel(Date.now() - runStartedAt));
    return parts.join(" · ");
  };

  // A test double (and a headless caller) may provide only `notify`; the call
  // still runs, it just has no status line to paint.
  const setStatus =
    typeof ctx.ui?.setStatus === "function"
      ? (text: string | undefined): void => ctx.ui.setStatus(HELPER_STATUS_KEY, text)
      : null;
  setStatus?.(statusText());
  const ticker = setInterval(() => {
    setStatus?.(statusText());
  }, 1000);
  ticker.unref?.();

  const controller = new AbortController();
  const onAbort = (): void => {
    controller.abort();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let timeout: NodeJS.Timeout | undefined;
  let cancelListener: (() => void) | undefined;
  try {
    const completion = ctx.modelRegistry.complete(model, request, { signal: controller.signal });
    const timeoutReached = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        // Abort only stops a provider that honours the signal; the result of a
        // call that ignores it is dropped when this promise has already lost.
        controller.abort();
        reject(new HelperTimeout(timeoutMs, opts.kind));
      }, timeoutMs);
    });
    const cancelledEarly =
      signal === undefined
        ? null
        : new Promise<never>((_resolve, reject) => {
            cancelListener = () => {
              reject(new HelperCancelled());
            };
            signal.addEventListener("abort", cancelListener, { once: true });
          });

    const message = await (cancelledEarly === null
      ? Promise.race([completion, timeoutReached])
      : Promise.race([completion, timeoutReached, cancelledEarly]));
    if (cancelled || isAborted(signal)) throw new HelperCancelled();
    return message;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (signal !== undefined && cancelListener !== undefined) signal.removeEventListener("abort", cancelListener);
    signal?.removeEventListener("abort", onAbort);
    clearInterval(ticker);
    setStatus?.(undefined);
  }
}

/** The current state of a signal, read without TypeScript narrowing it away. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** `0:07`, `3:05`: minutes and seconds, so a long call is visibly long. */
function clockLabel(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The message uses whole seconds, at least one, so it never says "0 s". */
function secondsLabel(timeoutMs: number): string {
  return `${Math.max(1, Math.round(timeoutMs / 1000))} s`;
}
