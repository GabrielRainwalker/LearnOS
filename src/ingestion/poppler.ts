/**
 * Poppler adapter (S-59, decision D1).
 *
 * The PDF text layer comes from `pdftotext`; no npm dependency and no call to
 * Poppler from `src/core` or `src/state`. `LEARNING_OS_POPPLER_DIR` points at
 * a directory that holds the executables (needed on Windows without PATH
 * changes); otherwise the tool is looked up on PATH.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export type PopplerTool = "pdftotext" | "pdfimages" | "pdfinfo";

const POPPLER_DIR_ENV = "LEARNING_OS_POPPLER_DIR";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Poppler is a host prerequisite; the message tells the learner how to install it. */
export class PopplerMissingError extends Error {
  constructor(
    readonly tool: PopplerTool,
    detail?: string,
  ) {
    super(
      `Poppler não encontrado: não consegui executar '${tool}'. ` +
        "Instale poppler-utils (Linux) ou Poppler (macOS/Windows) e, se preciso, " +
        `defina ${POPPLER_DIR_ENV}.${detail ? ` (${detail})` : ""}`,
    );
    this.name = "PopplerMissingError";
  }
}

/**
 * `<LEARNING_OS_POPPLER_DIR>/<tool>[.exe]` when the variable is set, otherwise
 * the bare tool name on PATH. Refuses early when the configured directory does
 * not contain the executable.
 */
export function popplerTool(tool: PopplerTool): string {
  const configured = process.env[POPPLER_DIR_ENV]?.trim();
  if (!configured) return tool;
  const executable = process.platform === "win32" ? `${tool}.exe` : tool;
  const candidate = join(configured, executable);
  if (!existsSync(candidate)) {
    throw new PopplerMissingError(tool, `${candidate} não existe`);
  }
  return candidate;
}

/** Runs `pdftotext -layout -enc UTF-8 <pdf> -` and returns its stdout. */
export function pdfToText(pdfPath: string): string {
  const tool = popplerTool("pdftotext");
  const result = spawnSync(tool, ["-layout", "-enc", "UTF-8", pdfPath, "-"], {
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT_BYTES,
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EACCES") {
      throw new PopplerMissingError("pdftotext", result.error.message);
    }
    throw new Error(`Falha ao executar pdftotext: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim();
    throw new Error(`pdftotext falhou ao ler '${pdfPath}'${stderr ? `: ${stderr}` : ""}`);
  }
  return result.stdout;
}
