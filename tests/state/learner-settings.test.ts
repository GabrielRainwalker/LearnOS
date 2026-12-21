/**
 * S-62 — learner settings, migration 5 and the slot union per target.
 *
 * Oracle: docs/specs/S-62.md. The chosen course is learner state, so it lives
 * in SQLite and survives a restart. `filledSlotsByTarget` reads the stored
 * slots of every session, never a transcript (invariant 6).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { MIGRATIONS, openDatabase } from "../../src/state/db.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

function withTempDir(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-settings-"));
  try {
    run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function target(targetId: string): Target {
  return {
    targetId,
    statement: "Calcular d_hkl cúbico e θ pela Lei de Bragg.",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
  };
}

function stateFor(sessionId: string, exerciseTarget: Target, slots: readonly SlotKind[]): ExerciseState {
  return {
    sessionId,
    target: exerciseTarget,
    phase: "Schedule",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: exerciseTarget.targetId,
      publicParameters: exerciseTarget.publicParameters,
      kind: "original",
    },
    attempts: [],
    slots: slots.map((slot) => ({
      targetId: exerciseTarget.targetId,
      slot,
      attemptId: `a-${sessionId}-${slot}`,
      filledAt: "2026-11-18T12:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
  };
}

/** Builds the schema of version 4 (migrations 1–4) with one exercise, attempt and slot. */
function buildVersion4(path: string, legacyTarget: Target): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 4)) {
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
        "s-legacy-v4",
        JSON.stringify(legacyTarget),
        "Schedule",
        "hidden",
        "none",
        null,
        0,
        JSON.stringify({
          itemId: legacyTarget.targetId,
          publicParameters: legacyTarget.publicParameters,
          kind: "original",
        }),
        0,
        null,
        "2026-11-17T12:00:00.000Z",
      );
    legacy
      .prepare(
        `INSERT INTO attempts
           (attempt_id, session_id, phase, item_id, production, values_json, source_visibility, hint_level,
            verification_json, diagnosis, item_tainted_at_production, retrieval_session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "a-legacy-v4",
        "s-legacy-v4",
        "ClosedAttempt",
        legacyTarget.targetId,
        "d = 0.2087 nm; theta = 21.68; 2theta = 43.362",
        JSON.stringify({ dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 43.362 }),
        "hidden",
        "none",
        null,
        "sem_execucao",
        0,
        null,
        "2026-11-17T12:00:01.000Z",
      );
    legacy
      .prepare("INSERT INTO slots (session_id, slot, attempt_id, filled_at) VALUES (?, ?, ?, ?)")
      .run("s-legacy-v4", "closed_production", "a-legacy-v4", "2026-11-17T12:00:02.000Z");
  } finally {
    legacy.close();
  }
}

describe("S-62 — learner settings", () => {
  it("the chosen course survives reopening the database", () => {
    withTempDir((path) => {
      const first = new SqliteLearnerStore(path);
      try {
        assert.equal(first.getChosenCourse(), null, "no course is chosen yet");
        first.setChosenCourse("crystallography-bragg-cubic");
        assert.equal(first.getChosenCourse(), "crystallography-bragg-cubic");
        first.setChosenCourse("arithmetic-tres-grupos");
      } finally {
        first.close();
      }

      const reopened = new SqliteLearnerStore(path);
      try {
        assert.equal(reopened.getChosenCourse(), "arithmetic-tres-grupos");
      } finally {
        reopened.close();
      }
    });
  });

  it("filledSlotsByTarget unites the slots of every session of a target", () => {
    const crystallography = target("ponder-bragg-2theta");
    const arithmetic = target("adicao-tres-grupos");
    const store = new SqliteLearnerStore(":memory:");
    try {
      store.save(stateFor("s-1", crystallography, ["closed_production"]));
      store.save(stateFor("s-2", crystallography, ["new_item_execution", "closed_production"]));
      store.save(stateFor("s-3", arithmetic, ["closed_production"]));

      const filled = store.filledSlotsByTarget();
      assert.deepEqual(
        [...filled.keys()].sort(),
        ["adicao-tres-grupos", "ponder-bragg-2theta"],
        "only targets with stored slots appear",
      );
      assert.deepEqual(
        [...new Set(filled.get("ponder-bragg-2theta"))].sort(),
        ["closed_production", "new_item_execution"],
        "both sessions contribute without repeating a slot",
      );
      assert.equal(filled.get("ponder-bragg-2theta")?.length, 2, "a slot is listed once");
      assert.deepEqual(filled.get("adicao-tres-grupos"), ["closed_production"]);
    } finally {
      store.close();
    }
  });

  it("a learner database at version 4 migrates to 5 and keeps every exercise", () => {
    withTempDir((path) => {
      const legacyTarget = target("ponder-bragg-2theta");
      buildVersion4(path, legacyTarget);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
        const settingsColumns = db
          .prepare("PRAGMA table_info(settings)")
          .all()
          .map((row) => String(row["name"]));
        assert.deepEqual(settingsColumns, ["key", "value"]);
        assert.equal(
          Number(db.prepare("SELECT COUNT(*) AS count FROM exercises").get()?.["count"]),
          1,
          "the exercise row survives",
        );
      } finally {
        db.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy-v4");
        assert.ok(loaded, "the legacy exercise still loads");
        assert.equal(loaded.attempts.length, 1);
        assert.equal(loaded.attempts[0]?.attemptId, "a-legacy-v4");
        assert.equal(loaded.attempts[0]?.diagnosis, "sem_execucao");
        assert.deepEqual(
          loaded.slots.map((slot) => slot.slot),
          ["closed_production"],
        );
        assert.equal(store.getChosenCourse(), null, "the new settings table starts empty");
        store.setChosenCourse("crystallography-bragg-cubic");
        assert.equal(store.getChosenCourse(), "crystallography-bragg-cubic");
      } finally {
        store.close();
      }
    });
  });
});
