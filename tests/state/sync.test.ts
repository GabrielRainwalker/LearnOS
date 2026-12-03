/**
 * S-164 — the sync decision table and a real bundle on disk.
 *
 * The decision tests are pure. The bundle tests use two temporary data folders
 * and real SQLite files: export from one, import into the other, and prove a
 * corrupted bundle changes nothing.
 */
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { decideImport, exportBundle, importBundle, type SyncManifest, type SyncPaths } from "../../src/state/sync.ts";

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

function manifest(overrides: Partial<SyncManifest> = {}): SyncManifest {
  return {
    format: 1,
    profile: "default",
    deviceId: "device-a",
    deviceName: "PC",
    exportedAt: "2026-12-03T10:00:00.000Z",
    clock: { learner: 1, evidence: 1 },
    base: { learner: 1, evidence: 1 },
    sha256: { learner: "0".repeat(64), evidence: "0".repeat(64) },
    ...overrides,
  };
}

function exercise(sessionId: string, attemptId: string): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [
      {
        attemptId,
        targetId: target.targetId,
        sessionId,
        phase: "ClosedAttempt",
        itemId: target.targetId,
        production: "d = 0,2087 nm; θ = 21,7°; 2θ = 43,4°",
        values: { dhkl_nm: 0.2087, theta_deg: 21.7, two_theta_deg: 43.4 },
        sourceVisibility: "hidden",
        hintLevel: "none",
        itemTaintedAtProduction: false,
        createdAt: "2026-12-03T09:00:00.000Z",
      },
    ],
    slots: [{ targetId: target.targetId, slot: "closed_production", attemptId, filledAt: "2026-12-03T09:00:00.000Z" }],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function paths(dir: string, profile = "default"): SyncPaths {
  return {
    dataDir: dir,
    profile,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    backupsDir: join(dir, "backups"),
  };
}

function createDatabases(dir: string, seed: boolean): void {
  const learner = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  try {
    if (seed) learner.save(exercise("session-1", "attempt-1"));
  } finally {
    learner.close();
  }
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  evidence.close();
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-sync-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-164 sync decision", () => {
  it("only the other side changed: import", () => {
    const decision = decideImport(
      { clock: { learner: 1, evidence: 1 }, base: { learner: 1, evidence: 1 }, profile: "default" },
      manifest({ clock: { learner: 2, evidence: 1 }, base: { learner: 1, evidence: 1 } }),
    );
    assert.deepEqual(decision, { kind: "import" });
  });

  it("only this side changed: local_newer", () => {
    const decision = decideImport(
      { clock: { learner: 3, evidence: 1 }, base: { learner: 1, evidence: 1 }, profile: "default" },
      manifest({ clock: { learner: 1, evidence: 1 }, base: { learner: 1, evidence: 1 } }),
    );
    assert.deepEqual(decision, { kind: "local_newer" });
  });

  it("both changed since the base: conflict", () => {
    const decision = decideImport(
      { clock: { learner: 3, evidence: 2 }, base: { learner: 1, evidence: 1 }, profile: "default" },
      manifest({ clock: { learner: 4, evidence: 3 }, base: { learner: 1, evidence: 1 } }),
    );
    assert.deepEqual(decision, {
      kind: "conflict",
      local: { learner: 3, evidence: 2 },
      remote: { learner: 4, evidence: 3 },
    });
  });

  it("nothing changed: nothing_new", () => {
    const decision = decideImport(
      { clock: { learner: 1, evidence: 1 }, base: { learner: 1, evidence: 1 }, profile: "default" },
      manifest(),
    );
    assert.deepEqual(decision, { kind: "nothing_new" });
  });

  it("a bundle from another profile is refused", () => {
    const decision = decideImport(
      { clock: { learner: 1, evidence: 1 }, base: { learner: 1, evidence: 1 }, profile: "default" },
      manifest({ profile: "outro" }),
    );
    assert.deepEqual(decision, { kind: "foreign_profile" });
  });

  it("a corrupted bundle fails the checksum and changes nothing", () => {
    withTempDir((root) => {
      const source = join(root, "source");
      const destination = join(root, "destination");
      const folder = join(root, "sync");
      createDatabases(source, true);
      createDatabases(destination, false);

      exportBundle({ ...paths(source), folder });
      const before = readFileSync(paths(destination).learnerDb);
      appendFileSync(join(folder, "learning-os-sync", "default", "learner.db"), "corrupted");

      assert.throws(() => importBundle(paths(destination), folder), /checksum/i);
      assert.deepEqual(readFileSync(paths(destination).learnerDb), before, "the local database is untouched");
      assert.equal(
        existsSync(paths(destination).backupsDir) && readdirSync(paths(destination).backupsDir).length > 0,
        false,
        "no pre-sync backup was written",
      );
    });
  });
});
