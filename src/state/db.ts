/**
 * SQLite bootstrap for the learner and evidence databases: numbered migration
 * files, one runner, and a single transaction helper. No business logic here.
 *
 * Each schema change is one file, `src/state/migrations/<kind>/NNNN-<name>.sql`.
 * The directory listing is the migration list: adding a change never edits a
 * shared array. Files are read from the package tree with `readdirSync` on a
 * URL, the same way `src/packs/catalog.ts` reads its JSON, because Pi loads the
 * package from the repository tree.
 *
 * `node:sqlite` is experimental in Node 22 (emits an ExperimentalWarning).
 * That is acceptable per docs/specs/S-03.md; there are no native dependencies.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export type DatabaseKind = "learner" | "evidence";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** `0001-initial.sql`, `0002-current-item.sql`, … */
const MIGRATION_FILE = /^\d{4}-[a-z0-9-]+\.sql$/;

/**
 * Bookkeeping table of each database. The evidence database keeps its versions
 * in `evidence_migrations`: an old evidence file still holds learner rows 1–4
 * in `migrations`, written by the learner runner, and they must not be read as
 * evidence versions.
 */
const BOOKKEEPING_TABLE: Record<DatabaseKind, string> = {
  learner: "migrations",
  evidence: "evidence_migrations",
};

interface MigrationFile extends Migration {
  readonly file: string;
}

/**
 * Reads and validates every `NNNN-<name>.sql` file in `dir`, sorted by number.
 * Refuses a duplicate number, a gap in the numbering and a file that does not
 * match the pattern; every failure names the offending file.
 *
 * Exported for the loader's tests; production code calls `loadMigrations`.
 */
export function loadMigrationsFrom(dir: string | URL): readonly Migration[] {
  const directory = typeof dir === "string" ? dir : fileURLToPath(dir);
  const files: MigrationFile[] = [];
  const byVersion = new Map<number, string>();

  for (const file of readdirSync(directory).sort()) {
    if (!MIGRATION_FILE.test(file)) {
      throw new Error(`migration file '${file}' in '${directory}' does not match NNNN-<name>.sql`);
    }
    const version = Number(file.slice(0, 4));
    const previous = byVersion.get(version);
    if (previous !== undefined) {
      throw new Error(`duplicate migration number ${version} in '${directory}': '${previous}' and '${file}'`);
    }
    byVersion.set(version, file);
    files.push({
      version,
      name: file.slice(5, -4),
      sql: readFileSync(join(directory, file), "utf8"),
      file,
    });
  }

  const migrations = [...files].sort((left, right) => left.version - right.version);
  migrations.forEach((migration, index) => {
    const expected = String(index + 1).padStart(4, "0");
    if (migration.version !== index + 1) {
      throw new Error(
        `migration numbering gap in '${directory}': expected ${expected}-<name>.sql, found '${migration.file}'`,
      );
    }
  });

  return migrations.map(({ version, name, sql }) => ({ version, name, sql }));
}

/** Lists `src/state/migrations/<kind>/`, keeps `NNNN-<name>.sql`, sorted by number. */
export function loadMigrations(kind: DatabaseKind): readonly Migration[] {
  return loadMigrationsFrom(new URL(`./migrations/${kind}/`, import.meta.url));
}

/** Learner migrations 1–4. Stores and tests import it; the source is the files. */
export const MIGRATIONS: readonly Migration[] = loadMigrations("learner");

/**
 * Versions of `kind` not yet applied to `db`. Reads only that database's own
 * bookkeeping table and creates nothing, so S-56 can back up the file before
 * anything is applied.
 */
export function pendingMigrations(db: DatabaseSync, kind: DatabaseKind): readonly Migration[] {
  const table = BOOKKEEPING_TABLE[kind];
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return loadMigrations(kind);

  const applied = new Set(
    db
      .prepare(`SELECT version FROM ${table}`)
      .all()
      .map((row) => Number(row["version"])),
  );
  return loadMigrations(kind).filter((migration) => !applied.has(migration.version));
}

/**
 * Opens (or creates) the database of `kind` at `path` and brings its schema up
 * to date. `":memory:"` is allowed and used by tests. The parent directory of a
 * file database is created on demand.
 */
export function openDatabase(path: string, kind: DatabaseKind = "learner"): DatabaseSync {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const db = new DatabaseSync(path);
  migrate(db, kind);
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

function migrate(db: DatabaseSync, kind: DatabaseKind): void {
  const table = BOOKKEEPING_TABLE[kind];
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (version INTEGER PRIMARY KEY)`);
  for (const migration of pendingMigrations(db, kind)) {
    withTransaction(db, () => {
      db.exec(migration.sql);
      db.prepare(`INSERT INTO ${table} (version) VALUES (?)`).run(migration.version);
    });
  }
}
