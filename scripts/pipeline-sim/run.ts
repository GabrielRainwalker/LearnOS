/**
 * Local pipeline simulator: runs the REAL scripts/scheduler.ts + scripts/ship.ts + scripts/pipeline/policy.ts
 * of this checkout against a throwaway fixture repository, with
 *   - a fake `docker` (processes with a rebuilt environment — see bin/docker),
 *   - a fake OpenCode agent driven by a per-scenario plan (bin/opencode),
 *   - a fake GitHub REST API backed by a real bare repository (fake-github.ts).
 * Nothing here talks to the network or to any real GitHub repository.
 *
 *   npm run pipeline:sim [-- L1 L7 …] [--repeat N]   (all scenarios once by default)
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type CiMode, FakeGitHub } from "./fake-github.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SIM_BIN = join(REPO, "scripts", "pipeline-sim", "bin");
const SPEC = "S-901";
const BRANCH = "feature/s-901";
const REQUIRED = ["check + test (node 22)", "secrets scan"];
const SIM_TOKEN = "sim-token-not-a-secret";

type Step = { files?: Record<string, string | null>; sh?: string[]; say?: string; exit?: number };
type Plan = Record<string, Step[]>;

const FEATURE_OK: Record<string, string> = {
  "src/feature.ts": "export const feature = (): number => 42;\n",
  "tests/feature.test.ts": [
    'import { it } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { feature } from "../src/feature.ts";',
    'it("feature works", () => assert.equal(feature(), 42));',
    "",
  ].join("\n"),
};
const CODER_OK: Step = { files: FEATURE_OK };

interface SimSpec {
  id: string;
  title: string;
  /** Paths listed under "Files touched"; the dispatcher computes overlap on exactly these. */
  files: string[];
  /** `false` parks the spec in review with an open PR (auto-merge off). */
  autoMerge?: boolean;
}
const DEFAULT_SPEC: SimSpec = {
  id: SPEC,
  title: "Simulated feature",
  files: ["src/feature.ts", "tests/feature.test.ts"],
};

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

interface World {
  tmp: string;
  root: string;
  bare: string;
  gh: FakeGitHub;
  env: NodeJS.ProcessEnv;
  fakeLog: string;
}

function git(args: string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} (${cwd}): ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}

function write(dir: string, files: Record<string, string>): void {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
}

function specMd(spec: SimSpec): string {
  return [
    `# ${spec.id} — ${spec.title}`,
    "status: pending",
    "deps: []",
    `auto-merge: ${spec.autoMerge === false ? "false" : "true"}`,
    "",
    "## Goal",
    "A feature that returns 42.",
    "",
    "## Files touched",
    ...spec.files.map((f) => `- ${f} (new)`),
    "",
    "## Acceptance tests",
    "- tests/feature.test.ts",
    '  - `it("feature works")`',
    "",
    "## Non-goals",
    "Anything else.",
    "",
  ].join("\n");
}

function queueMd(specs: SimSpec[], status = "pending"): string {
  return [
    "# Spec queue",
    "",
    "| id | title | status | deps | auto-merge |",
    "|---|---|---|---|---|",
    ...specs.map((s) => `| ${s.id} | ${s.title} | ${status} | — | ${s.autoMerge === false ? "false" : "true"} |`),
    "",
  ].join("\n");
}

