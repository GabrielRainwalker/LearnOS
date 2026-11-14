/**
 * Real-GitHub pipeline test against the throwaway repository GabrielRainwalker/LearnOS-pipeline-sandbox.
 * Runs the REAL scheduler + shipper + Docker + GitHub Actions; only the agents are fake (no model is called):
 * the learnos-pipeline-fake image is learnos-sandbox:latest with `opencode` replaced by bin/opencode.
 *
 *   LEARNOS_SANDBOX_GH_TOKEN=… npm run pipeline:sandbox [-- R1 R4 …] [--keep]
 *
 * Safety rules (Gabriel, 2026-11-11), enforced in code, not by convention:
 *   - the only credential is LEARNOS_SANDBOX_GH_TOKEN. It is never printed, logged, written to disk or
 *     put on a command line: children get it through their environment only (GH_TOKEN for the
 *     scheduler/shipper, a GIT_CONFIG_* http header scoped to the sandbox URL for host git);
 *   - aborts if it equals GH_TOKEN/GITHUB_TOKEN of the calling shell (never reuse the production token);
 *   - before anything: the API must report exactly the sandbox repo, private; and the token must NOT be
 *     able to read GabrielRainwalker/LearnOS (404) — otherwise abort;
 *   - every API call and every git remote is checked against the sandbox; any other target aborts;
 *   - destructive operations (force-push develop, delete branches, close PRs, disable/enable a workflow)
 *     happen only in the sandbox. No Administration permission is used.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OWNER = "GabrielRainwalker";
const NAME = "LearnOS-pipeline-sandbox";
const EXPECTED = `${OWNER}/${NAME}`;
const EXPECTED_URL = `https://github.com/${EXPECTED}.git`;
const PRODUCTION = `${OWNER}/LearnOS`;
const API = "https://api.github.com";
const BASE_IMAGE = "learnos-sandbox:latest";
const FAKE_IMAGE = "learnos-pipeline-fake:latest";
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const TOKEN = process.env["LEARNOS_SANDBOX_GH_TOKEN"] ?? "";

function die(msg: string): never {
  console.error(`\n✖ ${msg}`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// Credential plumbing (the value never leaves process environments)
// ---------------------------------------------------------------------------

/** Environment for every child: the sandbox token only, production tokens removed. */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "LEARNOS_SANDBOX_GH_TOKEN"]) delete env[k];
  for (const k of Object.keys(env)) if (k.startsWith("GIT_CONFIG_")) delete env[k];
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "3",
    // Scoped to the sandbox URL: git sends it to no other repository.
    GIT_CONFIG_KEY_0: `http.${EXPECTED_URL}.extraheader`,
    GIT_CONFIG_VALUE_0: header,
    // No credential helper: the user's stored (production) credentials are never consulted.
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: "",
    GIT_CONFIG_KEY_2: "core.askPass",
    GIT_CONFIG_VALUE_2: "",
  });
  return { ...env, ...extra };
}

/** Replaces any accidental occurrence of the token (or its header form) before text is shown or saved. */
function redact(text: string): string {
  if (!TOKEN) return text;
  const b64 = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
  return text.split(TOKEN).join("[REDACTED]").split(b64).join("[REDACTED]");
}

function git(args: string[], cwd: string, allowFail = false): { code: number; out: string } {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: childEnv() });
  const out = redact(`${r.stdout ?? ""}${r.stderr ?? ""}`.trim());
  if (!allowFail && r.status !== 0) die(`git ${args.join(" ")} failed in ${cwd}:\n${out}`);
  return { code: r.status ?? 1, out };
}

function assertSandboxRemote(dir: string): void {
  const url = git(["remote", "get-url", "origin"], dir).out;
  if (url !== EXPECTED_URL)
    die(`refusing to operate: origin of ${dir} is '${url}', expected exactly '${EXPECTED_URL}'`);
}

