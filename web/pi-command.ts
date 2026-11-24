/**
 * S-118 — where to find Pi and how to launch it, without a shell.
 *
 * On Windows an npm global install exposes `pi.cmd`, which Node refuses to
 * spawn unless `shell: true` (CVE-2024-27980). The safe route is to run the
 * package's JavaScript CLI with the current Node: `process.execPath <cli.js>`.
 * This module is pure: `exists` and `readJson` are injected so the resolution
 * can be tested without a real install.
 */
import { basename, dirname, extname, join } from "node:path";

export interface PiCommand {
  file: string;
  args: string[];
}

const PACKAGE_PARTS = ["@earendil-works", "pi-coding-agent"] as const;

function packageJsonPath(nodeModules: string): string {
  return join(nodeModules, ...PACKAGE_PARTS, "package.json");
}

/** Reads the package's `bin` entry: a string, or the `pi` key, or the first string. */
function binScript(pkg: unknown): string | undefined {
  if (typeof pkg !== "object" || pkg === null) return undefined;
  const bin = (pkg as { bin?: unknown }).bin;
  if (typeof bin === "string") return bin;
  if (typeof bin !== "object" || bin === null) return undefined;
  const entries = bin as Record<string, unknown>;
  const preferred = entries["pi"];
  if (typeof preferred === "string") return preferred;
  for (const value of Object.values(entries)) {
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** `node_modules` roots to search before the global npm root: cwd, then its parents. */
function localNodeModules(cwd: string): string[] {
  const roots: string[] = [];
  let current = cwd;
  for (;;) {
    roots.push(join(current, "node_modules"));
    const parent = dirname(current);
    if (parent === current) return roots;
    current = parent;
  }
}

/**
 * Global npm `node_modules` roots. Windows keeps them under `%APPDATA%\npm`;
 * elsewhere they live in `<prefix>/lib/node_modules`, the prefix coming from
 * `npm_config_prefix` or from Node's install location.
 */
function globalNodeModules(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    const appData = env["APPDATA"];
    return appData === undefined || appData.length === 0 ? [] : [join(appData, "npm", "node_modules")];
  }

  const configured = env["npm_config_prefix"] ?? env["NPM_CONFIG_PREFIX"];
  if (configured !== undefined && configured.length > 0) return [join(configured, "lib", "node_modules")];

  // `process.execPath` is usually `<prefix>/bin/node`; keep both readings so a
  // Node in `/usr/local/bin` still finds `/usr/local/lib/node_modules`.
  const execDir = dirname(process.execPath);
  const prefixes = basename(execDir) === "bin" ? [execDir, dirname(execDir)] : [execDir];
  return [...new Set(prefixes)].map((prefix) => join(prefix, "lib", "node_modules"));
}

function findInstalledCli(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
  readJson: (path: string) => unknown,
): string | undefined {
  const roots = [...localNodeModules(process.cwd()), ...globalNodeModules(env, platform)];
  for (const root of roots) {
    const manifest = packageJsonPath(root);
    if (!exists(manifest)) continue;
    let pkg: unknown;
    try {
      pkg = readJson(manifest);
    } catch {
      continue;
    }
    const script = binScript(pkg);
    if (script !== undefined) return join(dirname(manifest), script);
  }
  return undefined;
}

/**
 * 1. `LEARNING_OS_PI_BIN` ending in `.js`/`.mjs` → run it with `process.execPath`.
 * 2. `LEARNING_OS_PI_BIN` ending in `.cmd`/`.bat` → refused: no shell, ask for the `.js`.
 * 3. Any other `LEARNING_OS_PI_BIN` → spawned as-is (unchanged behaviour; tests use this).
 * 4. Unset → the installed package's `bin` script, local `node_modules` first,
 *    then the global npm root, run with `process.execPath`.
 */
export function resolvePiCommand(
  rpcArgs: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
  readJson: (path: string) => unknown,
): PiCommand {
  const configured = env["LEARNING_OS_PI_BIN"];
  if (configured !== undefined && configured.length > 0) {
    const extension = extname(configured).toLowerCase();
    if (extension === ".js" || extension === ".mjs") {
      return { file: process.execPath, args: [configured, ...rpcArgs] };
    }
    if (extension === ".cmd" || extension === ".bat") {
      throw new Error(
        `LEARNING_OS_PI_BIN aponta para "${configured}", um atalho ${extension} que o Node não executa sem shell. ` +
          "Aponte para o script CLI .js do Pi, por exemplo " +
          "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js.",
      );
    }
    return { file: configured, args: [...rpcArgs] };
  }

  const script = findInstalledCli(env, platform, exists, readJson);
  if (script === undefined) {
    throw new Error(
      "Não encontrei o Pi. Instale @earendil-works/pi-coding-agent ou defina LEARNING_OS_PI_BIN " +
        "com o caminho do script CLI .js.",
    );
  }
  return { file: process.execPath, args: [script, ...rpcArgs] };
}
