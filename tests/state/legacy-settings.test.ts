/**
 * S-174 — legacy learner databases that recorded version 5 before migration
 * 0005 created `settings`.
 *
 * Gabriel's learner.sqlite had migration 5 marked as applied by an older file,
 * so `settings` never existed and migration 0018 failed on its trigger. The
 * hotfix creates the table inside 0018; this test keeps that path covered and
 * checks the startup diagnostic that names a missing table.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { MIGRATIONS, missingTables, openDatabase } from "../../src/state/db.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

function withTempDir(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-legacy-settings-"));
  try {
    run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A file at migrations 1–4, then version 5 recorded without running its SQL. */
function buildVersionFiveWithoutSettings(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 4)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(5);
  } finally {
    legacy.close();
  }
}

function tableNames(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => String(row["name"]));
}

describe("S-174 — legacy settings", () => {
  it("a learner database that recorded version 5 without settings opens and gets settings", () => {
    withTempDir((path) => {
      buildVersionFiveWithoutSettings(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
        assert.ok(tableNames(db).includes("settings"), "migration 0018 creates the table the file lacked");
      } finally {
        db.close();
      }

      // The store immediately uses the recovered table, so the extension load no
      // longer fails later with `no such table: main.settings`.
      const store = new SqliteLearnerStore(path);
      try {
        assert.equal(store.listFeatureToggles().length, 4);
      } finally {
        store.close();
      }
    });
  });

  it("missingTables names a table the migrations create but the file lacks", () => {
    const db = openDatabase(":memory:");
    try {
      db.exec("DROP TABLE settings");
      assert.deepEqual(missingTables(db, "learner"), ["settings"]);
    } finally {
      db.close();
    }
  });
});