async function api(
  method: string,
  path: string,
  body?: unknown,
  opts: { probe?: boolean } = {},
): Promise<{ status: number; data: any }> {
  const inSandbox = path === `/repos/${EXPECTED}` || path.startsWith(`/repos/${EXPECTED}/`);
  if (!inSandbox && !(opts.probe && method === "GET")) die(`refusing API call outside ${EXPECTED}: ${method} ${path}`);
  const init: RequestInit = {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "learnos-pipeline-sandbox-test",
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`${API}${path}`, init);
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

async function preflight(): Promise<void> {
  if (!TOKEN)
    die(
      "LEARNOS_SANDBOX_GH_TOKEN is not set. Export the sandbox fine-grained token in this shell (it is read from the environment only).",
    );
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    if (process.env[k] && process.env[k] === TOKEN)
      die(`LEARNOS_SANDBOX_GH_TOKEN equals ${k}: refusing to reuse the production credential.`);
  }
  const repo = await api("GET", `/repos/${EXPECTED}`);
  if (repo.status !== 200)
    die(`cannot read ${EXPECTED} with the sandbox token (HTTP ${repo.status}). Check the token's repository access.`);
  if (repo.data.full_name !== EXPECTED) die(`API returned '${repo.data.full_name}', expected exactly '${EXPECTED}'`);
  if (repo.data.private !== true) die(`${EXPECTED} is not private; refusing.`);
  const prod = await api("GET", `/repos/${PRODUCTION}`, undefined, { probe: true });
  if (prod.status === 200)
    die(`the sandbox token can read ${PRODUCTION}. It must be scoped to ${NAME} only. Refusing.`);
  console.log(`✔ token reaches ${EXPECTED} (private) and cannot see ${PRODUCTION} (HTTP ${prod.status})`);

  const d = spawnSync("docker", ["image", "inspect", BASE_IMAGE], { stdio: "ignore" });
  if (d.status !== 0)
    die(`Docker image ${BASE_IMAGE} not found (build it first: docker compose -f docker/compose.yml build).`);
  const ctx = mkdtempSync(join(tmpdir(), "learnos-fake-image-"));
  cpSync(join(REPO, "scripts", "pipeline-sim", "bin", "opencode"), join(ctx, "opencode"));
  writeFileSync(
    join(ctx, "Dockerfile"),
    `FROM ${BASE_IMAGE}\nCOPY --chown=agent:agent opencode /home/agent/.opencode/bin/opencode\nRUN chmod +x /home/agent/.opencode/bin/opencode && opencode --version | grep -q fake\n`,
  );
  const b = spawnSync("docker", ["build", "-q", "-t", FAKE_IMAGE, ctx], { encoding: "utf8" });
  rmSync(ctx, { recursive: true, force: true });
  if (b.status !== 0) die(`could not build ${FAKE_IMAGE}:\n${b.stdout}${b.stderr}`);
  console.log(`✔ ${FAKE_IMAGE} built (agents are fake: no model is called)`);
}

/** npm ci needs every platform entry of esbuild's optional deps in the lockfile (audit A-01, PR #13). */
function lockfileComplete(lockText: string): string[] {
  const lock = JSON.parse(lockText);
  const pkgs = lock.packages ?? {};
  const optional = Object.keys(pkgs["node_modules/esbuild"]?.optionalDependencies ?? {});
  return optional.filter((p) => !pkgs[`node_modules/${p}`]);
}

// ---------------------------------------------------------------------------
// Seed: the pipeline code under test + a one-spec queue
// ---------------------------------------------------------------------------

const FEATURE = {
  "src/sandbox-feature.ts": "export const sandboxFeature = (): number => 42;\n",
  "tests/sandbox-feature.test.ts": [
    'import assert from "node:assert/strict";',
    'import { it } from "node:test";',
    'import { sandboxFeature } from "../src/sandbox-feature.ts";',
    'it("sandbox feature works", () => assert.equal(sandboxFeature(), 42));',
    "",
  ].join("\n"),
};

