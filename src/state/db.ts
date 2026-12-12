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
 * A spec that runs before its number is reserved names the file
 * `00NN-<name>.sql` (S-204). That reservation is documentation of the change
 * and is never applied; the numbered file next to it is what runs.
 *
 * `node:sqlite` is experimental in Node 22 (emits an ExperimentalWarning).
 * That is acceptable per docs/specs/S-03.md; there are no native dependencies.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { BackupRecord } from "./backup.ts";
import { backupDatabase, verifyBackup } from "./backup.ts";

export type DatabaseKind = "learner" | "evidence";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** `0001-initial.sql`, `0002-current-item.sql`, … */
const MIGRATION_FILE = /^\d{4}-[a-z0-9-]+\.sql$/;
/** `00NN-reading-prompt-figure.sql` — a spec reservation, never applied (S-204). */
const RESERVED_MIGRATION_FILE = /^00NN-[a-z0-9-]+\.sql$/;
/** One `CREATE TABLE [IF NOT EXISTS] <name>` statement of a migration file. */
const CREATE_TABLE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?/gi;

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
 * match the pattern; every failure names the offending file. A `00NN-<name>.sql`
 * reservation is skipped: it documents a change whose number is not reserved yet.
 *
 * Exported for the loader's tests; production code calls `loadMigrations`.
 */
export function loadMigrationsFrom(dir: string | URL): readonly Migration[] {
  const directory = typeof dir === "string" ? dir : fileURLToPath(dir);
  const files: MigrationFile[] = [];
  const byVersion = new Map<number, string>();

  for (const file of readdirSync(directory).sort()) {
    if (RESERVED_MIGRATION_FILE.test(file)) continue;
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

/**
 * S-174 — tables a migration set creates, plus the bookkeeping table the runner
 * owns. The regex reads the migration SQL instead of a second hand-kept list, so
 * a new migration can never leave this check behind.
 */
function expectedTables(kind: DatabaseKind, migrations: readonly Migration[]): readonly string[] {
  const names = new Set<string>([BOOKKEEPING_TABLE[kind]]);
  for (const migration of migrations) {
    for (const match of migration.sql.matchAll(CREATE_TABLE)) {
      const name = match[1];
      if (name !== undefined) names.add(name);
    }
  }
  return [...names];
}

function missingTablesOf(db: DatabaseSync, kind: DatabaseKind, migrations: readonly Migration[]): string[] {
  const present = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row["name"])),
  );
  return expectedTables(kind, migrations)
    .filter((name) => !present.has(name))
    .sort();
}

/**
 * S-174 — names every table the migrations of `kind` create (and the runner's
 * bookkeeping table) that `db` lacks. Read-only and never migrates: callers use
 * it to report a legacy file by table name instead of failing on an SQL error.
 */
export function missingTables(db: DatabaseSync, kind: DatabaseKind): string[] {
  return missingTablesOf(db, kind, loadMigrations(kind));
}

/** Learner migrations 1–4. Stores and tests import it; the source is the files. */
export const MIGRATIONS: readonly Migration[] = loadMigrations("learner");

/** Evidence migrations, loaded once so the cached schema has a stable key. */
const EVIDENCE_MIGRATIONS: readonly Migration[] = loadMigrations("evidence");

/** The file list `openDatabase` uses when no synthetic list is passed. */
function defaultMigrations(kind: DatabaseKind): readonly Migration[] {
  return kind === "learner" ? MIGRATIONS : EVIDENCE_MIGRATIONS;
}

/** A column the migrations produce, as `PRAGMA table_info` reports it. */
interface ExpectedColumn {
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly defaultValue: string | null;
  readonly primaryKey: boolean;
}

interface ExpectedTable {
  readonly name: string;
  readonly sql: string;
  readonly columns: readonly ExpectedColumn[];
}

interface ExpectedNamed {
  readonly name: string;
  readonly sql: string;
}

/** The schema the migration files produce for `kind`. */
interface ExpectedSchema {
  readonly tables: readonly ExpectedTable[];
  readonly indexes: readonly ExpectedNamed[];
  readonly triggers: readonly ExpectedNamed[];
}

/** One schema difference found on open (S-177). */
export interface SchemaColumnDiff {
  table: string;
  column: string;
  /** False for a primary key or `NOT NULL` without a default: SQLite cannot add it. */
  addable: boolean;
}

