/**
 * S-78 — the append-only model-usage ledger and learner migration 0008.
 *
 * Every assistant message is one row. The table refuses updates and deletes;
 * totals narrow by session, local day and local month. A version-7 database
 * migrates to version 8 without losing an exercise.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import type { UsageRecord } from "../../src/core/usage.ts";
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

const ZONE = "America/Sao_Paulo";

function withTempDir(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-model-usage-"));
  try {
    run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function record(at: string, sessionId: string | null, input: number, output: number, cost: number | null): UsageRecord {
  return {
    at,
    sessionId,
    task: "tutor_turn",
    provider: "stub-provider",
    model: "stub-tutor",
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: cost,
  };
}

/** Builds the schema of version 7 (migrations 1–7) with one exercise row. */
function buildVersion7(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 7)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("s-legacy-v7", JSON.stringify(target), "Diagnose", "hidden", "none", null, 0, "2026-11-20T12:00:00.000Z");
  } finally {
    legacy.close();
  }
}

describe("S-78 — model usage ledger", () => {
  it("usage rows are append-only and totals add up per session, day and month", () => {
    withTempDir((path) => {
      const store = new SqliteLearnerStore(path);
      try {
        // 02:30 UTC is still the previous day in São Paulo.
        store.recordModelUsage(record("2026-11-20T02:30:00.000Z", "s-1", 100, 20, 0.01));
        store.recordModelUsage(record("2026-11-20T12:00:00.000Z", "s-1", 200, 40, null));
        store.recordModelUsage(record("2026-11-20T13:00:00.000Z", "s-2", 50, 10, 0.005));
      } finally {
        store.close();
      }

      // The table itself refuses to rewrite or lose a row.
      const raw = new DatabaseSync(path);
      try {
        assert.throws(() => raw.prepare("UPDATE model_usage SET model = 'other' WHERE id = 1").run(), /append-only/);
        assert.throws(() => raw.prepare("DELETE FROM model_usage").run(), /append-only/);
        assert.equal(Number(raw.prepare("SELECT COUNT(*) AS count FROM model_usage").get()?.["count"]), 3);
      } finally {
        raw.close();
      }

      const reopened = new SqliteLearnerStore(path);
      try {
        assert.deepEqual(reopened.usageTotals({ sessionId: "s-1" }, ZONE), {
          requests: 2,
          inputTokens: 300,
          outputTokens: 60,
          costUsd: 0.01,
          unpricedRequests: 1,
        });
        assert.deepEqual(reopened.usageTotals({ day: "2026-11-19" }, ZONE), {
          requests: 1,
          inputTokens: 100,
          outputTokens: 20,
          costUsd: 0.01,
          unpricedRequests: 0,
        });
        assert.deepEqual(reopened.usageTotals({ day: "2026-11-20" }, ZONE), {
          requests: 2,
          inputTokens: 250,
          outputTokens: 50,
          costUsd: 0.005,
          unpricedRequests: 1,
        });
        assert.deepEqual(reopened.usageTotals({ month: "2026-11" }, ZONE), {
          requests: 3,
          inputTokens: 350,
          outputTokens: 70,
          costUsd: 0.015,
          unpricedRequests: 1,
        });
      } finally {
        reopened.close();
      }
    });
  });

  it("a learner database at version 7 migrates to 8 and keeps every exercise", () => {
    withTempDir((path) => {
      buildVersion7(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);

        const columns = db
          .prepare("PRAGMA table_info(model_usage)")
          .all()
          .map((row) => String(row["name"]));
        assert.deepEqual(columns, [
          "id",
          "at",
          "session_id",
          "task",
          "provider",
          "model",
          "input_tokens",
          "output_tokens",
          "cache_read_tokens",
          "cache_write_tokens",
          "cost_usd",
        ]);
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
        const loaded = store.load("s-legacy-v7");
        assert.ok(loaded, "the migrated exercise still loads");
        assert.equal(loaded.target.targetId, target.targetId);
        assert.equal(store.usageTotals({}, "UTC").requests, 0, "the new ledger starts empty");
      } finally {
        store.close();
      }
    });
  });
});
