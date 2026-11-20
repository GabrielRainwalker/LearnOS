/**
 * Pipeline failure policy — pure functions, no I/O.
 *
 * Every failure the scheduler or the shipper sees is classified into one of three categories
 * (decided 2026-11-11, see docs/decisions/ADR-013-pipeline-recovery.md):
 *
 *   automatic — fixed by the pipeline itself, no model, no human:
 *               closed PR, stale branch without conflict, interruption after a gate passed,
 *               transient network/provider errors, CI run stuck in queue (bounded re-runs).
 *   assisted  — a credential-free agent acts (integrator/tester), then gate + reviewer run again:
 *               code conflicts, unexpected remote changes, tests that passed before but fail after
 *               integration or in CI.
 *   human     — the pipeline stops and explains: risk of losing commits, permission/infra changes,
 *               possible credential leak, missing CI, destructive operations.
 *
 * Absence of CI is never approval.
 *
 * Erasable TypeScript only (runs under `node --experimental-strip-types` inside the shipper container).
 */

export type Category = "automatic" | "assisted" | "human";

export interface Verdict {
  category: Category;
  code: string;
  reason: string;
}

// ---------------------------------------------------------------------------
// Transient failures
// ---------------------------------------------------------------------------

const TRANSIENT_RE =
  /could not resolve host|connection (reset|refused|timed out)|operation timed out|network is unreachable|tls handshake|ssl_error|early eof|the remote end hung up|rpc failed|\b50[234]\b|bad gateway|service unavailable|gateway timeout|econnreset|etimedout|eai_again|socket hang up|secondary rate limit/i;

const RATE_LIMIT_RE = /\b429\b|rate[ _-]?limit|too many requests|quota exceeded/i;

export function isTransient(output: string): boolean {
  return TRANSIENT_RE.test(output.slice(-6000));
}

export function isRateLimited(output: string): boolean {
  return RATE_LIMIT_RE.test(output.slice(-4000));
}

const AGENT_KILLED_RE = /\bKilled\b|out of memory|OOMKilled|cannot allocate memory/i;
/** An agent container that dies this fast with an error never got to the model: infrastructure. */
export const AGENT_INSTANT_DEATH_MS = 3000;

/**
 * True when an agent container was killed (SIGKILL/SIGTERM, out of memory) or died instantly,
 * i.e. the model never ran. Such a run is infrastructure, never the agent's failure: it must not
 * consume the coder's (or integrator's) budget (audit 2026-11-14, B-04: S-16 runs 2–3 died in
 * 0.2 s under memory pressure and exhausted the coder budget).
 */
export function isAgentKilled(code: number, output: string, durationMs: number): boolean {
  if (code === 0) return false;
  if (code === 137 || code === 143) return true;
  if (AGENT_KILLED_RE.test(output.slice(-4000))) return true;
  return durationMs < AGENT_INSTANT_DEATH_MS;
}

/** Exponential backoff with a ceiling, in milliseconds. attempt starts at 0. */
export function backoffMs(attempt: number, baseMs = 5_000, maxMs = 120_000): number {
  return Math.min(maxMs, baseMs * 2 ** attempt);
}

// ---------------------------------------------------------------------------
// Diff safety scans (run on `git diff <base>...HEAD` before anything is published)
// ---------------------------------------------------------------------------

export interface FileChange {
  status: "A" | "M" | "D" | "R" | "C" | "T" | "U" | "X";
  path: string;
  /** for renames/copies */
  from?: string;
}

/** Parses `git diff --name-status -M <base>...HEAD`. */
export function parseNameStatus(text: string): FileChange[] {
  const out: FileChange[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const code = (parts[0] ?? "").charAt(0) as FileChange["status"];
    if ((code === "R" || code === "C") && parts.length >= 3)
      out.push({ status: code, from: parts[1]!, path: parts[2]! });
    else if (parts[1]) out.push({ status: code, path: parts[1] });
  }
  return out;
}

/**
 * Paths whose change alters what the pipeline is allowed to do (permissions, gates, credentials,
 * agent instructions). A coder changing these could disable its own checks → human approval.
 */