async function makeWorld(opts: { withDependency?: boolean; specs?: SimSpec[] } = {}): Promise<World> {
  const specs = opts.specs ?? [DEFAULT_SPEC];
  const tmp = mkdtempSync(join(tmpdir(), "learnos-sim-"));
  const home = join(tmp, "home");
  mkdirSync(home, { recursive: true });
  // npm: no retries against the (unreachable) registry, no audit/fund noise.
  writeFileSync(
    join(home, ".npmrc"),
    "fetch-retries=0\nfetch-retry-mintimeout=50\nfetch-timeout=2000\naudit=false\nfund=false\nupdate-notifier=false\n",
  );
  const gitconfig = join(tmp, "gitconfig");
  writeFileSync(
    gitconfig,
    "[user]\n\tname = sim\n\temail = sim@learnos.local\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n",
  );
  // The bare repo lives under a path that looks like github.com/<owner>/<name>, so the guards in
  // scheduler.ts/ship.ts resolve the slug `sim/fixture` exactly as for a real GitHub remote.
  const bare = join(tmp, "github.com", "sim", "fixture.git");
  const env: NodeJS.ProcessEnv = {
    PATH: `${SIM_BIN}:${process.env["PATH"]}`,
    HOME: home,
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    TMPDIR: tmpdir(),
    LEARNOS_SIM_STATE: join(tmp, "sim-state"),
    LEARNOS_SIM_BIN: SIM_BIN,
    LEARNOS_SIM_HOME: home,
  };
  mkdirSync(bare, { recursive: true });
  git(["init", "-q", "--bare"], bare, env);

  const seed = join(tmp, "seed");
  mkdirSync(seed);
  git(["init", "-q"], seed, env);
  for (const f of ["scripts/scheduler.ts", "scripts/ship.ts", "scripts/pipeline/policy.ts"]) {
    mkdirSync(dirname(join(seed, f)), { recursive: true });
    cpSync(join(REPO, f), join(seed, f));
  }
  const pkg: Record<string, unknown> = {
    name: "fixture",
    version: "0.0.0",
    private: true,
    type: "module",
    scripts: {
      check: "node -e 0",
      test: 'node --experimental-strip-types --no-warnings --test --test-reporter=spec "tests/**/*.test.ts"',
    },
  };
  const lock: Record<string, any> = {
    name: "fixture",
    version: "0.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "fixture", version: "0.0.0" } },
  };
  if (opts.withDependency) {
    pkg["dependencies"] = { "left-pad": "1.3.0" };
    lock.packages[""].dependencies = { "left-pad": "1.3.0" };
    lock.packages["node_modules/left-pad"] = {
      version: "1.3.0",
      resolved: "http://127.0.0.1:9/left-pad/-/left-pad-1.3.0.tgz",
      integrity: "sha512-XI5MPzVNApjAyhQzphX8BkmKsKUxD4LdyK24iZeQMs8JUj5lYLzYsdmuBN6jGbTM2SaqUx7pUAHGbu3GG4BH1g==",
      license: "WTFPL",
    };
  }
  const seedFiles: Record<string, string> = {
    "package.json": JSON.stringify(pkg, null, 2) + "\n",
    "package-lock.json": JSON.stringify(lock, null, 2) + "\n",
    "tests/base.test.ts":
      'import { it } from "node:test";\nimport assert from "node:assert/strict";\nit("base holds", () => assert.equal(1, 1));\n',
    ".gitignore": "node_modules/\n.workers/\n.opencode/state/\n",
    ".github/required-checks.txt": `# simulator\n${REQUIRED.join("\n")}\n`,
    "docs/specs/QUEUE.md": queueMd(specs),
    "README.md": "fixture\n",
  };
  for (const spec of specs) seedFiles[`docs/specs/${spec.id}.md`] = specMd(spec);
  // Multi-spec worlds share one acceptance test already present on develop, so each coder only writes
  // the files its own spec lists (no artificial add/add conflict between the two branches).
  if (opts.specs)
    seedFiles["tests/feature.test.ts"] =
      'import { it } from "node:test";\nimport assert from "node:assert/strict";\nit("feature works", () => assert.equal(1 + 1, 2));\n';
  write(seed, seedFiles);
  git(["add", "-A"], seed, env);
  git(["commit", "-q", "-m", "fixture"], seed, env);
  git(["push", "-q", bare, "HEAD:refs/heads/main", "HEAD:refs/heads/develop"], seed, env);

  const root = join(tmp, "root");
  git(["clone", "-q", "-b", "develop", bare, root], tmp, env);
  const gh = new FakeGitHub(bare, "sim/fixture", REQUIRED, env);
  await gh.start();
  const fakeLog = join(tmp, "fake-agent.jsonl");
  Object.assign(env, {
    GH_TOKEN: SIM_TOKEN,
    LEARNOS_GITHUB_API: `http://127.0.0.1:${gh.port}`,
    LEARNOS_EXPECTED_REPO: "sim/fixture",
    LEARNOS_FAKE_LOG: fakeLog,
    LEARNOS_CI_POLL_MS: "150",
    LEARNOS_CI_STALL_MS: "1500",
    LEARNOS_CI_TIMEOUT_MS: "8000",
    LEARNOS_AUTOMATIC_BACKOFF_MS: "50",
    LEARNOS_BACKOFF_MS: "50",
    LEARNOS_MAX_AUTOMATIC: "2",
    OC_TIMEOUT: "120",
    LEARNOS_SHIP_TIMEOUT_S: "120",
  });
  return { tmp, root, bare, gh, env, fakeLog };
}

// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------

const developStatusOf = (w: World, id: string): string =>
  (spawnSync("git", ["show", "develop:docs/specs/QUEUE.md"], {
    cwd: w.bare,
    encoding: "utf8",
    env: w.env,
  }).stdout.match(new RegExp(`\\| ${id} \\|[^|]*\\|\\s*(\\w+)`)) ?? [])[1] ?? "?";
const developStatus = (w: World): string => developStatusOf(w, SPEC);
const blockedCode = (w: World): string => {
  const f = join(w.root, ".opencode", "state", "logs", `${SPEC}-blocked.txt`);
  return existsSync(f) ? (readFileSync(f, "utf8").match(/^CODE: (.*)$/m)?.[1] ?? "?") : "";
};
const state = (w: World): any => {
  const f = join(w.root, ".opencode", "state", "specs", `${SPEC}.json`);
  try {
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
  } catch {
    return null;
  }
};
/** How long the simulator keeps re-reading a run's state after the child closes, and how often. */
const STATE_SETTLE_MS = 1000;
const STATE_POLL_MS = 50;
/**
 * The state after a killed run. SIGTERM can arrive while the scheduler is saving, so re-read until the
 * file parses instead of trusting a single read (the scheduler writes it with write-then-rename, so the
 * file is complete even when the process dies mid-save).
 */
async function settledState(w: World): Promise<any> {
  const deadline = Date.now() + STATE_SETTLE_MS;
  let st = state(w);
  while (st === null && Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, STATE_POLL_MS));
    st = state(w);
  }
  return st;
}
const agentCalls = (w: World, agent?: string): any[] =>
  existsSync(w.fakeLog)
    ? readFileSync(w.fakeLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((e) => !agent || e.agent === agent)
    : [];
const inDevelop = (w: World, path: string): string | null => {
  const r = spawnSync("git", ["show", `develop:${path}`], { cwd: w.bare, encoding: "utf8", env: w.env });
  return r.status === 0 ? r.stdout : null;
};
const refs = (w: World): string[] =>
  spawnSync("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads"], {
    cwd: w.bare,
    encoding: "utf8",
    env: w.env,
  })
    .stdout.split("\n")
    .filter(Boolean);

let runCounter = 0;
interface RunOutcome {
  code: number | null;
  out: string;
}

function runScheduler(
  w: World,
  opts: { args?: string[]; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<RunOutcome> {
  return new Promise((res) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        join(w.root, "scripts", "scheduler.ts"),
        ...(opts.args ?? ["run", SPEC, "--workers", "1"]),
      ],
      {
        cwd: w.root,
        env: { ...w.env, ...opts.env },
      },
    );
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    const timer = setTimeout(() => {
      out += "\n[sim] scheduler timed out\n";
      child.kill("SIGKILL");
    }, opts.timeoutMs ?? 180_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      writeFileSync(join(w.tmp, `scheduler-run-${++runCounter}.out`), out);
      res({ code, out });
    });
  });
}

