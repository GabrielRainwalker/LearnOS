/**
 * Where learner data lives on disk.
 *
 * Precedence: LEARNING_OS_DATA_DIR, then the platform default. This module
 * resolves a path only; creating directories is the caller's job.
 */
import { homedir } from "node:os";
import { join } from "node:path";

/** The subset of `process.env` that matters, injectable for tests. */
export type DataDirEnv = Readonly<Record<string, string | undefined>>;

export function resolveDataDir(env: DataDirEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const configured = env["LEARNING_OS_DATA_DIR"]?.trim();
  if (configured) return configured;

  if (platform === "win32") {
    const localAppData = env["LOCALAPPDATA"]?.trim();
    if (localAppData) return join(localAppData, "LearnOS");
  }

  const xdg = env["XDG_DATA_HOME"]?.trim();
  if (xdg) return join(xdg, "learnos");

  return join(homedir(), ".local", "share", "learnos");
}