/** What `db` lacks compared with the schema the migrations of `kind` produce. */
export interface SchemaDiff {
  tables: string[];
  columns: SchemaColumnDiff[];
  indexes: string[];
  triggers: string[];
}

/**
 * S-177 — the expected schema, built once per database kind by running the
 * migration files against an in-memory database. The cache is the reason a
 * normal open costs one comparison; the files stay the only source of truth.
 */
const EXPECTED_SCHEMA = new Map<DatabaseKind, ExpectedSchema>();

function expectedSchema(kind: DatabaseKind): ExpectedSchema {
  const cached = EXPECTED_SCHEMA.get(kind);
  if (cached) return cached;
  const schema = buildExpectedSchema(kind, defaultMigrations(kind));
  EXPECTED_SCHEMA.set(kind, schema);
  return schema;
}

/** Runs the migration list in memory and reads the objects it created. */
function buildExpectedSchema(kind: DatabaseKind, migrations: readonly Migration[]): ExpectedSchema {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS ${BOOKKEEPING_TABLE[kind]} (version INTEGER PRIMARY KEY)`);
    for (const migration of migrations) db.exec(migration.sql);

    const tables = db
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
         ORDER BY rowid`,
      )
      .all()
      .map((row) => {
        const name = String(row["name"]);
        return { name, sql: String(row["sql"]), columns: expectedColumns(db, name) };
      });
    const objects = (type: "index" | "trigger"): ExpectedNamed[] =>
      db
        .prepare(
          `SELECT name, sql FROM sqlite_master
           WHERE type = ? AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
           ORDER BY rowid`,
        )
        .all(type)
        .map((row) => ({ name: String(row["name"]), sql: String(row["sql"]) }));

    return { tables, indexes: objects("index"), triggers: objects("trigger") };
  } finally {
    db.close();
  }
}

function expectedColumns(db: DatabaseSync, table: string): ExpectedColumn[] {
  return db
    .prepare(`PRAGMA table_info(${quoteIdentifier(table)})`)
    .all()
    .map((row) => ({
      name: String(row["name"]),
      type: row["type"] === null ? "" : String(row["type"]),
      notNull: Number(row["notnull"]) === 1,
      defaultValue: row["dflt_value"] === null ? null : String(row["dflt_value"]),
      primaryKey: Number(row["pk"]) > 0,
    }));
}

/** Names every table, index and trigger `db` holds. */
function objectNames(db: DatabaseSync, type: "table" | "index" | "trigger"): Set<string> {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = ?")
      .all(type)
      .map((row) => String(row["name"])),
  );
}

/** S-177 — compares `db` with the schema the migration files of `kind` produce. */
export function schemaDiff(db: DatabaseSync, kind: DatabaseKind): SchemaDiff {
  return diffAgainst(db, expectedSchema(kind));
}

function diffAgainst(db: DatabaseSync, expected: ExpectedSchema): SchemaDiff {
  const actualTables = objectNames(db, "table");
  const actualIndexes = objectNames(db, "index");
  const actualTriggers = objectNames(db, "trigger");

  const tables: string[] = [];
  const columns: SchemaColumnDiff[] = [];
  for (const table of expected.tables) {
    if (!actualTables.has(table.name)) {
      tables.push(table.name);
      continue;
    }
    const present = new Set(expectedColumns(db, table.name).map((column) => column.name));
    for (const column of table.columns) {
      if (present.has(column.name)) continue;
      columns.push({
        table: table.name,
        column: column.name,
        addable: !column.primaryKey && (!column.notNull || column.defaultValue !== null),
      });
    }
  }

  // A `change_clock` table without its single row is an uninitialised clock. It
  // is repaired like the table itself, so it is named in `tables` only when the
  // table exists and needs its row.
  if (
    expected.tables.some((table) => table.name === "change_clock") &&
    actualTables.has("change_clock") &&
    Number(db.prepare("SELECT COUNT(*) AS count FROM change_clock").get()?.["count"]) === 0
  ) {
    tables.push("change_clock");
  }

  return {
    tables,
    columns,
    indexes: expected.indexes.map((index) => index.name).filter((name) => !actualIndexes.has(name)),
    triggers: expected.triggers.map((trigger) => trigger.name).filter((name) => !actualTriggers.has(name)),
  };
}

function isEmptyDiff(diff: SchemaDiff): boolean {
  return (
    diff.tables.length === 0 && diff.columns.length === 0 && diff.indexes.length === 0 && diff.triggers.length === 0
  );
}