export const PROTECTED_PATHS: readonly RegExp[] = [
  /^\.github\//,
  /^opencode\.jsonc?$/,
  /^\.opencode\/agents?\//,
  /^docker\//,
  /^scripts\//,
  /^\.claude\//,
  /^CLAUDE\.md$/,
  /^AGENTS\.md$/,
  /^\.gitattributes$/,
  /^\.gitignore$/,
  /^\.gitleaks/,
  // The gate itself: type-check configuration and the canonical oracle (AGENTS.md).
  /^tsconfig[^/]*\.json$/,
  /^tests\/core\/ponder\.test\.ts$/,
  /^tests\/fixtures\//,
];

/**
 * `package.json` defines `check` and `test`, which both the worker gate and CI run. A change to its
 * `scripts` (or `engines`) could neutralise every gate, so it needs a human merge (audit A-02).
 * Dependency changes are not gate changes. Returns the changed keys.
 */
export function packageGateChanges(baseJson: string | null, headJson: string | null): string[] {
  const read = (text: string | null): Record<string, unknown> => {
    if (!text) return {};
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { __unparseable__: text };
    }
  };
  const base = read(baseJson);
  const head = read(headJson);
  const changed: string[] = [];
  if ("__unparseable__" in head) return ["package.json (unparseable)"];
  for (const field of ["scripts", "engines", "type"]) {
    if (JSON.stringify(base[field] ?? null) !== JSON.stringify(head[field] ?? null))
      changed.push(`package.json#${field}`);
  }
  return changed;
}

export function protectedPathsTouched(changes: readonly FileChange[]): string[] {
  const hit = new Set<string>();
  for (const c of changes) {
    for (const p of [c.path, c.from]) if (p && PROTECTED_PATHS.some((re) => re.test(p))) hit.add(p);
  }
  return [...hit].sort();
}

const SENSITIVE_PATH_RE =
  /(^|\/)\.env($|\.(?!example$))|\.sqlite3?$|\.db$|\.pem$|\.key$|(^|\/)id_(rsa|ed25519)|auth\.json$/;
/** A `data/` directory holds learner data, except under roots that only hold code (`extensions/**\/data/` is a command module). */
const DATA_DIR_RE = /(^|\/)data\//;
const CODE_ROOTS_RE = /^(extensions|src|tests|scripts|docs|skills)\//;

function isSensitivePath(path: string): boolean {
  return SENSITIVE_PATH_RE.test(path) || (DATA_DIR_RE.test(path) && !CODE_ROOTS_RE.test(path));
}

