/**
 * S-130 — `npm run study` starts Pi's TUI in the example learner workspace.
 *
 * The repository's package is loaded explicitly with `--extension <repo root>`
 * (Pi 1.5.2 accepts a package directory there; skills and prompts come from the
 * `pi` manifest), and the child receives the environment resolved by
 * `launchEnv`: `LEARNING_OS_DATA_DIR` from the environment, then
 * `learnos.local.json`, then the platform default. No shell is involved.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { extensionArgs, type LocalConfig, launchEnv, readLocalConfig } from "./launch.ts";
import { resolvePiCommand } from "./pi-command.ts";

const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const WORKSPACE = join(REPO_ROOT, "examples", "learner-workspace");
const USAGE = "usage: npm run study -- [--data <dir>]";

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

function readPiSettings(): unknown {
  const path = join(WORKSPACE, ".pi", "settings.json");
  if (!existsSync(path)) return undefined;
  try {
    return readJsonFile(path);
  } catch {
    return undefined;
  }
}

/** Only `--data <dir>`/`--data=<dir>` is ours; every other argument is a typo. */
function parseArgs(argv: readonly string[]): { dataDir?: string } {
  const options: { dataDir?: string } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (argument === "--data" || argument.startsWith("--data=")) {
      const value = argument === "--data" ? argv[index + 1] : argument.slice("--data=".length);
      if (argument === "--data") index += 1;
      if (value === undefined || value.trim().length === 0) throw new Error("--data needs a directory");
      options.dataDir = value;
      continue;
    }
    throw new Error(`unknown argument: ${argument}`);
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const local: LocalConfig = readLocalConfig(REPO_ROOT, readNullableFile);
  const withOverride: LocalConfig = options.dataDir === undefined ? local : { ...local, dataDir: options.dataDir };
  const env = launchEnv(process.env, withOverride, process.platform, homedir());
  const command = resolvePiCommand(
    extensionArgs(REPO_ROOT, readPiSettings()),
    env,
    process.platform,
    existsSync,
    readJsonFile,
  );

  const code = await new Promise<number>((resolveExit, reject) => {
    const child = spawn(command.file, command.args, {
      cwd: WORKSPACE,
      env,
      stdio: "inherit",
      shell: false,
    });
    child.once("error", reject);
    child.once("exit", (exitCode) => resolveExit(exitCode ?? 1));
  });
  process.exitCode = code;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "failed to start the study session";
    process.stderr.write(`${message}\n${USAGE}\n`);
    process.exitCode = 1;
  });
}