/**
 * S-177 — adds what `db` lacks compared with the migrations of `kind`: missing
 * tables, columns, indexes and triggers, plus the `change_clock` row. A
 * `pre-repair` backup is taken first and the writes run in one transaction;
 * nothing is ever dropped or rewritten.
 *
 * Columns SQLite cannot add (a primary key, or `NOT NULL` without a default)
 * are named in the error before anything is written. Returns what was added.
 */
export function repairSchema(db: DatabaseSync, kind: DatabaseKind, backupsDir: string): SchemaDiff {
  return repairAgainst(db, kind, expectedSchema(kind), backupsDir);
}

function repairAgainst(db: DatabaseSync, kind: DatabaseKind, expected: ExpectedSchema, backupsDir: string): SchemaDiff {
  const diff = diffAgainst(db, expected);
  if (isEmptyDiff(diff)) return diff;

  const blocked = diff.columns.filter((column) => !column.addable).map((column) => `${column.table}.${column.column}`);
  if (blocked.length > 0) {
    throw new Error(
      `cannot repair the ${kind} database schema: column(s) ${blocked.join(", ")} cannot be added ` +
        "(a primary key or NOT NULL without a default); the database was not changed",
    );
  }

  backupDatabase(db, kind, backupsDir, "pre-repair");
  withTransaction(db, () => applyDiff(db, expected, diff));
  console.warn(`esquema reparado: ${diffSize(diff)} itens`);
  return diff;
}

/** Applies a non-empty diff: tables, then columns, then indexes and triggers. */
function applyDiff(db: DatabaseSync, expected: ExpectedSchema, diff: SchemaDiff): void {
  const tables = objectNames(db, "table");
  for (const name of diff.tables) {
    if (tables.has(name)) continue;
    const table = expected.tables.find((candidate) => candidate.name === name);
    if (!table) continue;
    db.exec(table.sql);
    tables.add(name);
  }

  for (const change of diff.columns) {
    const table = expected.tables.find((candidate) => candidate.name === change.table);
    const column = table?.columns.find((candidate) => candidate.name === change.column);
    if (!table || !column) continue;
    db.exec(`ALTER TABLE ${quoteIdentifier(table.name)} ADD COLUMN ${columnDeclaration(column)}`);
  }

  for (const name of diff.indexes) {
    const index = expected.indexes.find((candidate) => candidate.name === name);
    if (index) db.exec(index.sql);
  }

  for (const name of diff.triggers) {
    const trigger = expected.triggers.find((candidate) => candidate.name === name);
    if (trigger) db.exec(trigger.sql);
  }

  if (tables.has("change_clock")) {
    const count = Number(db.prepare("SELECT COUNT(*) AS count FROM change_clock").get()?.["count"] ?? 0);
    if (count === 0) db.prepare("INSERT INTO change_clock (counter) VALUES (0)").run();
  }
}

function columnDeclaration(column: ExpectedColumn): string {
  const parts = [quoteIdentifier(column.name)];
  if (column.type.length > 0) parts.push(column.type);
  if (column.notNull) parts.push("NOT NULL");
  if (column.defaultValue !== null) parts.push(`DEFAULT ${column.defaultValue}`);
  return parts.join(" ");
}