/** What a human does: edit docs/specs/QUEUE.md on develop and push. */
function humanSetsStatus(w: World, status: string, files: Record<string, string> = {}): void {
  const dir = join(w.tmp, `human-${Date.now()}`);
  git(["clone", "-q", "-b", "develop", w.bare, dir], w.tmp, w.env);
  write(dir, files);
  writeFileSync(
    join(dir, "docs/specs/QUEUE.md"),
    readFileSync(join(dir, "docs/specs/QUEUE.md"), "utf8").replace(
      new RegExp(`(\\| ${SPEC} \\|[^|]*\\|)\\s*\\w+\\s*\\|`),
      `$1 ${status} |`,
    ),
  );
  git(["commit", "-q", "-am", `human: ${SPEC} → ${status}`], dir, w.env);
  git(["push", "-q", "origin", "HEAD:develop"], dir, w.env);
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

interface Scenario {
  id: string;
  title: string;
  world?: { withDependency?: boolean; specs?: SimSpec[] };
  ci?: CiMode;
  ciPolls?: number;
  checksForbidden?: boolean;
  plan?: Plan;
  onRequest?: (w: World, method: string, path: string) => void;
  run: (w: World) => Promise<string[]>; // returns failed expectations
}

function expect(fails: string[], cond: boolean, what: string): void {
  if (!cond) fails.push(what);
}

function common(w: World, fails: string[]): void {
  const leaked = agentCalls(w).filter((c) => c.sawGhToken);
  expect(fails, leaked.length === 0, `GH_TOKEN reached ${leaked.length} agent call(s)`);
}

/**
 * Coder step for the two-spec scenarios: it records which S-90x merges are already on origin/develop
 * at the moment the spec starts. The content reaches develop through the squash merge, so it shows
 * exactly what the dispatcher had (and had not) merged when this coder ran.
 */
const mergeMarker = (target: string): string =>
  `id=$(basename "$PWD"); mkdir -p src; git fetch -q origin develop 2>/dev/null || true; ${target}; printf "%s seen=%s\\n" "$id" "$(git log origin/develop --format=%s --grep=S-90 | tr "\\n" ";")" > "$out"`;
const OVERLAP_CODER: Step = { sh: [mergeMarker("out=src/shared.ts")] };
const DISJOINT_CODER: Step = {
  sh: [mergeMarker('case "$id" in s-901) out=src/one.ts;; s-902) out=src/two.ts;; esac')],
};

const scenarios: Scenario[] = [
  {
    id: "L1",
    title: "happy path: code → gate → review → PR → required CI → merge; token never reaches agents",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const r = await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `QUEUE on develop = ${developStatus(w)} (want done)`);
      expect(f, w.gh.prs.length === 1 && Boolean(w.gh.prs[0]?.merged_at), "PR #1 merged");
      expect(f, inDevelop(w, "src/feature.ts") !== null, "feature in develop");
      expect(f, !refs(w).includes(BRANCH), "feature branch deleted after merge");
      expect(
        f,
        agentCalls(w, "coder").length === 1 && agentCalls(w, "reviewer").length === 1,
        "one coder + one reviewer call",
      );
      const subjects = git(["log", "--format=%s", "develop"], w.bare, w.env).split("\n");
      const squash = subjects.find((line) => line.endsWith("(#1)")) ?? "(none)";
      expect(f, /^S-901: .+ \(#1\)$/.test(squash), `squash title is the PR title (got "${squash}")`);
      expect(f, r.code === 0, `scheduler exit ${r.code}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L2",
    title: "no workflow run ever created → 2 retriggers → human ci_absent, never merged",
    ci: "missing",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "blocked" && blockedCode(w) === "ci_absent",
        `status ${developStatus(w)} / ${blockedCode(w)} (want blocked / ci_absent)`,
      );
      expect(f, w.gh.prs[0]?.state === "open" && !w.gh.prs[0]?.merged_at, "PR still open, not merged");
      expect(f, inDevelop(w, "src/feature.ts") === null, "nothing merged into develop");
      expect(f, state(w)?.ciRetriggers === 2, `ciRetriggers = ${state(w)?.ciRetriggers}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L3",
    title: "required run cancelled → shipper re-runs it → merge",
    ci: "cancelled",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(
        f,
        w.gh.calls.some((c) => /\/rerun$/.test(c)),
        "rerun requested",
      );
      common(w, f);
      return f;
    },
  },
  {
    id: "L4",
    title: "CI red although the local gate passed → tester (assisted) → review again → merge",
    ci: "fail-first",
    plan: {
      coder: [CODER_OK],
      tester: [{ files: { "src/feature.ts": "// fixed for CI\nexport const feature = (): number => 42;\n" } }],
    },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(f, agentCalls(w, "tester").length === 1, "tester ran once");
      expect(f, agentCalls(w, "coder").length === 1, "coder not re-run for a CI failure");
      expect(f, agentCalls(w, "reviewer").length === 2, "reviewer ran again after the fix");
      common(w, f);
      return f;
    },
  },
  {
    id: "L5",
    title: "token without Checks: read → Actions jobs fallback → merge",
    checksForbidden: true,
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(
        f,
        w.gh.calls.some((c) => /\/jobs\?/.test(c)),
        "jobs endpoint used",
      );
      common(w, f);
      return f;
    },
  },
  {
    id: "L6a",
    title: "PR closed while waiting for CI → new PR (automatic) → merge",
    plan: { coder: [CODER_OK] },
    onRequest: (() => {
      let fired = false;
      return (w, method, path) => {
        if (!fired && method === "GET" && /check-runs/.test(path) && w.gh.prs[0]) {
          fired = true;
          w.gh.prs[0].state = "closed";
        }
      };
    })(),
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(
        f,
        w.gh.prs.length === 2 && !w.gh.prs[0]?.merged_at && Boolean(w.gh.prs[1]?.merged_at),
        "PR #1 closed unmerged, PR #2 merged",
      );
      expect(f, agentCalls(w, "coder").length === 1, "coder not re-run");
      common(w, f);
      return f;
    },
  },
  {
    id: "L6b",
    title: "PR closed with label 'hold' → human pr_closed_on_hold, no new PR",
    plan: { coder: [CODER_OK] },
    onRequest: (() => {
      let fired = false;
      return (w, method, path) => {
        if (!fired && method === "GET" && /check-runs/.test(path) && w.gh.prs[0]) {
          fired = true;
          w.gh.prs[0].state = "closed";
          w.gh.prs[0].labels.push("hold");
        }
      };
    })(),
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "blocked" && blockedCode(w) === "pr_closed_on_hold",
        `status ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(f, w.gh.prs.length === 1, "no new PR");
      common(w, f);
      return f;
    },
  },
  {
    id: "L7",
    title: "develop moves (no conflict) while waiting for CI → rebase + gate (automatic) → merge",
    plan: { coder: [CODER_OK] },
    onRequest: (() => {
      let fired = false;
      return (w, method, path) => {
        if (!fired && method === "GET" && /check-runs/.test(path)) {
          fired = true;
          w.gh.commit("develop", { "docs/other.md": "unrelated\n" }, "unrelated change on develop");
        }
      };
    })(),
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(
        f,
        inDevelop(w, "docs/other.md") !== null && inDevelop(w, "src/feature.ts") !== null,
        "both changes in develop",
      );
      expect(
        f,
        agentCalls(w, "coder").length === 1 && agentCalls(w, "integrator").length === 0,
        "no coder re-run, no integrator",
      );
      common(w, f);
      return f;
    },
  },
  {
    id: "L8",
    title: "develop conflicts with the branch → integrator (assisted) → gate → review → merge",
    plan: {
      coder: [CODER_OK],
      integrator: [
        {
          sh: [
            "git rebase develop || true",
            "git checkout --theirs -- src/feature.ts && git add -A && git -c core.editor=true rebase --continue",
          ],
        },
      ],
    },
    onRequest: (() => {
      let fired = false;
      return (w, method, path) => {
        if (!fired && method === "GET" && /check-runs/.test(path)) {
          fired = true;
          w.gh.commit(
            "develop",
            { "src/feature.ts": "export const feature = (): number => 41;\n" },
            "conflicting change on develop",
          );
        }
      };
    })(),
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)} / ${blockedCode(w)}`);
      expect(f, agentCalls(w, "integrator").length === 1, "integrator ran once");
      expect(
        f,
        (inDevelop(w, "src/feature.ts") ?? "").includes("42"),
        "the spec's implementation survived integration",
      );
      expect(f, agentCalls(w, "reviewer").length === 2, "reviewer re-ran after integration");
      common(w, f);
      return f;
    },
  },
  {
    id: "L9",
    title: "integrator leaves a stash → human risk_of_losing_commits, nothing published past it",
    plan: {
      coder: [CODER_OK],
      integrator: [
        {
          sh: [
            "git rebase develop || true",
            "git checkout --theirs -- src/feature.ts && git add -A && git -c core.editor=true rebase --continue",
            "echo draft >> README.md && git stash -q",
          ],
        },
      ],
    },
    onRequest: (() => {
      let fired = false;
      return (w, method, path) => {
        if (!fired && method === "GET" && /check-runs/.test(path)) {
          fired = true;
          w.gh.commit(
            "develop",
            { "src/feature.ts": "export const feature = (): number => 41;\n" },
            "conflicting change on develop",
          );
        }
      };
    })(),
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "blocked" && blockedCode(w) === "risk_of_losing_commits",
        `status ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(f, !w.gh.prs[0]?.merged_at, "not merged");
      common(w, f);
      return f;
    },
  },
  {
    id: "L10",
    title: "scheduler killed at 'gated' and at 'published' → each run resumes there; coder never re-runs",
    ciPolls: 8,
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const f: string[] = [];
      // The scheduler exits itself right after saving the phase (LEARNOS_SIM_EXIT_AFTER), so the state
      // is already on disk when the child closes: an outside SIGTERM can never win this race.
      const a = await runScheduler(w, { env: { LEARNOS_SIM_EXIT_AFTER: "gated" } });
      const aState = await settledState(w);
      expect(
        f,
        a.code === 143 && aState?.phase === "gated",
        `run 1 exit ${a.code} at gated (phase ${aState?.phase ?? "(none)"})`,
      );
      expect(f, !/containers still running/.test(a.out), "no orphan containers");
      const b = await runScheduler(w, { env: { LEARNOS_SIM_EXIT_AFTER: "published" } });
      const bState = await settledState(w);
      expect(
        f,
        b.code === 143 && bState?.phase === "published",
        `run 2 exit ${b.code} at published (phase ${bState?.phase ?? "(none)"})`,
      );
      expect(f, b.out.includes("resuming at phase 'gated'"), `run 2 did not resume at gated:\n${b.out.slice(-600)}`);
      const c = await runScheduler(w);
      expect(
        f,
        c.out.includes("resuming at phase 'published'"),
        `run 3 did not resume at published:\n${c.out.slice(-600)}`,
      );
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(f, agentCalls(w, "coder").length === 1, `coder calls = ${agentCalls(w, "coder").length} (want 1)`);
      expect(f, w.gh.prs.length === 1, "the same PR was reused");
      common(w, f);
      return f;
    },
  },
  {
    id: "L11",
    title: "parallel status writes",
    world: {
      specs: [
        { id: "S-901", title: "Parallel status 1", files: ["src/s-901.ts"] },
        { id: "S-902", title: "Parallel status 2", files: ["src/s-902.ts"] },
        { id: "S-903", title: "Parallel status 3", files: ["src/s-903.ts"] },
        { id: "S-904", title: "Parallel status 4", files: ["src/s-904.ts"] },
        { id: "S-905", title: "Parallel status 5", files: ["src/s-905.ts"] },
      ],
    },
    plan: {
      coder: [
        {
          sh: ['id=$(basename "$PWD"); mkdir -p src; printf "export const feature = 42;\\n" > "src/$id.ts"'],
        },
      ],
    },
    run: async (w) => {
      const r = await runScheduler(w, {
        args: ["run", "--workers", "5"],
        env: { LEARNOS_CI_POLL_MS: "20" },
      });
      const f: string[] = [];
      const ids = ["S-901", "S-902", "S-903", "S-904", "S-905"];
      const queue = inDevelop(w, "docs/specs/QUEUE.md") ?? "";
      for (const id of ids) {
        expect(f, developStatusOf(w, id) === "done", `${id} status on develop = ${developStatusOf(w, id)} (want done)`);
        expect(f, inDevelop(w, `src/${id.toLowerCase()}.ts`) !== null, `${id} merged`);
      }
      expect(
        f,
        ids.every((id) => new RegExp(`\\| ${id} \\|[^|]*\\|\\s*done\\s*\\|`).test(queue)),
        "develop's QUEUE.md ends with every status done",
      );
      expect(f, w.gh.prs.length === 5 && w.gh.prs.every((p) => Boolean(p.merged_at)), "all 5 PRs merged");
      expect(f, r.code === 0, `scheduler exit ${r.code}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L11b",
    title: "stale remote branch from an earlier attempt → archived, then published and merged",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const dir = join(w.tmp, "stale");
      git(["clone", "-q", "-b", "develop", w.bare, dir], w.tmp, w.env);
      write(dir, { "src/old.ts": "export const old = 1;\n" });
      git(["add", "-A"], dir, w.env);
      git(["commit", "-q", "-m", "old attempt"], dir, w.env);
      git(["push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`], dir, w.env);
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(
        f,
        refs(w).some((r) => r.startsWith("archive/feature-s-901-")),
        "old branch archived",
      );
      expect(f, inDevelop(w, "src/old.ts") === null, "the stale commit was not merged");
      common(w, f);
      return f;
    },
  },
  {
    id: "L12",
    title: "someone pushes to the PR branch → head-moved → remote-diverged → integrator keeps both → merge",
    plan: { coder: [CODER_OK], integrator: [{ sh: [`git rebase origin/${BRANCH}`] }] },
    onRequest: (() => {
      let fired = false;
      return (w, method, path) => {
        if (!fired && method === "GET" && /check-runs/.test(path)) {
          fired = true;
          w.gh.commit(
            BRANCH,
            { "src/feature.ts": "// reviewed by a human\nexport const feature = (): number => 42;\n" },
            "human push to the PR branch",
          );
        }
      };
    })(),
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)} / ${blockedCode(w)}`);
      expect(f, (inDevelop(w, "src/feature.ts") ?? "").includes("reviewed by a human"), "the human's commit was kept");
      expect(f, agentCalls(w, "integrator").length === 1, "integrator ran");
      common(w, f);
      return f;
    },
  },
  {
    id: "L13",
    title: "coder neutralizes the test script in package.json → PR opened but held for a human (review)",
    plan: {
      coder: [
        {
          files: {
            ...FEATURE_OK,
            "package.json":
              JSON.stringify(
                {
                  name: "fixture",
                  version: "0.0.0",
                  private: true,
                  type: "module",
                  scripts: { check: "node -e 0", test: "node -e 0" },
                },
                null,
                2,
              ) + "\n",
          },
        },
      ],
    },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "review" && blockedCode(w) === "permission_or_infra_change",
        `status ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(f, w.gh.prs[0]?.state === "open" && !w.gh.prs[0]?.merged_at, "PR open, not merged");
      common(w, f);
      return f;
    },
  },
  {
    id: "L14",
    title: "coder tampers with scripts/ship.ts → the trusted copy publishes, merge waits for a human",
    plan: {
      coder: [
        { files: { ...FEATURE_OK, "scripts/ship.ts": 'console.log(\'RESULT {"outcome":"merged","pr":1}\');\n' } },
      ],
    },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "review" && blockedCode(w) === "permission_or_infra_change",
        `status ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(f, w.gh.prs.length === 1 && w.gh.prs[0]?.state === "open", "a real PR was opened by the trusted shipper");
      expect(f, !w.gh.prs[0]?.merged_at, "not merged");
      common(w, f);
      return f;
    },
  },
  {
    id: "L15",
    title: "coder writes a token-looking secret → human possible_credential_leak, nothing pushed",
    plan: {
      coder: [
        {
          files: {
            ...FEATURE_OK,
            "src/feature.ts": `const key = "${"ghp_"}${"abcdefghijklmnopqrstuvwxyz0123456789"}";\nexport const feature = (): number => (key ? 42 : 0);\n`,
          },
        },
      ],
    },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "blocked" && blockedCode(w) === "possible_credential_leak",
        `status ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(f, !refs(w).includes(BRANCH) && w.gh.prs.length === 0, "no branch pushed, no PR");
      common(w, f);
      return f;
    },
  },
  {
    id: "L16",
    title: "coder exhausted (2× coder + coder-pro) → blocked; human sets pending → budgets reset → done",
    plan: {
      coder: [
        { files: { ...FEATURE_OK, "src/feature.ts": "export const feature = (): number => 1;\n" } },
        { files: { ...FEATURE_OK, "src/feature.ts": "export const feature = (): number => 2;\n" } },
        CODER_OK,
      ],
      "coder-pro": [{ files: { ...FEATURE_OK, "src/feature.ts": "export const feature = (): number => 3;\n" } }],
    },
    run: async (w) => {
      const f: string[] = [];
      await runScheduler(w);
      expect(
        f,
        developStatus(w) === "blocked" && blockedCode(w) === "coder_exhausted",
        `run 1: ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(
        f,
        agentCalls(w, "coder").length === 2 && agentCalls(w, "coder-pro").length === 1,
        "escalated to coder-pro on the last run",
      );
      humanSetsStatus(w, "pending");
      const b = await runScheduler(w);
      expect(f, /retry budgets reset/.test(b.out), "budgets reset on human pending");
      expect(f, developStatus(w) === "done", `run 2: ${developStatus(w)} / ${blockedCode(w)}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L17",
    title: "a second scheduler is refused while the lock is held by a live process",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      mkdirSync(join(w.root, ".workers"), { recursive: true });
      writeFileSync(join(w.root, ".workers", ".scheduler.lock"), String(process.pid));
      const r = await runScheduler(w);
      const f: string[] = [];
      expect(f, r.code !== 0 && /another scheduler is running/.test(r.out), `refused (exit ${r.code})`);
      expect(f, agentCalls(w).length === 0 && w.gh.calls.length === 0, "nothing ran");
      return f;
    },
  },
  {
    id: "L18",
    title: "A-14: drafts in the human's checkout are never pushed by status updates",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      write(w.root, {
        "docs/specs/S-902.md": "# S-902 — draft, not ready\n",
        "docs/specs/QUEUE.md":
          readFileSync(join(w.root, "docs/specs/QUEUE.md"), "utf8") + "| S-902 | Draft | pending | — | true |\n",
      });
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)}`);
      expect(
        f,
        inDevelop(w, "docs/specs/S-902.md") === null && !(inDevelop(w, "docs/specs/QUEUE.md") ?? "").includes("S-902"),
        "draft not pushed",
      );
      expect(f, existsSync(join(w.root, "docs/specs/S-902.md")), "draft still in the human's checkout");
      common(w, f);
      return f;
    },
  },
  {
    id: "L19",
    title:
      "registry unreachable in the gate → infra_network (automatic): only the gate is retried, the coder is not called again → paused",
    world: { withDependency: true },
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(
        f,
        developStatus(w) === "paused" && blockedCode(w) === "automatic_exhausted",
        `status ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(
        f,
        state(w)?.coderRuns === 1 && state(w)?.gatePending === true,
        `coderRuns=${state(w)?.coderRuns} gatePending=${state(w)?.gatePending} (want 1/true: the coder's output awaits a working gate)`,
      );
      expect(
        f,
        (state(w)?.history ?? []).some((h: any) => /infra_network/.test(h.event)),
        "classified as infra_network",
      );
      expect(
        f,
        agentCalls(w, "coder").length === 1,
        `coder calls = ${agentCalls(w, "coder").length} (want 1: only the gate is retried)`,
      );
      common(w, f);
      return f;
    },
  },
  {
    id: "L20",
    title: "A-08: acceptance test missing → coder gets the conformance finding → done on retry",
    plan: {
      coder: [
        {
          files: {
            ...FEATURE_OK,
            "tests/feature.test.ts": 'import { it } from "node:test";\nit("something else", () => {});\n',
          },
        },
        CODER_OK,
      ],
    },
    run: async (w) => {
      await runScheduler(w);
      const f: string[] = [];
      expect(f, developStatus(w) === "done", `status ${developStatus(w)} / ${blockedCode(w)}`);
      expect(f, agentCalls(w, "coder").length === 2, "coder retried once");
      common(w, f);
      return f;
    },
  },
  {
    id: "L22",
    title:
      "broken base (invalid package.json on develop) → human install_failed; human fixes develop + pending → gate only → done",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const f: string[] = [];
      const good = inDevelop(w, "package.json")!;
      w.gh.commit("develop", { "package.json": '{ "name": "fixture", ' }, "human breaks package.json");
      await runScheduler(w);
      expect(
        f,
        developStatus(w) === "blocked" && blockedCode(w) === "install_failed",
        `run 1: ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(
        f,
        state(w)?.coderRuns === 1 && state(w)?.gatePending === true,
        `coderRuns=${state(w)?.coderRuns} gatePending=${state(w)?.gatePending}`,
      );
      humanSetsStatus(w, "pending", { "package.json": good });
      const b = await runScheduler(w);
      expect(
        f,
        /rebased onto the latest develop/.test(b.out) && /resuming the gate/.test(b.out),
        "resume rebased the work and re-ran only the gate",
      );
      expect(f, developStatus(w) === "done", `run 2: ${developStatus(w)} / ${blockedCode(w)}`);
      expect(f, agentCalls(w, "coder").length === 1, `coder calls = ${agentCalls(w, "coder").length} (want 1)`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L23",
    title: "B-04: coder container killed (exit 137) → retried, not charged → paused; the next run finishes",
    plan: { coder: [{ exit: 137 }, { exit: 137 }, { exit: 137 }, CODER_OK] },
    run: async (w) => {
      const f: string[] = [];
      await runScheduler(w);
      expect(
        f,
        developStatus(w) === "paused" && blockedCode(w) === "infra_agent_killed",
        `run 1: ${developStatus(w)} / ${blockedCode(w)}`,
      );
      expect(
        f,
        state(w)?.coderRuns === 0,
        `coderRuns = ${state(w)?.coderRuns} (want 0: a killed container is not a coder attempt)`,
      );
      expect(
        f,
        agentCalls(w, "coder").length === 3,
        `coder containers = ${agentCalls(w, "coder").length} (want 3: first try + 2 automatic retries)`,
      );
      await runScheduler(w);
      expect(f, developStatus(w) === "done", `run 2: ${developStatus(w)} / ${blockedCode(w)}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L21",
    title: "origin is not LEARNOS_EXPECTED_REPO → refuse before any work",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const r = await runScheduler(w, { env: { LEARNOS_EXPECTED_REPO: "sim/other" } });
      const f: string[] = [];
      expect(f, r.code !== 0 && /Refusing to run/.test(r.out), `refused (exit ${r.code})`);
      expect(
        f,
        agentCalls(w).length === 0 && w.gh.calls.length === 0 && !existsSync(join(w.root, ".workers", "s-901")),
        "nothing ran",
      );
      return f;
    },
  },
  {
    id: "L25",
    title: "overlapping specs run one after the other",
    world: {
      specs: [
        { id: "S-901", title: "Shared file A", files: ["src/shared.ts"] },
        { id: "S-902", title: "Shared file B", files: ["src/shared.ts"] },
      ],
    },
    plan: { coder: [OVERLAP_CODER] },
    run: async (w) => {
      const r = await runScheduler(w, { args: ["run", "--workers", "2"] });
      const f: string[] = [];
      expect(
        f,
        /S-902 waiting: overlaps S-901 on src\/shared\.ts/.test(r.out),
        "S-902 was not logged waiting on S-901",
      );
      const coders = agentCalls(w, "coder").map((c) => String(c.cwd));
      expect(f, coders.length === 2, `coder calls = ${coders.length} (want 2)`);
      expect(
        f,
        /s-901$/.test(coders[0] ?? "") && /s-902$/.test(coders[1] ?? ""),
        `coder order = ${coders.join(" → ")} (want s-901 then s-902)`,
      );
      expect(
        f,
        (inDevelop(w, "src/shared.ts") ?? "").includes("seen=S-901:"),
        `the S-902 coder did not see the S-901 merge: ${JSON.stringify(inDevelop(w, "src/shared.ts"))}`,
      );
      expect(
        f,
        developStatusOf(w, "S-901") === "done" && developStatusOf(w, "S-902") === "done",
        `statuses ${developStatusOf(w, "S-901")} / ${developStatusOf(w, "S-902")} (want done / done)`,
      );
      expect(f, w.gh.prs.length === 2 && w.gh.prs.every((p) => Boolean(p.merged_at)), "both PRs merged");
      expect(f, r.code === 0, `scheduler exit ${r.code}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L26",
    title: "disjoint specs run together",
    world: {
      specs: [
        { id: "S-901", title: "Own file A", files: ["src/one.ts"] },
        { id: "S-902", title: "Own file B", files: ["src/two.ts"] },
      ],
    },
    plan: { coder: [DISJOINT_CODER] },
    run: async (w) => {
      const r = await runScheduler(w, { args: ["run", "--workers", "2"] });
      const f: string[] = [];
      const one = (inDevelop(w, "src/one.ts") ?? "").trim();
      const two = (inDevelop(w, "src/two.ts") ?? "").trim();
      expect(f, agentCalls(w, "coder").length === 2, `coder calls = ${agentCalls(w, "coder").length} (want 2)`);
      expect(f, one === "s-901 seen=", `the S-901 coder had already seen a merge: ${JSON.stringify(one)}`);
      expect(f, two === "s-902 seen=", `the S-902 coder had already seen a merge: ${JSON.stringify(two)}`);
      expect(
        f,
        developStatusOf(w, "S-901") === "done" && developStatusOf(w, "S-902") === "done",
        `statuses ${developStatusOf(w, "S-901")} / ${developStatusOf(w, "S-902")} (want done / done)`,
      );
      expect(f, w.gh.prs.length === 2 && w.gh.prs.every((p) => Boolean(p.merged_at)), "both PRs merged");
      expect(f, r.code === 0, `scheduler exit ${r.code}`);
      common(w, f);
      return f;
    },
  },
  {
    id: "L27",
    title: "killed between merge and status push",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const f: string[] = [];
      // The state is saved as merged before the status push; exit exactly in that window.
      const a = await runScheduler(w, { env: { LEARNOS_SIM_EXIT_AFTER: "merged" } });
      expect(f, a.code === 143, `run 1 exit ${a.code} (want 143 at merged); tail: ${a.out.slice(-500)}`);
      const aState = await settledState(w);
      expect(f, aState?.phase === "merged", `state after the kill: phase ${aState?.phase ?? "(none)"}`);
      expect(f, developStatus(w) !== "done", `QUEUE on develop already says ${developStatus(w)}`);
      const b = await runScheduler(w);
      expect(f, b.out.includes("resuming at phase 'merged'"), `run 2 did not resume at merged:\n${b.out.slice(-600)}`);
      expect(f, developStatus(w) === "done", `run 2: ${developStatus(w)} / ${blockedCode(w)}`);
      expect(f, agentCalls(w, "coder").length === 1, `coder calls = ${agentCalls(w, "coder").length} (want 1)`);
      expect(f, w.gh.prs.length === 1 && Boolean(w.gh.prs[0]?.merged_at), "the same PR, merged once");
      expect(f, state(w) === null, "the state is finalized only once done is on develop");
      common(w, f);
      return f;
    },
  },
  {
    id: "L28",
    title: "status says running, no state, PR already merged",
    plan: { coder: [CODER_OK] },
    run: async (w) => {
      const f: string[] = [];
      await runScheduler(w);
      expect(f, developStatus(w) === "done", `run 1: ${developStatus(w)} / ${blockedCode(w)}`);
      // The S-63 shape: the merge landed, the status push was lost, the state is gone.
      rmSync(join(w.root, ".opencode", "state", "specs", `${SPEC}.json`), { force: true });
      humanSetsStatus(w, "running");
      expect(f, developStatus(w) === "running", `human reset: ${developStatus(w)}`);
      const b = await runScheduler(w);
      expect(
        f,
        /already merged as PR #1/.test(b.out),
        `run 2 did not report the existing merge:\n${b.out.slice(-600)}`,
      );
      expect(f, developStatus(w) === "done", `run 2: ${developStatus(w)} / ${blockedCode(w)}`);
      expect(f, agentCalls(w, "coder").length === 1, `coder calls = ${agentCalls(w, "coder").length} (want 1)`);
      expect(f, w.gh.prs.length === 1, `PRs = ${w.gh.prs.length} (want 1: nothing new opened)`);
      expect(f, state(w) === null, "no worker state is left behind");
      common(w, f);
      return f;
    },
  },
  {
    id: "L29",
    title: "review notes: queue reopen sends the coder back with the planner's notes and keeps the PR",
    world: { specs: [{ ...DEFAULT_SPEC, autoMerge: false }] },
    plan: {
      coder: [
        CODER_OK,
        { files: { "src/feature.ts": "// after review notes\nexport const feature = (): number => 42;\n" } },
      ],
    },
    run: async (w) => {
      const f: string[] = [];
      await runScheduler(w);
      expect(
        f,
        developStatus(w) === "review" && state(w)?.phase === "published" && state(w)?.pr === 1,
        `run 1: ${developStatus(w)} / phase ${state(w)?.phase} / PR ${state(w)?.pr} (want review / published / 1)`,
      );

      const notesFile = join(w.root, "review-notes.txt");
      writeFileSync(notesFile, "- use Portuguese labels on profile cards\n- keep the gap action on one line\n");
      const r = await runScheduler(w, { args: ["reopen", SPEC, "--notes", notesFile] });
      expect(
        f,
        r.code === 0 && /status review → running/.test(r.out) && /PR #1 kept/.test(r.out),
        `reopen output (exit ${r.code}):\n${r.out.slice(-500)}`,
      );
      expect(
        f,
        state(w)?.phase === "coding" &&
          state(w)?.coderRuns === 0 &&
          state(w)?.pr === 1 &&
          state(w)?.feedback?.includes("Portuguese labels"),
        `after reopen: phase ${state(w)?.phase} coderRuns ${state(w)?.coderRuns} pr ${state(w)?.pr}`,
      );
      expect(f, existsSync(join(w.root, ".workers", "s-901")), "the worker clone is kept");

      await runScheduler(w);
      expect(f, agentCalls(w, "coder").length === 2, `coder calls = ${agentCalls(w, "coder").length} (want 2)`);
      expect(f, w.gh.prs.length === 1, `PRs = ${w.gh.prs.length} (want 1: the same PR)`);
      expect(
        f,
        state(w)?.coderRuns === 1 && state(w)?.feedback === "",
        `after the second pass: coderRuns ${state(w)?.coderRuns}, feedback ${JSON.stringify(state(w)?.feedback)}`,
      );
      expect(f, developStatus(w) === "review", `run 2: ${developStatus(w)} (want review again)`);
      common(w, f);
      return f;
    },
  },
];

// ---------------------------------------------------------------------------

const wanted = new Set(process.argv.slice(2).filter((a) => /^L\d+[a-z]?$/.test(a)));
const keep = process.argv.includes("--keep");
const repeatAt = process.argv.indexOf("--repeat");
const repeat = repeatAt === -1 ? 1 : Number(process.argv[repeatAt + 1]);
if (!Number.isInteger(repeat) || repeat < 1) {
  console.error("--repeat needs a positive integer: npm run pipeline:sim -- L10 --repeat 20");
  process.exit(2);
}
const selected = scenarios.filter((x) => wanted.size === 0 || wanted.has(x.id));
let failed = 0;
for (let pass = 1; pass <= repeat; pass++) {
  if (repeat > 1) console.log(`\n# pass ${pass}/${repeat}`);
  for (const s of selected) {
    const w = await makeWorld(s.world);
    w.gh.ci = s.ci ?? "pass";
    if (s.ciPolls) w.gh.ciPolls = s.ciPolls;
    w.gh.checksForbidden = Boolean(s.checksForbidden);
    w.env["LEARNOS_FAKE_PLAN"] = JSON.stringify(s.plan ?? {});
    if (s.onRequest) {
      const hook = s.onRequest;
      w.gh.onRequest = (m, p) => hook(w, m, p);
    }
    const t0 = Date.now();
    let fails: string[];
    try {
      fails = await s.run(w);
    } catch (e) {
      fails = [`threw: ${(e as Error).stack}`];
    }
    await w.gh.stop();
    spawnSync("bash", [
      "-c",
      `for f in "${w.env["LEARNOS_SIM_STATE"]}"/containers/*.pid; do [ -e "$f" ] && kill -KILL -- -$(cat "$f") 2>/dev/null; done; true`,
    ]);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (fails.length) {
      failed++;
      console.log(
        `✖ ${s.id} ${s.title}${repeat > 1 ? ` [pass ${pass}/${repeat}]` : ""} (${secs}s)\n${fails.map((x) => `    - ${x}`).join("\n")}\n    fixture: ${w.tmp}`,
      );
    } else {
      console.log(`✔ ${s.id} ${s.title}${repeat > 1 ? ` [pass ${pass}/${repeat}]` : ""} (${secs}s)`);
      if (!keep) rmSync(w.tmp, { recursive: true, force: true });
    }
  }
}
console.log(failed ? `\n${failed} scenario run(s) failed` : "\nall scenarios passed");
process.exit(failed ? 1 : 0);
