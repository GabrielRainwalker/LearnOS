#!/usr/bin/env -S node --import tsx
/**
 * Learning_OS spec scheduler — deterministic queue runner for the OpenCode agents.
 *
 *   npm run queue -- run [S-xx ...] [--workers N] [--no-merge] [--dry-run]
 *   npm run queue -- status
 *   npm run queue -- plan [--workers N]  # print the waves the queue would run (read-only)
 *   npm run queue -- clean [S-xx]      # remove worker clones/state (all, or one spec) and stale containers
 *   npm run queue -- reopen S-xx --notes <file>  # review notes back to the coder (keeps worker + PR)
 *
 * Policy (2026-11-10/11): full autonomy into `develop`; `main` is never touched. Merge only after every
 * required CI check succeeded on the exact commit — absence of CI is never approval (ADR-013).
 *
 * Each spec is a persistent state machine (`.opencode/state/specs/S-xx.json`) over its own clone
 * (`.workers/s-xx`):
 *
 *   coding ──gate ok + checkpoint commit──▶ gated ──reviewer PASS──▶ reviewed
 *     ▲                                       │                        │ sync with develop (rebase; integrator on conflict)
 *     └──────── gate/reviewer failed ─────────┘                        │ safety scan → publish (trusted shipper)
 *                                                                      ▼
 *                       merged ◀── required CI green + not behind ── published
 *
 * Recovery by category (scripts/pipeline/policy.ts):
 *   automatic  closed PR → new PR · branch behind without conflict → rebase + gate · interruption → resume
 *              from the last persisted phase · transient network → backoff · CI stuck → cancel/re-run/retrigger
 *   assisted   conflicts / unexpected remote commits / tests failing after integration or in CI →
 *              integrator or tester (no credentials) → gate → reviewer again
 *   human      credential leak, risk of losing commits, permission/infra change, CI absent, destructive diff
 *              → status blocked (or review when only the merge needs a human), reason in S-xx-blocked.txt
 *
 * Publishing/merge failures NEVER send the spec back to the coder. Only gate/reviewer failures do.
 * Node built-ins only (+ tsx on the host). Works from PowerShell and Git Bash.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  backoffMs,
  classifyGateFailure,
  conformanceFindings,
  countTestCases,
  GATE_INSTALL_FAILED,
  isAgentKilled,
  isRateLimited,
  isTransient,
  lostPaths,
  type PlannedSpec,
  parseNameStatus,
  parseSpecContract,
  planWaves,
  prePublish,
  type SpecContract,
  sharedPaths,
  skippedAcceptance,
  statusFor,
  type Verdict,
} from "./pipeline/policy.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKERS_DIR = join(ROOT, ".workers");
/**
 * Clean clone of origin/develop that owns queue status while publishing (GH_TOKEN set). Status commits
 * are made there, never in the human's checkout, so drafts in ROOT are never pushed (audit A-14).
 */
const STATUS_DIR = join(WORKERS_DIR, ".status");
/** When set (owner/name), every git remote and API call must target exactly this repository. */
const EXPECTED_REPO = process.env["LEARNOS_EXPECTED_REPO"] ?? "";
/** Env vars forwarded to the shipper container when set (test tuning, repository guard, API base). */
const SHIPPER_ENV = [
  "LEARNOS_EXPECTED_REPO",
  "LEARNOS_GITHUB_API",
  "LEARNOS_CI_TIMEOUT_MS",
  "LEARNOS_CI_STALL_MS",
  "LEARNOS_CI_POLL_MS",
];
/** Env vars forwarded to agent containers when set (deterministic fake agents in pipeline tests). */
const AGENT_ENV = ["LEARNOS_FAKE_PLAN", "LEARNOS_FAKE_LOG"];
const TRUSTED_DIR = join(WORKERS_DIR, ".trusted");
/**
 * What the shipper actually mounts at /trusted: only the publisher's own files, copied from the trusted
 * snapshot, with a package.json of its own. The shipper must not depend on any other file of develop —
 * a broken package.json there once made every publish and status push fail (pipeline simulator, L22).
 */
const TRUSTED_BIN = join(WORKERS_DIR, ".trusted-bin");
const TRUSTED_FILES = ["scripts/ship.ts", "scripts/pipeline/policy.ts", ".github/required-checks.txt"];
const LOCK_FILE = join(WORKERS_DIR, ".scheduler.lock");
const STATE_DIR = join(ROOT, ".opencode", "state", "specs");
const LOG_DIR = join(ROOT, ".opencode", "state", "logs");
const IMAGE = process.env["LEARNOS_IMAGE"] ?? "learnos-sandbox:latest";
const BASE_BRANCH = "develop";
const MAX_RETRIES = Number(process.env["LEARNOS_MAX_RETRIES"] ?? 1);
const ESCALATE = process.env["LEARNOS_ESCALATE"] !== "0";
const MAX_CODER_RUNS = MAX_RETRIES + 1 + (ESCALATE ? 1 : 0);
const MAX_ASSISTED = Number(process.env["LEARNOS_MAX_ASSISTED"] ?? 2);
const MAX_AUTOMATIC = Number(process.env["LEARNOS_MAX_AUTOMATIC"] ?? 6);
const MAX_CI_RETRIGGERS = 2;
const STEP_TIMEOUT_S = Number(process.env["OC_TIMEOUT"] ?? 2700);
const SHIP_TIMEOUT_S = Number(process.env["LEARNOS_SHIP_TIMEOUT_S"] ?? 3600);
const RATE_BACKOFF_MS = Number(process.env["LEARNOS_BACKOFF_MS"] ?? 90_000);
const AUTOMATIC_BACKOFF_MS = Number(process.env["LEARNOS_AUTOMATIC_BACKOFF_MS"] ?? 15_000);
const AGENT_VOLUMES = [
  "learnos-opencode-config:/home/agent/.config/opencode",
  "learnos-opencode-data:/home/agent/.local/share/opencode",
  "learnos-opencode-state:/home/agent/.local/state/opencode",
  "learnos-opencode-cache:/home/agent/.cache/opencode",
  "learnos-pi:/home/agent/.pi",
  "learnos-npm:/home/agent/.npm",
];

type Status = "pending" | "running" | "paused" | "review" | "done" | "blocked" | "superseded";
interface Spec {
  id: string;
  title: string;
  status: Status;
  deps: string[];
  autoMerge: boolean;
}

type Phase = "coding" | "gated" | "reviewed" | "published" | "merged";
interface SpecState {
  id: string;
  phase: Phase;
  branch: string;
  coderRuns: number;
  assisted: number;
  automatic: number;
  ciRetriggers: number;
  feedback: string;
  /** Paths the spec changed when the reviewer passed (lost-work check after integrations). */
  touched: string[];
  pushedSha: string | null;
  pr: number | null;
  requiresHumanMerge: Verdict | null;
  /** The coder finished but its output has not been judged by the gate yet (resume runs only the gate). */
  gatePending?: boolean;
  history: Array<{ at: string; phase: Phase; event: string }>;
}

type Outcome = { status: Status; verdict?: Verdict };

// ---------------------------------------------------------------------------
// Queue file
// ---------------------------------------------------------------------------

const publishing = (): boolean => Boolean(process.env["GH_TOKEN"]);

/** Where docs/specs is read and written: the status clone while publishing, the human's checkout otherwise. */
function specsRoot(): string {
  return publishing() && existsSync(join(STATUS_DIR, ".git")) ? STATUS_DIR : ROOT;
}

function queueFile(): string {
  return join(specsRoot(), "docs", "specs", "QUEUE.md");
}

/** Last status this run wrote per spec, re-applied if the status clone had to be reset. */
const writtenStatus = new Map<string, { status: Status; note: string | undefined }>();

let statusLock: Promise<void> = Promise.resolve();

/**
 * One status lane for the process: `refresh → write → push` sequences on STATUS_DIR run one at a
 * time, so a second worker cannot stash, rebase or checkout the status clone in the middle of
 * another worker's push (S-254).
 */
export function withStatusLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = statusLock.then(fn, fn);
  statusLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface StatusSequenceOps {
  refresh: () => void;
  write: () => void;
  push: () => Promise<boolean>;
}

/** A locked refresh → write → push sequence on the status clone. */
export function runStatusSequence(ops: StatusSequenceOps): Promise<boolean> {
  return withStatusLock(async () => {
    ops.refresh();
    ops.write();
    return await ops.push();
  });
}

export interface StatusPushResult {
  ok: boolean;
  out: string;
}

/** Lock-file or non-fast-forward failures can be healed by refreshing the status clone and retrying. */
export function isRetryableStatusPushFailure(out: string): boolean {
  return /index\.lock|HEAD\.lock|non-fast-forward|! \[rejected\]/i.test(out);
}

/**
 * Retries a status push that failed on a lock file or a non-fast-forward, up to 3 times, with a
 * fresh refresh before each retry. Any other failure keeps today's warning.
 */
export async function pushStatusWithRetry(ops: {
  push: () => Promise<StatusPushResult>;
  refresh: () => void;
  warn: (message: string) => void;
}): Promise<boolean> {
  let result = await ops.push();
  for (let retry = 0; !result.ok && retry < 3 && isRetryableStatusPushFailure(result.out); retry++) {
    ops.refresh();
    result = await ops.push();
  }
  if (!result.ok) ops.warn(`warn: could not push queue status:\n${result.out.slice(-600)}`);
  return result.ok;
}

export interface StatusCatchUpResult {
  ok: boolean;
  missing: string[];
}

