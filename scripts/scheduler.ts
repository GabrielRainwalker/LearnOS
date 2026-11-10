#!/usr/bin/env -S node --import tsx
/**
 * Learning_OS spec scheduler — deterministic queue runner for the OpenCode agents.
 *
 *   npm run queue -- run [S-xx ...] [--workers N] [--no-merge] [--dry-run]
 *
 * Policy (decided 2026-11-10): full autonomy into `develop` — every spec whose gates pass is merged by the
 * deterministic shipper after CI; a spec with `auto-merge: false` in QUEUE.md stops at `review` for a human.
 * `main` is never touched here.
 *   npm run queue -- status
 *   npm run queue -- clean            # remove worker clones and stale containers
 *
 * What it decides without any LLM:
 *   - which specs are eligible (status pending, every dep done), in queue order
 *   - how many run at once (--workers, default 3; the real bound is the dependency graph and the OpenCode Go
 *     rate limits — a 429 in a step triggers a 90 s backoff and one re-run of that step, not a retry)
 *   - the pipeline per spec, each in its own clone under .workers/<id> mounted into its own container:
 *       coder → gate (npm run check && npm test, no model) → reviewer → [retry with findings ≤ MAX_RETRIES]
 *       → ship pr (shipper container, the only one with GH_TOKEN) → ship merge (waits for CI) → done
 *   - recovery: a failed gate/review re-enters the coder with the failure text; a timeout kills the
 *     container; after MAX_RETRIES one escalation attempt runs with `coder-pro` (stronger model,
 *     LEARNOS_ESCALATE=0 disables); then the spec is marked blocked with the log path, and the queue goes on.
 *
 * Claude Code's job shrinks to: write specs, look at `review`/`blocked`, approve merges when auto-merge is off.
 * Node built-ins only. Works from PowerShell and Git Bash (docker CLI must be on PATH).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const QUEUE_FILE = join(ROOT, "docs", "specs", "QUEUE.md");
const WORKERS_DIR = join(ROOT, ".workers");
const LOG_DIR = join(ROOT, ".opencode", "state", "logs");
const IMAGE = process.env["LEARNOS_IMAGE"] ?? "learnos-sandbox:latest";
const BASE_BRANCH = "develop";
const MAX_RETRIES = Number(process.env["LEARNOS_MAX_RETRIES"] ?? 1);
/** After the flash coder exhausts its retries, one extra attempt with `coder-pro` (DeepSeek V4 Pro, $15/mo quota). */
const ESCALATE = process.env["LEARNOS_ESCALATE"] !== "0";
const STEP_TIMEOUT_S = Number(process.env["OC_TIMEOUT"] ?? 2700);
const AGENT_VOLUMES = [
  "learnos-opencode-config:/home/agent/.config/opencode",
  "learnos-opencode-data:/home/agent/.local/share/opencode",
  "learnos-opencode-state:/home/agent/.local/state/opencode",
  "learnos-opencode-cache:/home/agent/.cache/opencode",
  "learnos-pi:/home/agent/.pi",
  "learnos-npm:/home/agent/.npm",
];

type Status = "pending" | "running" | "review" | "done" | "blocked";
interface Spec { id: string; title: string; status: Status; deps: string[]; autoMerge: boolean; line: number }

// ---------------------------------------------------------------------------
// Queue file
// ---------------------------------------------------------------------------

function parseQueue(): Spec[] {
  const lines = readFileSync(QUEUE_FILE, "utf8").split(/\r?\n/);
  const specs: Spec[] = [];
  lines.forEach((line, i) => {
    const m = line.match(/^\|\s*(S-\d+)\s*\|\s*(.*?)\s*\|\s*(\w+)\s*\|\s*(.*?)\s*\|\s*(true|false)\s*\|\s*$/);
    if (!m) return;
    const deps = m[4]!.trim() === "—" || m[4]!.trim() === "-" ? [] : m[4]!.split(",").map((d) => d.trim()).filter(Boolean);
    specs.push({ id: m[1]!, title: m[2]!, status: m[3] as Status, deps, autoMerge: m[5] === "true", line: i });
  });
  return specs;
}

function setStatus(id: string, status: Status, note?: string): void {
  const lines = readFileSync(QUEUE_FILE, "utf8").split(/\r?\n/);
  const idx = lines.findIndex((l) => l.startsWith(`| ${id} `));
  if (idx < 0) throw new Error(`spec ${id} not in QUEUE.md`);
  const cells = lines[idx]!.split("|");
  cells[3] = ` ${status} `;
  lines[idx] = cells.join("|");
  writeFileSync(QUEUE_FILE, lines.join("\n"));
  const specFile = join(ROOT, "docs", "specs", `${id}.md`);
  if (existsSync(specFile)) {
    const s = readFileSync(specFile, "utf8").replace(/^status:.*$/m, `status: ${status}${note ? ` — ${note}` : ""}`);
    writeFileSync(specFile, s);
  }
}

