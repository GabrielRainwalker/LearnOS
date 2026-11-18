/**
 * SQLite bootstrap for the learner state: numbered migrations and a single
 * transaction helper. No business logic here.
 *
 * `node:sqlite` is experimental in Node 22 (emits an ExperimentalWarning).
 * That is acceptable per docs/specs/S-03.md; there are no native dependencies.
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface Migration {
  readonly version: number;
  readonly sql: string;
}

/**
 * Append-only list. Each entry runs exactly once per database, inside its own
 * transaction, and is recorded in `migrations(version)`.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS exercises (
        session_id       TEXT PRIMARY KEY,
        target_json      TEXT NOT NULL,
        phase            TEXT NOT NULL,
        source_visibility TEXT NOT NULL,
        hint_level       TEXT NOT NULL,
        last_diagnosis   TEXT,
        rejection_streak INTEGER NOT NULL,
        updated_at       TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attempts (
        attempt_id        TEXT PRIMARY KEY,
        session_id        TEXT NOT NULL,
        production        TEXT NOT NULL,
        values_json       TEXT NOT NULL,
        source_visibility TEXT NOT NULL,
        hint_level        TEXT NOT NULL,
        verification_json TEXT,
        diagnosis         TEXT,
        created_at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS attempts_by_session ON attempts (session_id);

      CREATE TABLE IF NOT EXISTS slots (
        session_id TEXT NOT NULL,
        slot       TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        filled_at  TEXT NOT NULL,
        PRIMARY KEY (session_id, slot)
      );

      CREATE TABLE IF NOT EXISTS violations (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        code       TEXT NOT NULL,
        detail     TEXT NOT NULL,
        at         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS violations_by_session ON violations (session_id);

      CREATE TABLE IF NOT EXISTS schedule (
        target_id  TEXT PRIMARY KEY,
        question   TEXT NOT NULL,
        due_at     TEXT NOT NULL,
        retrievals INTEGER NOT NULL,
        archived   INTEGER NOT NULL
      );
    `,
  },
  {
    // S-11: the live item (`currentItem`) must survive a restart. Existing rows
    // keep working: the column is nullable and `load` falls back to the target.
    version: 2,
    sql: `
      ALTER TABLE exercises ADD COLUMN current_item_json TEXT;
    `,
  },
  {
    // S-14: the "item corrected under a hint" taint and an open retrieval
    // sitting must survive a restart; each attempt records the phase and the
    // item it was produced on. Rows written before this migration fall back to
    // false / null / `ClosedAttempt` / the exercise's target item in `load`.
    version: 3,
    sql: `
      ALTER TABLE exercises ADD COLUMN item_tainted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE exercises ADD COLUMN retrieval_session_id TEXT;
      ALTER TABLE attempts ADD COLUMN phase TEXT;
      ALTER TABLE attempts ADD COLUMN item_id TEXT;
    `,
  },
  {
    // S-33: each attempt records the exposure it met at production and the
    // retrieval sitting it answers. Both are nullable: rows written before this
    // migration keep the legacy inference from earlier attempts' hints. Rows
    // read NULL load with the field absent.
    version: 4,
    sql: `
      ALTER TABLE attempts ADD COLUMN item_tainted_at_production INTEGER;
      ALTER TABLE attempts ADD COLUMN retrieval_session_id TEXT;
    `,
  },
];

/**
 * Opens (or creates) the database at `path` and brings the schema up to date.
 * `":memory:"` is allowed and used by tests. The parent directory of a file
 * database is created on demand.
 */
export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new DatabaseSync(path);
  migrate(db);
  return db;
}

/** Runs `fn` inside BEGIN/COMMIT; any throw rolls back and rethrows. */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction may already be gone; the original error is what matters.
    }
    throw error;
  }
}

function migrate(db: DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY)");
  const applied = new Set(
    db
      .prepare("SELECT version FROM migrations")
      .all()
      .map((row) => Number(row["version"])),
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    withTransaction(db, () => {
      db.exec(migration.sql);
      db.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    });
  }
}
