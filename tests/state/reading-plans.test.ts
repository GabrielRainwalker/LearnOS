/**
 * S-244 — reading plans in the LearnerStore: one active plan per chapter,
 * superseded plans stay in the history, and refused proposals keep their
 * reasons without replacing the active plan.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SOURCE = "livro";
const BLOCK = { startPage: 1, endPage: 8, title: "1.1 Célula", readOnly: false };

describe("S-244 — reading plans", () => {
  it("one active plan per chapter; a new one supersedes it and keeps the history", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-reading-plans-"));
    const path = join(dir, "learner.sqlite");
    try {
      const store = new SqliteLearnerStore(path);
      try {
        assert.equal(store.activeReadingPlan(SOURCE, 1), null);

        const first = store.recordReadingPlan({
          sourceId: SOURCE,
          chapterOrd: 1,
          origin: "auto",
          blocks: [BLOCK],
        });
        assert.equal(first.version, 1);
        assert.equal(first.status, "active");
        assert.equal(first.origin, "auto");
        assert.deepEqual(first.blocks, [BLOCK]);
        assert.deepEqual(first.refusal, []);
        assert.deepEqual(store.activeReadingPlan(SOURCE, 1), first);

        const second = store.recordReadingPlan({
          sourceId: SOURCE,
          chapterOrd: 1,
          origin: "tutor",
          blocks: [
            { startPage: 1, endPage: 4, title: null, readOnly: false },
            { startPage: 5, endPage: 8, title: null, readOnly: true },
          ],
          reason: "Blocos menores depois dos erros.",
        });
        assert.equal(second.version, 2, "the new plan gets the next version");
        assert.equal(second.status, "active");
        assert.equal(second.origin, "tutor");
        assert.equal(second.reason, "Blocos menores depois dos erros.");
        assert.equal(store.activeReadingPlan(SOURCE, 1)?.version, 2, "only the new plan is active");

        // Another chapter is independent.
        store.recordReadingPlan({ sourceId: SOURCE, chapterOrd: 2, origin: "auto", blocks: [BLOCK] });
        assert.equal(store.activeReadingPlan(SOURCE, 2)?.version, 1);
      } finally {
        store.close();
      }

      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const rows = db
          .prepare(
            "SELECT chapter_ord, version, status FROM reading_plans WHERE source_id = ? AND chapter_ord = 1 ORDER BY version",
          )
          .all(SOURCE) as Array<Record<string, unknown>>;
        assert.deepEqual(
          rows.map((row) => [Number(row["version"]), String(row["status"])]),
          [
            [1, "superseded"],
            [2, "active"],
          ],
          "the superseded plan stays in the history",
        );
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a refused plan is stored with its reasons and the active plan stays", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-reading-plans-refused-"));
    const path = join(dir, "learner.sqlite");
    try {
      const store = new SqliteLearnerStore(path);
      try {
        const active = store.recordReadingPlan({
          sourceId: SOURCE,
          chapterOrd: 1,
          origin: "auto",
          blocks: [BLOCK],
        });
        const refused = store.recordReadingPlan({
          sourceId: SOURCE,
          chapterOrd: 1,
          origin: "tutor",
          blocks: [{ startPage: 1, endPage: 20, title: null, readOnly: false }],
          reason: "Um bloco longo.",
          status: "refused",
          refusal: ["block 1 spans 20 pages, more than the maximum of 12"],
        });
        assert.equal(refused.status, "refused");
        assert.deepEqual(refused.refusal, ["block 1 spans 20 pages, more than the maximum of 12"]);
        assert.equal(refused.origin, "tutor");
        assert.equal(refused.reason, "Um bloco longo.");

        const stillActive = store.activeReadingPlan(SOURCE, 1);
        assert.ok(stillActive);
        assert.equal(stillActive.version, active.version);
        assert.equal(stillActive.status, "active");
        assert.deepEqual(stillActive.blocks, active.blocks);
      } finally {
        store.close();
      }

      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const rows = db
          .prepare("SELECT version, status, refusal_json FROM reading_plans WHERE source_id = ? ORDER BY version")
          .all(SOURCE) as Array<Record<string, unknown>>;
        assert.equal(rows.length, 2, "the active plan and the refused proposal are both stored");
        assert.equal(String(rows[0]?.["status"]), "active");
        assert.equal(String(rows[1]?.["status"]), "refused");
        assert.deepEqual(JSON.parse(String(rows[1]?.["refusal_json"])), [
          "block 1 spans 20 pages, more than the maximum of 12",
        ]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