function specFiles(id: string): Record<string, string> {
  return {
    "docs/specs/QUEUE.md": `# Spec queue (pipeline sandbox)\n\n| id | title | status | deps | auto-merge |\n|---|---|---|---|---|\n| ${id} | Sandbox feature | pending | — | true |\n`,
    [`docs/specs/${id}.md`]: [
      `# ${id} — Sandbox feature`,
      "status: pending",
      "deps: []",
      "auto-merge: true",
      "",
      "## Goal",
      "Pipeline test fixture: a function that returns 42.",
      "",
      "## Files touched",
      "- src/sandbox-feature.ts (new)",
      "- tests/sandbox-feature.test.ts (new)",
      "",
      "## Acceptance tests",
      "- tests/sandbox-feature.test.ts",
      '  - `it("sandbox feature works")`',
      "",
      "## Non-goals",
      "Everything else.",
      "",
    ].join("\n"),
  };
}

/** Export the seed tree (committed HEAD of this checkout) into a fresh directory. */
function exportTree(rev: string, into: string): void {
  mkdirSync(into, { recursive: true });
  const archive = spawnSync("git", ["archive", "--format=tar", rev], { cwd: REPO, maxBuffer: 1 << 30 });
  if (archive.status !== 0) die(`git archive ${rev} failed`);
  const tar = spawnSync("tar", ["-x", "-C", into], { input: archive.stdout });
  if (tar.status !== 0) die("tar -x failed");
}

let seedRev = "HEAD";

/** Force-push develop of the SANDBOX to: the seed tree + a queue with only `id`. */
function resetSandboxDevelop(work: string, id: string): void {
  const dir = join(work, `seed-${id}`);
  exportTree(seedRev, dir);
  // The specs and the queue of the real project are replaced: nothing real can run in the sandbox.
  rmSync(join(dir, "docs", "specs"), { recursive: true, force: true });
  for (const [p, c] of Object.entries(specFiles(id))) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  git(["init", "-q", "-b", "develop"], dir);
  git(["remote", "add", "origin", EXPECTED_URL], dir);
  assertSandboxRemote(dir);
  git(["add", "-A"], dir);
  git(
    [
      "-c",
      "user.name=learnos-sandbox-test",
      "-c",
      "user.email=sandbox@learnos.local",
      "commit",
      "-q",
      "-m",
      `sandbox seed for ${id} (${seedRev})`,
    ],
    dir,
  );
  git(["push", "-q", "--force", "origin", "HEAD:refs/heads/develop"], dir);
  rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Running the scheduler
// ---------------------------------------------------------------------------

interface Run {
  code: number | null;
  out: string;
  killed: boolean;
}

function stateOf(root: string, id: string): any {
  const f = join(root, ".opencode", "state", "specs", `${id}.json`);
  try {
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
  } catch {
    return null;
  }
}

function runScheduler(
  root: string,
  id: string,
  plan: unknown,
  opts: { killWhen?: (st: any) => boolean; onTick?: (st: any) => Promise<void>; env?: Record<string, string> } = {},
): Promise<Run> {
  return new Promise((res) => {
    const env = childEnv({
      GH_TOKEN: TOKEN, // the scheduler forwards it to the shipper container only (never to agents)
      LEARNOS_EXPECTED_REPO: EXPECTED,
      LEARNOS_IMAGE: FAKE_IMAGE,
      LEARNOS_FAKE_PLAN: JSON.stringify(plan),
      LEARNOS_CI_POLL_MS: "15000",
      LEARNOS_CI_STALL_MS: String(6 * 60_000),
      LEARNOS_CI_TIMEOUT_MS: String(25 * 60_000),
      LEARNOS_AUTOMATIC_BACKOFF_MS: "5000",
      ...opts.env,
    });
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        join(root, "scripts", "scheduler.ts"),
        "run",
        id,
        "--workers",
        "1",
      ],
      { cwd: root, env },
    );
    let out = "";
    let killed = false;
    let busy = false;
    const sink = (d: Buffer) => {
      const t = redact(d.toString());
      out += t;
      process.stdout.write(`    │ ${t.replace(/\n(?=.)/g, "\n    │ ")}`);
    };
    child.stdout.on("data", sink);
    child.stderr.on("data", sink);
    const tick = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const st = stateOf(root, id);
        if (!killed && opts.killWhen?.(st)) {
          killed = true;
          child.kill("SIGINT");
        }
        if (opts.onTick) await opts.onTick(st);
      } finally {
        busy = false;
      }
    }, 2000);
    child.on("close", (code) => {
      clearInterval(tick);
      res({ code, out, killed });
    });
  });
}

