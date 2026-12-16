/**
 * S-102 — the session mode, the exam deadline and the submission live in the
 * LearnerStore (invariant 6): they survive `Harness.resume`, and a database at
 * version 12 migrates to 13 with every existing exercise in `study` mode.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { MIGRATIONS, openDatabase } from "../../src/state/db.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const DEADLINE = "2026-11-23T13:00:00.000Z";

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 23, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Builds the schema of learner version 12 and one exercise row. */
function buildVersion12(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 12)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak,
            current_item_json, item_tainted, retrieval_session_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "s-legacy-v12",
        JSON.stringify(target),
        "Diagnose",
        "hidden",
        "none",
        null,
        0,
        null,
        0,
        null,
        "2026-11-23T12:00:00.000Z",
      );
  } finally {
    legacy.close();
  }
}

describe("S-102 — session mode in the learner store", () => {
  it("mode, deadline and submission survive Harness.resume", () => {
    withTempDir("learnos-session-mode-", (dir) => {
      const path = join(dir, "learner.sqlite");

      const first = new SqliteLearnerStore(path);
      let submittedAt: string;
      try {
        const h = Harness.begin(crystallographyPack, first, "s-exam", target, clock, {
          mode: "exam_simulation",
          deadlineAt: DEADLINE,
        });
        assert.equal(h.snapshot().mode, "exam_simulation");
        assert.equal(h.snapshot().deadlineAt, DEADLINE);
        submittedAt = h.submitExam().submittedAt;
      } finally {
        first.close();
      }

      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-exam", clock).snapshot();
        assert.equal(resumed.mode, "exam_simulation");
        assert.equal(resumed.deadlineAt, DEADLINE);
        assert.equal(resumed.submittedAt, submittedAt);
      } finally {
        second.close();
      }
    });
  });

  it("a learner database at version 12 migrates to 13 and every existing exercise is in study mode", () => {
    withTempDir("learnos-session-mode-v12-", (dir) => {
      const path = join(dir, "learner.sqlite");
      buildVersion12(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.equal(versions.at(-1), 20);

        const columns = db
          .prepare("PRAGMA table_info(exercises)")
          .all()
          .map((row) => String(row["name"]));
        for (const column of ["mode", "deadline_at", "submitted_at"]) {
          assert.ok(columns.includes(column), `exercises.${column} exists after migration 13`);
        }

        const helpEvents = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'help_events'")
          .get();
        assert.ok(helpEvents, "help_events is created by migration 13");
      } finally {
        db.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy-v12");
        assert.ok(loaded);
        assert.equal(loaded.mode, "study");
        assert.equal(loaded.deadlineAt, null);
        assert.equal(loaded.submittedAt, null);

        // `Harness.resume` restores the same study session from the same row.
        const resumed = Harness.resume(crystallographyPack, store, "s-legacy-v12", clock).snapshot();
        assert.equal(resumed.mode, "study");
        assert.equal(resumed.deadlineAt, null);
        assert.equal(resumed.submittedAt, null);
      } finally {
        store.close();
      }
    });
  });
});
