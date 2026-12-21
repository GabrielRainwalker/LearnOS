/**
 * S-56 — backups, verified restores and the migration pre-check.
 *
 * The tests use real SQLite files under a temporary directory. A backup is a
 * `VACUUM INTO` copy plus a JSON record; a restore verifies the copy, keeps a
 * pre-restore backup of the file it replaces, and swaps the file. An existing
 * database with pending migrations is inspected, backed up and verified before
 * the first migration is applied.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import {
  type BackupRecord,
  backupDatabase,
  listBackups,
  restoreBackup,
  rotateBackups,
  verifyBackup,
} from "../../src/state/backup.ts";
import {
  loadMigrationsFrom,
  MIGRATIONS,
  type Migration,
  MigrationPrecheckError,
  openDatabase,
} from "../../src/state/db.ts";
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

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-backup-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function exercise(sessionId: string, attemptId: string, production: string, at: string): ExerciseState {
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
        production,
        values: { dhkl_nm: 0.1, theta_deg: 10, two_theta_deg: 20 },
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

function seed(path: string, states: readonly ExerciseState[]): void {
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
    const states: ExerciseState[] = [];
    for (const summary of store.listSessions()) {
      const state = store.load(summary.sessionId);
      assert.ok(state, `session '${summary.sessionId}' loads`);
      states.push(state);
    }
    return states.sort((left, right) => left.sessionId.localeCompare(right.sessionId));
  } finally {
    store.close();
  }
}

function versions(db: DatabaseSync, table: string): number[] {
  return db
    .prepare(`SELECT version FROM ${table} ORDER BY version`)
    .all()
    .map((row) => Number(row["version"]));
}

function tableNames(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row["name"]));
}

/** A synthetic migration list: the real learner files 1–4 plus a fake 0005. */
function migrationsWithFake5(dir: string): readonly Migration[] {
  const migrationsDir = join(dir, "migrations");
  mkdirSync(migrationsDir, { recursive: true });
  for (const migration of MIGRATIONS.slice(0, 4)) {
    const name = `${String(migration.version).padStart(4, "0")}-${migration.name}.sql`;
    writeFileSync(join(migrationsDir, name), migration.sql);
  }
  writeFileSync(join(migrationsDir, "0005-fake.sql"), "CREATE TABLE fake (id INTEGER);");
  return loadMigrationsFrom(migrationsDir);
}

/** Builds the schema of version 4 with the injected list and one exercise row. */
function buildVersion4(path: string, migrations: readonly Migration[]): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of migrations.slice(0, 4)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("s-version-4", JSON.stringify(target), "Diagnose", "hidden", "none", null, 0, "2026-11-14T12:00:00.000Z");
  } finally {
    legacy.close();
  }
}

