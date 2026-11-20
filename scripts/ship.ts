/**
 * Deterministic publisher. Runs ONLY inside the `shipper` container — the only process with GH_TOKEN.
 * No model is involved. GitHub is driven through the REST API (no gh GraphQL: Projects-classic breakage).
 *
 *   node scripts/ship.ts publish <SPEC_ID> "<title>" [expectedRemoteSha|-]
 *       push feature branch (lease-protected), open/update/re-open PR            → RESULT {outcome, pr, sha}
 *   node scripts/ship.ts merge <PR> <expectedHeadSha>
 *       wait for the REQUIRED checks on that exact commit, verify the branch is not behind develop,
 *       squash-merge pinned to that sha, delete the branch                        → RESULT {outcome, ...}
 *   node scripts/ship.ts retrigger <expectedRemoteSha>
 *       push an empty commit to re-trigger CI when no run was ever created         → RESULT {outcome, sha}
 *   node scripts/ship.ts push-status
 *       commit docs/specs/** status changes to develop and push                   → RESULT {outcome}
 *   node scripts/ship.ts merged-pr <branch>
 *       read-only: did a PR for this branch merge into develop?                   → RESULT {outcome, pr?, sha?}
 *
 * Outcomes are data for the scheduler; this script never decides to rewrite code.
 * It never pushes to, merges into, or reads protections of `main`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  backoffMs,
  type CheckRun,
  decidePr,
  evaluateChecks,
  isTransient,
  mergedPrFor,
  type PullSummary,
  parseRequiredChecks,
} from "./pipeline/policy.ts";

const BASE = "develop";
const BRANCH_RE = /^feature\/s-\d+(-r\d+)?$/;
const CI_TIMEOUT_MS = Number(process.env["LEARNOS_CI_TIMEOUT_MS"] ?? 40 * 60_000);
const CI_STALL_MS = Number(process.env["LEARNOS_CI_STALL_MS"] ?? 12 * 60_000);
const POLL_MS = Number(process.env["LEARNOS_CI_POLL_MS"] ?? 20_000);
const TOKEN = process.env["GH_TOKEN"] ?? "";
/** REST base. Default github.com; overridable for GitHub Enterprise or the local pipeline simulator. */
const API = (process.env["LEARNOS_GITHUB_API"] ?? "https://api.github.com").replace(/\/$/, "");
/** When set (owner/name), refuse to act on any other repository. */
const EXPECTED_REPO = process.env["LEARNOS_EXPECTED_REPO"] ?? "";

type Json = Record<string, unknown>;

function result(obj: Json): never {
  console.log(`RESULT ${JSON.stringify(obj)}`);
  process.exit(0);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

function git(args: string[], allowFail = false): { code: number; out: string } {
  const r = spawnSync("git", args, { encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (!allowFail && r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${out}`);
  return { code: r.status ?? 1, out };
}

async function gitRetry(args: string[]): Promise<{ code: number; out: string }> {
  let last = { code: 1, out: "" };
  for (let i = 0; i < 4; i++) {
    last = git(args, true);
    if (last.code === 0 || !isTransient(last.out)) return last;
    console.error(`transient git failure, retrying: ${last.out.split("\n").at(-1)}`);
    await sleep(backoffMs(i));
  }
  return last;
}

function repoSlug(): string {
  const url = git(["remote", "get-url", "origin"]).out;
  const m = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(\.git)?\/?$/i);
  if (!m) throw new Error(`origin is not a GitHub remote: ${url}`);
  const slug = `${m[1]}/${m[2]}`;
  if (EXPECTED_REPO && slug.toLowerCase() !== EXPECTED_REPO.toLowerCase()) {
    result({
      outcome: "halt",
      verdict: {
        category: "human",
        code: "unexpected_repository",
        reason: `origin is ${slug}, expected ${EXPECTED_REPO}`,
      },
    });
  }
  return slug;
}

function currentBranch(): string {
  const b = git(["branch", "--show-current"]).out;
  if (!BRANCH_RE.test(b)) throw new Error(`refusing to publish from '${b}' (only feature/s-NN[-rN])`);
  return b;
}

// ---------------------------------------------------------------------------
// GitHub REST
// ---------------------------------------------------------------------------

async function api(method: string, path: string, body?: Json): Promise<{ status: number; data: any }> {
  if (!TOKEN) throw new Error("GH_TOKEN missing: ship.ts must run in the shipper container");
  if (/\/(branches\/main|git\/refs\/heads\/main)\b/.test(path)) throw new Error("ship.ts never touches main");
  if (
    EXPECTED_REPO &&
    path.startsWith("/repos/") &&
    !path.toLowerCase().startsWith(`/repos/${EXPECTED_REPO.toLowerCase()}/`)
  ) {
    throw new Error(`refusing API call outside ${EXPECTED_REPO}`);
  }
  let lastErr = "";
  for (let i = 0; i < 5; i++) {
    try {
      const init: RequestInit = {
        method,
        headers: {
          authorization: `Bearer ${TOKEN}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "learnos-shipper",
        },
      };
      if (body) init.body = JSON.stringify(body);
      const res = await fetch(`${API}${path}`, init);
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (res.status >= 500 || (res.status === 403 && /secondary rate limit/i.test(text)) || res.status === 429) {
        lastErr = `${res.status} ${text.slice(0, 200)}`;
        await sleep(backoffMs(i));
        continue;
      }
      return { status: res.status, data };
    } catch (e) {
      lastErr = (e as Error).message;
      await sleep(backoffMs(i));
    }
  }
  result({ outcome: "transient", detail: `GitHub API unreachable: ${lastErr}` });
}

