/**
 * S-36 — `npm run uat:auto`.
 *
 * Runs the automatable UAT steps in the real Pi with the stub model, in
 * throwaway directories, and turns the evidence into `UAT_RESULTADOS.{md,json}`.
 * No API call, no token spent: the model is always the scripted stub of
 * `tests/runtime/stub-model.ts`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { makeIsolatedDirs } from "./isolation.ts";
import { redact } from "./redact.ts";
import { generateReport, parseTap, reportExitCode, type UatReport } from "./report.ts";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

interface PiPackageInfo {
  entry: string;
  version: string;
}

function readPackageVersion(packageJson: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(packageJson, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

/** Pi is resolvable from the project, or from the global install used by the Docker image. */
export function resolvePiPackage(): PiPackageInfo | undefined {
  try {
    const entry = fileURLToPath(import.meta.resolve(PI_PACKAGE));
    const version = readPackageVersion(join(entry, "..", "..", "package.json"));
    if (version) return { entry, version };
  } catch {
    // Fall through to the global install.
  }

  try {
    const globalRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
    const packageDir = join(globalRoot, "@earendil-works", "pi-coding-agent");
    const version = readPackageVersion(join(packageDir, "package.json"));
    if (version) return { entry: join(packageDir, "dist", "index.js"), version };
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * System variables the child needs to start Node, resolve executables and find a
 * temp dir on Windows and Linux. Matched case-insensitively (Windows spells `Path`).
 * Nothing here is a credential. `NODE_OPTIONS` is deliberately absent: the runtime
 * tests need no extra Node flags, and it can carry `--require`/`--import` hooks.
 */
const SYSTEM_ENV_ALLOWLIST: readonly string[] = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "APPDATA",
  "LANG",
  "LC_ALL",
  "TZ",
  "TERM",
  "CI",
];

/** Defence in depth: even an allow-listed name never carries a credential. */
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^GH_|^GITHUB_/i;

export interface ChildEnvDirs {
  dataDir: string;
  agentDir: string;
  evidenceDir: string;
}

/**
 * The only environment the stub-model test process receives: the allow-listed
 * system variables plus the four the runner sets itself. GitHub tokens, provider
 * keys and every other variable of the parent are dropped.
 */
export function buildChildEnv(parent: NodeJS.ProcessEnv, dirs: ChildEnvDirs): NodeJS.ProcessEnv {
  const allowed = new Set(SYSTEM_ENV_ALLOWLIST);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (!allowed.has(name.toUpperCase()) || CREDENTIAL_NAME.test(name)) continue;
    env[name] = value;
  }
  return Object.assign(env, {
    LEARNING_OS_RUNTIME_TESTS: "1",
    LEARNING_OS_DATA_DIR: dirs.dataDir,
    PI_CODING_AGENT_DIR: dirs.agentDir,
    LEARNING_OS_UAT_EVIDENCE: dirs.evidenceDir,
  });
}

