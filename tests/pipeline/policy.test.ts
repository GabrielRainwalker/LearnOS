/**
 * Pipeline failure policy (scripts/pipeline/policy.ts). Oracle: docs/decisions/ADR-013-pipeline-recovery.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countTestCases,
  decidePr,
  destructiveFindings,
  evaluateChecks,
  isTransient,
  lostPaths,
  parseNameStatus,
  parseRequiredChecks,
  prePublish,
  protectedPathsTouched,
  secretFindings,
  statusFor,
  type CheckRun,
  type PullSummary,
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