describe("S-56 — backup and verified restore", () => {
  it("a backup carries a sha256 and verifies; a restored database reproduces every exercise and attempt", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");
      const original = [
        exercise("s-one", "a-one", "d = 0.1 nm; theta = 10; 2theta = 20", "2026-11-19T12:00:00.000Z"),
        exercise("s-two", "a-two", "d = 0.2 nm; theta = 5; 2theta = 10", "2026-11-19T12:00:01.000Z"),
      ];
      seed(path, original);

      const db = openDatabase(path);
      let record: BackupRecord;
      try {
        record = backupDatabase(db, "learner", backupsDir, "manual", new Date("2026-11-19T15:30:00.000Z"));
      } finally {
        db.close();
      }

      assert.equal(record.backupId, "learner-20261119T153000Z-manual");
      assert.equal(record.kind, "learner");
      assert.equal(record.reason, "manual");
      assert.equal(record.createdAt, new Date("2026-11-19T15:30:00.000Z").toISOString());
      assert.ok(isAbsolute(record.file), "the record carries an absolute path");
      assert.equal(existsSync(record.file), true);
      assert.match(record.sha256, /^[0-9a-f]{64}$/);
      assert.equal(record.sha256, sha256Of(record.file));
      assert.equal(record.bytes, statSync(record.file).size);
      assert.deepEqual(verifyBackup(record), []);

      // Damage the live database: a restore must bring both exercises and
      // their attempts back, not just the schema.
      seed(path, [exercise("s-damaged", "a-damaged", "wrong", "2026-11-19T12:00:02.000Z")]);
      assert.equal(loadAll(path).length, 3);

      const preRestore = restoreBackup(record, path, backupsDir);
      assert.equal(loadAll(path).length, 2);
      assert.deepEqual(loadAll(path), original);
      assert.equal(preRestore.reason, "pre-restore");
    });
  });

  it("verifyBackup reports a checksum mismatch and a corrupt file", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");
      seed(path, [exercise("s-one", "a-one", "x", "2026-11-19T12:00:00.000Z")]);

      const db = openDatabase(path);
      const record = backupDatabase(db, "learner", backupsDir, "manual");
      db.close();

      appendFileSync(record.file, Buffer.from("tampered"));
      const mismatch = verifyBackup(record);
      assert.ok(
        mismatch.some((problem) => problem.includes("checksum mismatch")),
        mismatch.join("; "),
      );

      const corruptPath = join(dir, "corrupt.sqlite");
      writeFileSync(corruptPath, Buffer.from("this is not a SQLite database"));
      const corrupt: BackupRecord = {
        backupId: "learner-corrupt",
        kind: "learner",
        file: corruptPath,
        sha256: sha256Of(corruptPath),
        bytes: statSync(corruptPath).size,
        createdAt: new Date().toISOString(),
        reason: "manual",
      };
      const problems = verifyBackup(corrupt);
      assert.ok(problems.length > 0, "a corrupt file is reported");
      assert.ok(
        problems.some((problem) => problem.includes("integrity_check")),
        problems.join("; "),
      );
      assert.equal(
        problems.some((problem) => problem.includes("checksum mismatch")),
        false,
        "the corrupt-file record's checksum still matches",
      );
    });
  });

  it("restore refuses an unverified backup and leaves the current database untouched", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");
      seed(path, [exercise("s-current", "a-current", "current", "2026-11-19T12:00:00.000Z")]);

      const db = openDatabase(path);
      const record = backupDatabase(db, "learner", backupsDir, "manual");
      db.close();

      appendFileSync(record.file, Buffer.from("tampered"));
      const before = readFileSync(path);

      assert.throws(
        () => restoreBackup(record, path, backupsDir),
        (error: unknown) => error instanceof Error && /failed verification|checksum mismatch/.test(error.message),
      );
      assert.deepEqual(readFileSync(path), before, "the current database is byte-identical");
      assert.equal(
        listBackups(backupsDir).some((candidate) => candidate.reason === "pre-restore"),
        false,
        "no pre-restore backup was written before verification",
      );
    });
  });

  it("restore always keeps a pre-restore backup of the database it replaces", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");
      const backedUp = [exercise("s-old", "a-old", "old", "2026-11-19T12:00:00.000Z")];
      seed(path, backedUp);

      const db = openDatabase(path);
      const record = backupDatabase(db, "learner", backupsDir, "manual");
      db.close();

      const replaced = [exercise("s-old", "a-new", "new", "2026-11-19T12:00:01.000Z")];
      seed(path, replaced);

      const preRestore = restoreBackup(record, path, backupsDir);
      assert.equal(preRestore.reason, "pre-restore");
      assert.equal(preRestore.kind, "learner");
      assert.deepEqual(verifyBackup(preRestore), []);
      assert.deepEqual(loadAll(path), backedUp, "the target holds the verified backup");
      assert.deepEqual(loadAll(preRestore.file), replaced, "the pre-restore backup holds the replaced database");
      assert.ok(
        listBackups(backupsDir).some((candidate) => candidate.backupId === preRestore.backupId),
        "the pre-restore backup is listed",
      );
    });
  });

  it("an existing database with pending migrations is backed up and verified before the first migration runs", () => {
    withTempDir((dir) => {
      const migrations = migrationsWithFake5(dir);
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");
      buildVersion4(path, migrations);

      const db = openDatabase(path, "learner", migrations);
      try {
        assert.deepEqual(versions(db, "migrations"), [1, 2, 3, 4, 5]);
        assert.ok(tableNames(db).includes("fake"), "the pending migration ran");
      } finally {
        db.close();
      }

      const records = listBackups(backupsDir);
      assert.equal(records.length, 1, "one pre-migration backup");
      const record = records[0];
      assert.ok(record);
      assert.equal(record.reason, "pre-migration");
      assert.equal(record.kind, "learner");
      assert.deepEqual(verifyBackup(record), []);

      const copy = new DatabaseSync(record.file, { readOnly: true });
      try {
        assert.deepEqual(versions(copy, "migrations"), [1, 2, 3, 4], "the copy holds the pre-migration version");
        assert.equal(tableNames(copy).includes("fake"), false, "the copy predates the pending migration");
      } finally {
        copy.close();
      }
    });
  });

  it("a failing integrity pre-check applies no migration and throws MigrationPrecheckError", () => {
    withTempDir((dir) => {
      const migrations = migrationsWithFake5(dir);
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");

      const legacy = new DatabaseSync(path);
      let pageSize = 4096;
      let pageCount = 0;
      try {
        legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
        for (const migration of migrations.slice(0, 4)) {
          legacy.exec(migration.sql);
          legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
        }
        // A table that holds enough pages for one of them to be corrupted
        // without touching `sqlite_master` or `migrations`.
        legacy.exec("CREATE TABLE junk (id INTEGER PRIMARY KEY, value TEXT)");
        const insert = legacy.prepare("INSERT INTO junk (value) VALUES (?)");
        for (let index = 0; index < 400; index++) insert.run("x".repeat(200));
        pageSize = Number(legacy.prepare("PRAGMA page_size").get()?.["page_size"] ?? 4096);
        pageCount = Number(legacy.prepare("PRAGMA page_count").get()?.["page_count"] ?? 0);
      } finally {
        legacy.close();
      }
      assert.ok(pageCount > 4, `the fixture has several pages (got ${pageCount})`);

      // Corrupt the last page (junk data): reading sqlite_master and
      // `migrations` still works, but PRAGMA integrity_check fails.
      const fd = openSync(path, "r+");
      try {
        writeSync(fd, Buffer.alloc(pageSize, 0xff), 0, pageSize, (pageCount - 1) * pageSize);
      } finally {
        closeSync(fd);
      }

      assert.throws(
        () => openDatabase(path, "learner", migrations),
        (error: unknown) => {
          assert.ok(error instanceof MigrationPrecheckError);
          assert.equal(error.step, "integrity_check");
          assert.match(error.message, /integrity_check/);
          return true;
        },
      );
      assert.equal(existsSync(backupsDir), false, "no backup is written when the pre-check fails");

      const check = new DatabaseSync(path, { readOnly: true });
      try {
        assert.deepEqual(versions(check, "migrations"), [1, 2, 3, 4], "no migration was applied");
        assert.equal(tableNames(check).includes("fake"), false, "the pending migration did not run");
      } finally {
        check.close();
      }
    });
  });

  it("a brand-new database migrates without creating a backup", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");

      const db = openDatabase(path);
      try {
        assert.deepEqual(
          versions(db, "migrations"),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
        );
      } finally {
        db.close();
      }
      assert.equal(existsSync(backupsDir), false);
      assert.deepEqual(listBackups(backupsDir), []);
    });
  });

  it("rotation keeps the newest manual backups and never deletes pre-migration ones", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      const backupsDir = join(dir, "backups");

      const db = openDatabase(path);
      let preMigration: BackupRecord;
      const manuals: BackupRecord[] = [];
      let evidenceManual: BackupRecord;
      try {
        preMigration = backupDatabase(db, "learner", backupsDir, "pre-migration", new Date("2026-01-01T00:00:00.000Z"));
        for (let index = 0; index < 5; index++) {
          manuals.push(
            backupDatabase(db, "learner", backupsDir, "manual", new Date(Date.UTC(2026, 0, 1, 0, 0, 10 + index))),
          );
        }
        evidenceManual = backupDatabase(db, "evidence", backupsDir, "manual", new Date(Date.UTC(2026, 0, 1, 0, 0, 20)));
      } finally {
        db.close();
      }

      const deleted = rotateBackups(backupsDir, 2);
      assert.equal(deleted.length, 3);
      assert.deepEqual(
        [...deleted].sort(),
        manuals
          .slice(0, 3)
          .map((record) => record.file)
          .sort(),
      );
      for (const gone of manuals.slice(0, 3)) {
        assert.equal(existsSync(gone.file), false);
        assert.equal(existsSync(`${gone.file}.json`), false);
      }

      const remaining = listBackups(backupsDir);
      for (const kept of manuals.slice(-2)) {
        assert.ok(
          remaining.some((candidate) => candidate.backupId === kept.backupId),
          `${kept.backupId} is kept`,
        );
      }
      assert.ok(
        remaining.some((candidate) => candidate.backupId === preMigration.backupId),
        "the pre-migration backup is never deleted",
      );
      assert.ok(
        remaining.some((candidate) => candidate.backupId === evidenceManual.backupId),
        "each kind has its own rotation budget",
      );
    });
  });
});