/** Locked refresh + push at the end of the run; on failure lists specs whose status did not reach develop. */
export function catchUpStatus(ops: {
  refresh: () => void;
  push: () => Promise<boolean>;
  written: ReadonlyMap<string, { status: Status }>;
  onDevelop: () => ReadonlyMap<string, Status>;
}): Promise<StatusCatchUpResult> {
  return withStatusLock(async () => {
    ops.refresh();
    const ok = await ops.push();
    if (ok) return { ok, missing: [] };
    const onDevelop = ops.onDevelop();
    const missing = [...ops.written].filter(([id, written]) => onDevelop.get(id) !== written.status).map(([id]) => id);
    return { ok, missing };
  });
}

function refreshStatusRepo(): void {
  if (!publishing()) return;
  if (!existsSync(join(STATUS_DIR, ".git"))) {
    rmSync(STATUS_DIR, { recursive: true, force: true });
    mkdirSync(WORKERS_DIR, { recursive: true });
    must(sh("git", ["clone", "-q", ...LF_CLONE, "--no-local", ROOT, STATUS_DIR]), "clone status repo");
    must(sh("git", ["remote", "set-url", "origin", originUrl()], STATUS_DIR), "status set-url");
  }
  must(fetchDevelop(STATUS_DIR, "refs/remotes/origin/develop"), "status fetch");
  const dirty = sh("git", ["status", "--porcelain"], STATUS_DIR).out !== "";
  const ahead = sh("git", ["rev-list", "--count", "origin/develop..HEAD"], STATUS_DIR).out.trim();
  if (!dirty && (ahead === "0" || ahead === "")) {
    must(sh("git", ["checkout", "-q", "-B", BASE_BRANCH, "origin/develop"], STATUS_DIR), "status checkout");
    return;
  }
  // Unpushed status (push failed earlier): keep it by rebasing; on conflict start clean and re-apply.
  if (dirty) sh("git", ["stash", "-q"], STATUS_DIR);
  const rb = sh("git", ["rebase", "-q", "origin/develop"], STATUS_DIR);
  if (rb.code !== 0) {
    sh("git", ["rebase", "--abort"], STATUS_DIR);
    must(sh("git", ["checkout", "-q", "-f", "-B", BASE_BRANCH, "origin/develop"], STATUS_DIR), "status reset");
  }
  sh("git", ["stash", "drop", "-q"], STATUS_DIR);
  for (const [id, w] of writtenStatus) {
    if (parseQueue().find((s) => s.id === id)?.status !== w.status) writeStatus(id, w.status, w.note);
  }
}

function parseQueue(): Spec[] {
  return parseQueueText(readFileSync(queueFile(), "utf8"));
}

/** The queue table as text, so `reopen` can read a fixture root and the real queue alike. */
function parseQueueText(text: string): Spec[] {
  const specs: Spec[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\|\s*(S-\d+)\s*\|\s*(.*?)\s*\|\s*(\w+)\s*\|\s*(.*?)\s*\|\s*(true|false)\s*\|\s*$/);
    if (!m) continue;
    const depsCell = m[4]!.trim();
    const deps =
      depsCell === "—" || depsCell === "-"
        ? []
        : depsCell
            .split(",")
            .map((d) => d.trim())
            .filter(Boolean);
    specs.push({ id: m[1]!, title: m[2]!, status: m[3] as Status, deps, autoMerge: m[5] === "true" });
  }
  return specs;
}

function setStatus(id: string, status: Status, note?: string): void {
  writtenStatus.set(id, { status, note });
  writeStatus(id, status, note);
}

function writeStatus(id: string, status: Status, note?: string): void {
  const lines = readFileSync(queueFile(), "utf8").split(/\r?\n/);
  const idx = lines.findIndex((l) => l.startsWith(`| ${id} `));
  if (idx < 0) throw new Error(`spec ${id} not in QUEUE.md`);
  const cells = lines[idx]!.split("|");
  cells[3] = ` ${status} `;
  lines[idx] = cells.join("|");
  writeFileSync(queueFile(), lines.join("\n"));
  const specFile = join(specsRoot(), "docs", "specs", `${id}.md`);
  if (existsSync(specFile)) {
    writeFileSync(
      specFile,
      readFileSync(specFile, "utf8").replace(/^status:.*$/m, `status: ${status}${note ? ` — ${note}` : ""}`),
    );
  }
}

/** pending with deps done, plus resumable work (running = interrupted, paused = automatic recovery exhausted). */
function eligible(specs: Spec[], only: Set<string> | null): Spec[] {
  const done = new Set(specs.filter((s) => s.status === "done").map((s) => s.id));
  return specs.filter((s) => {
    if (only && !only.has(s.id)) return false;
    if (s.status === "running" || s.status === "paused") return true;
    return s.status === "pending" && s.deps.every((d) => done.has(d));
  });
}

/** The spec as the worker sees it (its clone of develop), falling back to the queue root. */
function readSpec(id: string, dir?: string): string {
  for (const base of [dir, specsRoot()]) {
    if (!base) continue;
    const file = join(base, "docs", "specs", `${id}.md`);
    if (existsSync(file)) return readFileSync(file, "utf8");
  }
  return "";
}

function specFiles(id: string, dir?: string): string[] {
  return contractOf(id, dir).listedFiles;
}

/** The spec contract (Files touched, acceptance tests) as the dispatcher sees it. */
function contractOf(id: string, dir?: string): SpecContract {
  return parseSpecContract(readSpec(id, dir));
}

function touchesDeps(id: string, dir?: string): boolean {
  const files = specFiles(id, dir);
  return files.includes("package.json") || files.includes("package-lock.json");
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function statePath(id: string): string {
  return join(STATE_DIR, `${id}.json`);
}

function statePathIn(root: string, id: string): string {
  return join(root, ".opencode", "state", "specs", `${id}.json`);
}

function loadState(id: string): SpecState | null {
  return loadStateIn(ROOT, id);
}

function loadStateIn(root: string, id: string): SpecState | null {
  const p = statePathIn(root, id);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as SpecState) : null;
}

function saveState(st: SpecState, event: string, root = ROOT): void {
  st.history.push({ at: new Date().toISOString(), phase: st.phase, event });
  if (st.history.length > 200) st.history = st.history.slice(-200);
  mkdirSync(join(root, ".opencode", "state", "specs"), { recursive: true });
  // Write-then-rename: a straight write onto the file truncates it first, so a scheduler interrupted
  // inside that window leaves an empty (unparseable) state and the next run restarts the spec from
  // scratch even though its branch and PR already exist (S-214, found by the pipeline simulator).
  const p = statePathIn(root, st.id);
  const tmp = `${p}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(st, null, 2));
    renameSync(tmp, p);
  } finally {
    rmSync(tmp, { force: true });
  }
  // Simulator only: leave exactly after this phase is on disk, the same way a SIGTERM kill would.
  // LEARNOS_SIM_STATE is set by the pipeline simulator's worlds and never in a real run, so this
  // cannot fire outside scripts/pipeline-sim (S-214: the kill race cannot be won from outside).
  const exitAfter = process.env["LEARNOS_SIM_EXIT_AFTER"];
  if (exitAfter && process.env["LEARNOS_SIM_STATE"] && st.phase === exitAfter) {
    process.exit(143);
  }
}

function newState(spec: Spec): SpecState {
  return {
    id: spec.id,
    phase: "coding",
    branch: `feature/${spec.id.toLowerCase()}`,
    coderRuns: 0,
    assisted: 0,
    automatic: 0,
    ciRetriggers: 0,
    feedback: "",
    touched: [],
    pushedSha: null,
    pr: null,
    requiresHumanMerge: null,
    history: [],
  };
}

/**
 * Drops everything a finished spec owned. Called only once `done` is on develop: deleting the state any
 * earlier is what let a merged spec look new after an interruption (S-66).
 */
function finalizeDone(id: string): void {
  rmSync(join(WORKERS_DIR, id.toLowerCase()), { recursive: true, force: true });
  rmSync(statePath(id), { force: true });
  rmSync(join(LOG_DIR, `${id}-blocked.txt`), { force: true });
}

// ---------------------------------------------------------------------------
// Processes
// ---------------------------------------------------------------------------

interface RunResult {
  code: number;
  out: string;
  timedOut: boolean;
  /** Agent runs only: the container was killed or died before the model ran (infrastructure). */
  killed?: boolean;
}

function sh(cmd: string, args: string[], cwd = ROOT): RunResult {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), timedOut: false };
}

function must(r: RunResult, what: string): string {
  if (r.code !== 0) throw new Error(`${what} failed (${r.code}):\n${r.out}`);
  return r.out;
}

const liveContainers = new Set<string>();
/** `docker run` client processes in flight; killed on SIGINT/SIGTERM before their containers are removed. */
const liveChildren = new Set<ReturnType<typeof spawn>>();

function runAsync(
  cmd: string,
  args: string[],
  log: string,
  timeoutS: number,
  onTimeout: () => void,
): Promise<RunResult> {
  return new Promise((res) => {
    const child = spawn(cmd, args, { cwd: ROOT });
    liveChildren.add(child);
    let out = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      onTimeout();
      child.kill("SIGKILL");
    }, timeoutS * 1000);
    const sink = (chunk: Buffer) => {
      const t = chunk.toString();
      out += t;
      appendFileSync(log, t);
    };
    child.stdout.on("data", sink);
    child.stderr.on("data", sink);
    child.on("close", (code) => {
      clearTimeout(timer);
      liveChildren.delete(child);
      res({ code: code ?? 1, out, timedOut });
    });
  });
}

function dockerRm(name: string): void {
  spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}

function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

async function container(
  name: string,
  workDir: string,
  command: string,
  log: string,
  opts: { creds?: boolean; volumes?: boolean; timeoutS?: number } = {},
): Promise<RunResult> {
  dockerRm(name);
  const args = ["run", "--rm", "--name", name, "-v", `${workDir}:/work`, "-w", "/work"];
  for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) {
    args.push("-e", `${k}=${process.env[k] ?? (k.endsWith("NAME") ? "learnos-agent" : "agent@learnos.local")}`);
  }
  if (opts.creds) {
    if (!process.env["GH_TOKEN"]) throw new Error("GH_TOKEN is not set; the shipper cannot publish");
    // The shipper runs the TRUSTED pipeline code (origin/develop snapshot, read-only), never the branch's own scripts.
    args.push("-e", "GH_TOKEN", "-e", "LEARNOS_TRUSTED=/trusted", "-v", `${TRUSTED_BIN}:/trusted:ro`);
    for (const k of SHIPPER_ENV) if (process.env[k]) args.push("-e", k);
  } else {
    for (const k of AGENT_ENV) if (process.env[k]) args.push("-e", k);
  }
  if (opts.volumes !== false) for (const v of AGENT_VOLUMES) args.push("-v", v);
  args.push(IMAGE, command);
  appendFileSync(log, `\n$ docker run … ${name}: ${command.slice(0, 300)}\n`);
  liveContainers.add(name);
  try {
    return await runAsync("docker", args, log, opts.timeoutS ?? STEP_TIMEOUT_S, () => dockerRm(name));
  } finally {
    liveContainers.delete(name);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function log(id: string, msg: string): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${id} ${msg}`);
}