const SECRET_RES: ReadonlyArray<[string, RegExp]> = [
  ["github token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["github fine-grained token", /\bgithub_pat_[A-Za-z0-9_]{50,}\b/],
  ["openai-style key", /\bsk-[A-Za-z0-9_-]{24,}\b/],
  ["aws access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/** Scans added lines of a unified diff for credentials. Returns human-readable findings (no secret values). */
export function secretFindings(unifiedDiff: string, changes: readonly FileChange[] = []): string[] {
  const findings: string[] = [];
  for (const c of changes) {
    if (c.status !== "D" && isSensitivePath(c.path)) findings.push(`sensitive path added/modified: ${c.path}`);
  }
  let file = "";
  for (const line of unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      file = line.replace(/^\+\+\+ (b\/)?/, "");
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    for (const [label, re] of SECRET_RES) if (re.test(line)) findings.push(`${label} in ${file}`);
  }
  return [...new Set(findings)];
}

/** Destructive changes: deleted source/tests, fewer test cases than the base, or mass deletion. */
export function destructiveFindings(
  changes: readonly FileChange[],
  testCasesBase: number,
  testCasesHead: number,
  allowedDeletions: readonly string[] = [],
): string[] {
  const findings: string[] = [];
  const allowed = new Set(allowedDeletions);
  const deleted = changes.filter((c) => c.status === "D" && !allowed.has(c.path));
  for (const c of deleted) if (/^(tests|src|extensions|skills)\//.test(c.path)) findings.push(`deleted ${c.path}`);
  if (deleted.length > 10) findings.push(`${deleted.length} files deleted`);
  if (testCasesHead < testCasesBase) findings.push(`test cases decreased: ${testCasesBase} → ${testCasesHead}`);
  return findings;
}

/** Counts `it(`/`test(` declarations (incl. .skip/.todo/.only) in a concatenation of test sources. */
export function countTestCases(source: string): number {
  return (source.match(/(^|[^\w.])(it|test)(\.(skip|todo|only))?\s*\(/g) ?? []).length;
}

/**
 * Lost-work check after an integration (rebase/merge by the integrator).
 * `before` and `after` are the path sets changed relative to the respective merge-bases.
 * A path the spec had changed that no longer differs from develop means work may have been dropped
 * (the S-10 incident: an integrator `git stash` that was never popped).
 */
export function lostPaths(before: readonly string[], after: readonly string[]): string[] {
  const a = new Set(after);
  return before.filter((p) => !a.has(p) && p !== "package-lock.json");
}

// ---------------------------------------------------------------------------
// Pre-publish verdict
// ---------------------------------------------------------------------------

export interface PrePublishInput {
  changes: readonly FileChange[];
  unifiedDiff: string;
  testCasesBase: number;
  testCasesHead: number;
  /** Files the spec explicitly lists under "Files touched" (deletions there are intended). */
  specFiles: readonly string[];
  stashEntries: number;
  /** package.json at the base and at HEAD (null when absent). */
  packageJsonBase?: string | null;
  packageJsonHead?: string | null;
}

export interface PrePublishVerdict {
  /** Stop before pushing anything. */
  halt: Verdict | null;
  /** Push and open the PR, but never auto-merge (human approval). */
  requiresHumanMerge: Verdict | null;
}

export function prePublish(input: PrePublishInput): PrePublishVerdict {
  const secrets = secretFindings(input.unifiedDiff, input.changes);
  if (secrets.length) {
    return {
      halt: { category: "human", code: "possible_credential_leak", reason: secrets.join("; ") },
      requiresHumanMerge: null,
    };
  }
  if (input.stashEntries > 0) {
    return {
      halt: {
        category: "human",
        code: "risk_of_losing_commits",
        reason: `${input.stashEntries} stash entr${input.stashEntries === 1 ? "y" : "ies"} left in the worker`,
      },
      requiresHumanMerge: null,
    };
  }
  const destructive = destructiveFindings(input.changes, input.testCasesBase, input.testCasesHead, input.specFiles);
  if (destructive.length) {
    return {
      halt: { category: "human", code: "destructive_operation", reason: destructive.join("; ") },
      requiresHumanMerge: null,
    };
  }
  const prot = protectedPathsTouched(input.changes);
  if (input.changes.some((c) => c.path === "package.json")) {
    prot.push(...packageGateChanges(input.packageJsonBase ?? null, input.packageJsonHead ?? null));
  }
  return {
    halt: null,
    requiresHumanMerge: prot.length
      ? { category: "human", code: "permission_or_infra_change", reason: `touches ${prot.join(", ")}` }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Spec conformance (audit A-08: S-10 merged with 1 of its 6 deliverables)
// ---------------------------------------------------------------------------

export interface SpecContract {
  /** Paths marked `(new…)` under "Files touched": must exist at HEAD. */
  newFiles: string[];
  /** Every concrete path listed under "Files touched". */
  listedFiles: string[];
  /** Names inside `it("…")` under "Acceptance tests": must exist in the test sources and not fail. */
  acceptanceTests: string[];
}

function section(md: string, heading: string): string {
  const re = new RegExp(`^## ${heading}\\s*\\r?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m");
  return md.match(re)?.[1] ?? "";
}

/** A concrete repository path (not prose like "any file Biome reformats"). */
function isPath(token: string): boolean {
  return /^[\w.@-]+(\/[\w.@*-]+)*$/.test(token) && (token.includes("/") || token.includes(".")) && !token.includes("*");
}

export function parseSpecContract(md: string): SpecContract {
  const files = section(md, "Files touched");
  const newFiles: string[] = [];
  const listedFiles: string[] = [];
  for (const line of files.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+`?([^\s`(]+)`?\s*(\(([^)]*)\))?/);
    if (!m || !isPath(m[1]!)) continue;
    listedFiles.push(m[1]!);
    if (/^\s*new\b/i.test(m[3] ?? "")) newFiles.push(m[1]!);
  }
  const acceptanceTests = [...section(md, "Acceptance tests").matchAll(/\bit\("((?:[^"\\]|\\.)+)"\)/g)].map((m) =>
    m[1]!.replace(/\\"/g, '"'),
  );
  return { newFiles, listedFiles, acceptanceTests: [...new Set(acceptanceTests)] };
}

// ---------------------------------------------------------------------------
// Conflict-aware dispatch (S-53)
// ---------------------------------------------------------------------------

/** Paths listed under 'Files touched' by both contracts (exact path match, after trimming). */
export function sharedPaths(a: SpecContract, b: SpecContract): string[] {
  const inB = new Set(b.listedFiles.map((p) => p.trim()));
  const seen = new Set<string>();
  const shared: string[] = [];
  for (const raw of a.listedFiles) {
    const path = raw.trim();
    if (!path || !inB.has(path) || seen.has(path)) continue;
    seen.add(path);
    shared.push(path);
  }
  return shared;
}

export interface PlannedSpec {
  id: string;
  deps: readonly string[];
  contract: SpecContract;
}

const listedPaths = (contract: SpecContract): string[] => [
  ...new Set(contract.listedFiles.map((p) => p.trim()).filter(Boolean)),
];

/**
 * Greedy simulation of the dispatcher. It keeps queue order, starts a spec only when every dep is done
 * or was planned in an earlier wave, never starts two specs in one wave that share a path, and starts
 * at most `workers` per wave. Each spec appears exactly once. A spec whose deps can never be met goes
 * to `unschedulable` with the reason.
 */
export function planWaves(
  specs: readonly PlannedSpec[],
  doneIds: ReadonlySet<string>,
  workers: number,
): { waves: string[][]; unschedulable: { id: string; reason: string }[] } {
  const done = new Set(doneIds);
  const remaining = new Map(specs.filter((s) => !done.has(s.id)).map((s) => [s.id, s]));
  const scheduled = new Set<string>();
  const waves: string[][] = [];
  const limit = Math.max(1, Math.floor(workers) || 1);

  for (;;) {
    const wave: string[] = [];
    const wavePaths = new Set<string>();
    for (const spec of remaining.values()) {
      if (wave.length >= limit) break;
      if (spec.deps.some((d) => !done.has(d) && !scheduled.has(d))) continue;
      const paths = listedPaths(spec.contract);
      if (paths.some((p) => wavePaths.has(p))) continue;
      wave.push(spec.id);
      for (const p of paths) wavePaths.add(p);
    }
    if (!wave.length) break;
    for (const id of wave) {
      remaining.delete(id);
      scheduled.add(id);
    }
    waves.push(wave);
  }

  const known = new Set(specs.map((s) => s.id));
  const unschedulable: { id: string; reason: string }[] = [];
  for (const spec of remaining.values()) {
    const unmet = spec.deps.filter((d) => !done.has(d) && !scheduled.has(d));
    const dep = unmet[0];
    const reason =
      dep === undefined ? "no wave can start it" : known.has(dep) ? `dep ${dep} is blocked` : `dep ${dep} is missing`;
    unschedulable.push({ id: spec.id, reason });
  }
  return { waves, unschedulable };
}

/**
 * What the worker must deliver for its spec, checked after the gate. Findings go back to the coder
 * (they are the coder's work), never to a human.
 */
export function conformanceFindings(
  contract: SpecContract,
  headFiles: ReadonlySet<string>,
  changedPaths: readonly string[],
  testSources: string,
  gateOutput: string,
): string[] {
  const findings: string[] = [];
  for (const f of contract.newFiles) if (!headFiles.has(f)) findings.push(`missing new file listed by the spec: ${f}`);
  if (contract.listedFiles.length && !changedPaths.some((p) => contract.listedFiles.includes(p))) {
    findings.push("none of the files listed under 'Files touched' changed");
  }
  for (const name of contract.acceptanceTests) {
    if (!declaresTest(testSources, name)) {
      findings.push(`acceptance test not found in tests/: "${name}"`);
      continue;
    }
    const failing = gateOutput.split(/\r?\n/).some((l) => /^\s*(✖|not ok\b)/.test(l) && l.includes(name));
    if (failing) findings.push(`acceptance test fails: "${name}"`);
  }
  return findings;
}

/** True when the sources declare `it("name"` / `test("name"` (any quote style, optional .skip/.todo/.only). */
export function declaresTest(sources: string, name: string): boolean {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The literal as it can appear in source: plain, or with its own quote character escaped.
  const literals = new Set([
    `"${name}"`,
    `'${name}'`,
    `\`${name}\``,
    `"${name.replace(/"/g, '\\"')}"`,
    `'${name.replace(/'/g, "\\'")}'`,
  ]);
  const alternatives = [...literals].map(esc).join("|");
  return new RegExp(`(^|[^\\w.])(it|test)(\\.(skip|todo|only))?\\s*\\(\\s*(${alternatives})`, "m").test(sources);
}

/** Acceptance tests that the gate reported as skipped (they still need CI/runtime evidence). */
export function skippedAcceptance(contract: SpecContract, gateOutput: string): string[] {
  return contract.acceptanceTests.filter((name) =>
    gateOutput.split(/\r?\n/).some((l) => l.includes(name) && /#\s*SKIP/i.test(l)),
  );
}

// ---------------------------------------------------------------------------
// Gate failures that are not the coder's fault (audit A-13)
// ---------------------------------------------------------------------------

/** Printed by the scheduler's gate when the dependency-install step (npm ci/install) fails. */
export const GATE_INSTALL_FAILED = "GATE_STEP_FAILED: install";
const LOCKFILE_RE =
  /npm (ERR!|error) code EUSAGE|can only install packages when your package\.json and package-lock\.json|Missing: \S+ from lock file|npm (ERR!|error) code ELOCKVERIFY/i;
const NPM_NETWORK_RE =
  /npm (ERR!|error) code (ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|E5\d\d|E429)|npm (ERR!|error) network/i;
const DOCKER_RE = /Cannot connect to the Docker daemon|docker: Error response from daemon|error during connect/i;
const DISK_RE = /no space left on device|ENOSPC/i;

/**
 * Classifies a failed deterministic gate. `null` = the code under test failed (coder's job).
 * `specTouchesDeps` = the spec lists package.json or package-lock.json (then a lockfile mismatch is
 * the coder's change, not a broken base).
 */
/** Printed by docker/entrypoint.sh when a volume-mounted home dir is not writable by the agent user. */
export const SANDBOX_BROKEN = "LEARNOS_SANDBOX_BROKEN";

export function classifyGateFailure(output: string, specTouchesDeps: boolean): Verdict | null {
  const tail = output.slice(-12000);
  if (tail.includes(SANDBOX_BROKEN)) {
    const line = tail.split("\n").find((l) => l.includes(SANDBOX_BROKEN)) ?? SANDBOX_BROKEN;
    return { category: "human", code: "sandbox_volume_not_writable", reason: line.trim() };
  }
  if (DISK_RE.test(tail))
    return { category: "human", code: "infra_disk_full", reason: "the gate ran out of disk space" };
  if (DOCKER_RE.test(tail))
    return { category: "automatic", code: "infra_docker", reason: "Docker was not reachable during the gate" };
  if (NPM_NETWORK_RE.test(tail) || (isTransient(tail) && !/✖|not ok\b|error TS\d+/.test(tail))) {
    return { category: "automatic", code: "infra_network", reason: "dependency install failed on the network" };
  }
  if (LOCKFILE_RE.test(tail) && !specTouchesDeps) {
    return {
      category: "human",
      code: "lockfile_out_of_sync",
      reason:
        "npm ci rejects the lockfile of the base branch; fix the lockfile on develop (the spec does not touch dependencies)",
    };
  }
  if (tail.includes(GATE_INSTALL_FAILED) && !specTouchesDeps) {
    return {
      category: "human",
      code: "install_failed",
      reason: "dependency install failed although the spec does not touch dependencies (broken base or infrastructure)",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Required CI checks
// ---------------------------------------------------------------------------

export interface CheckRun {
  /** GitHub check-run id; higher = created later (re-runs get new ids). */
  id?: number;
  name: string;
  status: "queued" | "in_progress" | "completed" | "waiting" | "requested" | "pending";
  conclusion: string | null;
  startedAt?: string | null;
}

export type CiState =
  | { state: "success" }
  | { state: "pending"; missing: string[]; running: string[] }
  | { state: "failed"; failed: string[] };

/**
 * Evaluates the required checks for one commit. Missing, still-running, cancelled or stale required
 * checks are `pending` — never success (a cancelled run is an absence of CI, not a verdict on the code;
 * the shipper re-runs it, and a check that never completes ends as `ci_absent` → human).
 * Only an explicit `success` (or `skipped`/`neutral`, used for path-filtered jobs) for every required
 * name passes. When a check was re-run, the latest run (highest id) is the one that counts.
 */
const PASS = new Set(["success", "skipped", "neutral"]);
const NOT_A_VERDICT = new Set(["cancelled", "stale"]);

export function evaluateChecks(required: readonly string[], runs: readonly CheckRun[]): CiState {
  if (required.length === 0) return { state: "pending", missing: ["<no required checks configured>"], running: [] };
  const latest = new Map<string, CheckRun>();
  for (const r of runs) {
    const prev = latest.get(r.name);
    const newer =
      prev === undefined ||
      (r.id !== undefined && prev.id !== undefined ? r.id > prev.id : (r.startedAt ?? "") >= (prev.startedAt ?? ""));
    if (newer) latest.set(r.name, r);
  }
  const missing: string[] = [];
  const running: string[] = [];
  const failed: string[] = [];
  for (const name of required) {
    const r = latest.get(name);
    if (!r) {
      missing.push(name);
      continue;
    }
    if (r.status !== "completed") {
      running.push(name);
      continue;
    }
    const c = r.conclusion ?? "";
    if (PASS.has(c)) continue;
    if (NOT_A_VERDICT.has(c)) {
      missing.push(`${name} (${c})`);
      continue;
    }
    failed.push(`${name}: ${c}`);
  }
  if (failed.length) return { state: "failed", failed };
  if (missing.length || running.length) return { state: "pending", missing, running };
  return { state: "success" };
}

export function parseRequiredChecks(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Pull request selection
// ---------------------------------------------------------------------------

export interface PullSummary {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  /** Branch the PR was opened from (`feature/s-xx`); survives the branch's deletion after a merge. */
  headRef: string;
  /** The squash commit GitHub put on the base branch, or null while the PR is not merged. */
  mergeSha: string | null;
  labels: readonly string[];
  updatedAt: string;
}

export type PrDecision =
  | { action: "update"; number: number }
  | { action: "create"; reason: string }
  | { action: "already-merged"; number: number }
  | { action: "halt"; verdict: Verdict };

/**
 * What the shipper does with the PRs that exist for this branch.
 * - an open PR → update it
 * - a merged PR whose head is our commit → nothing to do
 * - a closed, unmerged PR labelled `hold` → a human closed it on purpose: stop
 * - otherwise (closed, or none) → open a new PR (automatic recovery)
 */
export function decidePr(pulls: readonly PullSummary[], headSha: string): PrDecision {
  const open = pulls.find((p) => p.state === "open");
  if (open) return { action: "update", number: open.number };
  const mergedHere = pulls.find((p) => p.merged && p.headSha === headSha);
  if (mergedHere) return { action: "already-merged", number: mergedHere.number };
  const latestClosed = [...pulls]
    .filter((p) => p.state === "closed" && !p.merged)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (latestClosed?.labels.includes("hold")) {
    return {
      action: "halt",
      verdict: {
        category: "human",
        code: "pr_closed_on_hold",
        reason: `PR #${latestClosed.number} was closed with label 'hold'`,
      },
    };
  }
  return {
    action: "create",
    reason: latestClosed ? `previous PR #${latestClosed.number} is closed` : "no PR for this branch",
  };
}

/**
 * The merged PR whose head branch is `branch` and whose merge commit is reachable from develop, if any.
 * A lost status push leaves a spec `running` with no state: before starting it again, the scheduler asks
 * the publisher whether its branch was already merged (S-66). A squash merge's `merge_commit_sha` is the
 * commit on develop, so `onDevelop` is what rules out a merge that never landed there.
 */
export function mergedPrFor(
  pulls: readonly PullSummary[],
  branch: string,
  onDevelop: (sha: string) => boolean,
): { number: number; mergeSha: string } | null {
  for (const p of pulls) {
    if (!p.merged || p.headRef !== branch || !p.mergeSha) continue;
    if (onDevelop(p.mergeSha)) return { number: p.number, mergeSha: p.mergeSha };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Queue status mapping
// ---------------------------------------------------------------------------

/**
 * QUEUE.md status after a pipeline stops.
 *   automatic exhausted (e.g. network down for long) → paused   (next run resumes from the checkpoint)
 *   assisted exhausted                                → blocked  (human looks at the log)
 *   human                                             → blocked  (or review when only the merge needs a human)
 */
export function statusFor(verdict: Verdict, prOpen: boolean): "paused" | "blocked" | "review" {
  if (verdict.category === "automatic") return "paused";
  if (verdict.category === "human" && prOpen && verdict.code === "permission_or_infra_change") return "review";
  if (verdict.category === "human" && prOpen && verdict.code === "auto_merge_disabled") return "review";
  return "blocked";
}