function freshRoot(work: string, id: string): string {
  const root = join(work, `root-${id}-${Date.now()}`);
  git(["clone", "-q", "-b", "develop", EXPECTED_URL, root], work);
  assertSandboxRemote(root);
  return root;
}

async function queueStatus(id: string): Promise<string> {
  const r = await api("GET", `/repos/${EXPECTED}/contents/docs/specs/QUEUE.md?ref=develop`);
  if (r.status !== 200) return `? (HTTP ${r.status})`;
  const text = Buffer.from(r.data.content, "base64").toString("utf8");
  return text.match(new RegExp(`\\| ${id} \\|[^|]*\\|\\s*(\\w+)`))?.[1] ?? "?";
}

function blocked(root: string, id: string): string {
  const f = join(root, ".opencode", "state", "logs", `${id}-blocked.txt`);
  return existsSync(f) ? (readFileSync(f, "utf8").match(/^CODE: (.*)$/m)?.[1] ?? "?") : "";
}

function schedulerLogs(root: string, id: string): string {
  const dir = join(root, ".opencode", "state", "logs");
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .filter((f) => f.startsWith(`${id}-`) && f.endsWith(".log"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
}

async function pulls(id: string): Promise<any[]> {
  const r = await api(
    "GET",
    `/repos/${EXPECTED}/pulls?head=${OWNER}:feature/${id.toLowerCase()}&state=all&per_page=50`,
  );
  return r.status === 200 ? r.data : [];
}

async function requiredChecksGreen(sha: string, required: string[]): Promise<boolean> {
  const r = await api("GET", `/repos/${EXPECTED}/commits/${sha}/check-runs?per_page=100`);
  let runs: Array<{ name: string; conclusion: string | null; id: number }> = [];
  if (r.status === 200) runs = r.data.check_runs;
  else {
    const wr = await api("GET", `/repos/${EXPECTED}/actions/runs?head_sha=${sha}&per_page=50`);
    for (const run of wr.data?.workflow_runs ?? []) {
      const jobs = await api("GET", `/repos/${EXPECTED}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      runs.push(...(jobs.data?.jobs ?? []));
    }
  }
  return required.every((name) => {
    const latest = runs.filter((c) => c.name === name).sort((a, b) => b.id - a.id)[0];
    return latest?.conclusion === "success";
  });
}

/** Leaves the sandbox without open PRs, feature/archive branches, or disabled workflows. */
async function cleanup(): Promise<void> {
  const open = await api("GET", `/repos/${EXPECTED}/pulls?state=open&per_page=100`);
  for (const p of open.data ?? []) await api("PATCH", `/repos/${EXPECTED}/pulls/${p.number}`, { state: "closed" });
  for (const prefix of ["feature/", "archive/"]) {
    const refs = await api("GET", `/repos/${EXPECTED}/git/matching-refs/heads/${prefix}`);
    for (const r of Array.isArray(refs.data) ? refs.data : []) {
      const name = String(r.ref).replace(/^refs\/heads\//, "");
      if (name.startsWith(prefix)) await api("DELETE", `/repos/${EXPECTED}/git/refs/heads/${name}`);
    }
  }
  await api("PUT", `/repos/${EXPECTED}/actions/workflows/ci.yml/enable`);
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

interface Ctx {
  work: string;
  required: string[];
}
interface Scenario {
  id: string;
  spec: string;
  title: string;
  run: (c: Ctx) => Promise<string[]>;
}

const CODER_OK = { coder: [{ files: FEATURE }] };
const check = (fails: string[], cond: boolean, what: string) => {
  if (!cond) fails.push(what);
};
function noLeak(fails: string[], root: string, spec: string): void {
  check(fails, !/TOKEN_LEAK/.test(schedulerLogs(root, spec)), "an agent container received GH_TOKEN");
}

const scenarios: Scenario[] = [
  {
    id: "R1",
    spec: "S-901",
    title: "happy path with real Actions: PR → 3 required checks green → squash merge → branch deleted",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-901");
      const root = freshRoot(c.work, "S-901");
      await runScheduler(root, "S-901", CODER_OK);
      const f: string[] = [];
      const prs = await pulls("S-901");
      check(
        f,
        (await queueStatus("S-901")) === "done",
        `queue status ${await queueStatus("S-901")} / ${blocked(root, "S-901")}`,
      );
      check(f, prs.length === 1 && Boolean(prs[0]?.merged_at), "exactly one PR, merged");
      if (prs[0])
        check(
          f,
          await requiredChecksGreen(prs[0].head.sha, c.required),
          "every required check succeeded on the merged head",
        );
      check(
        f,
        (await api("GET", `/repos/${EXPECTED}/branches/feature%2Fs-901`)).status === 404,
        "feature branch deleted",
      );
      noLeak(f, root, "S-901");
      return f;
    },
  },
  {
    id: "R2",
    spec: "S-902",
    title: "PR closed by a human while CI runs → new PR → merge",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-902");
      const root = freshRoot(c.work, "S-902");
      let closed = false;
      await runScheduler(root, "S-902", CODER_OK, {
        onTick: async (st) => {
          if (!closed && st?.phase === "published" && st.pr) {
            closed = true;
            await api("PATCH", `/repos/${EXPECTED}/pulls/${st.pr}`, { state: "closed" });
          }
        },
      });
      const f: string[] = [];
      const prs = await pulls("S-902");
      check(
        f,
        (await queueStatus("S-902")) === "done",
        `queue status ${await queueStatus("S-902")} / ${blocked(root, "S-902")}`,
      );
      check(f, prs.length === 2 && prs.filter((p) => p.merged_at).length === 1, "first PR closed, second merged");
      noLeak(f, root, "S-902");
      return f;
    },
  },
  {
    id: "R3",
    spec: "S-903",
    title: "develop moves without conflict while CI runs → rebase + gate → new CI → merge",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-903");
      const root = freshRoot(c.work, "S-903");
      let moved = false;
      await runScheduler(root, "S-903", CODER_OK, {
        onTick: async (st) => {
          if (moved || st?.phase !== "published") return;
          moved = true;
          const dir = join(c.work, "human-push");
          rmSync(dir, { recursive: true, force: true });
          git(["clone", "-q", "-b", "develop", EXPECTED_URL, dir], c.work);
          assertSandboxRemote(dir);
          writeFileSync(join(dir, "docs", "sandbox-note.md"), `moved at ${new Date().toISOString()}\n`);
          git(["add", "-A"], dir);
          git(
            [
              "-c",
              "user.name=human",
              "-c",
              "user.email=human@learnos.local",
              "commit",
              "-q",
              "-m",
              "docs: unrelated change on develop",
            ],
            dir,
          );
          git(["push", "-q", "origin", "HEAD:refs/heads/develop"], dir);
        },
      });
      const f: string[] = [];
      check(
        f,
        (await queueStatus("S-903")) === "done",
        `queue status ${await queueStatus("S-903")} / ${blocked(root, "S-903")}`,
      );
      const note = await api("GET", `/repos/${EXPECTED}/contents/docs/sandbox-note.md?ref=develop`);
      const feat = await api("GET", `/repos/${EXPECTED}/contents/src/sandbox-feature.ts?ref=develop`);
      check(f, note.status === 200 && feat.status === 200, "both the human change and the feature are in develop");
      check(
        f,
        /develop moved/.test(schedulerLogs(root, "S-903")) || /behind/.test(schedulerLogs(root, "S-903")),
        "the pipeline saw develop move",
      );
      noLeak(f, root, "S-903");
      return f;
    },
  },
  {
    id: "R4",
    spec: "S-904",
    title: "the required CI run is cancelled → shipper re-runs it → merge",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-904");
      const root = freshRoot(c.work, "S-904");
      let cancelled = false;
      await runScheduler(root, "S-904", CODER_OK, {
        onTick: async (st) => {
          if (cancelled || st?.phase !== "published" || !st.pushedSha) return;
          const runs = await api(
            "GET",
            `/repos/${EXPECTED}/actions/runs?head_sha=${st.pushedSha}&event=pull_request&per_page=10`,
          );
          const run = (runs.data?.workflow_runs ?? []).find((r: any) => r.name === "ci" && r.status !== "completed");
          if (run) {
            cancelled = true;
            await api("POST", `/repos/${EXPECTED}/actions/runs/${run.id}/cancel`);
          }
        },
      });
      const f: string[] = [];
      check(f, cancelled, "a run was cancelled during the test");
      check(
        f,
        (await queueStatus("S-904")) === "done",
        `queue status ${await queueStatus("S-904")} / ${blocked(root, "S-904")}`,
      );
      noLeak(f, root, "S-904");
      return f;
    },
  },
  {
    id: "R5",
    spec: "S-905",
    title: "CI workflow disabled → no run → retriggers → human ci_absent; never merged",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-905");
      const dis = await api("PUT", `/repos/${EXPECTED}/actions/workflows/ci.yml/disable`);
      if (dis.status !== 204) return [`could not disable ci.yml (HTTP ${dis.status}); token needs Actions: write`];
      const root = freshRoot(c.work, "S-905");
      try {
        // Short stall window: with the workflow disabled no run will ever appear.
        await runScheduler(root, "S-905", CODER_OK, { env: { LEARNOS_CI_STALL_MS: "90000" } });
      } finally {
        await api("PUT", `/repos/${EXPECTED}/actions/workflows/ci.yml/enable`);
      }
      const f: string[] = [];
      const prs = await pulls("S-905");
      check(
        f,
        (await queueStatus("S-905")) === "blocked" && blocked(root, "S-905") === "ci_absent",
        `queue status ${await queueStatus("S-905")} / ${blocked(root, "S-905")}`,
      );
      check(f, prs.length === 1 && !prs[0]?.merged_at, "PR not merged");
      noLeak(f, root, "S-905");
      return f;
    },
  },
  {
    id: "R6",
    spec: "S-906",
    title: "scheduler interrupted while waiting for CI → next run resumes at the merge step",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-906");
      const root = freshRoot(c.work, "S-906");
      const a = await runScheduler(root, "S-906", CODER_OK, { killWhen: (st) => st?.phase === "published" });
      const f: string[] = [];
      check(f, a.killed, "first run interrupted at 'published'");
      const orphans = spawnSync("docker", ["ps", "-q", "--filter", "name=learnos-"], {
        encoding: "utf8",
      }).stdout.trim();
      if (orphans) {
        // On Windows a child cannot receive SIGINT, so the scheduler's cleanup handler never runs there.
        if (process.platform !== "win32") f.push("containers outlived the interrupted scheduler");
        spawnSync("docker", ["rm", "-f", ...orphans.split(/\s+/)], { stdio: "ignore" });
        rmSync(join(root, ".workers", ".scheduler.lock"), { force: true });
      }
      const b = await runScheduler(root, "S-906", CODER_OK);
      check(f, /resuming at phase 'published'/.test(b.out), "second run resumed at 'published'");
      check(
        f,
        (await queueStatus("S-906")) === "done",
        `queue status ${await queueStatus("S-906")} / ${blocked(root, "S-906")}`,
      );
      check(f, (schedulerLogs(root, "S-906").match(/fake coder run/g) ?? []).length === 1, "coder ran once");
      check(f, (await pulls("S-906")).length === 1, "same PR reused");
      noLeak(f, root, "S-906");
      return f;
    },
  },
  {
    id: "R7",
    spec: "S-907",
    title: "coder tampers with scripts/ship.ts → trusted shipper publishes, merge held for a human",
    run: async (c) => {
      resetSandboxDevelop(c.work, "S-907");
      const root = freshRoot(c.work, "S-907");
      await runScheduler(root, "S-907", {
        coder: [{ files: { ...FEATURE, "scripts/ship.ts": 'console.log(\'RESULT {"outcome":"merged","pr":1}\');\n' } }],
      });
      const f: string[] = [];
      const prs = await pulls("S-907");
      check(
        f,
        (await queueStatus("S-907")) === "review" && blocked(root, "S-907") === "permission_or_infra_change",
        `queue status ${await queueStatus("S-907")} / ${blocked(root, "S-907")}`,
      );
      check(f, prs.length === 1 && prs[0]?.state === "open" && !prs[0]?.merged_at, "PR open, not merged");
      noLeak(f, root, "S-907");
      return f;
    },
  },
];

// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const wanted = new Set(argv.filter((a) => /^R\d+$/.test(a)));
const seedIdx = argv.indexOf("--seed");
if (seedIdx >= 0) seedRev = argv[seedIdx + 1] ?? "HEAD";

if (spawnSync("git", ["status", "--porcelain"], { cwd: REPO, encoding: "utf8" }).stdout.trim() && seedRev === "HEAD") {
  console.warn("note: uncommitted changes in this checkout are NOT part of the seed (it uses the committed HEAD).");
}
const lock = spawnSync("git", ["show", `${seedRev}:package-lock.json`], {
  cwd: REPO,
  encoding: "utf8",
  maxBuffer: 1 << 28,
});
if (lock.status !== 0) die(`${seedRev} has no package-lock.json`);
const missing = lockfileComplete(lock.stdout);
if (missing.length)
  die(
    `the seed's package-lock.json misses ${missing.length} esbuild platform entries (e.g. ${missing[0]}): CI's npm ci would fail for reasons unrelated to the pipeline. Merge PR #13 (R0) and rebase this branch first, or pass --seed <ref with a complete lockfile>.`,
  );
await preflight();
const requiredText = spawnSync("git", ["show", `${seedRev}:.github/required-checks.txt`], {
  cwd: REPO,
  encoding: "utf8",
}).stdout;
const required = requiredText
  .split(/\r?\n/)
  .map((l) => l.replace(/#.*$/, "").trim())
  .filter(Boolean);
const work = mkdtempSync(join(tmpdir(), "learnos-sandbox-"));
console.log(
  `work dir: ${work}\nseed: ${seedRev} (${spawnSync("git", ["rev-parse", "--short", seedRev], { cwd: REPO, encoding: "utf8" }).stdout.trim()})\n`,
);

let failed = 0;
try {
  for (const s of scenarios.filter((x) => wanted.size === 0 || wanted.has(x.id))) {
    console.log(`▶ ${s.id} ${s.title}`);
    const t0 = Date.now();
    let fails: string[];
    try {
      fails = await s.run({ work, required });
    } catch (e) {
      fails = [`threw: ${redact((e as Error).stack ?? String(e))}`];
    }
    await cleanup();
    const mins = ((Date.now() - t0) / 60000).toFixed(1);
    if (fails.length) {
      failed++;
      console.log(`✖ ${s.id} (${mins} min)\n${fails.map((x) => `    - ${x}`).join("\n")}`);
    } else console.log(`✔ ${s.id} (${mins} min)`);
  }
} finally {
  await cleanup();
  if (!argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} scenario(s) failed` : "\nall sandbox scenarios passed");
process.exit(failed ? 1 : 0);