function pullSummary(p: any): PullSummary {
  return {
    number: p.number,
    state: p.state,
    merged: Boolean(p.merged_at),
    headSha: p.head?.sha ?? "",
    headRef: p.head?.ref ?? "",
    mergeSha: p.merge_commit_sha ?? null,
    labels: (p.labels ?? []).map((l: any) => l.name),
    updatedAt: p.updated_at ?? "",
  };
}

// ---------------------------------------------------------------------------
// publish
// ---------------------------------------------------------------------------

async function publish(spec: string, title: string, expectedRemote: string): Promise<void> {
  const slug = repoSlug();
  const [owner] = slug.split("/");
  const branch = currentBranch();
  if (git(["status", "--porcelain"]).out)
    throw new Error("worker tree is dirty; the scheduler must checkpoint before publishing");
  const head = git(["rev-parse", "HEAD"]).out;

  // 1. Push, lease-protected. Never force over commits we did not author in this run.
  const f = await gitRetry(["fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const remote = f.code === 0 ? git(["rev-parse", `refs/remotes/origin/${branch}`], true).out : "";
  let lease = expectedRemote === "-" ? "" : expectedRemote;
  if (remote && remote !== lease) {
    const isAncestor = git(["merge-base", "--is-ancestor", remote, head], true).code === 0;
    if (isAncestor) {
      lease = remote; // fast-forward of our own previous push
    } else if (!lease) {
      // Fresh run over a stale branch from an earlier attempt: archive it, nothing is lost.
      const archive = `archive/${branch.replace(/\//g, "-")}-${remote.slice(0, 7)}`;
      const a = await gitRetry(["push", "-q", "origin", `${remote}:refs/heads/${archive}`]);
      if (a.code !== 0) result({ outcome: isTransient(a.out) ? "transient" : "error", detail: a.out });
      console.error(`stale remote ${branch}@${remote.slice(0, 7)} archived as ${archive}`);
      lease = remote;
    } else {
      result({
        outcome: "remote-diverged",
        detail: `origin/${branch} is ${remote.slice(0, 7)}, expected ${lease.slice(0, 7)}; it has commits this run did not push`,
        remote,
      });
    }
  }
  if (remote !== head) {
    const p = await gitRetry([
      "push",
      "-q",
      `--force-with-lease=refs/heads/${branch}:${lease}`,
      "origin",
      `HEAD:refs/heads/${branch}`,
    ]);
    if (p.code !== 0) {
      if (/stale info|rejected/i.test(p.out)) result({ outcome: "remote-diverged", detail: p.out });
      result({ outcome: isTransient(p.out) ? "transient" : "error", detail: p.out });
    }
  }

  // 2. PR: update the open one, recreate if closed, detect an already-merged resume.
  const list = await api(
    "GET",
    `/repos/${slug}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all&per_page=50`,
  );
  const pulls = (list.data ?? []).map(pullSummary);
  const decision = decidePr(pulls, head);
  const body = prBody(spec);
  if (decision.action === "halt") result({ outcome: "halt", verdict: decision.verdict });
  if (decision.action === "already-merged") result({ outcome: "merged", pr: decision.number, sha: head });
  if (decision.action === "update") {
    await api("PATCH", `/repos/${slug}/pulls/${decision.number}`, { body });
    result({ outcome: "published", pr: decision.number, sha: head });
  }
  const created = await api("POST", `/repos/${slug}/pulls`, {
    title: `${spec}: ${title}`,
    head: branch,
    base: BASE,
    body,
  });
  if (created.status !== 201)
    result({ outcome: "error", detail: `create PR → ${created.status} ${JSON.stringify(created.data).slice(0, 400)}` });
  console.error(`opened PR #${created.data.number} (${decision.reason})`);
  result({ outcome: "published", pr: created.data.number, sha: head, created: true });
}

function prBody(spec: string): string {
  const file = `docs/specs/${spec}.md`;
  const accept = existsSync(file)
    ? (readFileSync(file, "utf8").match(/## Acceptance tests\n([\s\S]*?)(\n## |$)/)?.[1] ?? "")
        .replace(/^- /gm, "- [x] ")
        .trim()
    : "";
  return [
    `Spec: \`${file}\``,
    "",
    accept,
    "",
    "Gates passed in the worker: deterministic `npm run check && npm test`, reviewer `VERDICT: PASS`, pre-publish safety scan.",
    "Merged only after every required check in `.github/required-checks.txt` succeeds on this exact commit.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// merged-pr (read-only)
// ---------------------------------------------------------------------------

/**
 * Answers the scheduler's pre-start question: is there a merged PR for `branch` whose merge commit is
 * reachable from develop? Read-only — no push, no comment, no label; it only fetches develop.
 * A fresh spec has no merged PR for its branch, so this can never claim one.
 */
async function mergedPr(branch: string): Promise<void> {
  if (!BRANCH_RE.test(branch)) {
    console.error(`refusing to look up '${branch}' (only feature/s-NN[-rN])`);
    result({ outcome: "none" });
  }
  const slug = repoSlug();
  const [owner] = slug.split("/");
  const ref = `refs/remotes/origin/${BASE}`;
  const fetched = await gitRetry(["fetch", "-q", "origin", `+refs/heads/${BASE}:${ref}`]);
  if (fetched.code !== 0) console.error(`could not fetch ${BASE}, using the local ${ref}: ${fetched.out.slice(-300)}`);
  const list = await api(
    "GET",
    `/repos/${slug}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&base=${BASE}&state=closed&per_page=50`,
  );
  const pulls = (list.data ?? []).map(pullSummary);
  const found = mergedPrFor(pulls, branch, (sha) => git(["merge-base", "--is-ancestor", sha, ref], true).code === 0);
  if (found) result({ outcome: "merged", pr: found.number, sha: found.mergeSha });
  result({ outcome: "none" });
}

// ---------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------

function requiredChecks(): string[] {
  // Read from the trusted snapshot of origin/develop (mounted read-only), never from the branch being merged.
  const file = `${process.env["LEARNOS_TRUSTED"] ?? "."}/.github/required-checks.txt`;
  return existsSync(file) ? parseRequiredChecks(readFileSync(file, "utf8")) : [];
}

async function merge(prNumber: string, expected: string): Promise<void> {
  const slug = repoSlug();
  const required = requiredChecks();
  if (required.length === 0)
    result({
      outcome: "ci-absent",
      detail: ".github/required-checks.txt is missing or empty; refusing to merge without CI",
    });

  const started = Date.now();
  let recoveries = 0;
  for (;;) {
    const pr = (await api("GET", `/repos/${slug}/pulls/${prNumber}`)).data;
    if (pr.merged_at) result({ outcome: "merged", pr: Number(prNumber), sha: pr.merge_commit_sha });
    if (pr.state === "closed") result({ outcome: "pr-closed", pr: Number(prNumber) });
    if (pr.base?.ref !== BASE)
      result({
        outcome: "halt",
        verdict: { category: "human", code: "unexpected_base", reason: `PR base is ${pr.base?.ref}` },
      });
    if (pr.head?.sha !== expected)
      result({
        outcome: "head-moved",
        detail: `PR head ${String(pr.head?.sha).slice(0, 7)} ≠ expected ${expected.slice(0, 7)}`,
      });

    const cmp = (await api("GET", `/repos/${slug}/compare/${BASE}...${expected}`)).data;
    if ((cmp?.behind_by ?? 0) > 0) result({ outcome: "behind", behindBy: cmp.behind_by });

    const fetched = await requiredCheckRuns(slug, expected);
    if (fetched === null) {
      result({
        outcome: "halt",
        verdict: {
          category: "human",
          code: "token_cannot_read_ci",
          reason:
            "GH_TOKEN can read neither check runs (Checks: read) nor Actions jobs (Actions: read); refusing to merge without seeing CI",
        },
      });
    }
    const ci = evaluateChecks(
      required,
      fetched.map((r) => r.run),
    );
    if (ci.state === "failed") {
      const urls = fetched
        .filter(
          (r) =>
            r.run.conclusion && !["success", "skipped", "neutral", "cancelled", "stale"].includes(r.run.conclusion),
        )
        .map((r) => `${r.run.name}: ${r.url}`);
      result({ outcome: "ci-failed", failed: ci.failed, urls, summary: await failedLogTail(slug, expected) });
    }
    if (ci.state === "success") break;

    const elapsed = Date.now() - started;
    if (ci.missing.some((m) => /\((cancelled|stale)\)$/.test(m)) && recoveries < 2) {
      await recoverStuckCi(slug, expected); // a cancelled required run is re-run right away
      recoveries++;
      await sleep(POLL_MS);
      continue;
    }
    if (elapsed > CI_TIMEOUT_MS)
      result({
        outcome: "ci-absent",
        detail: `required checks not finished after ${Math.round(elapsed / 60000)} min: missing=${ci.missing.join(", ")} running=${ci.running.join(", ")}`,
      });
    if (elapsed > CI_STALL_MS * (recoveries + 1)) {
      const fixed = await recoverStuckCi(slug, expected);
      if (fixed === "no-runs") result({ outcome: "ci-missing", detail: "no workflow run exists for this commit" });
      recoveries++;
      if (recoveries > 2) result({ outcome: "ci-absent", detail: "CI stayed stuck after 2 cancel+rerun recoveries" });
    }
    await sleep(POLL_MS);
  }

  // Squash title = PR title, not the single checkpoint commit's "wip(S-xx): gated after coder run 1"
  // (audit 2026-11-14, B-05): develop's history must say what each spec delivered.
  const title = String((await api("GET", `/repos/${slug}/pulls/${prNumber}`)).data?.title ?? "").trim();
  const m = await api("PUT", `/repos/${slug}/pulls/${prNumber}/merge`, {
    merge_method: "squash",
    sha: expected,
    ...(title ? { commit_title: `${title} (#${prNumber})` } : {}),
  });
  if (m.status === 200 && m.data?.merged) {
    await api(
      "DELETE",
      `/repos/${slug}/git/refs/heads/${encodeURIComponent((await api("GET", `/repos/${slug}/pulls/${prNumber}`)).data.head.ref)}`,
    );
    result({ outcome: "merged", pr: Number(prNumber), sha: m.data.sha });
  }
  if (m.status === 409) result({ outcome: "head-moved", detail: m.data?.message });
  if (m.status === 405) {
    const pr = (await api("GET", `/repos/${slug}/pulls/${prNumber}`)).data;
    result({ outcome: pr.mergeable_state === "dirty" ? "conflict" : "behind", detail: m.data?.message });
  }
  result({ outcome: "error", detail: `merge → ${m.status} ${JSON.stringify(m.data).slice(0, 400)}` });
}

/**
 * Check runs for one commit. Primary source: the Checks API (fine-grained token needs "Checks: read").
 * Fallback: the jobs of the Actions workflow runs for that commit ("Actions: read") — every required
 * check here is an Actions job, and job names equal check-run names. null = the token can read neither.
 */
let warnedFallback = false;
async function requiredCheckRuns(slug: string, sha: string): Promise<Array<{ run: CheckRun; url: string }> | null> {
  const checks = await api("GET", `/repos/${slug}/commits/${sha}/check-runs?per_page=100`);
  if (checks.status === 200) {
    return (checks.data?.check_runs ?? []).map((c: any) => ({
      run: { id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, startedAt: c.started_at },
      url: c.html_url,
    }));
  }
  const runs = await api("GET", `/repos/${slug}/actions/runs?head_sha=${sha}&per_page=50`);
  if (runs.status !== 200) return null;
  if (!warnedFallback) {
    console.error(`check-runs API returned ${checks.status} (token lacks "Checks: read"?); using Actions jobs instead`);
    warnedFallback = true;
  }
  const out: Array<{ run: CheckRun; url: string }> = [];
  for (const run of runs.data?.workflow_runs ?? []) {
    const jobs = await api("GET", `/repos/${slug}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    if (jobs.status !== 200) return null;
    for (const j of jobs.data?.jobs ?? []) {
      out.push({
        run: { id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, startedAt: j.started_at },
        url: j.html_url,
      });
    }
  }
  return out;
}

/** Cancels runs stuck in queue for this commit and re-runs them. */
async function recoverStuckCi(slug: string, sha: string): Promise<"recovered" | "no-runs" | "nothing-stuck"> {
  const runs = (await api("GET", `/repos/${slug}/actions/runs?head_sha=${sha}&per_page=50`)).data?.workflow_runs ?? [];
  if (runs.length === 0) return "no-runs";
  let acted = false;
  for (const run of runs) {
    if (run.status === "completed" && ["cancelled", "stale"].includes(run.conclusion)) {
      console.error(`CI run ${run.id} was ${run.conclusion}; re-run`);
      await api("POST", `/repos/${slug}/actions/runs/${run.id}/rerun`);
      acted = true;
      continue;
    }
    if (!["queued", "waiting", "pending", "requested"].includes(run.status)) continue;
    console.error(`CI run ${run.id} stuck in '${run.status}' since ${run.created_at}; cancel + re-run`);
    await api("POST", `/repos/${slug}/actions/runs/${run.id}/cancel`);
    for (let i = 0; i < 12; i++) {
      const s = (await api("GET", `/repos/${slug}/actions/runs/${run.id}`)).data;
      if (s?.status === "completed") break;
      if (i === 6) await api("POST", `/repos/${slug}/actions/runs/${run.id}/force-cancel`);
      await sleep(5_000);
    }
    await api("POST", `/repos/${slug}/actions/runs/${run.id}/rerun`);
    acted = true;
  }
  return acted ? "recovered" : "nothing-stuck";
}

async function failedLogTail(slug: string, sha: string): Promise<string> {
  const runs = (await api("GET", `/repos/${slug}/actions/runs?head_sha=${sha}&per_page=20`)).data?.workflow_runs ?? [];
  const lines: string[] = [];
  for (const run of runs.filter((r: any) => r.conclusion === "failure")) {
    const jobs = (await api("GET", `/repos/${slug}/actions/runs/${run.id}/jobs`)).data?.jobs ?? [];
    for (const job of jobs.filter((j: any) => j.conclusion === "failure")) {
      const failedSteps = (job.steps ?? []).filter((s: any) => s.conclusion === "failure").map((s: any) => s.name);
      lines.push(`${job.name}: failed step(s) ${failedSteps.join(", ")} — ${job.html_url}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// retrigger / push-status
// ---------------------------------------------------------------------------

async function retrigger(expected: string): Promise<void> {
  repoSlug(); // repository guard
  const branch = currentBranch();
  git(["commit", "-q", "--allow-empty", "-m", "ci: retrigger required checks [pipeline]"]);
  const head = git(["rev-parse", "HEAD"]).out;
  const p = await gitRetry([
    "push",
    "-q",
    `--force-with-lease=refs/heads/${branch}:${expected}`,
    "origin",
    `HEAD:refs/heads/${branch}`,
  ]);
  if (p.code !== 0)
    result({
      outcome: /stale info|rejected/i.test(p.out) ? "remote-diverged" : isTransient(p.out) ? "transient" : "error",
      detail: p.out,
    });
  result({ outcome: "published", sha: head });
}

async function pushStatus(): Promise<void> {
  repoSlug(); // repository guard
  if (git(["branch", "--show-current"]).out !== BASE) throw new Error(`push-status runs on ${BASE} only`);
  git(["add", "docs/specs"]);
  const staged = git(["diff", "--cached", "--name-only"]).out.split("\n").filter(Boolean);
  if (staged.length === 0) result({ outcome: "unchanged" });
  const foreign = staged.filter((f) => !f.startsWith("docs/specs/"));
  if (foreign.length) throw new Error(`push-status only commits docs/specs/**; staged: ${foreign.join(", ")}`);
  git(["commit", "-q", "-m", "docs(specs): queue status update [scheduler]"]);
  for (let i = 0; i < 4; i++) {
    const pull = await gitRetry(["pull", "-q", "--rebase", "--autostash", "origin", BASE]);
    if (pull.code !== 0) {
      git(["rebase", "--abort"], true);
      result({ outcome: "error", detail: pull.out });
    }
    const p = await gitRetry(["push", "-q", "origin", `HEAD:refs/heads/${BASE}`]);
    if (p.code === 0) result({ outcome: "pushed" });
    if (!/rejected|non-fast-forward/i.test(p.out))
      result({ outcome: isTransient(p.out) ? "transient" : "error", detail: p.out });
  }
  result({ outcome: "transient", detail: "develop kept moving" });
}

// ---------------------------------------------------------------------------

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === "publish") await publish(args[0] ?? "", args[1] ?? "", args[2] ?? "-");
  else if (cmd === "merge") await merge(args[0] ?? "", args[1] ?? "");
  else if (cmd === "retrigger") await retrigger(args[0] ?? "");
  else if (cmd === "push-status") await pushStatus();
  else if (cmd === "merged-pr") await mergedPr(args[0] ?? "");
  else {
    console.error("usage: ship.ts publish|merge|retrigger|push-status|merged-pr");
    process.exit(2);
  }
} catch (e) {
  result({ outcome: "error", detail: (e as Error).message });
}
