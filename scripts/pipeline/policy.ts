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
];

export function protectedPathsTouched(changes: readonly FileChange[]): string[] {
  const hit = new Set<string>();
  for (const c of changes) {
    for (const p of [c.path, c.from]) if (p && PROTECTED_PATHS.some((re) => re.test(p))) hit.add(p);
  }
  return [...hit].sort();
}

const SENSITIVE_PATH_RE =
  /(^|\/)\.env($|\.(?!example$))|\.sqlite3?$|\.db$|\.pem$|\.key$|(^|\/)id_(rsa|ed25519)|(^|\/)data\/|auth\.json$/;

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
    if (c.status !== "D" && SENSITIVE_PATH_RE.test(c.path)) findings.push(`sensitive path added/modified: ${c.path}`);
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
  return {
    halt: null,
    requiresHumanMerge: prot.length
      ? { category: "human", code: "permission_or_infra_change", reason: `touches ${prot.join(", ")}` }
      : null,
  };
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
