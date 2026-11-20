/**
 * Pipeline failure policy (scripts/pipeline/policy.ts). Oracle: docs/decisions/ADR-013-pipeline-recovery.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type CheckRun,
  countTestCases,
  decidePr,
  destructiveFindings,
  evaluateChecks,
  isAgentKilled,
  isTransient,
  lostPaths,
  mergedPrFor,
  type PlannedSpec,
  type PullSummary,
  parseNameStatus,
  parseRequiredChecks,
  planWaves,
  prePublish,
  protectedPathsTouched,
  type SpecContract,
  secretFindings,
  sharedPaths,
  statusFor,
} from "../../scripts/pipeline/policy.ts";

const REQUIRED = ["check + test (node 22)", "secrets scan", "workflow lint"];
const ok = (name: string): CheckRun => ({ name, status: "completed", conclusion: "success" });

describe("CI is mandatory: absence is never approval", () => {
  it("no check runs at all is pending, not success", () => {
    const s = evaluateChecks(REQUIRED, []);
    assert.equal(s.state, "pending");
    if (s.state === "pending") assert.deepEqual(s.missing, REQUIRED);
  });
  it("an empty required list is pending, not success", () => {
    assert.equal(evaluateChecks([], [ok("anything")]).state, "pending");
  });
  it("a queued required check is pending", () => {
    const s = evaluateChecks(REQUIRED, [
      ok(REQUIRED[0]!),
      ok(REQUIRED[1]!),
      { name: REQUIRED[2]!, status: "queued", conclusion: null },
    ]);
    assert.equal(s.state, "pending");
  });
  it("all required checks successful is success; extra checks are irrelevant", () => {
    assert.equal(
      evaluateChecks(REQUIRED, [...REQUIRED.map(ok), { name: "other", status: "completed", conclusion: "failure" }])
        .state,
      "success",
    );
  });
  it("a failed or timed-out required check fails", () => {
    for (const conclusion of ["failure", "timed_out", "startup_failure"]) {
      const s = evaluateChecks(REQUIRED, [
        ok(REQUIRED[0]!),
        ok(REQUIRED[1]!),
        { name: REQUIRED[2]!, status: "completed", conclusion },
      ]);
      assert.equal(s.state, "failed", conclusion);
    }
  });
  it("a cancelled required check is pending (absence of CI), never success and never a code failure", () => {
    const s = evaluateChecks(REQUIRED, [
      ok(REQUIRED[0]!),
      ok(REQUIRED[1]!),
      { name: REQUIRED[2]!, status: "completed", conclusion: "cancelled" },
    ]);
    assert.equal(s.state, "pending");
  });
  it("the latest run (highest id) of a re-run check is the one that counts", () => {
    const runs: CheckRun[] = [
      { id: 1, name: REQUIRED[0]!, status: "completed", conclusion: "failure" },
      { id: 2, name: REQUIRED[0]!, status: "completed", conclusion: "success" },
      ok(REQUIRED[1]!),
      ok(REQUIRED[2]!),
    ];
    assert.equal(evaluateChecks(REQUIRED, runs).state, "success");
    const rerunQueued: CheckRun[] = [
      { id: 1, name: REQUIRED[0]!, status: "completed", conclusion: "cancelled" },
      { id: 5, name: REQUIRED[0]!, status: "queued", conclusion: null },
      ok(REQUIRED[1]!),
      ok(REQUIRED[2]!),
    ];
    assert.equal(evaluateChecks(REQUIRED, rerunQueued).state, "pending");
  });
  it("parses the required-checks file ignoring comments and blanks", () => {
    assert.deepEqual(parseRequiredChecks("# required\ncheck + test (node 22)\n\nsecrets scan  # gitleaks\n"), [
      "check + test (node 22)",
      "secrets scan",
    ]);
  });
});

describe("closed PRs are recovered automatically", () => {
  const pr = (p: Partial<PullSummary>): PullSummary => ({
    number: 1,
    state: "closed",
    merged: false,
    headSha: "aaa",
    headRef: "feature/s-01",
    mergeSha: null,
    labels: [],
    updatedAt: "2026-11-11T00:00:00Z",
    ...p,
  });
  it("open PR → update", () =>
    assert.deepEqual(decidePr([pr({ number: 5 }), pr({ number: 9, state: "open" })], "bbb"), {
      action: "update",
      number: 9,
    }));
  it("closed unmerged PR → create a new one", () =>
    assert.equal(decidePr([pr({ number: 5 })], "bbb").action, "create"));
  it("no PR → create", () => assert.equal(decidePr([], "bbb").action, "create"));
  it("merged PR with our head → already merged (resume after an interruption)", () =>
    assert.deepEqual(decidePr([pr({ number: 7, merged: true, headSha: "bbb" })], "bbb"), {
      action: "already-merged",
      number: 7,
    }));
  it("closed with label 'hold' → human", () => {
    const d = decidePr([pr({ number: 5, labels: ["hold"] })], "bbb");
    assert.equal(d.action, "halt");
    if (d.action === "halt") assert.equal(d.verdict.category, "human");
  });
});

describe("S-66: a merged spec is never run again", () => {
  const pr = (p: Partial<PullSummary>): PullSummary => ({
    number: 1,
    state: "closed",
    merged: true,
    headSha: "aaa",
    headRef: "feature/s-01",
    mergeSha: "m1",
    labels: [],
    updatedAt: "2026-11-19T18:17:36Z",
    ...p,
  });
  const onDevelop = (reachable: readonly string[]) => (sha: string) => reachable.includes(sha);

  it("mergedPrFor finds the merged PR of the branch whose merge commit is on develop", () => {
    const pulls = [
      pr({ number: 7, headRef: "feature/s-63", mergeSha: "squash63" }),
      pr({ number: 8, headRef: "feature/s-64", mergeSha: "squash64" }),
    ];
    assert.deepEqual(mergedPrFor(pulls, "feature/s-64", onDevelop(["squash63", "squash64"])), {
      number: 8,
      mergeSha: "squash64",
    });
    // The branch has a merged PR, but its squash commit never reached develop: not a merge we can trust.
    assert.equal(mergedPrFor(pulls, "feature/s-64", onDevelop(["squash63"])), null);
  });
  it("mergedPrFor ignores open PRs, PRs of other branches and merges not reachable from develop", () => {
    const open = pr({ number: 1, state: "open", merged: false, headRef: "feature/s-65", mergeSha: null });
    const otherBranch = pr({ number: 2, headRef: "feature/s-64", mergeSha: "squash64" });
    const unreachable = pr({ number: 3, headRef: "feature/s-65", mergeSha: "elsewhere" });
    assert.equal(
      mergedPrFor([open, otherBranch], "feature/s-65", () => true),
      null,
    );
    assert.equal(mergedPrFor([open, otherBranch, unreachable], "feature/s-65", onDevelop(["squash64"])), null);
    assert.equal(
      mergedPrFor([], "feature/s-65", () => true),
      null,
    );
    const merged = pr({ number: 4, headRef: "feature/s-65", mergeSha: "squash65" });
    assert.deepEqual(
      mergedPrFor([open, otherBranch, unreachable, merged], "feature/s-65", onDevelop(["squash64", "squash65"])),
      {
        number: 4,
        mergeSha: "squash65",
      },
    );
  });
});

describe("pre-publish safety", () => {
  const base = { unifiedDiff: "", testCasesBase: 10, testCasesHead: 10, specFiles: [] as string[], stashEntries: 0 };
  it("parses name-status including renames", () => {
    assert.deepEqual(parseNameStatus("M\tsrc/a.ts\nR087\told.ts\tnew.ts\nD\ttests/x.test.ts\n"), [
      { status: "M", path: "src/a.ts" },
      { status: "R", from: "old.ts", path: "new.ts" },
      { status: "D", path: "tests/x.test.ts" },
    ]);
  });
  it("a token in an added line halts as human (credential leak) without echoing the value", () => {
    const diff = "+++ b/src/x.ts\n+const t = 'ghp_" + "a".repeat(36) + "';\n";
    const f = secretFindings(diff);
    assert.deepEqual(f, ["github token in src/x.ts"]);
    const v = prePublish({ ...base, changes: [{ status: "M", path: "src/x.ts" }], unifiedDiff: diff });
    assert.equal(v.halt?.code, "possible_credential_leak");
  });
  it(".env.example is allowed, .env is not", () => {
    assert.deepEqual(secretFindings("", [{ status: "A", path: ".env.example" }]), []);
    assert.equal(secretFindings("", [{ status: "A", path: "config/.env" }]).length, 1);
  });
  it("a data/ directory is sensitive, except as a code module under a code root", () => {
    assert.equal(secretFindings("", [{ status: "A", path: "data/learner.json" }]).length, 1);
    assert.equal(secretFindings("", [{ status: "M", path: "examples/learner-workspace/data/profile.json" }]).length, 1);
    assert.deepEqual(secretFindings("", [{ status: "A", path: "extensions/learning-os/commands/data/index.ts" }]), []);
    assert.deepEqual(secretFindings("", [{ status: "A", path: "src/state/data/x.ts" }]), []);
    assert.equal(
      secretFindings("", [{ status: "A", path: "extensions/learning-os/commands/data/learner.sqlite" }]).length,
      1,
    );
  });
  it("deleted tests or fewer test cases halt as destructive", () => {
    assert.ok(destructiveFindings([{ status: "D", path: "tests/core/ponder.test.ts" }], 10, 10).length > 0);
    assert.ok(destructiveFindings([], 10, 9).length > 0);
    assert.deepEqual(
      destructiveFindings([{ status: "D", path: "tests/old.test.ts" }], 10, 10, ["tests/old.test.ts"]),
      [],
    );
  });
  it("leftover stash entries halt as risk of losing commits", () => {
    assert.equal(prePublish({ ...base, changes: [], stashEntries: 1 }).halt?.code, "risk_of_losing_commits");
  });
  it("touching CI, agents, docker or scripts publishes but requires a human merge", () => {
    const changes = [
      { status: "M" as const, path: ".github/workflows/ci.yml" },
      { status: "M" as const, path: "src/core/types.ts" },
    ];
    assert.deepEqual(protectedPathsTouched(changes), [".github/workflows/ci.yml"]);
    const v = prePublish({ ...base, changes });
    assert.equal(v.halt, null);
    assert.equal(v.requiresHumanMerge?.code, "permission_or_infra_change");
  });
  it("ordinary source changes pass", () => {
    assert.deepEqual(prePublish({ ...base, changes: [{ status: "A", path: "src/packs/x.ts" }] }), {
      halt: null,
      requiresHumanMerge: null,
    });
  });
  it("counts test declarations", () => {
    assert.equal(
      countTestCases(`it("a", ()=>{}); it.todo("b"); test("c"); const split = 1; describe("d", () => {});`),
      3,
    );
  });
  it("lostPaths detects work dropped by an integration", () => {
    assert.deepEqual(lostPaths(["src/a.ts", "tests/a.test.ts", "package-lock.json"], ["package-lock.json"]), [
      "src/a.ts",
      "tests/a.test.ts",
    ]);
  });
});

describe("classification", () => {
  it("network errors are transient; test failures are not", () => {
    assert.ok(isTransient("fatal: unable to access 'https://github.com/': Could not resolve host: github.com"));
    assert.ok(isTransient("error: RPC failed; HTTP 502 curl 22"));
    assert.ok(!isTransient("AssertionError: expected 3 to equal 4"));
  });
  it("queue status: automatic exhausted → paused, assisted → blocked, infra change with PR → review", () => {
    assert.equal(statusFor({ category: "automatic", code: "network", reason: "" }, false), "paused");
    assert.equal(statusFor({ category: "assisted", code: "integration_failed", reason: "" }, true), "blocked");
    assert.equal(statusFor({ category: "human", code: "permission_or_infra_change", reason: "" }, true), "review");
    assert.equal(statusFor({ category: "human", code: "ci_absent", reason: "" }, true), "blocked");
  });
});

// ---------------------------------------------------------------------------
// R1 (audit 2026-11-11): A-02, A-08, A-13
// ---------------------------------------------------------------------------
import {
  classifyGateFailure,
  conformanceFindings,
  declaresTest,
  GATE_INSTALL_FAILED,
  packageGateChanges,
  parseSpecContract,
  SANDBOX_BROKEN,
  skippedAcceptance,
} from "../../scripts/pipeline/policy.ts";

describe("A-02: the gate definition is protected", () => {
  const base = { unifiedDiff: "", testCasesBase: 10, testCasesHead: 10, specFiles: [] as string[], stashEntries: 0 };
  it("changing package.json scripts requires a human merge", () => {
    const v = prePublish({
      ...base,
      changes: [{ status: "M", path: "package.json" }],
      packageJsonBase: JSON.stringify({ scripts: { test: "node --test" } }),
      packageJsonHead: JSON.stringify({ scripts: { test: "exit 0" } }),
    });
    assert.equal(v.requiresHumanMerge?.code, "permission_or_infra_change");
    assert.match(v.requiresHumanMerge!.reason, /package\.json#scripts/);
  });
  it("adding a dependency is not a gate change", () => {
    assert.deepEqual(
      packageGateChanges(
        JSON.stringify({ scripts: { a: "x" }, devDependencies: {} }),
        JSON.stringify({ scripts: { a: "x" }, devDependencies: { y: "1" } }),
      ),
      [],
    );
  });
  it("tsconfig and the canonical oracle are protected paths", () => {
    assert.deepEqual(
      protectedPathsTouched([
        { status: "M", path: "tsconfig.json" },
        { status: "M", path: "tests/core/ponder.test.ts" },
        { status: "M", path: "tests/fixtures/ponder_bragg_2theta.json" },
        { status: "M", path: "tests/core/vary.test.ts" },
      ]),
      ["tests/core/ponder.test.ts", "tests/fixtures/ponder_bragg_2theta.json", "tsconfig.json"],
    );
  });
});

describe("A-08: spec conformance", () => {
  const md = [
    "# S-99 — x",
    "## Goal",
    "g",
    "## Files touched",
    "- src/a.ts (new: thing)",
    "- `tests/a.test.ts` (new)",
    "- package.json (edit: scripts)",
    "- any file Biome reformats (format only)",
    "## Acceptance tests",
    '- tests/a.test.ts: `it("does A")`, `it("does \\"B\\"")`',
    "## Non-goals",
    "n",
  ].join("\n");
  const contract = parseSpecContract(md);
  it("parses new files, listed files and acceptance names (prose lines ignored)", () => {
    assert.deepEqual(contract, {
      newFiles: ["src/a.ts", "tests/a.test.ts"],
      listedFiles: ["src/a.ts", "tests/a.test.ts", "package.json"],
      acceptanceTests: ["does A", 'does "B"'],
    });
  });
  it("reproduces S-10: a lockfile-only delivery is non-conformant", () => {
    const s10 = parseSpecContract(
      [
        "## Files touched",
        "- package.json (edit)",
        "- package-lock.json (new — run npm install)",
        "- biome.json (new)",
        "- tests/core/properties.test.ts (new)",
        "## Acceptance tests",
        '- `it("property X holds for every generated input")`',
        "## Non-goals",
      ].join("\n"),
    );
    const f = conformanceFindings(s10, new Set(["package.json", "package-lock.json"]), ["package-lock.json"], "", "");
    assert.deepEqual(f, [
      "missing new file listed by the spec: biome.json",
      "missing new file listed by the spec: tests/core/properties.test.ts",
      'acceptance test not found in tests/: "property X holds for every generated input"',
    ]);
  });
  it("a complete delivery passes; a failing named test is reported; skipped ones are listed", () => {
    const head = new Set(["src/a.ts", "tests/a.test.ts"]);
    const src = 'it("does A", ()=>{}); it("does \\"B\\"", ()=>{})'.replace(/\\"/g, '"');
    assert.deepEqual(conformanceFindings(contract, head, ["src/a.ts"], src, '✔ does A\n✔ does "B"'), []);
    assert.deepEqual(conformanceFindings(contract, head, ["src/a.ts"], src, "✖ does A (3ms)"), [
      'acceptance test fails: "does A"',
    ]);
    assert.deepEqual(skippedAcceptance(contract, "﹣ does A # SKIP"), ["does A"]);
  });
  it("a name that only appears inside a string is not a declared test", () => {
    const src =
      'const doc = "see it(\\"does A\\") in the spec";\nit("does B", () => {});\ntest.skip(\'does C\', () => {});';
    assert.equal(declaresTest(src, "does A"), false);
    assert.equal(declaresTest(src, "does B"), true);
    assert.equal(declaresTest(src, "does C"), true);
    assert.equal(
      declaresTest('it("has (parens) and [brackets] + dots.", () => {})', "has (parens) and [brackets] + dots."),
      true,
    );
  });
  it("nothing listed changed is a finding", () => {
    assert.deepEqual(
      conformanceFindings(
        { newFiles: [], listedFiles: ["src/a.ts"], acceptanceTests: [] },
        new Set(),
        ["README.md"],
        "",
        "",
      ),
      ["none of the files listed under 'Files touched' changed"],
    );
  });
});

describe("A-13: gate failures that are not the coder's", () => {
  it("npm ci lockfile mismatch on a spec that does not touch deps → human, not coder", () => {
    const v = classifyGateFailure(
      "npm error code EUSAGE\nnpm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.\nnpm error Missing: @esbuild/aix-ppc64@0.28.2 from lock file",
      false,
    );
    assert.equal(v?.code, "lockfile_out_of_sync");
    assert.equal(v?.category, "human");
  });
  it("the same mismatch on a spec that changes dependencies is the coder's", () => {
    assert.equal(classifyGateFailure("npm error code EUSAGE\nMissing: x@1 from lock file", true), null);
  });
  it("registry/network errors are automatic; failing tests and type errors are the coder's", () => {
    assert.equal(
      classifyGateFailure("npm error code ETIMEDOUT\nnpm error network request failed", false)?.category,
      "automatic",
    );
    assert.equal(classifyGateFailure("✖ verifies exact sums\nAssertionError", false), null);
    assert.equal(classifyGateFailure("src/a.ts(3,1): error TS2322: Type 'x'", false), null);
  });
  it("Docker unreachable is automatic; disk full is human", () => {
    assert.equal(
      classifyGateFailure("Cannot connect to the Docker daemon at unix:///var/run/docker.sock", false)?.category,
      "automatic",
    );
    assert.equal(classifyGateFailure("write ENOSPC: no space left on device", false)?.category, "human");
  });
  it("any other install failure on a spec that does not touch deps is human; with deps it is the coder's", () => {
    const out = `npm error code E401\nnpm error Unable to authenticate\n${GATE_INSTALL_FAILED}`;
    assert.equal(classifyGateFailure(out, false)?.code, "install_failed");
    assert.equal(classifyGateFailure(out, true), null);
  });
  it("a root-owned volume in the sandbox is human, never the coder's", () => {
    const out = `${SANDBOX_BROKEN}: /home/agent/.npm is not writable by agent (owner: root). Fix once on the host:`;
    const v = classifyGateFailure(out, true);
    assert.equal(v?.category, "human");
    assert.equal(v?.code, "sandbox_volume_not_writable");
    assert.match(v?.reason ?? "", /\/home\/agent\/\.npm/);
  });
  it("a failing test after a successful install is still the coder's", () => {
    assert.equal(classifyGateFailure("added 0 packages\n✖ feature works\nnot ok 1 - feature works", false), null);
  });
});

describe("B-04: a killed agent container is infrastructure, not the agent's failure", () => {
  it("exit 137/143 or an out-of-memory message is killed, whatever the duration", () => {
    assert.equal(isAgentKilled(137, "", 60_000), true);
    assert.equal(isAgentKilled(143, "", 60_000), true);
    assert.equal(isAgentKilled(1, "fatal: Killed", 60_000), true);
    assert.equal(isAgentKilled(1, "JavaScript heap out of memory", 60_000), true);
  });
  it("a non-zero exit within a few seconds means the model never ran", () => {
    assert.equal(isAgentKilled(1, "", 200), true);
  });
  it("a long run that fails, or any successful run, is the agent's own result", () => {
    assert.equal(isAgentKilled(1, "tests failed", 90_000), false);
    assert.equal(isAgentKilled(0, "", 100), false);
  });
});

describe("S-53: conflict-aware dispatch", () => {
  const contract = (listedFiles: string[]): SpecContract => ({ newFiles: [], listedFiles, acceptanceTests: [] });
  const spec = (id: string, listedFiles: string[], deps: string[] = []): PlannedSpec => ({
    id,
    deps,
    contract: contract(listedFiles),
  });

  it("sharedPaths returns the paths both specs list and nothing else", () => {
    const a = contract(["src/a.ts", "src/b.ts", "tests/a.test.ts", "src/b.ts"]);
    const b = contract([" src/b.ts ", "tests/a.test.ts", "src/b.ts.bak", "src/c.ts"]);
    assert.deepEqual(sharedPaths(a, b), ["src/b.ts", "tests/a.test.ts"]);
    assert.deepEqual(sharedPaths(a, contract(["src/c.ts"])), []);
  });

  it("planWaves never puts two specs that share a path in the same wave", () => {
    const { waves, unschedulable } = planWaves(
      [spec("S-01", ["src/a.ts"]), spec("S-02", ["src/a.ts"]), spec("S-03", ["src/b.ts"])],
      new Set(),
      3,
    );
    assert.deepEqual(waves, [["S-01", "S-03"], ["S-02"]]);
    assert.deepEqual(unschedulable, []);
  });

  it("planWaves respects deps, queue order and the worker limit", () => {
    const { waves, unschedulable } = planWaves(
      [
        spec("S-01", ["src/a.ts"]),
        spec("S-02", ["src/b.ts"], ["S-01"]),
        spec("S-03", ["src/c.ts"]),
        spec("S-04", ["src/d.ts"]),
      ],
      new Set(),
      2,
    );
    assert.deepEqual(waves, [
      ["S-01", "S-03"],
      ["S-02", "S-04"],
    ]);
    assert.deepEqual(unschedulable, []);
  });

  it("planWaves reports a spec whose dep is missing or blocked as unschedulable", () => {
    const { waves, unschedulable } = planWaves(
      [spec("S-01", ["src/a.ts"], ["S-99"]), spec("S-02", ["src/b.ts"], ["S-01"]), spec("S-03", ["src/c.ts"])],
      new Set(),
      3,
    );
    assert.deepEqual(waves, [["S-03"]]);
    assert.deepEqual(unschedulable, [
      { id: "S-01", reason: "dep S-99 is missing" },
      { id: "S-02", reason: "dep S-01 is blocked" },
    ]);
  });
});