function eligible(specs: Spec[], only: Set<string> | null): Spec[] {
  const done = new Set(specs.filter((s) => s.status === "done").map((s) => s.id));
  return specs.filter(
    (s) => s.status === "pending" && s.deps.every((d) => done.has(d)) && (only === null || only.has(s.id)),
  );
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

interface RunResult { code: number; out: string; timedOut: boolean }

function sh(cmd: string, args: string[], opts: { cwd?: string } = {}): RunResult {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? ROOT, encoding: "utf8" });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, timedOut: false };
}

function must(r: RunResult, what: string): string {
  if (r.code !== 0) throw new Error(`${what} failed (${r.code}):\n${r.out}`);
  return r.out;
}

function runAsync(cmd: string, args: string[], log: string, timeoutS: number, onTimeout: () => void): Promise<RunResult> {
  return new Promise((res) => {
    const child = spawn(cmd, args, { cwd: ROOT });
    let out = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; onTimeout(); child.kill("SIGKILL"); }, timeoutS * 1000);
    const sink = (chunk: Buffer) => { const t = chunk.toString(); out += t; appendFileSync(log, t); };
    child.stdout.on("data", sink);
    child.stderr.on("data", sink);
    child.on("close", (code) => { clearTimeout(timer); res({ code: code ?? 1, out, timedOut }); });
  });
}

