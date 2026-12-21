/**
 * S-90 — reading an approved synthesis records which version the study session
 * was exposed to, and a later version never rewrites that record.
 *
 * The exposure log is append-only and bound to the session, not to the target:
 * the matrix line "Nova versão de síntese não sobrescreve a usada em tentativa
 * passada" is enforced here, in the learner store.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { MIGRATIONS } from "../../src/state/db.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const TARGET_ID = "ponder-bragg-2theta";
const HELPER_MODEL = "stub/synthesize";

const target: Target = {
  targetId: TARGET_ID,
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function versions(db: DatabaseSync, table: string): number[] {
  return db
    .prepare(`SELECT version FROM ${table} ORDER BY version`)
    .all()
    .map((row) => Number(row["version"]));
}

/** Builds the schema of learner version 10 and one exercise with one attempt. */
function buildVersion10(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 10)) {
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
        "s-legacy-v10",
        JSON.stringify(target),
        "Diagnose",
        "hidden",
        "none",
        null,
        0,
        null,
        0,
        null,
        "2026-11-22T12:00:00.000Z",
      );
    legacy
      .prepare(
        `INSERT INTO attempts
           (attempt_id, session_id, phase, item_id, production, values_json, source_visibility, hint_level,
            verification_json, diagnosis, item_tainted_at_production, retrieval_session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "a-legacy-v10",
        "s-legacy-v10",
        "ClosedAttempt",
        TARGET_ID,
        "d = 0.1 nm; theta = 10; 2theta = 20",
        JSON.stringify({ dhkl_nm: 0.1, theta_deg: 10, two_theta_deg: 20 }),
        "hidden",
        "none",
        null,
        null,
        0,
        null,
        "2026-11-22T12:00:01.000Z",
      );
  } finally {
    legacy.close();
  }
}

/** One approved version of the synthesis about the target. */
function addApproved(
  store: SqliteEvidenceStore,
  claimId: string,
  text: string,
): { synthesisId: string; version: number } {
  const draft = store.addSynthesisDraft({
    targetId: TARGET_ID,
    helperModel: HELPER_MODEL,
    statements: [
      {
        claimId,
        text,
        evidence: [{ sourceId: "source-a", blockId: "b1", relation: "supports" }],
      },
    ],
  });
  const approved = store.decideSynthesis(draft.synthesisId, "approved");
  return { synthesisId: approved.synthesisId, version: approved.version };
}

function openEvidence(): SqliteEvidenceStore {
  const store = new SqliteEvidenceStore(":memory:");
  store.addSource({
    sourceId: "source-a",
    hash: "sha256:a",
    role: "primary",
    authority: 1,
    lineage: "independent",
  });
  store.addBlocks("source-a", [
    {
      blockId: "b1",
      locator: "p. 12, §2",
      verbatim: "A relação cúbica é 1/d² = (h² + k² + l²)/a².",
      extractionConfidence: "high",
    },
  ]);
  return store;
}

describe("S-90 — synthesis exposures", () => {
  it("approving a newer version leaves the exposure of a past session pointing at the older version", () => {
    const evidence = openEvidence();
    const learner = new SqliteLearnerStore(":memory:");
    try {
      const first = addApproved(evidence, "claim-v1", "A primeira redação aprovada.");
      learner.recordSynthesisExposure({
        sessionId: "s-past",
        synthesisId: first.synthesisId,
        version: first.version,
        via: "tool",
      });

      const second = addApproved(evidence, "claim-v2", "A segunda redação aprovada.");
      learner.recordSynthesisExposure({
        sessionId: "s-new",
        synthesisId: second.synthesisId,
        version: second.version,
        via: "command",
      });

      assert.equal(evidence.latestApproved(TARGET_ID)?.synthesisId, second.synthesisId, "the target moves to v2");

      const past = learner.synthesisExposures("s-past");
      assert.equal(past.length, 1);
      assert.equal(past[0]?.synthesisId, first.synthesisId, "the past session still points at v1");
      assert.equal(past[0]?.version, 1);
      assert.equal(past[0]?.via, "tool");
      assert.equal(typeof past[0]?.at, "string");

      const newer = learner.synthesisExposures("s-new");
      assert.equal(newer.length, 1);
      assert.equal(newer[0]?.synthesisId, second.synthesisId);
      assert.equal(newer[0]?.version, 2);
      assert.equal(newer[0]?.via, "command");

      // A later read is a new row; nothing rewrites the first one.
      learner.recordSynthesisExposure({
        sessionId: "s-past",
        synthesisId: second.synthesisId,
        version: second.version,
        via: "command",
      });
      assert.deepEqual(
        learner.synthesisExposures("s-past").map((exposure) => exposure.version),
        [1, 2],
        "the session keeps the whole history, in read order",
      );
      assert.deepEqual(learner.synthesisExposures("s-unknown"), []);
    } finally {
      learner.close();
      evidence.close();
    }
  });

  it("a learner database at version 10 migrates to 11 and keeps every exercise", () => {
    withTempDir("learnos-synthesis-exposures-", (dir) => {
      const path = join(dir, "learner.sqlite");
      buildVersion10(path);

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy-v10");
        assert.ok(loaded, "the exercise survives the migration");
        assert.equal(loaded.phase, "Diagnose");
        assert.equal(loaded.attempts.length, 1, "no attempt is lost");
        assert.equal(loaded.attempts[0]?.attemptId, "a-legacy-v10");

        store.recordSynthesisExposure({
          sessionId: "s-legacy-v10",
          synthesisId: "syn-migrated",
          version: 1,
          via: "tool",
        });
        assert.equal(store.synthesisExposures("s-legacy-v10").length, 1);
      } finally {
        store.close();
      }

      const check = new DatabaseSync(path);
      try {
        assert.deepEqual(
          versions(check, "migrations"),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
        );
        const tables = check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => String(row["name"]));
        assert.ok(tables.includes("synthesis_exposures"));
      } finally {
        check.close();
      }
    });
  });
});
