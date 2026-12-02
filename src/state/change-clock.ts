/**
 * S-163 — the change clock shared by the learner and evidence databases.
 *
 * Each database has a single-row `change_clock(counter)` table. `AFTER INSERT`,
 * `AFTER UPDATE` and `AFTER DELETE` triggers on every other table add one to the
 * counter, so S-164 can tell whether a database changed since the last sync
 * without comparing file bytes (ADR-018 §1).
 *
 * A table added by a later migration must create its three triggers; calling
 * `tablesWithoutClock` in the test suite keeps that promise.
 */
import type { DatabaseSync } from "node:sqlite";

/** Trigger suffixes every user table needs: `clock_<table>_{ins,upd,del}`. */
const TRIGGER_SUFFIXES = ["ins", "upd", "del"] as const;

/**
 * Reads the current value of the database's change clock. A database created
 * before migration 0018/0017 has no clock yet and reads as 0.
 */
export function readClock(db: DatabaseSync): number {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'change_clock'").get();
  if (exists === undefined) return 0;
  const row = db.prepare("SELECT counter FROM change_clock").get();
  return row === undefined ? 0 : Number(row["counter"]);
}

/** Every user table except change_clock and sqlite_* must have the three triggers; returns the ones missing. */
export function tablesWithoutClock(db: DatabaseSync): string[] {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'change_clock'
       ORDER BY name`,
    )
    .all()
    .map((row) => String(row["name"]));

  const triggers = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all()
      .map((row) => String(row["name"])),
  );

  return tables.filter((table) => TRIGGER_SUFFIXES.some((suffix) => !triggers.has(`clock_${table}_${suffix}`)));
}