function diffSize(diff: SchemaDiff): number {
  return diff.tables.length + diff.columns.length + diff.indexes.length + diff.triggers.length;
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Versions of `kind` not yet applied to `db`. Reads only that database's own
 * bookkeeping table and creates nothing, so S-56 can back up the file before
 * anything is applied.
 */
export function pendingMigrations(
  db: DatabaseSync,
  kind: DatabaseKind,
  migrations: readonly Migration[] = loadMigrations(kind),
): readonly Migration[] {
  const table = BOOKKEEPING_TABLE[kind];
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return migrations;

  const applied = new Set(
    db
      .prepare(`SELECT version FROM ${table}`)
      .all()
      .map((row) => Number(row["version"])),
  );
  return migrations.filter((migration) => !applied.has(migration.version));
}

/** The step of the migration pre-check that failed (S-56). */
export type MigrationPrecheckStep = "integrity_check" | "backup" | "verify";

/** An existing database was not migrated because the pre-check failed. */
export class MigrationPrecheckError extends Error {
  constructor(
    readonly step: MigrationPrecheckStep,
    message: string,
  ) {
    super(message);
    this.name = "MigrationPrecheckError";
  }
}

/**
 * Opens (or creates) the database of `kind` at `path` and brings its schema up
 * to date. `":memory:"` is allowed and used by tests. The parent directory of a
 * file database is created on demand.
 *
 * An existing file with pending migrations is integrity-checked, backed up and
 * verified before the first migration runs (S-56). `migrations` exists so the
 * pre-check can be tested with a synthetic list; the default is unchanged.
 */
export function openDatabase(
  path: string,
  kind: DatabaseKind = "learner",
  migrations: readonly Migration[] = defaultMigrations(kind),
): DatabaseSync {
  const existedBefore = path !== ":memory:" && existsSync(path);
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
    // S-184: the web server and Pi keep a connection to the same files. A
    // short busy timeout turns "database is locked" into a wait, and WAL lets
    // a reader and a writer proceed without blocking each other.
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
  } catch (error) {
    if (existedBefore) {
      throw new MigrationPrecheckError(
        "integrity_check",
        `integrity_check could not read '${path}': ${messageOf(error)}`,
      );
    }
    throw error;
  }

  try {
    let pending: readonly Migration[];
    try {
      pending = pendingMigrations(db, kind, migrations);
    } catch (error) {
      if (existedBefore) {
        throw new MigrationPrecheckError(
          "integrity_check",
          `integrity_check could not read '${path}': ${messageOf(error)}`,
        );
      }
      throw error;
    }

    if (existedBefore && pending.length > 0) {
      precheckMigration(db, path, kind);
    }
    migrate(db, kind, migrations);
    // S-177: a file that recorded a version without running its SQL still gets
    // every missing object. The expected schema follows the migration list
    // actually used, so a synthetic list in a test is not "repaired" with the
    // real files.
    const expected =
      migrations === defaultMigrations(kind) ? expectedSchema(kind) : buildExpectedSchema(kind, migrations);
    const backupsDir = join(dirname(resolve(path)), "backups");
    repairAgainst(db, kind, expected, backupsDir);

    const missing = missingTablesOf(db, kind, migrations);
    if (missing.length > 0) {
      throw new Error(
        `database '${path}' is missing table(s) its migrations create: ${missing.join(", ")}; ` +
          "remove it to rebuild the schema or restore a backup",
      );
    }
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // The original failure is what matters.
    }
    throw error;
  }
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

function migrate(db: DatabaseSync, kind: DatabaseKind, migrations: readonly Migration[]): void {
  const table = BOOKKEEPING_TABLE[kind];
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (version INTEGER PRIMARY KEY)`);
  for (const migration of pendingMigrations(db, kind, migrations)) {
    withTransaction(db, () => {
      db.exec(migration.sql);
      db.prepare(`INSERT INTO ${table} (version) VALUES (?)`).run(migration.version);
    });
  }
}

/**
 * The three steps of S-56 that run before the first pending migration: the
 * integrity check, the `pre-migration` backup, and the backup's verification.
 * Any failure throws before `migrate` writes anything.
 */
function precheckMigration(db: DatabaseSync, path: string, kind: DatabaseKind): void {
  const integrity = integrityProblems(db);
  if (integrity.length > 0) {
    throw new MigrationPrecheckError(
      "integrity_check",
      `integrity_check failed for '${path}': ${integrity.join("; ")}`,
    );
  }

  const backupsDir = join(dirname(resolve(path)), "backups");
  let backup: BackupRecord;
  try {
    backup = backupDatabase(db, kind, backupsDir, "pre-migration");
  } catch (error) {
    throw new MigrationPrecheckError("backup", `pre-migration backup failed for '${path}': ${messageOf(error)}`);
  }

  const problems = verifyBackup(backup);
  if (problems.length > 0) {
    throw new MigrationPrecheckError(
      "verify",
      `pre-migration backup '${backup.backupId}' failed verification: ${problems.join("; ")}`,
    );
  }
}

/** `PRAGMA integrity_check` must be exactly `ok`; a throw is a failed check. */
function integrityProblems(db: DatabaseSync): string[] {
  try {
    const results = db
      .prepare("PRAGMA integrity_check")
      .all()
      .map((row) => String(row["integrity_check"] ?? ""))
      .filter((value) => value.length > 0);
    return results.length === 1 && results[0] === "ok" ? [] : [`integrity_check: ${results.join("; ") || "no result"}`];
  } catch (error) {
    return [`integrity_check: ${messageOf(error)}`];
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
