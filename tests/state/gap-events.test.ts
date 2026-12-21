/**
 * S-72 — the append-only gap log and learner migration 0006.
 *
 * Every opening and closing of a confirmed gap is a row, with the attempts
 * that support it. The table refuses updates and deletes; reopening the file
 * keeps every event in the order it was written. A version-5 database migrates
 * to version 6 without losing its exercises.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { GapEvent } from "../../src/core/gaps.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { MIGRATIONS, openDatabase } from "../../src/state/db.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ pela Lei de Bragg.",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const opened: GapEvent = {
  at: "2026-11-19T12:00:00.000Z",
  kind: "opened",
  skill: "dhkl-cubic",
  diagnosis: "sem_modelo",
  reason: "confirmed",
  attemptIds: ["a-1", "a-2"],
};

const closed: GapEvent = {
  at: "2026-11-20T12:00:00.000Z",
  kind: "closed",
  skill: "dhkl-cubic",
  diagnosis: "sem_modelo",
  reason: "retest_passed",
  attemptIds: ["retest-1"],
};

function withTempDir(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-gap-events-"));
  try {
    run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The schema of version 5 (migrations 1–5) with one exercise row. */
function buildVersion5(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 5)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("s-legacy-v5", JSON.stringify(target), "Diagnose", "hidden", "none", null, 0, "2026-11-18T12:00:00.000Z");
  } finally {
    legacy.close();
  }
}

describe("S-72 — gap events", () => {
  it("gap events are append-only and survive reopening", () => {
    withTempDir((path) => {
      const store = new SqliteLearnerStore(path);
      try {
        store.appendGapEvent(opened);
        store.appendGapEvent(closed);
        assert.deepEqual(store.listGapEvents(), [opened, closed], "events read back in insertion order");
      } finally {
        store.close();
      }

      const reopened = new SqliteLearnerStore(path);
      try {
        assert.deepEqual(reopened.listGapEvents(), [opened, closed], "reopening keeps every event");

        const third: GapEvent = {
          ...opened,
          at: "2026-11-21T12:00:00.000Z",
          attemptIds: ["a-3", "a-4"],
        };
        reopened.appendGapEvent(third);
        assert.deepEqual(reopened.listGapEvents(), [opened, closed, third], "append never rewrites history");
      } finally {
        reopened.close();
      }

      // The table itself refuses to lose or rewrite a row.
      const raw = new DatabaseSync(path);
      try {
        assert.throws(() => raw.prepare("UPDATE gap_events SET skill = 'other' WHERE id = 1").run(), /append-only/);
        assert.throws(() => raw.prepare("DELETE FROM gap_events").run(), /append-only/);
        assert.equal(Number(raw.prepare("SELECT COUNT(*) AS count FROM gap_events").get()?.["count"]), 3);
      } finally {
        raw.close();
      }
    });
  });

  it("a learner database at version 5 migrates to 6 and keeps every exercise", () => {
    withTempDir((path) => {
      buildVersion5(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);

        const columns = db
          .prepare("PRAGMA table_info(gap_events)")
          .all()
          .map((row) => String(row["name"]));
        assert.deepEqual(columns, ["id", "at", "kind", "skill", "diagnosis", "reason", "attempt_ids_json"]);
        assert.equal(
          Number(db.prepare("SELECT COUNT(*) AS count FROM exercises").get()?.["count"]),
          1,
          "the exercise row survives the migration",
        );
      } finally {
        db.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy-v5");
        assert.ok(loaded, "the migrated exercise still loads");
        assert.equal(loaded.target.targetId, target.targetId);
        assert.deepEqual(store.listGapEvents(), [], "the new log starts empty");
      } finally {
        store.close();
      }
    });
  });
});
