/**
 * S-33 — migration 4 records the exposure and the retrieval sitting on the
 * attempt itself.
 *
 * The migration is additive and nullable (S-14 pattern): a database written
 * before it keeps every attempt, and a row with NULL in either new column loads
 * with the field absent, so the legacy inference in `policy` still applies.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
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

function withTempDir(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-migration-4-"));
  try {
    run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Builds the schema of version 3 (migrations 1–3) and one attempt row. */
function buildVersion3(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 3)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("s-legacy-v3", JSON.stringify(target), "Diagnose", "hidden", "none", null, 0, "2026-11-14T12:00:00.000Z");
    legacy
      .prepare(
        `INSERT INTO attempts
           (attempt_id, session_id, phase, item_id, production, values_json, source_visibility, hint_level,
            verification_json, diagnosis, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "a-legacy",
        "s-legacy-v3",
        "ClosedAttempt",
        target.targetId,
        "d = 0.1 nm; theta = 10; 2theta = 20",
        JSON.stringify({ dhkl_nm: 0.1, theta_deg: 10, two_theta_deg: 20 }),
        "hidden",
        "none",
        null,
        null,
        "2026-11-14T12:00:01.000Z",
      );
  } finally {
    legacy.close();
  }
}

function attemptState(attempt: ExerciseState["attempts"][number]): ExerciseState {
  return {
    sessionId: "s-attempt-columns",
    target,
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "H3",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [attempt],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: true,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

describe("S-33 — migration 4", () => {
  it("a database at version 3 migrates to version 4 and keeps its attempts", () => {
    withTempDir((path) => {
      buildVersion3(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
        const columns = db
          .prepare("PRAGMA table_info(attempts)")
          .all()
          .map((row) => String(row["name"]));
        assert.ok(columns.includes("item_tainted_at_production"));
        assert.ok(columns.includes("retrieval_session_id"));
      } finally {
        db.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy-v3");
        assert.ok(loaded);
        assert.equal(loaded.attempts.length, 1, "the legacy attempt is kept");
        const attempt = loaded.attempts[0];
        assert.ok(attempt);
        assert.equal(attempt.attemptId, "a-legacy");
        assert.equal(attempt.itemTaintedAtProduction, undefined, "NULL loads as absent");
        assert.equal(attempt.retrievalSessionId, undefined, "NULL loads as absent");
        assert.equal("itemTaintedAtProduction" in attempt, false);
        assert.equal("retrievalSessionId" in attempt, false);
      } finally {
        store.close();
      }
    });
  });

  it("the two new attempt columns round-trip through SqliteLearnerStore", () => {
    withTempDir((path) => {
      const store = new SqliteLearnerStore(path);
      try {
        const clean = attemptState({
          attemptId: "a-clean",
          targetId: target.targetId,
          sessionId: "s-attempt-columns",
          phase: "ClosedAttempt",
          itemId: target.targetId,
          production: "x",
          values: {},
          sourceVisibility: "hidden",
          hintLevel: "none",
          itemTaintedAtProduction: false,
          createdAt: "2026-11-14T12:00:00.000Z",
        });
        const retrieved = attemptState({
          attemptId: "a-retrieved",
          targetId: target.targetId,
          sessionId: "s-attempt-columns",
          phase: "ClosedAttempt",
          itemId: target.targetId,
          production: "y",
          values: {},
          sourceVisibility: "hidden",
          hintLevel: "none",
          itemTaintedAtProduction: true,
          retrievalSessionId: "r-1",
          createdAt: "2026-11-14T12:00:01.000Z",
        });
        const state: ExerciseState = {
          ...clean,
          attempts: [...clean.attempts, ...retrieved.attempts],
        };

        store.save(state);
        const loaded = store.load(state.sessionId);
        assert.ok(loaded);
        assert.deepEqual(loaded, state);
        assert.equal(loaded.attempts[0]?.itemTaintedAtProduction, false);
        assert.equal(loaded.attempts[0]?.retrievalSessionId, undefined);
        assert.equal(loaded.attempts[1]?.itemTaintedAtProduction, true);
        assert.equal(loaded.attempts[1]?.retrievalSessionId, "r-1");
      } finally {
        store.close();
      }
    });
  });
});