function dockerRm(name: string): void { spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" }); }

function q(s: string): string { return `'${s.replace(/'/g, `'\\''`)}'`; }

/** Run one container step. `creds` adds GH_TOKEN (shipper only). */
async function container(
  name: string, workDir: string, command: string, log: string, opts: { creds?: boolean; volumes?: boolean } = {},
): Promise<RunResult> {
  dockerRm(name);
  const args = ["run", "--rm", "--name", name, "-v", `${workDir}:/work`, "-w", "/work"];
  for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) {
    const v = process.env[k] ?? (k.endsWith("NAME") ? "learnos-agent" : "agent@learnos.local");
    args.push("-e", `${k}=${v}`);
  }
  if (opts.creds) {
    if (!process.env["GH_TOKEN"]) throw new Error("GH_TOKEN is not set; the shipper cannot publish");
    args.push("-e", "GH_TOKEN");
  }
  if (opts.volumes !== false) for (const v of AGENT_VOLUMES) args.push("-v", v);
  args.push(IMAGE, command);
  appendFileSync(log, `\n$ docker ${args.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}\n`);
  return runAsync("docker", args, log, STEP_TIMEOUT_S, () => dockerRm(name));
}

// ---------------------------------------------------------------------------
// Pipeline per spec
// ---------------------------------------------------------------------------

function log(id: string, msg: string): void {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${id} ${msg}`;
  console.log(line);
}

function prepareWorker(spec: Spec): string {
  const dir = join(WORKERS_DIR, spec.id.toLowerCase());
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(WORKERS_DIR, { recursive: true });
  must(sh("git", ["fetch", "-q", "origin", BASE_BRANCH]), "git fetch");
  must(sh("git", ["clone", "-q", "--no-local", "--branch", BASE_BRANCH, ROOT, dir]), "git clone worker");
  const origin = must(sh("git", ["remote", "get-url", "origin"]), "git remote").trim();
  must(sh("git", ["remote", "set-url", "origin", origin], { cwd: dir }), "set-url");
  must(sh("git", ["checkout", "-q", "-B", `feature/${spec.id.toLowerCase()}`], { cwd: dir }), "checkout feature");
  return dir;
}

const RATE_LIMIT_RE = /\b429\b|rate[ _-]?limit|too many requests|quota exceeded/i;
const BACKOFF_MS = Number(process.env["LEARNOS_BACKOFF_MS"] ?? 90_000);

async function agent(spec: Spec, dir: string, agentName: string, prompt: string, logFile: string): Promise<RunResult> {
  const name = `learnos-${spec.id.toLowerCase()}-${agentName}`;
  log(spec.id, `${agentName} …`);
  let r = await container(name, dir, `opencode run --auto --agent ${agentName} ${q(prompt)}`, logFile);
  if (!r.timedOut && RATE_LIMIT_RE.test(r.out.slice(-4000))) {
    log(spec.id, `${agentName} hit a provider rate limit; backing off ${BACKOFF_MS / 1000}s and re-running once`);
    await new Promise((res) => setTimeout(res, BACKOFF_MS));
    r = await container(name, dir, `opencode run --auto --agent ${agentName} ${q(prompt)}`, logFile);
  }
  return r;
}

async function gate(spec: Spec, dir: string, logFile: string): Promise<RunResult> {
  log(spec.id, "gate (npm run check && npm test, no model) …");
  const cmd = "npm install --no-audit --no-fund --ignore-scripts --silent && npm run check && npm test";
  return container(`learnos-${spec.id.toLowerCase()}-gate`, dir, cmd, logFile);
}

async function pipeline(spec: Spec, merge: boolean, dryRun: boolean): Promise<Status> {
  mkdirSync(LOG_DIR, { recursive: true });
  const logFile = join(LOG_DIR, `${spec.id}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  log(spec.id, `start → ${logFile}`);
  if (dryRun) { log(spec.id, "dry-run: would clone, run coder → gate → reviewer → ship"); return "pending"; }

  const dir = prepareWorker(spec);
  let feedback = "";
  const lastAttempt = MAX_RETRIES + (ESCALATE ? 1 : 0);
  for (let attempt = 0; attempt <= lastAttempt; attempt++) {
    const coderAgent = ESCALATE && attempt === lastAttempt ? "coder-pro" : "coder";
    if (coderAgent === "coder-pro") log(spec.id, "escalating to coder-pro (stronger model) …");
    const coderPrompt =
      `Implement docs/specs/${spec.id}.md exactly. Read AGENTS.md first. Write the acceptance tests named in the spec, then make npm run check and npm test pass. ` +
      `Do not touch files outside the spec's 'Files touched' list and never edit docs/specs/QUEUE.md. Stop when green.` +
      (feedback ? `\n\nPrevious attempt${coderAgent === "coder-pro" ? " (by a weaker model)" : ""} failed. Fix exactly this:\n${feedback.slice(-6000)}` : "");
    const c = await agent(spec, dir, coderAgent, coderPrompt, logFile);
    if (c.timedOut) { feedback = "coder timed out"; continue; }

    const g = await gate(spec, dir, logFile);
    if (g.code !== 0) { feedback = `Deterministic gate failed:\n${g.out.slice(-6000)}`; log(spec.id, "gate FAILED"); continue; }

    const r = await agent(spec, dir, "reviewer", `Review the working tree diff for docs/specs/${spec.id}.md against AGENTS.md. First line: VERDICT: PASS or VERDICT: FAIL.`, logFile);
    if (!/VERDICT:\s*PASS/.test(r.out)) { feedback = `Reviewer verdict FAIL:\n${r.out.slice(-6000)}`; log(spec.id, "reviewer FAIL"); continue; }

    // Publish loop: rebase on the latest develop (integrator on conflicts) → gate → push → merge.
    // Repeated when another PR landed in between (merge refused as not mergeable).
    const publish = await publishLoop(spec, dir, logFile, merge && spec.autoMerge);
    if (publish === "retry") { feedback = `Publishing failed after integration attempts; see log`; continue; }
    return publish;
  }
  log(spec.id, `blocked after ${lastAttempt + 1} attempts${ESCALATE ? " (incl. coder-pro escalation)" : ""}; see ${logFile}`);
  writeFileSync(join(LOG_DIR, `${spec.id}-blocked.txt`), feedback);
  return "blocked";
}

/** Returns the final status, or "retry" when integration could not be made green. */
async function publishLoop(spec: Spec, dir: string, logFile: string, autoMerge: boolean): Promise<Status | "retry"> {
  const id = spec.id.toLowerCase();
  for (let round = 0; round < 3; round++) {
    must(sh("git", ["fetch", "-q", "origin", `+${BASE_BRANCH}:${BASE_BRANCH}`], { cwd: dir }), "fetch develop into worker");
    const rb = sh("git", ["rebase", BASE_BRANCH], { cwd: dir });
    if (rb.code !== 0) {
      sh("git", ["rebase", "--abort"], { cwd: dir });
      log(spec.id, "rebase conflict → integrator …");
      const i = await agent(spec, dir, "integrator", `Rebase this branch onto the local ref ${BASE_BRANCH} and keep npm test green.`, logFile);
      if (i.timedOut) return "retry";
      const g = await gate(spec, dir, logFile);
      if (g.code !== 0) return "retry";
    } else if (round > 0) {
      const g = await gate(spec, dir, logFile);
      if (g.code !== 0) return "retry";
    }

    log(spec.id, "ship pr …");
    const pr = await container(`learnos-${id}-ship`, dir, `scripts/ship.sh pr ${spec.id} ${q(spec.title)} ${BASE_BRANCH}`, logFile, { creds: true, volumes: false });
    if (pr.code !== 0) { log(spec.id, `ship FAILED:\n${pr.out.slice(-800)}`); return "retry"; }
    const prNum = pr.out.match(/PR (\d+)/)?.[1];
    log(spec.id, `PR: ${pr.out.trim().split("\n").at(-1)}`);
    if (!autoMerge || !prNum) return "review";

    log(spec.id, `merge PR ${prNum} (waiting for CI) …`);
    const m = await container(`learnos-${id}-merge`, dir, `scripts/ship.sh merge ${prNum}`, logFile, { creds: true, volumes: false });
    if (m.code === 0) { must(sh("git", ["fetch", "-q", "origin", BASE_BRANCH]), "fetch after merge"); return "done"; }
    if (/not mergeable|merge conflict|CONFLICTING|behind/i.test(m.out)) { log(spec.id, "develop moved; re-integrating"); continue; }
    log(spec.id, `merge FAILED (CI red or protection):\n${m.out.slice(-800)}`);
    return "review";
  }
  return "retry";
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function pushStatus(): Promise<void> {
  if (!process.env["GH_TOKEN"]) return; // local only; Claude Code or the human pushes later
  const r = await container("learnos-status", ROOT, "scripts/ship.sh push-status", join(LOG_DIR, "status.log"), { creds: true, volumes: false });
  if (r.code !== 0) console.warn("warn: could not push queue status:\n" + r.out.slice(-800));
}

async function cmdRun(argv: string[]): Promise<void> {
  const workers = Number(argv.find((a) => a.startsWith("--workers="))?.split("=")[1] ?? argv[argv.indexOf("--workers") + 1] ?? 3) || 3;
  const merge = !argv.includes("--no-merge");
  const dryRun = argv.includes("--dry-run");
  const ids = argv.filter((a) => /^S-\d+$/.test(a));
  const only = ids.length ? new Set(ids) : null;

  const branch = sh("git", ["branch", "--show-current"]).out.trim();
  if (branch !== BASE_BRANCH) console.warn(`warn: root checkout is on '${branch}', expected '${BASE_BRANCH}'. Workers clone origin/${BASE_BRANCH} anyway.`);
  if (!dryRun) {
    const ps = sh("docker", ["ps", "--filter", "name=learnos-", "--format", "{{.Names}}"]);
    if (ps.code !== 0) throw new Error(`Docker daemon not reachable (is Docker Desktop running?):\n${ps.out.trim()}`);
    if (ps.out.trim()) throw new Error(`containers still running from a previous run:\n${ps.out.trim()}\nInspect with docker logs, then: npm run queue -- clean`);
  }
  mkdirSync(LOG_DIR, { recursive: true });

  const running = new Map<string, Promise<void>>();
  const finished: Record<string, Status> = {};
  const attempted = new Set<string>(); // never re-run a spec within one session
  for (;;) {
    const specs = parseQueue();
    const ready = eligible(specs, only).filter((s) => !running.has(s.id) && !attempted.has(s.id));
    while (running.size < workers && ready.length) {
      const spec = ready.shift()!;
      attempted.add(spec.id);
      if (!dryRun) setStatus(spec.id, "running");
      const p = pipeline(spec, merge, dryRun)
        .catch((e: Error) => { log(spec.id, `error: ${e.message}`); return "blocked" as Status; })
        .then(async (status) => { if (!dryRun) { setStatus(spec.id, status); await pushStatus(); } finished[spec.id] = status; running.delete(spec.id); });
      running.set(spec.id, p);
    }
    if (running.size === 0) break;
    await Promise.race(running.values());
  }
  console.log("\n== queue finished");
  for (const [id, st] of Object.entries(finished)) console.log(`  ${id}: ${st}`);
  const left = eligible(parseQueue(), only);
  if (left.length === 0 && parseQueue().some((s) => s.status === "pending")) console.log("  remaining pending specs are waiting on deps that are not done (blocked/review).");
}

function cmdStatus(): void {
  for (const s of parseQueue()) console.log(`${s.id.padEnd(6)} ${s.status.padEnd(8)} deps=[${s.deps.join(",")}] auto-merge=${s.autoMerge}  ${s.title}`);
  const ps = sh("docker", ["ps", "--filter", "name=learnos-", "--format", "{{.Names}}\t{{.Status}}"]);
  if (ps.code !== 0) console.log("\ndocker: not reachable");
  else console.log(ps.out.trim() ? `\ncontainers:\n${ps.out.trim()}` : "\ncontainers: none");
}

function cmdClean(): void {
  const ps = sh("docker", ["ps", "-a", "--filter", "name=learnos-", "--format", "{{.Names}}"]).out.trim();
  for (const n of ps.split(/\r?\n/).filter(Boolean)) dockerRm(n);
  rmSync(WORKERS_DIR, { recursive: true, force: true });
  console.log("removed worker clones and learnos-* containers");
}

const [cmd = "status", ...rest] = process.argv.slice(2);
if (cmd === "run") await cmdRun(rest);
else if (cmd === "status") cmdStatus();
else if (cmd === "clean") cmdClean();
else { console.error("usage: scheduler.ts run|status|clean"); process.exit(2); }