// ---------------------------------------------------------------------------
// Workers
// ---------------------------------------------------------------------------

function originUrl(): string {
  return must(sh("git", ["remote", "get-url", "origin"]), "git remote");
}

function fetchDevelop(dir: string, into: string): RunResult {
  let r: RunResult = { code: 1, out: "", timedOut: false };
  for (let i = 0; i < 4; i++) {
    r = sh("git", ["fetch", "-q", "origin", `+refs/heads/${BASE_BRANCH}:${into}`], dir);
    if (r.code === 0 || !isTransient(r.out)) return r;
    spawnSync(process.execPath, ["-e", `setTimeout(()=>{}, ${backoffMs(i)})`]);
  }
  return r;
}

/** True when `sha` is on origin/develop (root checkout; call after `fetchDevelop(ROOT, …)`). */
function onDevelop(sha: string): boolean {
  return sh("git", ["merge-base", "--is-ancestor", sha, "origin/develop"], ROOT).code === 0;
}

/** Trusted snapshot of origin/develop used to run the shipper (refreshed at every run and after each merge). */
function refreshTrusted(): void {
  if (!existsSync(join(TRUSTED_DIR, ".git"))) {
    rmSync(TRUSTED_DIR, { recursive: true, force: true });
    mkdirSync(WORKERS_DIR, { recursive: true });
    must(sh("git", ["clone", "-q", ...LF_CLONE, "--no-local", ROOT, TRUSTED_DIR]), "clone trusted");
    must(sh("git", ["remote", "set-url", "origin", originUrl()], TRUSTED_DIR), "trusted set-url");
  }
  must(fetchDevelop(TRUSTED_DIR, "refs/remotes/origin/develop"), "trusted fetch");
  must(sh("git", ["checkout", "-q", "-f", "--detach", "origin/develop"], TRUSTED_DIR), "trusted checkout");
  rmSync(TRUSTED_BIN, { recursive: true, force: true });
  for (const f of TRUSTED_FILES) {
    if (!existsSync(join(TRUSTED_DIR, f))) {
      if (f.startsWith(".github/")) continue; // ship.ts refuses to merge without it (ci-absent)
      throw new Error(`trusted snapshot of origin/develop has no ${f}`);
    }
    mkdirSync(dirname(join(TRUSTED_BIN, f)), { recursive: true });
    writeFileSync(join(TRUSTED_BIN, f), readFileSync(join(TRUSTED_DIR, f)));
  }
  writeFileSync(join(TRUSTED_BIN, "package.json"), '{ "private": true, "type": "module" }\n');
}

/**
 * Clones the scheduler makes must check files out with LF. On Windows `* text=auto` otherwise yields
 * CRLF in every file a rebase rewrites, and `biome ci` in the gate then fails on formatting alone
 * (S-77 and S-79, V2.3). Passed to `git clone`, so it applies before the first checkout.
 */
const LF_CLONE = ["-c", "core.autocrlf=false", "-c", "core.eol=lf"];

/** Same setting for a clone that already exists (a resumed worker made before this was added). */
function pinLineEndings(dir: string): void {
  sh("git", ["config", "core.autocrlf", "false"], dir);
  sh("git", ["config", "core.eol", "lf"], dir);
}

function isGitRepo(dir: string): boolean {
  return existsSync(join(dir, ".git")) && sh("git", ["rev-parse", "--git-dir"], dir).code === 0;
}

function rebaseInProgress(dir: string): boolean {
  return existsSync(join(dir, ".git", "rebase-merge")) || existsSync(join(dir, ".git", "rebase-apply"));
}

/** Reuses the worker clone when it exists (resume keeps implementation and tests); otherwise rebuilds it. */
function ensureWorker(st: SpecState): string {
  const dir = join(WORKERS_DIR, st.id.toLowerCase());
  if (isGitRepo(dir)) {
    if (rebaseInProgress(dir)) sh("git", ["rebase", "--abort"], dir);
    pinLineEndings(dir);
    if (sh("git", ["branch", "--show-current"], dir).out === st.branch) return dir;
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(WORKERS_DIR, { recursive: true });
  must(sh("git", ["clone", "-q", ...LF_CLONE, "--no-local", ROOT, dir]), "clone worker");
  must(sh("git", ["remote", "set-url", "origin", originUrl()], dir), "set-url");
  must(fetchDevelop(dir, "refs/remotes/origin/develop"), "fetch develop");
  must(sh("git", ["checkout", "-q", "-B", BASE_BRANCH, "origin/develop"], dir), "checkout develop");
  if (st.pushedSha) {
    // The clone was lost but the work was pushed: recover it from the remote branch.
    const f = sh("git", ["fetch", "-q", "origin", `+refs/heads/${st.branch}:refs/remotes/origin/${st.branch}`], dir);
    if (f.code === 0) {
      must(sh("git", ["checkout", "-q", "-B", st.branch, `origin/${st.branch}`], dir), "checkout pushed branch");
      return dir;
    }
  }
  must(sh("git", ["checkout", "-q", "-B", st.branch, BASE_BRANCH], dir), "checkout feature");
  return dir;
}

function identity(): string[] {
  return [
    "-c",
    `user.name=${process.env["GIT_AUTHOR_NAME"] ?? "learnos-agent"}`,
    "-c",
    `user.email=${process.env["GIT_AUTHOR_EMAIL"] ?? "agent@learnos.local"}`,
  ];
}

/** Commit the gated tree locally (no credentials needed). This is what makes resume lossless. */
function checkpoint(spec: Spec, dir: string, label: string): string {
  if (!specFiles(spec.id, dir).includes("package-lock.json")) {
    if (sh("git", ["cat-file", "-e", `${BASE_BRANCH}:package-lock.json`], dir).code === 0)
      sh("git", ["checkout", BASE_BRANCH, "--", "package-lock.json"], dir);
    else sh("git", ["rm", "-q", "--cached", "--ignore-unmatch", "package-lock.json"], dir);
  }
  must(sh("git", ["add", "-A"], dir), "git add");
  if (sh("git", ["diff", "--cached", "--quiet"], dir).code !== 0) {
    must(
      sh("git", [...identity(), "commit", "-q", "--no-verify", "-m", `wip(${spec.id}): ${label}`], dir),
      "checkpoint commit",
    );
  }
  return must(sh("git", ["rev-parse", "HEAD"], dir), "rev-parse");
}

function changedPaths(dir: string): string[] {
  return parseNameStatus(sh("git", ["diff", "--name-status", "-M", `${BASE_BRANCH}...HEAD`], dir).out).map(
    (c) => c.path,
  );
}

function testCaseCount(dir: string, rev: string): number {
  const files = sh("git", ["ls-tree", "-r", "--name-only", rev, "tests"], dir)
    .out.split(/\r?\n/)
    .filter((f) => /\.test\.ts$/.test(f));
  return files.reduce((n, f) => n + countTestCases(sh("git", ["show", `${rev}:${f}`], dir).out), 0);
}

// ---------------------------------------------------------------------------
// Agent steps (no credentials)
// ---------------------------------------------------------------------------

async function agent(spec: Spec, dir: string, agentName: string, prompt: string, logFile: string): Promise<RunResult> {
  const name = `learnos-${spec.id.toLowerCase()}-${agentName}`;
  log(spec.id, `${agentName} …`);
  const run = async (): Promise<RunResult> => {
    const started = Date.now();
    const r = await container(name, dir, `opencode run --auto --agent ${agentName} ${q(prompt)}`, logFile);
    return { ...r, killed: !r.timedOut && isAgentKilled(r.code, r.out, Date.now() - started) };
  };
  let r = await run();
  for (let i = 0; i < 2 && !r.timedOut && (isRateLimited(r.out) || (r.code !== 0 && isTransient(r.out))); i++) {
    log(
      spec.id,
      `${agentName}: provider rate limit / transient error → backoff ${RATE_BACKOFF_MS / 1000}s (automatic)`,
    );
    await sleep(RATE_BACKOFF_MS);
    r = await run();
  }
  for (let i = 0; i < 2 && r.killed; i++) {
    log(
      spec.id,
      `${agentName}: container killed or died at start (exit ${r.code}) → backoff ${AUTOMATIC_BACKOFF_MS / 1000}s (automatic)`,
    );
    await sleep(AUTOMATIC_BACKOFF_MS);
    r = await run();
  }
  return r;
}

async function gate(spec: Spec, dir: string, logFile: string): Promise<RunResult> {
  log(spec.id, "gate (npm ci + check + test + biome, no model) …");
  // --loglevel=error, not --silent: --silent also hides npm's own error lines, and then an install
  // failure (network, lockfile) is indistinguishable from the coder's failure (pipeline simulator, L19).
  const install =
    "if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --ignore-scripts --loglevel=error; else npm install --no-audit --no-fund --ignore-scripts --loglevel=error; fi";
  // Biome runs in the gate too (when the tree has biome.json): CI runs `biome ci`, and a formatting
  // failure found only there would cost a tester run instead of going back to the coder.
  const lint = "{ [ ! -f biome.json ] || npx --no-install biome ci . ; }";
  const cmd = `(${install}) || { echo '${GATE_INSTALL_FAILED}'; exit 97; }; npm run check && npm test && ${lint}`;
  return container(`learnos-${spec.id.toLowerCase()}-gate`, dir, cmd, logFile);
}

async function reviewer(
  spec: Spec,
  dir: string,
  logFile: string,
): Promise<{ pass: boolean; out: string; killed: boolean }> {
  const r = await agent(
    spec,
    dir,
    "reviewer",
    `Review \`git diff ${BASE_BRANCH}...HEAD\` for docs/specs/${spec.id}.md against AGENTS.md (the work is committed; the tree should be clean). First line: VERDICT: PASS or VERDICT: FAIL.`,
    logFile,
  );
  return { pass: /VERDICT:\s*PASS/.test(r.out), out: r.out, killed: r.killed === true };
}

// ---------------------------------------------------------------------------
// Ship steps (trusted shipper container — the only one with GH_TOKEN)
// ---------------------------------------------------------------------------

interface ShipResult {
  outcome: string;
  [k: string]: unknown;
}

async function ship(spec: Spec, dir: string, args: string, logFile: string): Promise<ShipResult> {
  const r = await container(
    `learnos-${spec.id.toLowerCase()}-ship`,
    dir,
    `node --experimental-strip-types --no-warnings /trusted/scripts/ship.ts ${args}`,
    logFile,
    { creds: true, volumes: false, timeoutS: SHIP_TIMEOUT_S },
  );
  if (r.timedOut) return { outcome: "transient", detail: "shipper timed out" };
  const line = r.out
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith("RESULT "));
  if (!line) return { outcome: isTransient(r.out) ? "transient" : "error", detail: r.out.slice(-800) };
  return JSON.parse(line.slice(7)) as ShipResult;
}

