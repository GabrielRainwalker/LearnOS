/**
 * S-192 — `npm run queue -- reopen <S-xx> --notes <file>`.
 *
 * The operator used to edit `.opencode/state/specs/S-xx.json` by hand so the
 * planner's review notes would reach the coder. `reopenSpec` is that edit as a
 * checked operation: only a spec waiting in `review` with an open PR, phase
 * `coding`, a fresh coder budget, the notes as feedback, and the worker and PR
 * kept. The test runs it against a throwaway queue and state, never the repo's.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type ReopenResult, reopenSpec } from "../../scripts/scheduler.ts";

interface Fixture {
  root: string;
  queue: string;
  spec: string;
  state: string;
  notes: string;
  cleanup(): void;
}

const ID = "S-901";

function fixture(status: "review" | "pending", pr: number | null = 7): Fixture {
  const root = mkdtempSync(join(tmpdir(), "learning-os-reopen-"));
  mkdirSync(join(root, "docs", "specs"), { recursive: true });
  mkdirSync(join(root, ".opencode", "state", "specs"), { recursive: true });
  mkdirSync(join(root, ".workers", "s-901"), { recursive: true });
  writeFileSync(join(root, ".workers", "s-901", "marker"), "kept\n");
  const queue = join(root, "docs", "specs", "QUEUE.md");
  writeFileSync(
    queue,
    [
      "| id | title | status | deps | auto-merge |",
      "|---|---|---|---|---|",
      `| ${ID} | Reopen me | ${status} | S-900 | false |`,
      "",
    ].join("\n"),
  );
  const spec = join(root, "docs", "specs", `${ID}.md`);
  writeFileSync(spec, `# ${ID} — Reopen me\nstatus: ${status}\nauto-merge: false\n`);
  const state = join(root, ".opencode", "state", "specs", `${ID}.json`);
  writeFileSync(
    state,
    JSON.stringify(
      {
        id: ID,
        phase: "published",
        branch: "feature/s-901",
        coderRuns: 2,
        assisted: 1,
        automatic: 0,
        ciRetriggers: 0,
        feedback: "old feedback",
        touched: ["web/public/app.js"],
        pushedSha: "a".repeat(40),
        pr,
        requiresHumanMerge: null,
        history: [{ at: "2026-12-10T10:00:00.000Z", phase: "published", event: "published PR #7" }],
      },
      null,
      2,
    ),
  );
  return {
    root,
    queue,
    spec,
    state,
    notes: join(root, "review-notes.txt"),
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("S-192 — queue reopen", () => {
  it("reopen moves a review spec back to coding with notes and keeps the PR", () => {
    const setup = fixture("review");
    try {
      const notes = "- Use Portuguese labels on the profile cards.\n- The gap action stays on one line.\n";
      const result: ReopenResult = reopenSpec(ID, notes, { root: setup.root });

      assert.equal(result.previousStatus, "review");
      assert.equal(result.status, "running");
      assert.equal(result.previousPhase, "published");
      assert.equal(result.phase, "coding");
      assert.equal(result.previousCoderRuns, 2);
      assert.equal(result.coderRuns, 0);
      assert.equal(result.pr, 7, "the open PR is kept");
      assert.equal(result.feedback, notes.trim());

      const saved = JSON.parse(readFileSync(setup.state, "utf8")) as Record<string, unknown>;
      assert.equal(saved["phase"], "coding");
      assert.equal(saved["coderRuns"], 0, "the coder retry budget starts over");
      assert.equal(saved["pr"], 7, "the PR is kept in the state");
      assert.equal(saved["feedback"], notes.trim(), "the notes are the next coder's feedback");
      assert.equal(saved["gatePending"], false, "the next run calls the coder, not only the gate");
      assert.ok(
        (saved["history"] as { event: string }[]).some((entry) => entry.event === "reopen with review notes"),
        "the state records why it moved",
      );

      const queue = readFileSync(setup.queue, "utf8");
      assert.match(queue, /\| S-901 \| Reopen me \| running \| S-900 \| false \|/);
      assert.match(readFileSync(setup.spec, "utf8"), /^status: running/m);
      assert.ok(existsSync(join(setup.root, ".workers", "s-901", "marker")), "the worker clone is kept");
    } finally {
      setup.cleanup();
    }
  });

  it("reopen refuses a spec that is not in review", () => {
    const setup = fixture("pending");
    try {
      assert.throws(
        () => reopenSpec(ID, "- notes\n", { root: setup.root }),
        /S-901 is pending, not review/,
        "a pending spec is not reopened",
      );
      const saved = JSON.parse(readFileSync(setup.state, "utf8")) as Record<string, unknown>;
      assert.equal(saved["phase"], "published", "the refused spec is untouched");
      assert.equal(saved["coderRuns"], 2);
      assert.match(readFileSync(setup.queue, "utf8"), /\| S-901 \| Reopen me \| pending \|/);
    } finally {
      setup.cleanup();
    }
  });
});
