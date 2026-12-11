/**
 * S-205 — where the UAT runners find Pi on Windows.
 *
 * `execFileSync("npm", …)` throws ENOENT on Windows, where the executable is
 * `npm.cmd` and Node refuses to run a `.cmd` without a shell (CVE-2024-27980).
 * The three runners used to turn that into "Pi não resolvido". This module
 * resolves the package without a shell, in the same order as
 * `web/pi-command.ts`:
 *
 * 1. `import.meta.resolve` from the project;
 * 2. on Windows, `%APPDATA%\npm\node_modules\@earendil-works\pi-coding-agent`;
 * 3. elsewhere, `npm root --global` run with `process.execPath` and npm's own
 *    CLI, falling back to `execFileSync("npm", …)` on POSIX only.
 *
 * The resolution is pure: every side effect (`exists`, `readJson`,
 * `resolveFromProject`, `npmGlobalRoot`) is injected so the tests can describe
 * a Windows machine without one.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";

const PACKAGE_PARTS = ["@earendil-works", "pi-coding-agent"] as const;

export interface PiPackageInfo {
  entry: string;
  version: string;
}

export interface PiPackageSearch {
  /** The package when it was found; absent when every path failed. */
  found?: PiPackageInfo;
  /** Every location tried, in order, whether or not it existed. */
  tried: string[];
}

export interface PiPackageDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  readJson?: (path: string) => unknown;
  /** `import.meta.resolve` from the project, as the entry file or `undefined`. */
  resolveFromProject?: () => string | undefined;
  /** `npm root --global`, already shell-free. Never called on Windows. */
  npmGlobalRoot?: () => string | undefined;
}

function defaultResolveFromProject(): string | undefined {
  try {
    return fileURLToPath(import.meta.resolve(PI_PACKAGE));
  } catch {
    return undefined;
  }
}

function defaultReadJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readVersion(readJson: (path: string) => unknown, packageJson: string): string | undefined {
  try {
    const parsed = readJson(packageJson);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const version = (parsed as { version?: unknown }).version;
    return typeof version === "string" && version.length > 0 ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Node's usual npm CLI location: `<prefix>/lib/node_modules/npm/bin/npm-cli.js`. */
function findNpmCli(exists: (path: string) => boolean): string | undefined {
  const execDir = dirname(process.execPath);
  const prefixes = basename(execDir) === "bin" ? [execDir, dirname(execDir)] : [execDir];
  const candidates = prefixes.map((prefix) => join(prefix, "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  return candidates.find((candidate) => exists(candidate));
}

/**
 * `npm root --global` without a shell. The npm CLI is run through
 * `process.execPath` when it can be located; the bare `npm` fallback is only
 * reachable off Windows, because the Windows branch never asks for it.
 */
function defaultNpmGlobalRoot(exists: (path: string) => boolean): string | undefined {
  const cli = findNpmCli(exists);
  try {
    if (cli !== undefined) {
      return execFileSync(process.execPath, [cli, "root", "--global"], { encoding: "utf8" }).trim();
    }
    return execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}

function globalPackageDir(nodeModulesRoot: string): string {
  return join(nodeModulesRoot, ...PACKAGE_PARTS);
}

function found(packageDir: string, version: string, tried: string[]): PiPackageSearch {
  return { found: { entry: join(packageDir, "dist", "index.js"), version }, tried };
}

/**
 * Resolves Pi from the project, then the Windows APPDATA global install, then
 * (off Windows) the npm global root. Returns the paths tried even on failure so
 * the caller can print an actionable message.
 */
export function resolvePiPackage(deps: PiPackageDeps = {}): PiPackageSearch {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const readJson = deps.readJson ?? defaultReadJson;
  const resolveFromProject = deps.resolveFromProject ?? defaultResolveFromProject;
  const npmGlobalRoot = deps.npmGlobalRoot ?? (() => defaultNpmGlobalRoot(exists));

  const tried: string[] = [];

  // 1. The project's own install.
  const projectEntry = resolveFromProject();
  if (projectEntry === undefined) {
    tried.push(`${PI_PACKAGE} (import.meta.resolve no projeto)`);
  } else {
    const packageJson = join(projectEntry, "..", "..", "package.json");
    tried.push(packageJson);
    const version = readVersion(readJson, packageJson);
    if (version !== undefined) {
      return { found: { entry: projectEntry, version }, tried };
    }
  }

  // 2. On Windows the global install lives under %APPDATA%\npm, like the web.
  // 3. Elsewhere it is whatever `npm root --global` says.
  let globalRoot: string | undefined;
  if (platform === "win32") {
    const appData = env["APPDATA"];
    if (appData !== undefined && appData.length > 0) globalRoot = join(appData, "npm", "node_modules");
  } else {
    try {
      const root = npmGlobalRoot();
      globalRoot = root === undefined || root.trim().length === 0 ? undefined : root.trim();
    } catch {
      globalRoot = undefined;
    }
  }

  if (globalRoot === undefined) {
    tried.push(platform === "win32" ? "%APPDATA%\\npm\\node_modules" : "npm root --global");
    return { tried };
  }

  const packageDir = globalPackageDir(globalRoot);
  tried.push(packageDir);
  const version = readVersion(readJson, join(packageDir, "package.json"));
  return version === undefined ? { tried } : found(packageDir, version, tried);
}

/** The refusal that names every location tried and both ways to fix it. */
export function piPackageMissingMessage(search: PiPackageSearch): string {
  const lines = search.tried.length > 0 ? search.tried.map((path) => `  - ${path}`).join("\n") : "  - (nenhum)";
  return (
    `Pi não resolvido: ${PI_PACKAGE} não foi encontrado. Caminhos tentados:\n${lines}\n` +
    `Instale o Pi globalmente (npm install -g ${PI_PACKAGE}) ou defina LEARNING_OS_PI_BIN ` +
    "com o caminho do script CLI .js do Pi, como no `npm run web`."
  );
}