/**
 * A spec with no state might still have been merged (a lost status push, a manual edit of QUEUE.md):
 * ask the publisher whether its branch already has a merged PR whose squash commit is on develop.
 * Best effort — this must never block a fresh spec, and a fresh spec has no merged PR for its branch.
 */
async function mergedAlready(spec: Spec, logFile: string): Promise<{ pr: number; sha: string } | null> {
  if (!publishing()) return null; // no publisher container, no GitHub: nothing to ask
  try {
    fetchDevelop(ROOT, "refs/remotes/origin/develop");
    const r = await ship(spec, ROOT, `merged-pr feature/${spec.id.toLowerCase()}`, logFile);
    if (r.outcome !== "merged") {
      if (r.outcome !== "none")
        log(spec.id, `merged-pr check: ${r.outcome} ${String(r["detail"] ?? "")}; starting fresh`);
      return null;
    }
    const sha = String(r["sha"] ?? "");
    if (!sha || !onDevelop(sha)) {
      log(
        spec.id,
        `merged-pr returned PR #${String(r["pr"])} but ${sha.slice(0, 7)} is not on develop; starting fresh`,
      );
      return null;
    }
    return { pr: Number(r["pr"]), sha };
  } catch (e) {
    log(spec.id, `merged-pr check failed (ignored): ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// The state machine
// ---------------------------------------------------------------------------

const verdict = (category: Verdict["category"], code: string, reason: string): Verdict => ({ category, code, reason });

let mergeLock: Promise<void> = Promise.resolve();
/** One merge at a time: the freshness check and the merge must not interleave across specs. */
function withMergeLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = mergeLock.then(fn, fn);
  mergeLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function pipeline(spec: Spec, merge: boolean, logFile: string): Promise<Outcome> {
  const resumed = loadState(spec.id);
  const st = resumed ?? newState(spec);
  if (resumed) log(spec.id, `resuming at phase '${st.phase}' (coder runs ${st.coderRuns}, PR ${st.pr ?? "—"})`);
  st.automatic = 0; // a new run gets a fresh automatic-retry budget
  if (resumed && spec.status === "pending") {
    // A human set a stopped spec back to pending (usually after rewriting it): the work and the phase
    // are kept, the retry budgets start over (audit A-09). The last feedback stays for the coder.
    st.coderRuns = 0;
    st.assisted = 0;
    st.ciRetriggers = 0;
    log(spec.id, "set back to pending by a human: retry budgets reset, phase and work kept");
  }
  const dir = ensureWorker(st);
  if (resumed && st.phase === "coding") rebaseCodingWork(spec, st, dir);
  saveState(st, resumed ? "resume" : "start");

  for (let guard = 0; guard < 60; guard++) {
    switch (st.phase) {
      // ---------------------------------------------------------------- coding
      case "coding": {
        const agentName = ESCALATE && st.coderRuns === MAX_CODER_RUNS - 1 ? "coder-pro" : "coder";
        if (st.gatePending) {
          // The coder already ran; only the gate was interrupted or failed for infrastructure. Re-run
          // the gate without paying for another coder call.
          log(spec.id, "resuming the gate on the coder's previous output");
        } else {
          if (st.coderRuns >= MAX_CODER_RUNS)
            return stop(
              st,
              verdict(
                "assisted",
                "coder_exhausted",
                `coder failed ${st.coderRuns} times; last:\n${st.feedback.slice(-1500)}`,
              ),
            );
          const hasWork =
            sh("git", ["status", "--porcelain"], dir).out !== "" ||
            sh("git", ["rev-list", "--count", `${BASE_BRANCH}..HEAD`], dir).out !== "0";
          st.coderRuns++;
          saveState(st, `${agentName} run ${st.coderRuns}`);
          const prompt =
            `Implement docs/specs/${spec.id}.md exactly. Read AGENTS.md first. Write the acceptance tests named in the spec, then make npm run check, npm test and npm run lint pass (npm run format fixes formatting). ` +
            `Do not touch files outside the spec's 'Files touched' list; never edit docs/specs/QUEUE.md; never run git commit, git stash, git reset or git checkout -- . ` +
            (hasWork
              ? `This worker already contains a previous partial implementation (committed and/or in the working tree): continue it, do not start over. `
              : "") +
            `Stop when green.` +
            (st.feedback
              ? `\n\nPrevious attempt${agentName === "coder-pro" ? " (by a weaker model)" : ""} failed. Fix exactly this:\n${st.feedback.slice(-6000)}`
              : "");
          const c = await agent(spec, dir, agentName, prompt, logFile);
          if (c.killed) {
            // The model never ran: refund the run instead of charging the coder (B-04).
            st.coderRuns--;
            return stop(st, agentKilled(agentName, c.out));
          }
          if (c.timedOut) {
            st.feedback = `${agentName} timed out after ${STEP_TIMEOUT_S}s`;
            saveState(st, "coder timeout");
            break;
          }
          st.gatePending = true;
          saveState(st, `${agentName} finished; gate pending`);
        }
        const g = await gate(spec, dir, logFile);
        if (g.code !== 0) {
          const infra = classifyGateFailure(g.out, touchesDeps(spec.id, dir));
          if (infra) {
            // Not the coder's failure: keep the coder's output and retry only the gate.
            saveState(st, `gate failed for infrastructure: ${infra.code}`);
            if (infra.category !== "automatic") return stop(st, infra);
            const v = await automaticRetry(spec, st, `gate infrastructure: ${infra.reason}`);
            if (v) return stop(st, v);
            break;
          }
          st.gatePending = false;
          st.feedback = `Deterministic gate failed:\n${g.out.slice(-6000)}`;
          saveState(st, "gate failed");
          log(spec.id, "gate FAILED");
          break;
        }
        st.gatePending = false;
        checkpoint(spec, dir, `gated after coder run ${st.coderRuns}`);
        if (changedPaths(dir).length === 0) {
          st.feedback = "The tree has no changes relative to develop: nothing was implemented.";
          saveState(st, "empty diff");
          break;
        }
        const conformance = specConformance(spec, dir, g.out);
        if (conformance.findings.length) {
          st.feedback = `The gate passed, but the delivery does not match docs/specs/${spec.id}.md:\n- ${conformance.findings.join("\n- ")}\nDeliver every file and every acceptance test the spec names.`;
          saveState(st, `spec conformance failed (${conformance.findings.length})`);
          log(spec.id, `spec conformance FAILED: ${conformance.findings[0]}`);
          break;
        }
        if (conformance.skipped.length)
          log(
            spec.id,
            `note: acceptance tests skipped by the gate (need CI/runtime evidence): ${conformance.skipped.join("; ")}`,
          );
        st.phase = "gated";
        st.feedback = "";
        saveState(st, "gate passed; checkpoint committed");
        break;
      }
      // ---------------------------------------------------------------- gated: reviewer
      case "gated": {
        const r = await reviewer(spec, dir, logFile);
        if (r.killed) return stop(st, agentKilled("reviewer", r.out));
        if (!r.pass) {
          st.feedback = `Reviewer verdict FAIL:\n${r.out.slice(-6000)}`;
          st.phase = "coding";
          saveState(st, "reviewer FAIL → coder");
          log(spec.id, "reviewer FAIL");
          break;
        }
        st.phase = "reviewed";
        st.touched = changedPaths(dir);
        saveState(st, "reviewer PASS");
        break;
      }
      // ---------------------------------------------------------------- reviewed: sync + safety + publish
      case "reviewed": {
        const synced = await syncWithDevelop(spec, st, dir, logFile);
        if (synced === "needs-review") {
          st.phase = "gated";
          saveState(st, "integrated → review again");
          break;
        }
        if (synced === "retry") break;
        if (synced !== "ok") return stop(st, synced);

        const scan = safetyScan(spec, dir);
        if (scan.halt) return stop(st, scan.halt);
        st.requiresHumanMerge = scan.requiresHumanMerge;
        log(spec.id, "publish …");
        const p = await ship(spec, dir, `publish ${spec.id} ${q(spec.title)} ${st.pushedSha ?? "-"}`, logFile);
        if (p.outcome === "published") {
          st.pushedSha = String(p["sha"]);
          st.pr = Number(p["pr"]);
          st.phase = "published";
          saveState(st, `published PR #${st.pr}`);
          log(spec.id, `PR #${st.pr}${p["created"] ? " (new)" : ""}`);
          break;
        }
        if (p.outcome === "merged") {
          st.phase = "merged";
          saveState(st, "already merged");
          break;
        }
        if (p.outcome === "halt") return stop(st, p["verdict"] as Verdict);
        if (p.outcome === "remote-diverged") {
          sh("git", ["fetch", "-q", "origin", `+refs/heads/${st.branch}:refs/remotes/origin/${st.branch}`], dir);
          const r = await integrate(
            spec,
            st,
            dir,
            logFile,
            `origin/${st.branch}`,
            `The remote branch has commits this pipeline did not push:\n${String(p["detail"])}`,
          );
          if (r !== "ok") return stop(st, r);
          st.pushedSha = sh("git", ["rev-parse", `origin/${st.branch}`], dir).out || null;
          st.phase = "gated";
          saveState(st, "incorporated unexpected remote commits → review again");
          break;
        }
        const v = await automaticRetry(spec, st, `publish: ${p.outcome} ${String(p["detail"] ?? "")}`);
        if (v) return stop(st, v);
        break;
      }
      // ---------------------------------------------------------------- published: CI + merge
      case "published": {
        if (st.requiresHumanMerge) return stop(st, st.requiresHumanMerge);
        if (!merge || !spec.autoMerge)
          return stop(
            st,
            verdict("human", "auto_merge_disabled", "auto-merge is off for this spec/run; PR is open and gated"),
          );
        log(spec.id, `merge PR #${st.pr}: waiting for required CI on ${st.pushedSha?.slice(0, 7)} …`);
        const m = await withMergeLock(() => ship(spec, dir, `merge ${st.pr} ${st.pushedSha}`, logFile));
        switch (m.outcome) {
          case "merged":
            st.phase = "merged";
            saveState(st, `merged PR #${st.pr}`);
            break;
          case "behind":
          case "conflict":
            st.phase = "reviewed"; // sync rebases (automatic) or calls the integrator (assisted)
            saveState(st, `develop moved (${m.outcome}) → re-sync`);
            break;
          case "pr-closed":
            st.pr = null;
            st.phase = "reviewed"; // publish opens a new PR (automatic)
            saveState(st, "PR was closed → re-publish");
            break;
          case "head-moved":
            st.phase = "reviewed"; // publish detects the divergence and hands it to the integrator
            saveState(st, `PR head moved: ${String(m["detail"] ?? "")}`);
            break;
          case "ci-missing": {
            if (st.ciRetriggers >= MAX_CI_RETRIGGERS)
              return stop(
                st,
                verdict(
                  "human",
                  "ci_absent",
                  `no CI run was ever created for PR #${st.pr} after ${st.ciRetriggers} retriggers`,
                ),
              );
            st.ciRetriggers++;
            const r = await ship(spec, dir, `retrigger ${st.pushedSha}`, logFile);
            if (r.outcome !== "published")
              return stop(
                st,
                verdict("human", "ci_absent", `could not retrigger CI: ${String(r["detail"] ?? r.outcome)}`),
              );
            st.pushedSha = String(r["sha"]);
            saveState(st, `CI missing → empty-commit retrigger ${st.ciRetriggers}`);
            break;
          }
          case "ci-absent":
            return stop(st, verdict("human", "ci_absent", String(m["detail"] ?? "required checks never completed")));
          case "ci-failed": {
            const fixed = await fixAfterCi(spec, st, dir, logFile, m);
            if (fixed !== "ok") return stop(st, fixed);
            st.phase = "gated";
            saveState(st, "CI failure fixed locally → review again");
            break;
          }
          case "halt":
            return stop(st, m["verdict"] as Verdict);
          default: {
            const v = await automaticRetry(spec, st, `merge: ${m.outcome} ${String(m["detail"] ?? "")}`);
            if (v) return stop(st, v);
          }
        }
        break;
      }
      // ---------------------------------------------------------------- merged
      case "merged": {
        fetchDevelop(ROOT, "refs/remotes/origin/develop");
        // The state is kept until `done` is on develop: a kill or a lost status push here must resume
        // at 'merged', retry the push, and finalize — never fall back to the coder (S-66).
        saveState(st, "done");
        return { status: "done" };
      }
    }
  }
  return stop(st, verdict("human", "loop_guard", "the state machine did not converge in 60 steps"));
}