function gitCommit(cwd: string, env: NodeJS.ProcessEnv = process.env): { commit: string; dirty: boolean } {
  // Outside a Git checkout (an archive copied into a container) the caller passes the SHA in LEARNOS_UAT_COMMIT.
  const fallback = env["LEARNOS_UAT_COMMIT"]?.trim();
  const quiet = { cwd, encoding: "utf8" as const, stdio: ["ignore", "pipe", "ignore"] as ["ignore", "pipe", "ignore"] };
  try {
    const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], quiet).trim();
    const status = execFileSync("git", ["status", "--porcelain"], quiet).trim();
    return { commit: commit || fallback || "unknown", dirty: status.length > 0 };
  } catch {
    return { commit: fallback || "unknown", dirty: false };
  }
}

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function writeMeta(path: string, meta: Record<string, unknown>): void {
  writeFileSync(path, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

function baseMeta(cwd: string, piVersion: string, startedAt: string): Record<string, unknown> {
  const git = gitCommit(cwd);
  return {
    commit: git.dirty ? `${git.commit}-dirty` : git.commit,
    piVersion,
    node: process.version,
    os: `${platform()} ${release()} ${arch()}`,
    model: "stub",
    startedAt,
    endedAt: null,
  };
}

function copyEvidence(source: string, destination: string): void {
  if (existsSync(source)) cpSync(source, destination, { recursive: true });
  else mkdirSync(destination, { recursive: true });
}

function blockedRun(reason: string): number {
  const cwd = process.cwd();
  const startedAt = new Date();
  const resultsDir = join(cwd, "uat-results", timestamp(startedAt));
  mkdirSync(join(resultsDir, "evidence"), { recursive: true });
  const git = gitCommit(cwd);
  const meta = {
    commit: git.dirty ? `${git.commit}-dirty` : git.commit,
    piVersion: null,
    node: process.version,
    os: `${platform()} ${release()} ${arch()}`,
    model: "stub",
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    blockedReason: reason,
  };
  writeMeta(join(resultsDir, "meta.json"), meta);
  writeFileSync(join(resultsDir, "tap.txt"), "", "utf8");
  writeFileSync(join(resultsDir, "run.log"), `${redact(reason, process.env)}\n`, "utf8");
  const report = generateReport({ dir: resultsDir });
  printSummary(report, null, join(resultsDir, "tap.txt"));
  return 2;
}

/**
 * The process exit code of `uat:auto`. A test process that did not exit 0 (a crash,
 * a signal, a failure outside any mapped test) fails the run even when every mapped
 * test in the TAP passed; otherwise the report decides.
 */
export function resolveExitCode(childStatus: number | null, report: UatReport): number {
  if (childStatus !== 0) return 1;
  return reportExitCode(report);
}

/**
 * The one-line verdict. It never says "sem falhas" when the test subprocess
 * failed: a failed or cancelled test outside every UAT scenario (an acceptance
 * test of a later spec) still makes the run fail, and is named here.
 */
export function summaryLine(report: UatReport, childStatus: number | null, tap: ReadonlyMap<string, string>): string {
  const failed = report.scenarios.filter((scenario) => scenario.status === "falhou" || scenario.status === "bloqueado");
  const notPassed = [...tap].filter(([, status]) => status !== "passed");
  const broken = notPassed.map(([name, status]) => `${name} (${status})`);
  const verdict =
    failed.length > 0
      ? `${failed.length} cenário(s) falhou/bloqueou`
      : childStatus === 0
        ? "UAT automática sem falhas"
        : "UAT automática NÃO aprovada";
  const childNote =
    childStatus === 0
      ? ""
      : `; subprocesso de testes terminou com ${childStatus === null ? "sinal/erro" : `código ${childStatus}`}`;
  const brokenNote = broken.length > 0 ? `; testes não aprovados: ${broken.slice(0, 10).join("; ")}` : "";
  return `${verdict}${childNote}${brokenNote}; UAT humana: ${report.humanOverall}.`;
}

function printSummary(report: UatReport, childStatus: number | null, tapPath: string): void {
  const tap = existsSync(tapPath) ? parseTap(readFileSync(tapPath, "utf8")) : new Map<string, string>();
  process.stdout.write(`${summaryLine(report, childStatus, tap)}\n`);
}

export async function main(): Promise<number> {
  const cwd = process.cwd();
  const pi = resolvePiPackage();
  if (!pi) {
    return blockedRun(
      `Pi não resolvido (${PI_PACKAGE} ausente no projeto e no global); a UAT automática não pode iniciar.`,
    );
  }

  const startedAt = new Date();
  const dirs = makeIsolatedDirs(process.env);
  const evidenceDir = join(dirs.root, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  const tapPath = join(dirs.root, "tap.txt");
  const runLogPath = join(dirs.root, "run.log");

  const childEnv = buildChildEnv(process.env, {
    dataDir: dirs.dataDir,
    agentDir: dirs.agentDir,
    evidenceDir,
  });

  const args = [
    "--import",
    "tsx",
    "--test",
    "--test-reporter=tap",
    `--test-reporter-destination=${tapPath}`,
    "tests/runtime/**/*.test.ts",
    "tests/uat/**/*.test.ts",
  ];

  const child = spawnSync(process.execPath, args, {
    cwd,
    env: childEnv,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });

  const log = `${child.stdout ?? ""}${child.stderr ?? ""}`;
  writeFileSync(runLogPath, `${redact(`# uat:auto\n$ node ${args.join(" ")}\n\n${log}`, process.env)}\n`, "utf8");

  const meta = {
    ...baseMeta(cwd, pi.version, startedAt.toISOString()),
    endedAt: new Date().toISOString(),
    exitCode: child.status ?? 1,
  };
  writeMeta(join(dirs.root, "meta.json"), meta);

  const resultsDir = join(cwd, "uat-results", timestamp(startedAt));
  mkdirSync(resultsDir, { recursive: true });
  cpSync(tapPath, join(resultsDir, "tap.txt"));
  cpSync(runLogPath, join(resultsDir, "run.log"));
  cpSync(join(dirs.root, "meta.json"), join(resultsDir, "meta.json"));
  copyEvidence(evidenceDir, join(resultsDir, "evidence"));

  rmSync(dirs.root, { recursive: true, force: true });

  const report = generateReport({ dir: resultsDir });
  printSummary(report, child.status, join(resultsDir, "tap.txt"));
  return resolveExitCode(child.status, report);
}

const ENTRY = resolve(process.argv[1] ?? "");
if (ENTRY === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
