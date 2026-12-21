/**
 * S-55 — migrations as files, one runner for both databases.
 *
 * The learner SQL files must carry versions 1–4 exactly as v2.0.0 shipped them
 * inside `db.ts`; the evidence database gets its own numbered migration and its
 * own bookkeeping, so it no longer receives the learner schema.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { loadMigrations, loadMigrationsFrom, MIGRATIONS, openDatabase, pendingMigrations } from "../../src/state/db.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

/**
 * The SQL of learner migrations 1–4 as `db.ts` carried it in v2.0.0, copied
 * verbatim. The files may add a `--` header, so comments are ignored below.
 */
const V200_SQL: readonly string[] = [
  `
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
  `
      ALTER TABLE exercises ADD COLUMN current_item_json TEXT;
    `,
  `
      ALTER TABLE exercises ADD COLUMN item_tainted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE exercises ADD COLUMN retrieval_session_id TEXT;
      ALTER TABLE attempts ADD COLUMN phase TEXT;
      ALTER TABLE attempts ADD COLUMN item_id TEXT;
    `,
  `
      ALTER TABLE attempts ADD COLUMN item_tainted_at_production INTEGER;
      ALTER TABLE attempts ADD COLUMN retrieval_session_id TEXT;
    `,
];

/** The evidence `SCHEMA` text that v2.0.0 executed inline. */
const V200_EVIDENCE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS sources (
    source_id      TEXT PRIMARY KEY,
    hash           TEXT NOT NULL,
    role           TEXT NOT NULL,
    authority      INTEGER NOT NULL,
    lineage        TEXT NOT NULL,
    lineage_reason TEXT
  );

  CREATE TABLE IF NOT EXISTS evidence (
    source_id             TEXT NOT NULL,
    block_id              TEXT NOT NULL,
    locator               TEXT NOT NULL,
    verbatim              TEXT NOT NULL,
    extraction_confidence TEXT NOT NULL,
    PRIMARY KEY (source_id, block_id)
  );

  CREATE TABLE IF NOT EXISTS claims (
    claim_id         TEXT PRIMARY KEY,
    normalized_text  TEXT NOT NULL,
    support_status   TEXT NOT NULL,
    support_strength TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS claim_evidence (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id   TEXT NOT NULL,
    source_id  TEXT NOT NULL,
    block_id   TEXT NOT NULL,
    relation   TEXT NOT NULL,
    anchor     TEXT NOT NULL,
    author     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS claim_evidence_by_claim ON claim_evidence (claim_id);
`;

/** SQL lines compared line by line after trimming; `--` header lines are not statements. */
function statementLines(sql: string): readonly string[] {
  return sql
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("--"));
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function tableNames(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row["name"]));
}

function versions(db: DatabaseSync, table: string): number[] {
  return db
    .prepare(`SELECT version FROM ${table} ORDER BY version`)
    .all()
    .map((row) => Number(row["version"]));
}