/**
 * On resume in the coding phase, move the unfinished work onto the latest develop when that is clean:
 * a human who fixed the base (lockfile, broken package.json) and set the spec back to pending must not
 * see the gate fail again on the old base. Conflicts are left for syncWithDevelop after review.
 */
function rebaseCodingWork(spec: Spec, st: SpecState, dir: string): void {
  if (fetchDevelop(dir, `refs/heads/${BASE_BRANCH}`).code !== 0) return;
  if (sh("git", ["merge-base", "--is-ancestor", BASE_BRANCH, "HEAD"], dir).code === 0) return;
  if (sh("git", ["status", "--porcelain"], dir).out) checkpoint(spec, dir, "unfinished work before resume");
  const rb = sh("git", ["-c", "core.editor=true", "rebase", "-q", BASE_BRANCH], dir);
  if (rb.code === 0) {
    log(spec.id, "resume: unfinished work rebased onto the latest develop");
    saveState(st, "coding work rebased onto develop");
  } else sh("git", ["rebase", "--abort"], dir);
}

/** Rebase the committed work on the latest develop. Clean rebase = automatic; conflicts = integrator (assisted). */
async function syncWithDevelop(
  spec: Spec,
  st: SpecState,
  dir: string,
  logFile: string,
): Promise<"ok" | "needs-review" | "retry" | Verdict> {
  if (sh("git", ["status", "--porcelain"], dir).out) checkpoint(spec, dir, "uncommitted leftovers before sync");
  const f = fetchDevelop(dir, `refs/heads/${BASE_BRANCH}`);
  if (f.code !== 0) return (await automaticRetry(spec, st, `fetch develop: ${f.out}`)) ?? "retry";
  if (sh("git", ["merge-base", "--is-ancestor", BASE_BRANCH, "HEAD"], dir).code === 0) return "ok";

  log(spec.id, "develop moved → rebase (automatic) …");
  const before = st.touched.length ? st.touched : changedPaths(dir);
  const rb = sh("git", ["-c", "core.editor=true", "rebase", "-q", BASE_BRANCH], dir);
  if (rb.code === 0) {
    const lost = lostPaths(before, changedPaths(dir));
    if (lost.length)
      return verdict(
        "human",
        "risk_of_losing_commits",
        `after rebase these spec paths no longer differ from develop: ${lost.join(", ")}`,
      );
    const g = await gate(spec, dir, logFile);
    if (g.code === 0) {
      saveState(st, "clean rebase on develop + gate ok");
      return "ok";
    }
    const infra = classifyGateFailure(g.out, touchesDeps(spec.id, dir));
    if (infra)
      return infra.category === "automatic" ? ((await automaticRetry(spec, st, infra.reason)) ?? "retry") : infra;
    // Tests passed before and fail after integration → assisted.
    const r = await integrate(
      spec,
      st,
      dir,
      logFile,
      null,
      `After a clean rebase onto develop the gate fails:\n${g.out.slice(-5000)}`,
    );
    return r === "ok" ? "needs-review" : r;
  }
  sh("git", ["rebase", "--abort"], dir);
  const r = await integrate(
    spec,
    st,
    dir,
    logFile,
    BASE_BRANCH,
    `Rebasing onto ${BASE_BRANCH} conflicts:\n${rb.out.slice(-3000)}`,
  );
  if (r !== "ok") return r;
  const lost = lostPaths(before, changedPaths(dir));
  if (lost.length)
    return verdict(
      "human",
      "risk_of_losing_commits",
      `after integration these spec paths no longer differ from develop: ${lost.join(", ")}`,
    );
  return "needs-review";
}

