/**
 * S-130 — pure resolution for `npm run study` and the web RPC child.
 *
 * Pi 1.5.2 (`pi --help`) says:
 *   `--extension, -e <path>  Load an extension file or builtin:<name>`
 * Its packages documentation adds: "Use `--extension` or `-e` to try a package
 * for one invocation without adding it to settings" and "A directory follows
 * normal package discovery rules." The repository root is therefore passed as
 * `--extension <repo root>`: its `package.json` `pi` manifest contributes the
 * extension, skills and prompts in one flag.
 *
 * Nothing here writes files or spawns processes. Missing configuration is not
 * an error; it only falls back to the platform default.
 */
import { join } from "node:path";

import { resolveDataDir } from "../src/state/data-dir.ts";

export interface LocalConfig {
  dataDir?: string;
  popplerDir?: string;
}

export const LOCAL_CONFIG_FILE = "learnos.local.json";

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** Reads `<repoRoot>/learnos.local.json`; a missing file is `{}`, not an error. */
export function readLocalConfig(repoRoot: string, readFile: (path: string) => string | null): LocalConfig {
  const text = readFile(join(repoRoot, LOCAL_CONFIG_FILE));
  if (text === null) return {};

  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};

  const record = parsed as Record<string, unknown>;
  const config: LocalConfig = {};
  const dataDir = nonEmpty(record["dataDir"]);
  if (dataDir !== undefined) config.dataDir = dataDir;
  const popplerDir = nonEmpty(record["popplerDir"]);
  if (popplerDir !== undefined) config.popplerDir = popplerDir;
  return config;
}

/**
 * The same default `resolveDataDir` uses, including `XDG_DATA_HOME`. The
 * injected `home` keeps the launcher testable without touching the real home;
 * the stores and the launcher can never choose different folders.
 */
function defaultDataDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  const effective: NodeJS.ProcessEnv = { ...env };
  if (platform !== "win32" && nonEmpty(effective["XDG_DATA_HOME"]) === undefined) {
    effective["XDG_DATA_HOME"] = join(home, ".local", "share");
  }
  return resolveDataDir(effective, platform);
}

/**
 * Environment for the Pi child: the caller's environment plus the data dir and,
 * when configured, the Poppler dir. Keys already in the environment are kept
 * untouched; no key variable is ever introduced.
 *
 * Precedence: environment, then `learnos.local.json`, then the platform default.
 */
export function launchEnv(
  env: NodeJS.ProcessEnv,
  local: LocalConfig,
  platform: NodeJS.Platform,
  home: string,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...env };

  const configuredDataDir = nonEmpty(env["LEARNING_OS_DATA_DIR"]);
  const localDataDir = nonEmpty(local.dataDir);
  result["LEARNING_OS_DATA_DIR"] = configuredDataDir ?? localDataDir ?? defaultDataDir(env, platform, home);

  const configuredPopplerDir = nonEmpty(env["LEARNING_OS_POPPLER_DIR"]);
  const localPopplerDir = nonEmpty(local.popplerDir);
  const popplerDir = configuredPopplerDir ?? localPopplerDir;
  if (popplerDir !== undefined) result["LEARNING_OS_POPPLER_DIR"] = popplerDir;

  return result;
}

function normalisedPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

function settingsEntries(settings: unknown): string[] {
  if (typeof settings !== "object" || settings === null) return [];
  const record = settings as Record<string, unknown>;
  const entries: string[] = [];

  for (const key of ["packages", "extensions"] as const) {
    const value = record[key];
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (typeof entry === "string") entries.push(entry);
      else if (typeof entry === "object" && entry !== null) {
        // Pi's object form for a package: { "source": "npm:...", "skills": [] }.
        const source = (entry as { source?: unknown }).source;
        if (typeof source === "string") entries.push(source);
      }
    }
  }

  return entries;
}

/** The repo is configured when a package or extension entry is the repo or lives inside it. */
function listsRepo(settings: unknown, repoRoot: string): boolean {
  const root = normalisedPath(repoRoot);
  if (root.length === 0) return false;
  return settingsEntries(settings).some((entry) => {
    const candidate = normalisedPath(entry);
    return candidate === root || candidate.startsWith(`${root}/`);
  });
}

/** `["--extension", repoRoot]` unless Pi's settings already load this repository. */
export function extensionArgs(repoRoot: string, piSettings: unknown): string[] {
  return listsRepo(piSettings, repoRoot) ? [] : ["--extension", repoRoot];
}
