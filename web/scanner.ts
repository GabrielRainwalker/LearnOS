/**
 * S-115 — the local scanner bridge.
 *
 * The web server runs the NAPS2 command-line scanner (`NAPS2.Console.exe`) with
 * an argument array, never through a shell, and hands the produced PNG to the
 * same `/scan` flow S-91/S-92 already own. This module knows nothing about
 * attempts, phases or Pi: it only turns one NAPS2 invocation into a file path or
 * a pt-BR error.
 *
 * `LEARNING_OS_NAPS2` is the full path of `NAPS2.Console.exe`. Unset means the
 * scanner is not configured and the web route stays absent.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

/** Environment variable holding the full path of `NAPS2.Console.exe`. */
export const NAPS2_ENV = "LEARNING_OS_NAPS2";

/** A scanner that has not answered in two minutes is treated as broken. */
export const SCAN_TIMEOUT_MS = 120_000;

/** Prefix of the throwaway folder NAPS2 writes into; `/scan` copies the file out. */
export const SCAN_DIR_PREFIX = "learning-os-scan-";

export interface ScanOptions {
  /** Environment holding `LEARNING_OS_NAPS2`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Overrides the 120 s timeout (tests only). */
  timeoutMs?: number;
  /** Clock used in the file name; defaults to `Date.now`. */
  now?: () => number;
}

export type ScanResult = { ok: true; file: string } | { ok: false; error: string };

/** The configured NAPS2 executable, or null when the scanner is absent. */
export function naps2Binary(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env[NAPS2_ENV]?.trim();
  return configured === undefined || configured.length === 0 ? null : configured;
}

/** A fresh temporary folder for one scan. Files here are not learner data yet. */
export function scanOutputDir(): string {
  return mkdtempSync(join(tmpdir(), SCAN_DIR_PREFIX));
}

function timeoutSeconds(timeoutMs: number): string {
  return timeoutMs % 1000 === 0 ? String(timeoutMs / 1000) : (timeoutMs / 1000).toFixed(1);
}

/**
 * S-193 — a test double written as `.mjs`/`.js` runs through the current Node.
 * NAPS2 itself is a native `.exe`; this only makes the portable fixture
 * spawnable on Windows, where executing a script file fails with `EFTYPE`.
 * The argument array and `shell: false` are unchanged.
 */
function scannerCommand(binary: string): { file: string; args: string[] } {
  const extension = extname(binary).toLowerCase();
  if (extension === ".mjs" || extension === ".js") return { file: process.execPath, args: [binary] };
  return { file: binary, args: [] };
}

/**
 * Runs NAPS2 once, writing `scan-<timestamp>.png` into `outDir`.
 *
 * The arguments go to `spawn` as an array with `shell: false`, so a path with
 * spaces or shell metacharacters is one argument, not a command. Success means
 * the process exited zero **and** left the PNG behind; anything else is a pt-BR
 * error the server can show unchanged.
 */
export function scanPage(outDir: string, options: ScanOptions = {}): Promise<ScanResult> {
  const binary = naps2Binary(options.env ?? process.env);
  if (binary === null) {
    return Promise.resolve({ ok: false, error: "O scanner não está configurado (LEARNING_OS_NAPS2)." });
  }

  const file = join(outDir, `scan-${(options.now ?? Date.now)()}.png`);
  try {
    mkdirSync(outDir, { recursive: true });
  } catch {
    return Promise.resolve({ ok: false, error: `Não foi possível criar a pasta temporária '${outDir}'.` });
  }

  const timeoutMs = options.timeoutMs ?? SCAN_TIMEOUT_MS;
  return new Promise<ScanResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: ScanResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
    };

    const command = scannerCommand(binary);
    const child = spawn(command.file, [...command.args, "-o", file, "--force"], {
      env: options.env ?? process.env,
      shell: false,
      stdio: "ignore",
      windowsHide: true,
    });

    timer = setTimeout(() => {
      child.kill();
      finish({
        ok: false,
        error: `O scanner não respondeu em ${timeoutSeconds(timeoutMs)} s; verifique se ele está ligado.`,
      });
    }, timeoutMs);

    child.on("error", () => {
      finish({
        ok: false,
        error: `Não foi possível abrir o NAPS2 em '${binary}'; confira ${NAPS2_ENV}.`,
      });
    });

    child.on("exit", (code) => {
      if (settled) return;
      if (code !== 0) {
        finish({ ok: false, error: `O scanner terminou com código ${code ?? "desconhecido"}.` });
        return;
      }
      if (!existsSync(file)) {
        finish({ ok: false, error: "O scanner não gravou a página; confira se o scanner está ligado." });
        return;
      }
      finish({ ok: true, file });
    });
  });
}