/** Assisted recovery with the integrator (no credentials), followed by the deterministic gate. */
async function integrate(
  spec: Spec,
  st: SpecState,
  dir: string,
  logFile: string,
  onto: string | null,
  problem: string,
): Promise<"ok" | Verdict> {
  if (st.assisted >= MAX_ASSISTED)
    return verdict(
      "assisted",
      "integration_exhausted",
      `assisted recovery failed ${st.assisted} times; last problem:\n${problem.slice(-1500)}`,
    );
  st.assisted++;
  saveState(st, `integrator run ${st.assisted}`);
  const task = onto
    ? `Rebase the current branch onto \`${onto}\` (already fetched). Resolve every conflict preserving the intent of BOTH sides; keep every test.`
    : `The branch is already rebased onto develop; make the failing tests pass again with the smallest change, keeping every test.`;
  const i = await agent(
    spec,
    dir,
    "integrator",
    `${task}\n\nContext:\n${problem}\n\nThen run npm run check && npm test && npm run lint until green (npm run format fixes formatting). Record your resolutions with git add + git rebase --continue (or git commit). Never use git stash, git reset --hard, git checkout -- ., git clean or git push.`,
    logFile,
  );
  if (i.killed) {
    st.assisted--;
    return agentKilled("integrator", i.out);
  }
  if (i.timedOut) return verdict("assisted", "integrator_timeout", "integrator timed out");
  if (rebaseInProgress(dir)) {
    sh("git", ["rebase", "--abort"], dir);
    return verdict("assisted", "integration_incomplete", "integrator left a rebase in progress");
  }
  const stash = sh("git", ["stash", "list"], dir).out;
  if (stash)
    return verdict(
      "human",
      "risk_of_losing_commits",
      `integrator left stash entries (work not in the branch):\n${stash}`,
    );
  if (onto && sh("git", ["merge-base", "--is-ancestor", onto, "HEAD"], dir).code !== 0)
    return verdict("assisted", "integration_incomplete", `HEAD does not contain ${onto}`);
  const g = await gate(spec, dir, logFile);
  if (g.code !== 0)
    return (
      classifyGateFailure(g.out, touchesDeps(spec.id, dir)) ??
      verdict("assisted", "integration_red", `gate still fails after integration:\n${g.out.slice(-2000)}`)
    );
  checkpoint(spec, dir, `integrated (${onto ?? "fix after rebase"})`);
  return "ok";
}

/** CI failed although the local gate passed → assisted: tester with the CI summary, then gate. */
async function fixAfterCi(
  spec: Spec,
  st: SpecState,
  dir: string,
  logFile: string,
  m: ShipResult,
): Promise<"ok" | Verdict> {
  const failed = (m["failed"] as string[] | undefined) ?? [];
  if (failed.some((f) => /secrets scan/i.test(f)))
    return verdict("human", "possible_credential_leak", `gitleaks failed on PR #${st.pr}: ${String(m["urls"] ?? "")}`);
  if (st.assisted >= MAX_ASSISTED)
    return verdict("assisted", "ci_red_exhausted", `CI keeps failing: ${failed.join("; ")}`);
  st.assisted++;
  saveState(st, `tester after CI failure ${st.assisted}`);
  const head = sh("git", ["rev-parse", "HEAD"], dir).out;
  const t = await agent(
    spec,
    dir,
    "tester",
    `CI failed on this commit although the local gate passed. Failing checks: ${failed.join("; ")}\n${String(m["summary"] ?? "")}\n${String(m["urls"] ?? "")}\nReproduce locally (CI runs: npm ci, npx biome ci ., npm run check, npm test, the src/ dependency-rule grep, actionlint) and make the smallest fix. Never weaken a test. Do not commit.`,
    logFile,
  );
  if (t.killed) {
    st.assisted--;
    return agentKilled("tester", t.out);
  }
  const g = await gate(spec, dir, logFile);
  if (g.code !== 0)
    return (
      classifyGateFailure(g.out, touchesDeps(spec.id, dir)) ??
      verdict("assisted", "ci_red", `gate fails after the CI fix attempt:\n${g.out.slice(-1500)}`)
    );
  checkpoint(spec, dir, "fix after CI failure");
  if (sh("git", ["rev-parse", "HEAD"], dir).out === head)
    return verdict(
      "human",
      "ci_differs_from_local",
      `CI fails (${failed.join("; ")}) but the local gate passes and the tester changed nothing`,
    );
  return "ok";
}

function specConformance(spec: Spec, dir: string, gateOutput: string): { findings: string[]; skipped: string[] } {
  const contract = parseSpecContract(readSpec(spec.id, dir));
  const headFiles = new Set(sh("git", ["ls-files"], dir).out.split(/\r?\n/).filter(Boolean));
  const testSources = [...headFiles]
    .filter((f) => f.startsWith("tests/") && /\.(ts|js|mjs)$/.test(f))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
  return {
    findings: conformanceFindings(contract, headFiles, changedPaths(dir), testSources, gateOutput),
    skipped: skippedAcceptance(contract, gateOutput),
  };
}

function safetyScan(spec: Spec, dir: string) {
  const show = (rev: string) => {
    const r = sh("git", ["show", `${rev}:package.json`], dir);
    return r.code === 0 ? r.out : null;
  };
  return prePublish({
    packageJsonBase: show(BASE_BRANCH),
    packageJsonHead: show("HEAD"),
    changes: parseNameStatus(sh("git", ["diff", "--name-status", "-M", `${BASE_BRANCH}...HEAD`], dir).out),
    unifiedDiff: sh("git", ["diff", `${BASE_BRANCH}...HEAD`], dir).out,
    testCasesBase: testCaseCount(dir, BASE_BRANCH),
    testCasesHead: testCaseCount(dir, "HEAD"),
    specFiles: specFiles(spec.id, dir),
    stashEntries: sh("git", ["stash", "list"], dir).out.split(/\r?\n/).filter(Boolean).length,
  });
}

async function automaticRetry(spec: Spec, st: SpecState, what: string): Promise<Verdict | null> {
  st.automatic++;
  saveState(st, `automatic retry ${st.automatic}: ${what.slice(0, 200)}`);
  if (st.automatic > MAX_AUTOMATIC)
    return verdict("automatic", "automatic_exhausted", `${what} (after ${MAX_AUTOMATIC} retries)`);
  const wait = backoffMs(st.automatic, AUTOMATIC_BACKOFF_MS, 300_000);
  log(spec.id, `${what.split("\n")[0]} → retry in ${Math.round(wait / 1000)}s (automatic)`);
  await sleep(wait);
  return null;
}

/** Automatic: the agent container was killed (memory) or died at start after the automatic retries. */
function agentKilled(agentName: string, out: string): Verdict {
  return verdict(
    "automatic",
    "infra_agent_killed",
    `${agentName} container was killed or died before the model ran (memory pressure? Docker?); not charged to the agent. Last output:\n${out.slice(-800)}`,
  );
}

function stop(st: SpecState, v: Verdict): Outcome {
  const status = statusFor(v, st.pr !== null);
  saveState(st, `stop: ${v.category}/${v.code}`);
  const next =
    v.category === "automatic"
      ? "Nothing to do: the next `npm run queue -- run` resumes from this phase."
      : v.code === "auto_merge_disabled" || v.code === "permission_or_infra_change"
        ? `Review PR #${st.pr}; merge it by hand only with green CI. Then mark the spec done.`
        : v.code === "ci_absent"
          ? "Check GitHub Actions (minutes, outage, disabled workflows), then set the spec back to `pending`: it resumes at the merge step and reuses the PR."
          : "Read the log, fix the spec or the infra, then set the spec back to `pending`: it resumes from this phase (`npm run queue -- clean S-xx` to start over).";
  mkdirSync(LOG_DIR, { recursive: true });
  writeFileSync(
    join(LOG_DIR, `${st.id}-blocked.txt`),
    `CATEGORY: ${v.category}\nCODE: ${v.code}\nPHASE: ${st.phase}\nPR: ${st.pr ?? "—"}\nREASON: ${v.reason}\nNEXT: ${next}\n`,
  );
  log(st.id, `${status.toUpperCase()} [${v.category}/${v.code}] ${v.reason.split("\n")[0]}`);
  return { status, verdict: v };
}

// ---------------------------------------------------------------------------
// Reopen: the planner's review notes back to the coder
// ---------------------------------------------------------------------------

/** What `reopen` changed, so the CLI can print it and a test can assert it. */
export interface ReopenResult {
  id: string;
  previousStatus: Status;
  status: Status;
  previousPhase: Phase;
  phase: Phase;
  previousCoderRuns: number;
  coderRuns: number;
  /** The notes now waiting for the coder. */
  feedback: string;
  /** The PR is kept untouched. */
  pr: number;
}

/**
 * S-192 — sends a spec waiting in `review` back to `coding` with the planner's
 * notes as feedback. Only the bookkeeping changes: the worker clone and the PR
 * stay exactly where they are, so the next run continues the same branch and
 * the same PR. Refuses anything that is not a review spec with an open PR.
 *
 * `root` points both the queue and the state at a fixture; the CLI uses the
 * status clone for the queue and the human checkout for the state.
 */
