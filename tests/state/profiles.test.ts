/**
 * S-57 — one directory per learner profile.
 *
 * Real SQLite files under a temporary directory. Adoption is the only path
 * that moves V2.0 data, and it does so only after a verified
 * `pre-profile-move` backup of every database.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { type BackupRecord, listBackups, verifyBackup } from "../../src/state/backup.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  activeProfile,
  adoptLegacyData,
  DEFAULT_PROFILE,
  ensureProfile,
  LegacyAdoptionError,
  listProfiles,
  profilePaths,
  setActiveProfile,
} from "../../src/state/profiles.ts";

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

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-profiles-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function exercise(sessionId: string, attemptId: string, at: string): ExerciseState {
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
        production: "d = 0.2087 nm, θ = 21.68°, 2θ = 43.36°",
        values: { dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 43.36 },
        sourceVisibility: "hidden",
        hintLevel: "none",
        itemTaintedAtProduction: false,
        createdAt: at,
      },
    ],
    slots: [{ targetId: target.targetId, slot: "closed_production", attemptId, filledAt: at }],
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

function seedLearner(path: string, states: readonly ExerciseState[]): void {
  const store = new SqliteLearnerStore(path);
  try {
    for (const state of states) store.save(state);
  } finally {
    store.close();
  }
}

function loadAll(path: string): ExerciseState[] {
  const store = new SqliteLearnerStore(path);
  try {
    return store
      .listSessions()
      .map((summary) => store.load(summary.sessionId))
      .filter((state): state is ExerciseState => state !== null);
  } finally {
    store.close();
  }
}

function seedEvidence(path: string): void {
  new SqliteEvidenceStore(path).close();
}

describe("S-57 — profiles on disk", () => {
  it("two profiles never share learner.sqlite or evidence.sqlite", () => {
    withTempDir((dir) => {
      const ana = profilePaths(dir, "ana");
      const bia = profilePaths(dir, "bia");
      ensureProfile(ana);
      ensureProfile(bia);

      assert.notEqual(ana.learnerDb, bia.learnerDb);
      assert.notEqual(ana.evidenceDb, bia.evidenceDb);
      assert.deepEqual(
        { learner: ana.learnerDb, evidence: ana.evidenceDb },
        {
          learner: join(dir, "profiles", "ana", "learner.sqlite"),
          evidence: join(dir, "profiles", "ana", "evidence.sqlite"),
        },
      );

      const original = [exercise("s-ana", "a-ana", "2026-11-19T12:00:00.000Z")];
      seedLearner(ana.learnerDb, original);
      seedEvidence(ana.evidenceDb);
      seedEvidence(bia.evidenceDb);

      assert.deepEqual(loadAll(ana.learnerDb), original, "the exercise belongs to 'ana'");
      assert.deepEqual(loadAll(bia.learnerDb), [], "'bia' does not see ana's exercise");

      setActiveProfile(dir, "ana");
      assert.equal(activeProfile(dir), "ana");
      assert.deepEqual(listProfiles(dir), ["ana", "bia"]);
    });
  });

  it("V2.0 data at the root moves into profiles/default only after a verified backup", () => {
    withTempDir((dir) => {
      const original = [exercise("s-legacy", "a-legacy", "2026-11-19T12:00:00.000Z")];
      seedLearner(join(dir, "learner.sqlite"), original);
      seedEvidence(join(dir, "evidence.sqlite"));
      mkdirSync(join(dir, "sources", "bragg"), { recursive: true });
      writeFileSync(join(dir, "sources", "bragg", "blocks.json"), "{}\n", "utf8");

      const adopted = adoptLegacyData(dir, new Date("2026-11-19T15:30:00.000Z"));

      assert.deepEqual(adopted.moved.sort(), ["evidence.sqlite", "learner.sqlite", "sources"]);
      assert.equal(adopted.backups.length, 2, "one backup per database");
      assert.deepEqual(adopted.backups.map((record) => record.kind).sort(), ["evidence", "learner"]);
      for (const record of adopted.backups) {
        assert.equal(record.reason, "pre-profile-move");
        assert.equal(record.file.startsWith(join(dir, "backups")), true, "backups stay at the data root");
        assert.deepEqual(verifyBackup(record), [], `${record.backupId} verifies`);
      }

      assert.equal(existsSync(join(dir, "learner.sqlite")), false, "the root learner database moved");
      assert.equal(existsSync(join(dir, "evidence.sqlite")), false, "the root evidence database moved");
      assert.equal(existsSync(join(dir, "sources", "bragg", "blocks.json")), false, "the root sources moved");

      const profile = profilePaths(dir, DEFAULT_PROFILE);
      assert.deepEqual(loadAll(profile.learnerDb), original, "the exercise loads from the default profile");
      assert.equal(existsSync(join(profile.sourcesDir, "bragg", "blocks.json")), true);
      assert.deepEqual(
        listBackups(join(dir, "backups"))
          .map((record: BackupRecord) => record.backupId)
          .sort(),
        adopted.backups.map((record) => record.backupId).sort(),
      );
    });
  });

  it("a backup that fails verification moves nothing and throws LegacyAdoptionError", () => {
    withTempDir((dir) => {
      seedLearner(join(dir, "learner.sqlite"), [exercise("s-legacy", "a-legacy", "2026-11-19T12:00:00.000Z")]);
      // Not a SQLite file: the evidence backup cannot be produced/verified.
      writeFileSync(join(dir, "evidence.sqlite"), "this is not a SQLite database", "utf8");

      assert.throws(
        () => adoptLegacyData(dir),
        (error: unknown) => {
          assert.ok(error instanceof LegacyAdoptionError, "the failure has its own type");
          assert.ok(error.problems.length > 0, "the problems are carried");
          return true;
        },
      );

      assert.equal(existsSync(join(dir, "learner.sqlite")), true, "the root learner database stayed");
      assert.equal(existsSync(join(dir, "evidence.sqlite")), true, "the root evidence database stayed");
      assert.equal(existsSync(profilePaths(dir, DEFAULT_PROFILE).learnerDb), false, "nothing reached the profile");
      assert.equal(existsSync(join(dir, "active-profile")), false, "no profile was activated");
    });
  });

  it("adoption is a no-op when profiles/default already has databases or the root has none", () => {
    withTempDir((dir) => {
      assert.deepEqual(adoptLegacyData(dir), { moved: [], backups: [] }, "an empty root has nothing to adopt");

      seedLearner(join(dir, "learner.sqlite"), [exercise("s-root", "a-root", "2026-11-19T12:00:00.000Z")]);
      const profile = profilePaths(dir, DEFAULT_PROFILE);
      ensureProfile(profile);
      seedLearner(profile.learnerDb, [exercise("s-profile", "a-profile", "2026-11-19T12:00:01.000Z")]);

      assert.deepEqual(adoptLegacyData(dir), { moved: [], backups: [] }, "the profile already owns databases");
      assert.equal(existsSync(join(dir, "learner.sqlite")), true, "the root file is left alone");
      assert.deepEqual(
        loadAll(profile.learnerDb).map((state) => state.sessionId),
        ["s-profile"],
      );
      assert.deepEqual(listBackups(join(dir, "backups")), [], "no backup is written for a no-op");
    });
  });

  it("an invalid or missing active-profile falls back to default; invalid names are refused", () => {
    withTempDir((dir) => {
      assert.equal(activeProfile(dir), DEFAULT_PROFILE, "a missing file falls back");

      setActiveProfile(dir, "ana");
      assert.equal(activeProfile(dir), "ana");

      writeFileSync(join(dir, "active-profile"), "Not A Profile\n", "utf8");
      assert.equal(activeProfile(dir), DEFAULT_PROFILE, "an invalid line falls back");

      for (const name of ["", "Ana", "-ana", "a".repeat(33), "a_b", "ana b"]) {
        assert.throws(() => setActiveProfile(dir, name), /invalid profile name/, `'${name}' is refused`);
        assert.throws(() => profilePaths(dir, name), /invalid profile name/, `'${name}' has no paths`);
      }
      assert.doesNotThrow(() => setActiveProfile(dir, "a".repeat(32)));

      mkdirSync(join(dir, "profiles", "Bad Name"), { recursive: true });
      mkdirSync(join(dir, "profiles", "ok"), { recursive: true });
      assert.deepEqual(listProfiles(dir), ["ok"], "invalid directory names never become profiles");
    });
  });
});
