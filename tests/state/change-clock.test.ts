/**
 * S-163 — every write advances the database's change clock (ADR-018 §1).
 *
 * Both databases get one `change_clock` row and three triggers per table. The
 * tests enumerate the tables themselves, so a table added by a future migration
 * without its triggers fails here.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { readClock, tablesWithoutClock } from "../../src/state/change-clock.ts";
import { type DatabaseKind, openDatabase } from "../../src/state/db.ts";

const TRIGGER_SUFFIXES = ["ins", "upd", "del"] as const;

function tableNames(db: DatabaseSync): string[] {
  return db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'change_clock'
       ORDER BY name`,
    )
    .all()
    .map((row) => String(row["name"]));
}

function triggerNames(db: DatabaseSync): Set<string> {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all()
      .map((row) => String(row["name"])),
  );
}

/** Every user table of `kind`, each with its three `clock_<table>_<suffix>` triggers. */
function assertEveryTableHasClock(kind: DatabaseKind): void {
  const db = openDatabase(":memory:", kind);
  try {
    const tables = tableNames(db);
    const triggers = triggerNames(db);

    assert.ok(tables.length > 0, `the ${kind} database has tables`);
    for (const table of tables) {
      for (const suffix of TRIGGER_SUFFIXES) {
        assert.ok(triggers.has(`clock_${table}_${suffix}`), `${kind} table '${table}' has clock_${table}_${suffix}`);
      }
    }
    assert.deepEqual(tablesWithoutClock(db), []);
  } finally {
    db.close();
  }
}

function insertSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(key, value);
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-163 — change clock", () => {
  it("every learner table has the three clock triggers", () => {
    assertEveryTableHasClock("learner");
  });

  it("every evidence table has the three clock triggers", () => {
    assertEveryTableHasClock("evidence");
  });

  it("an insert, an update and a delete each advance the clock", () => {
    const db = openDatabase(":memory:", "learner");
    try {
      const start = readClock(db);

      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("course", "crystallography");
      const afterInsert = readClock(db);
      assert.equal(afterInsert, start + 1);

      db.prepare("UPDATE settings SET value = ? WHERE key = ?").run("reading", "course");
      const afterUpdate = readClock(db);
      assert.equal(afterUpdate, afterInsert + 1);

      db.prepare("DELETE FROM settings WHERE key = ?").run("course");
      const afterDelete = readClock(db);
      assert.equal(afterDelete, afterUpdate + 1);
    } finally {
      db.close();
    }
  });

  it("a read does not advance the clock", () => {
    const db = openDatabase(":memory:", "learner");
    try {
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("course", "crystallography");
      const before = readClock(db);

      db.prepare("SELECT key, value FROM settings").all();
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      readClock(db);

      assert.equal(readClock(db), before);
    } finally {
      db.close();
    }
  });

  it("the clock survives a reopen", () => {
    withTempDir("learnos-change-clock-", (dir) => {
      const path = join(dir, "learner.sqlite");

      const first = openDatabase(path);
      let written: number;
      try {
        insertSetting(first, "course", "crystallography");
        written = readClock(first);
        assert.ok(written > 0);
      } finally {
        first.close();
      }

      const reopened = openDatabase(path);
      try {
        assert.equal(readClock(reopened), written);
        assert.deepEqual(tablesWithoutClock(reopened), []);

        insertSetting(reopened, "language", "en");
        assert.equal(readClock(reopened), written + 1);
      } finally {
        reopened.close();
      }
    });
  });
});