export function reopenSpec(id: string, notes: string, options: { root?: string } = {}): ReopenResult {
  const docsRoot = options.root ?? specsRoot();
  const repoRoot = options.root ?? ROOT;
  const queue = join(docsRoot, "docs", "specs", "QUEUE.md");
  const queueText = readFileSync(queue, "utf8");
  const spec = parseQueueText(queueText).find((entry) => entry.id === id);
  if (spec === undefined) throw new Error(`${id} is not in docs/specs/QUEUE.md`);
  if (spec.status !== "review") {
    throw new Error(`${id} is ${spec.status}, not review; reopen only works on a spec waiting in review`);
  }

  const st = loadStateIn(repoRoot, id);
  if (st === null) throw new Error(`${id} has no saved pipeline state; there is no worker to reopen`);
  if (st.pr === null || st.phase === "merged") {
    throw new Error(`${id} has no open PR recorded; reopen only works while review's PR is open`);
  }
  const feedback = notes.trim();
  if (feedback.length === 0) throw new Error("reopen needs review notes: --notes <file> is empty");

  const previousPhase = st.phase;
  const previousCoderRuns = st.coderRuns;
  st.phase = "coding";
  st.coderRuns = 0;
  // The next run must call the coder again, not only re-run a pending gate.
  st.gatePending = false;
  st.feedback = feedback;
  saveState(st, "reopen with review notes", repoRoot);

  // The queue owns the status: `running` is the resumable state the next run
  // picks up, with the phase and the work kept.
  const lines = queueText.split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(`| ${id} `));
  if (index < 0) throw new Error(`${id} is not in docs/specs/QUEUE.md`);
  const cells = lines[index]!.split("|");
  cells[3] = " running ";
  lines[index] = cells.join("|");
  writeFileSync(queue, lines.join("\n"));
  const specFile = join(docsRoot, "docs", "specs", `${id}.md`);
  if (existsSync(specFile)) {
    writeFileSync(
      specFile,
      readFileSync(specFile, "utf8").replace(/^status:.*$/m, "status: running — reopened with review notes"),
    );
  }

  return {
    id,
    previousStatus: spec.status,
    status: "running",
    previousPhase,
    phase: st.phase,
    previousCoderRuns,
    coderRuns: st.coderRuns,
    feedback,
    pr: st.pr,
  };
}

