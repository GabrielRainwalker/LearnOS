/**
 * S-177 — databases from before migrations became files recorded a version
 * without running its SQL, so they opened with a migration table that claims
 * objects they do not have. `openDatabase` now compares the file with the
 * schema the migration files produce and adds only what is missing.
 *
 * These tests damage a complete database, and build one at migrations 1–4 with
 * every later version recorded, the way V1/V2 files look.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { listBackups, verifyBackup } from "../../src/state/backup.ts";
import { MIGRATIONS, openDatabase, schemaDiff } from "../../src/state/db.ts";

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-schema-repair-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function tableNames(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(row["name"]));
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => String(row["name"]));
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function emptyDatabase(path: string): void {
  const db = openDatabase(path);
  db.close();
}

/**
 * A legacy learner file: migrations 1–4 ran, versions 5–18 were recorded by an
 * older binary without running their SQL, and one exercise + attempt row exists.
 */
function buildLegacyDatabase(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 4)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    for (const migration of MIGRATIONS.slice(4)) {
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }

    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "s-old",
        '{"targetId":"old-target"}',
        "ClosedAttempt",
        "hidden",
        "none",
        null,
        0,
        "2026-01-01T00:00:00.000Z",
      );
    legacy
      .prepare(
        `INSERT INTO attempts
           (attempt_id, session_id, production, values_json, source_visibility, hint_level, verification_json, diagnosis, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "a-old",
        "s-old",
        "resposta antiga",
        '{"dhkl_nm":0.2,"theta_deg":12,"two_theta_deg":24}',
        "hidden",
        "none",
        null,
        null,
        "2026-01-01T00:01:00.000Z",
      );
  } finally {
    legacy.close();
  }
}

describe("S-177 — schema repair on open", () => {
  it("a database missing attempts.phase and settings is repaired on open", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      emptyDatabase(path);

      const damaged = new DatabaseSync(path);
      try {
        damaged.exec("ALTER TABLE attempts DROP COLUMN phase");
        damaged.exec("DROP TABLE settings");
      } finally {
        damaged.close();
      }

      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (...values: unknown[]) => {
        warnings.push(values.map(String).join(" "));
      };
      let repaired: DatabaseSync;
      try {
        repaired = openDatabase(path);
      } finally {
        console.warn = originalWarn;
      }

      try {
        assert.ok(columnNames(repaired, "attempts").includes("phase"), "attempts.phase is back");
        assert.ok(tableNames(repaired).includes("settings"), "settings is back");
        assert.equal(
          Number(repaired.prepare("SELECT COUNT(*) AS count FROM migrations").get()?.["count"]),
          MIGRATIONS.length,
          "the repair does not change the recorded versions",
        );
      } finally {
        repaired.close();
      }

      const repairLogs = warnings.filter((line) => line.includes("esquema reparado"));
      assert.equal(repairLogs.length, 1, "the repair is logged once at open");
      assert.match(repairLogs[0] ?? "", /^esquema reparado: \d+ itens$/);
    });
  });

  it("an up-to-date database writes nothing and takes no backup", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      emptyDatabase(path);
      const before = sha256Of(path);

      const db = openDatabase(path);
      try {
        assert.deepEqual(schemaDiff(db, "learner"), { tables: [], columns: [], indexes: [], triggers: [] });
      } finally {
        db.close();
      }

      assert.equal(sha256Of(path), before, "the file is byte-for-byte unchanged");
      assert.equal(existsSync(join(dir, "backups")), false, "a normal open takes no backup");
    });
  });

  it("the repair takes a pre-repair backup first", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      emptyDatabase(path);

      const damaged = new DatabaseSync(path);
      try {
        damaged.exec("DROP TABLE settings");
      } finally {
        damaged.close();
      }

      const repaired = openDatabase(path);
      repaired.close();

      const records = listBackups(join(dir, "backups"));
      assert.equal(records.length, 1, "one pre-repair backup");
      const record = records[0];
      assert.ok(record);
      assert.equal(record.reason, "pre-repair");
      assert.equal(record.kind, "learner");
      assert.deepEqual(verifyBackup(record), []);

      const copy = new DatabaseSync(record.file, { readOnly: true });
      try {
        assert.equal(
          tableNames(copy).includes("settings"),
          false,
          "the copy predates the repair, so it still lacks settings",
        );
      } finally {
        copy.close();
      }
    });
  });

  it("a column that cannot be added stops the open with its name", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      emptyDatabase(path);

      const damaged = new DatabaseSync(path);
      try {
        // TEXT NOT NULL without a default: SQLite cannot add it to a table with rows.
        damaged.exec("ALTER TABLE exercises DROP COLUMN phase");
      } finally {
        damaged.close();
      }

      assert.throws(
        () => openDatabase(path),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /exercises\.phase/);
          assert.match(error.message, /cannot be added/);
          return true;
        },
      );
    });
  });

  it("old rows keep their data after the repair", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      buildLegacyDatabase(path);

      const db = openDatabase(path);
      try {
        assert.ok(tableNames(db).includes("settings"), "a table recorded but never created is added");
        assert.ok(tableNames(db).includes("gap_events"), "a table from a recorded later migration is added");
        assert.ok(columnNames(db, "attempts").includes("phase"), "a missing column is added");
        assert.ok(columnNames(db, "attempts").includes("item_id"), "every missing column is added");
        assert.ok(columnNames(db, "exercises").includes("item_tainted"), "old exercises get their new column");
        assert.ok(
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'attempts_by_session'").get(),
          "the index recorded by a migration is added",
        );
        assert.ok(
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'clock_attempts_ins'").get(),
          "the triggers recorded by a migration are added",
        );
        assert.equal(
          Number(db.prepare("SELECT COUNT(*) AS count FROM change_clock").get()?.["count"]),
          1,
          "the change_clock row is seeded",
        );

        const attempt = db.prepare("SELECT production, values_json FROM attempts WHERE attempt_id = ?").get("a-old");
        assert.equal(attempt?.["production"], "resposta antiga");
        assert.equal(attempt?.["values_json"], '{"dhkl_nm":0.2,"theta_deg":12,"two_theta_deg":24}');
        assert.equal(
          db.prepare("SELECT target_json FROM exercises WHERE session_id = ?").get("s-old")?.["target_json"],
          '{"targetId":"old-target"}',
        );
      } finally {
        db.close();
      }
    });
  });
});