describe("S-55 — migrations as files", () => {
  it("learner migrations load from files in order and match the four versions that shipped in v2.0.0", () => {
    const learner = loadMigrations("learner");

    assert.deepEqual(
      learner.map((migration) => migration.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
    );
    assert.deepEqual(
      learner.map((migration) => migration.name),
      [
        "initial",
        "current-item",
        "persist-phase-and-taint",
        "attempt-exposure-and-sitting",
        "settings",
        "gap-events",
        "remediations",
        "model-usage",
        "budget-events",
        "scans",
        "synthesis-exposures",
        "routine",
        "session-mode",
        "investigations",
        "exam-results",
        "exam-mode",
        "video-suggestions",
        "change-clock",
        "suspended-at",
        "reading-plans",
        "retention-picks",
      ],
    );
    assert.equal(learner.length, V200_SQL.length + 17);

    // S-62 appended migration 5, S-72 migration 6, S-73 migration 7, S-78
    // migration 8, S-80 migration 9, S-91 migration 10, S-90 migration 11,
    // S-94 migration 12, S-102 migration 13, S-106 migration 14, S-119
    // migration 15, S-154 migration 16, S-157 migration 17, S-163 migration 18,
    // S-231 migration 19, S-244 migration 20 and S-248 migration 21; the four v2.0.0 files must
    // stay verbatim.
    learner.slice(0, V200_SQL.length).forEach((migration, index) => {
      assert.deepEqual(
        statementLines(migration.sql),
        statementLines(V200_SQL[index] ?? ""),
        `learner migration ${migration.version} (${migration.name}) differs from the v2.0.0 SQL`,
      );
    });

    assert.deepEqual(MIGRATIONS, learner);
  });

  it("an evidence.sqlite created by v2.0.0 opens without loss and records evidence version 1 in evidence_migrations", () => {
    withTempDir("learnos-evidence-v200-", (dir) => {
      const path = join(dir, "evidence.sqlite");

      // The v2.0.0 file: learner migrations 1–4 ran first, then the evidence SCHEMA.
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
        V200_SQL.forEach((sql, index) => {
          legacy.exec(sql);
          legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(index + 1);
        });
        legacy.exec(V200_EVIDENCE_SCHEMA);
        legacy
          .prepare(
            `INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run("source-old", "sha256:old", "primary", 1, "independent", null);
        legacy
          .prepare(
            `INSERT INTO evidence (source_id, block_id, locator, verbatim, extraction_confidence)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run("source-old", "b-old", "p. 7, §1", "A rede cúbica tem espaçamento 1/d² = (h² + k² + l²)/a².", "high");
      } finally {
        legacy.close();
      }

      const store = new SqliteEvidenceStore(path);
      try {
        assert.deepEqual(store.getBlock("source-old", "b-old"), {
          sourceId: "source-old",
          blockId: "b-old",
          locator: "p. 7, §1",
          verbatim: "A rede cúbica tem espaçamento 1/d² = (h² + k² + l²)/a².",
          extractionConfidence: "high",
        });
        assert.deepEqual(
          store.listBlocks("source-old").map((block) => block.blockId),
          ["b-old"],
        );
      } finally {
        store.close();
      }

      // The store does not expose sources publicly; verify the row is intact.
      const check = new DatabaseSync(path);
      try {
        const source = check
          .prepare("SELECT source_id, hash, role, authority, lineage, lineage_reason FROM sources")
          .get();
        assert.ok(source);
        assert.equal(String(source["source_id"]), "source-old");
        assert.equal(String(source["hash"]), "sha256:old");
        assert.equal(String(source["role"]), "primary");
        assert.equal(Number(source["authority"]), 1);
        assert.equal(String(source["lineage"]), "independent");
        assert.equal(source["lineage_reason"], null);

        assert.deepEqual(
          versions(check, "evidence_migrations"),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        );
        assert.deepEqual(
          versions(check, "migrations"),
          [1, 2, 3, 4],
          "rows the learner runner wrote are not read as evidence versions",
        );
        assert.ok(
          tableNames(check).includes("exercises"),
          "stray learner tables stay where they are; dropping them is out of scope",
        );
      } finally {
        check.close();
      }
    });
  });

  it("a new evidence database gets only evidence tables and no learner tables", () => {
    withTempDir("learnos-evidence-new-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      const store = new SqliteEvidenceStore(path);
      store.close();

      const db = new DatabaseSync(path);
      try {
        assert.deepEqual(tableNames(db), [
          "assets",
          "bank_builds",
          "change_clock",
          "claim_evidence",
          "claims",
          "concept_relations",
          "evidence",
          "evidence_migrations",
          "exam_profiles",
          "exam_rules",
          "listening_items",
          "listening_keys",
          "listening_segments",
          "proposals",
          "question_banks",
          "question_figures",
          "question_keys",
          "questions",
          "reading_items",
          "source_candidates",
          "source_chapters",
          "sources",
          "stimulus_approvals",
          "syntheses",
          "synthesis_statements",
          "video_segments",
        ]);
        assert.deepEqual(
          versions(db, "evidence_migrations"),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        );
      } finally {
        db.close();
      }
    });
  });

  it("loading refuses a duplicate number, a gap and a badly named file", () => {
    const write = (dir: string, files: Record<string, string>): void => {
      for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
    };

    withTempDir("learnos-migrations-duplicate-", (dir) => {
      write(dir, {
        "0001-a.sql": "CREATE TABLE a (id INTEGER);",
        "0001-b.sql": "CREATE TABLE b (id INTEGER);",
      });
      assert.throws(
        () => loadMigrationsFrom(dir),
        (error: unknown) =>
          error instanceof Error && error.message.includes("0001-a.sql") && error.message.includes("0001-b.sql"),
      );
    });

    withTempDir("learnos-migrations-gap-", (dir) => {
      write(dir, {
        "0001-a.sql": "CREATE TABLE a (id INTEGER);",
        "0003-c.sql": "CREATE TABLE c (id INTEGER);",
      });
      assert.throws(
        () => loadMigrationsFrom(dir),
        (error: unknown) => error instanceof Error && error.message.includes("0003-c.sql"),
      );
    });

    withTempDir("learnos-migrations-bad-name-", (dir) => {
      write(dir, {
        "0001-a.sql": "CREATE TABLE a (id INTEGER);",
        "second.sql": "CREATE TABLE b (id INTEGER);",
      });
      assert.throws(
        () => loadMigrationsFrom(dir),
        (error: unknown) => error instanceof Error && error.message.includes("second.sql"),
      );
    });

    // S-234: the old S-204 `00NN-<name>.sql` reservation is gone; the loader
    // is strict and refuses it like any other badly named file.
    withTempDir("learnos-migrations-reserved-", (dir) => {
      write(dir, {
        "0001-a.sql": "CREATE TABLE a (id INTEGER);",
        "00NN-b.sql": "-- reserved: applied as 0002-b.sql",
      });
      assert.throws(
        () => loadMigrationsFrom(dir),
        (error: unknown) => error instanceof Error && error.message.includes("00NN-b.sql"),
      );
    });
  });

  it("pendingMigrations lists exactly the versions not yet applied", () => {
    const db = new DatabaseSync(":memory:");
    try {
      assert.deepEqual(
        pendingMigrations(db, "learner").map((migration) => migration.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
      );

      db.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
      for (const version of [1, 2]) {
        db.prepare("INSERT INTO migrations (version) VALUES (?)").run(version);
      }
      assert.deepEqual(
        pendingMigrations(db, "learner").map((migration) => migration.version),
        [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21],
      );

      // The learner bookkeeping is not evidence bookkeeping.
      assert.deepEqual(
        pendingMigrations(db, "evidence").map((migration) => migration.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
      );
    } finally {
      db.close();
    }

    const learner = openDatabase(":memory:");
    try {
      assert.deepEqual(pendingMigrations(learner, "learner"), []);
    } finally {
      learner.close();
    }
  });
});