async function cmdReopen(argv: string[]): Promise<void> {
  const id = argv.find((arg) => /^S-\d+$/.test(arg));
  const notesIndex = argv.indexOf("--notes");
  const notesFile =
    argv.find((arg) => arg.startsWith("--notes="))?.slice("--notes=".length) ??
    (notesIndex >= 0 ? argv[notesIndex + 1] : undefined);
  if (id === undefined || notesFile === undefined || notesFile.length === 0) {
    console.error("usage: scheduler.ts reopen <S-xx> --notes <file>");
    process.exitCode = 2;
    return;
  }

  let notes: string;
  try {
    notes = readFileSync(notesFile, "utf8");
  } catch {
    console.error(`cannot read the notes file: ${notesFile}`);
    process.exitCode = 2;
    return;
  }
  await withStatusLock(async () => {
    if (publishing()) refreshStatusRepo();
    const result = reopenSpec(id, notes);
    console.log(
      `${result.id}: status ${result.previousStatus} → ${result.status}; ` +
        `phase ${result.previousPhase} → ${result.phase}; coderRuns ${result.previousCoderRuns} → ${result.coderRuns}; ` +
        `PR #${result.pr} kept; notes stored as feedback (${result.feedback.length} chars).`,
    );
    await pushStatus();
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function pushStatusOnce(): Promise<StatusPushResult> {
  // Without a publisher there is no develop to wait for: the local QUEUE.md is the only status.
  if (!publishing() || !existsSync(join(STATUS_DIR, ".git"))) return { ok: true, out: "" };
  const r = await container(
    "learnos-status",
    STATUS_DIR,
    "node --experimental-strip-types --no-warnings /trusted/scripts/ship.ts push-status",
    join(LOG_DIR, "status.log"),
    { creds: true, volumes: false, timeoutS: 300 },
  );
  const ok = /RESULT \{"outcome":"(pushed|unchanged)"/.test(r.out);
  return { ok, out: r.out };
}

/** Pushes the queue status to develop. True when develop already has it (`pushed` or `unchanged`). */
async function pushStatus(): Promise<boolean> {
  return pushStatusWithRetry({
    push: pushStatusOnce,
    refresh: refreshStatusRepo,
    warn: (message) => console.warn(message),
  });
}

function developStatuses(): ReadonlyMap<string, Status> {
  const dir = existsSync(join(STATUS_DIR, ".git")) ? STATUS_DIR : ROOT;
  const r = sh("git", ["show", `origin/${BASE_BRANCH}:docs/specs/QUEUE.md`], dir);
  const statuses = new Map<string, Status>();
  if (r.code !== 0) return statuses;
  for (const spec of parseQueueText(r.out)) statuses.set(spec.id, spec.status);
  return statuses;
}

export function repoSlugOf(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]([^/]+)\/([^/]+?)(\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Refuses to run when LEARNOS_EXPECTED_REPO is set and origin points anywhere else. */
function assertExpectedRepo(): void {
  if (!EXPECTED_REPO) return;
  const slug = repoSlugOf(originUrl());
  if (slug?.toLowerCase() !== EXPECTED_REPO.toLowerCase()) {
    throw new Error(
      `origin is '${slug ?? originUrl()}', but LEARNOS_EXPECTED_REPO is '${EXPECTED_REPO}'. Refusing to run.`,
    );
  }
}

function acquireLock(): void {
  mkdirSync(WORKERS_DIR, { recursive: true });
  if (existsSync(LOCK_FILE)) {
    const pid = Number(readFileSync(LOCK_FILE, "utf8"));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (alive && pid !== process.pid)
      throw new Error(`another scheduler is running (pid ${pid}). One queue at a time.`);
  }
  writeFileSync(LOCK_FILE, String(process.pid));
}

function releaseLock(): void {
  rmSync(LOCK_FILE, { force: true });
}

async function cmdRun(argv: string[]): Promise<void> {
  const wIdx = argv.indexOf("--workers");
  const workers =
    Number(
      argv.find((a) => a.startsWith("--workers="))?.split("=")[1] ?? (wIdx >= 0 ? argv[wIdx + 1] : undefined) ?? 3,
    ) || 3;
  const merge = !argv.includes("--no-merge");
  const ids = argv.filter((a) => /^S-\d+$/.test(a));
  const only = ids.length ? new Set(ids) : null;

  if (argv.includes("--dry-run")) {
    const list = eligible(parseQueue(), only);
    if (!list.length) console.log("nothing eligible");
    for (const s of list) {
      const st = loadState(s.id);
      console.log(`${s.id}: would ${st ? `resume at phase '${st.phase}'` : "start"} (queue status ${s.status})`);
    }
    return;
  }
  assertExpectedRepo();
  const ps = sh("docker", ["ps", "--filter", "name=learnos-", "--format", "{{.Names}}"]);
  if (ps.code !== 0) throw new Error(`Docker daemon not reachable (is Docker Desktop running?):\n${ps.out}`);
  if (ps.out)
    throw new Error(
      `containers still running from a previous run:\n${ps.out}\nInspect with docker logs, then docker rm -f them (worker state is kept).`,
    );
  acquireLock();
  const onSignal = () => {
    // Kill the docker clients first: a container whose client is still starting would otherwise be
    // created after `docker rm -f` and outlive the scheduler (found by the pipeline simulator, L10).
    for (const c of liveChildren) c.kill("SIGTERM");
    for (const n of liveContainers) dockerRm(n);
    releaseLock();
    console.log("\ninterrupted: state persisted; the next run resumes.");
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  mkdirSync(LOG_DIR, { recursive: true });

  const running = new Map<string, Promise<void>>();
  const runningContracts = new Map<string, SpecContract>();
  /** Last overlap logged per held spec, so a wait is logged once (and again when the overlap changes). */
  const heldLogged = new Map<string, string>();
  const finished: Record<string, string> = {};
  const attempted = new Set<string>();
  let catchUp: StatusCatchUpResult = { ok: true, missing: [] };
  try {
    refreshTrusted();
    for (;;) {
      const ready = await withStatusLock(() => {
        refreshStatusRepo();
        return eligible(parseQueue(), only).filter((s) => !running.has(s.id) && !attempted.has(s.id));
      });
      for (const id of [...heldLogged.keys()]) if (!ready.some((s) => s.id === id)) heldLogged.delete(id);
      while (running.size < workers && ready.length) {
        // A ready spec never starts while it shares a listed path with a running spec (S-53). A held
        // spec is not `attempted`: it is retried every time a running spec finishes.
        let chosen: Spec | null = null;
        for (const candidate of ready) {
          const contract = contractOf(candidate.id);
          const overlap = [...runningContracts]
            .map(([id, other]) => ({ id, paths: sharedPaths(contract, other) }))
            .find((o) => o.paths.length > 0);
          if (!overlap) {
            chosen = candidate;
            heldLogged.delete(candidate.id);
            runningContracts.set(candidate.id, contract);
            break;
          }
          const why = `${overlap.id}: ${overlap.paths.join(", ")}`;
          if (heldLogged.get(candidate.id) !== why) {
            log(candidate.id, `waiting: overlaps ${overlap.id} on ${overlap.paths.join(", ")}`);
            heldLogged.set(candidate.id, why);
          }
        }
        if (!chosen) break;
        ready.splice(ready.indexOf(chosen), 1);
        const spec = chosen;
        attempted.add(spec.id);
        const logFile = join(LOG_DIR, `${spec.id}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
        if (!loadState(spec.id)) {
          // No state does not mean new: the branch may already be merged (lost status push, manual edit).
          const merged = await mergedAlready(spec, logFile);
          if (merged) {
            log(spec.id, `already merged as PR #${merged.pr} (${merged.sha.slice(0, 7)}); marking done`);
            const pushed = await runStatusSequence({
              refresh: refreshStatusRepo,
              write: () => setStatus(spec.id, "done", "recovered/already_merged"),
              push: pushStatus,
            });
            if (pushed) finalizeDone(spec.id);
            finished[spec.id] = "done (recovered/already_merged)";
            continue;
          }
        }
        await runStatusSequence({
          refresh: refreshStatusRepo,
          write: () => setStatus(spec.id, "running"),
          push: pushStatus,
        });
        log(spec.id, `start → ${logFile}`);
        const p = pipeline(spec, merge, logFile)
          .catch((e: Error): Outcome => {
            log(spec.id, `error: ${e.message}`);
            const transient = isTransient(e.message);
            return {
              status: transient ? "paused" : "blocked",
              verdict: verdict(transient ? "automatic" : "human", "scheduler_error", e.message),
            };
          })
          .then(async (o) => {
            if (o.status === "done") refreshTrusted();
            // `done` is only final once develop has it: otherwise the state stays at phase 'merged'
            // and the next run retries the push instead of starting the spec over (S-66).
            const pushed = await runStatusSequence({
              refresh: refreshStatusRepo,
              write: () =>
                setStatus(spec.id, o.status, o.verdict ? `${o.verdict.category}/${o.verdict.code}` : undefined),
              push: pushStatus,
            });
            if (o.status === "done" && pushed) finalizeDone(spec.id);
            finished[spec.id] = `${o.status}${o.verdict ? ` (${o.verdict.category}/${o.verdict.code})` : ""}`;
            running.delete(spec.id);
            runningContracts.delete(spec.id);
          });
        running.set(spec.id, p);
      }
      if (running.size === 0) break;
      await Promise.race(running.values());
    }
    catchUp = await catchUpStatus({
      refresh: refreshStatusRepo,
      push: pushStatus,
      written: writtenStatus,
      onDevelop: developStatuses,
    });
  } finally {
    releaseLock();
  }
  console.log("\n== queue finished");
  for (const [id, st] of Object.entries(finished)) console.log(`  ${id}: ${st}`);
  if (!catchUp.ok)
    console.log(`  status catch-up failed; not on develop: ${catchUp.missing.join(", ") || "(no spec differed)"}`);
  const pending = parseQueue().filter((s) => s.status === "pending");
  if (pending.length && eligible(parseQueue(), only).length === 0)
    console.log(`  ${pending.map((s) => s.id).join(", ")} wait on deps that are not done.`);
}

async function cmdStatus(): Promise<void> {
  if (publishing() && existsSync(join(STATUS_DIR, ".git"))) {
    try {
      await withStatusLock(() => refreshStatusRepo());
    } catch {
      console.log("(could not refresh the status clone; showing the last known state)");
    }
  }
  const specs = parseQueue();
  const contracts = new Map(specs.map((s) => [s.id, contractOf(s.id)]));
  /** While a run is active, a runnable spec that shares a path with an earlier running spec is held. */
  const waiting = (s: Spec, index: number): string | null => {
    if (s.status !== "pending" && s.status !== "paused" && s.status !== "running") return null;
    const held: string[] = [];
    for (let i = 0; i < index; i++) {
      const other = specs[i]!;
      if (other.status !== "running") continue;
      const shared = sharedPaths(contracts.get(s.id)!, contracts.get(other.id)!);
      if (shared.length) held.push(`${other.id}: ${shared.join(", ")}`);
    }
    return held.length ? held.join("; ") : null;
  };
  specs.forEach((s, index) => {
    const st = loadState(s.id);
    const extra = st ? `  [phase=${st.phase} coder=${st.coderRuns} assisted=${st.assisted} pr=${st.pr ?? "—"}]` : "";
    const held = waiting(s, index);
    console.log(
      `${s.id.padEnd(6)} ${s.status.padEnd(8)} deps=[${s.deps.join(",")}] auto-merge=${s.autoMerge}  ${s.title}${extra}${held ? `  waiting (${held})` : ""}`,
    );
    const blocked = join(LOG_DIR, `${s.id}-blocked.txt`);
    if (["blocked", "paused", "review"].includes(s.status) && existsSync(blocked)) {
      console.log(
        readFileSync(blocked, "utf8")
          .split("\n")
          .slice(0, 5)
          .map((l) => `         ${l}`)
          .join("\n"),
      );
    }
  });
  const ps = sh("docker", ["ps", "--filter", "name=learnos-", "--format", "{{.Names}}\t{{.Status}}"]);
  console.log(ps.code !== 0 ? "\ndocker: not reachable" : ps.out ? `\ncontainers:\n${ps.out}` : "\ncontainers: none");
}

/**
 * `plan`: the waves the dispatcher would run, without running anything. Read-only: no lock, no
 * container, no git (it only reads QUEUE.md and the spec files).
 */
function cmdPlan(argv: string[]): void {
  const wIdx = argv.indexOf("--workers");
  const workers =
    Number(
      argv.find((a) => a.startsWith("--workers="))?.split("=")[1] ?? (wIdx >= 0 ? argv[wIdx + 1] : undefined) ?? 3,
    ) || 3;
  const specs = parseQueue();
  const doneIds = new Set(specs.filter((s) => s.status === "done").map((s) => s.id));
  const planned: PlannedSpec[] = specs
    .filter((s) => s.status === "pending" || s.status === "running" || s.status === "paused")
    .map((s) => ({ id: s.id, deps: s.deps, contract: contractOf(s.id) }));
  const { waves, unschedulable } = planWaves(planned, doneIds, workers);
  waves.forEach((wave, i) => {
    console.log(`wave ${i + 1}: ${wave.join(", ")}`);
  });
  for (const u of unschedulable) console.log(`unschedulable: ${u.id} — ${u.reason}`);
}

async function cmdClean(argv: string[]): Promise<void> {
  await withStatusLock(() => {
    const ids = argv.filter((a) => /^S-\d+$/.test(a));
    const names = sh("docker", ["ps", "-a", "--filter", "name=learnos-", "--format", "{{.Names}}"])
      .out.split(/\r?\n/)
      .filter(Boolean);
    if (ids.length) {
      for (const id of ids) {
        for (const n of names.filter((n) => n.startsWith(`learnos-${id.toLowerCase()}-`))) dockerRm(n);
        rmSync(join(WORKERS_DIR, id.toLowerCase()), { recursive: true, force: true });
        rmSync(statePath(id), { force: true });
      }
      console.log(`removed worker + state for ${ids.join(", ")} (they restart from scratch)`);
      return;
    }
    for (const n of names) dockerRm(n);
    rmSync(WORKERS_DIR, { recursive: true, force: true });
    rmSync(STATE_DIR, { recursive: true, force: true });
    console.log("removed all worker clones, pipeline state and learnos-* containers");
  });
}

/**
 * Traceability check of the checkout (promotion criterion 4): for every spec in the queue, the files the
 * spec creates exist and every named acceptance test exists in tests/. With --run-tests, also runs
 * `npm test` and reports named tests that fail or are skipped. Exit code 1 if any `done` spec fails.
 */
function cmdAudit(argv: string[]): void {
  const headFiles = new Set(sh("git", ["ls-files"]).out.split(/\r?\n/).filter(Boolean));
  const testSources = [...headFiles]
    .filter((f) => f.startsWith("tests/") && /\.(ts|js|mjs)$/.test(f))
    .map((f) => readFileSync(join(ROOT, f), "utf8"))
    .join("\n");
  let output = "";
  if (argv.includes("--run-tests")) {
    const r = spawnSync("npm", ["test"], { cwd: ROOT, encoding: "utf8", shell: process.platform === "win32" });
    output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  }
  let failedDone = 0;
  for (const s of parseQueue()) {
    const contract = parseSpecContract(readSpec(s.id));
    const findings = conformanceFindings({ ...contract, listedFiles: [] }, headFiles, [], testSources, output);
    const skipped = output ? skippedAcceptance(contract, output) : [];
    const verdictText = findings.length
      ? "NON-CONFORMANT"
      : skipped.length
        ? "UNVERIFIED (skipped)"
        : output
          ? "conformant (tests ran)"
          : "conformant (static)";
    if (s.status === "done" && findings.length) failedDone++;
    console.log(
      `${s.id.padEnd(6)} ${s.status.padEnd(8)} ${verdictText}  [${contract.newFiles.length} new files, ${contract.acceptanceTests.length} named tests]`,
    );
    for (const f of findings) console.log(`         - ${f}`);
    for (const k of skipped) console.log(`         ~ skipped: "${k}"`);
  }
  if (failedDone) {
    console.log(`\n${failedDone} spec(s) marked done are non-conformant.`);
    process.exitCode = 1;
  }
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const [cmd = "status", ...rest] = process.argv.slice(2);
  if (cmd === "run") await cmdRun(rest);
  else if (cmd === "status") await cmdStatus();
  else if (cmd === "clean") await cmdClean(rest);
  else if (cmd === "audit") cmdAudit(rest);
  else if (cmd === "plan") cmdPlan(rest);
  else if (cmd === "reopen") await cmdReopen(rest);
  else {
    console.error("usage: scheduler.ts run|status|plan|clean|audit|reopen");
    process.exit(2);
  }
}
