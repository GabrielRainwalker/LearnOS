/**
 * S-184 — usage records survive a second connection and a failed write.
 *
 * The web server and Pi keep connections to the same SQLite files. A write must
 * not fail because a read is open (WAL + busy timeout), and a row that still
 * fails must wait in memory and be retried on the next record instead of being
 * dropped: the budget screen reads exactly this ledger.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { UsageRecord } from "../../src/core/usage.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const ZONE = "UTC";

function record(at: string, costUsd: number): UsageRecord {
  return {
    at,
    sessionId: "s-184",
    task: "tutor_turn",
    provider: "stub-provider",
    model: "stub-tutor",
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd,
  };
}

function withTempDir(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-usage-contention-"));
  try {
    run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-184 — usage under contention", () => {
  it("a usage record is written while another connection reads", () => {
    withTempDir((path) => {
      const store = new SqliteLearnerStore(path);
      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        // Hold a read transaction open for the whole write. Without WAL this is
        // the lock that made the web server's reads cancel Pi's usage insert.
        reader.exec("BEGIN");
        reader.prepare("SELECT COUNT(*) AS count FROM model_usage").get();

        store.recordModelUsage(record("2026-12-09T12:00:00.000Z", 0.25));

        assert.equal(store.usageTotals({}, ZONE).requests, 1, "the record reached the ledger");
        assert.equal(store.usageTotals({}, ZONE).costUsd, 0.25);
      } finally {
        reader.exec("COMMIT");
        reader.close();
        store.close();
      }
    });
  });

  it("a failed usage write is retried and never lost", () => {
    withTempDir((path) => {
      const store = new SqliteLearnerStore(path);
      const db = (store as unknown as { db: DatabaseSync }).db;
      const originalPrepare = db.prepare.bind(db) as (sql: string) => unknown;
      let failUsage = true;

      try {
        // The insert is the only statement that fails; the store keeps the row.
        (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
          if (failUsage && sql.includes("INSERT INTO model_usage")) {
            throw new Error("database is locked");
          }
          return originalPrepare(sql);
        };

        store.recordModelUsage(record("2026-12-09T12:00:00.000Z", 0.1));
        assert.equal(store.usageTotals({}, ZONE).requests, 0, "the failed row is not lost in memory");

        failUsage = false;
        store.recordModelUsage(record("2026-12-09T12:01:00.000Z", 0.2));

        assert.equal(store.usageTotals({}, ZONE).requests, 2, "the retry carries both rows");
        assert.equal(store.usageTotals({}, ZONE).costUsd, 0.3);
      } finally {
        (db as unknown as { prepare: (sql: string) => unknown }).prepare = originalPrepare;
        store.close();
      }

      const reopened = new SqliteLearnerStore(path);
      try {
        assert.equal(reopened.usageTotals({}, ZONE).requests, 2, "both rows survive a restart");
      } finally {
        reopened.close();
      }
    });
  });
});
