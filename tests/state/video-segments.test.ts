/**
 * S-100 — video segments as evidence.
 *
 * A segment is a `https:` link, an interval in whole seconds, a title and its
 * provenance. It may be attached to catalog targets; the store cannot import
 * the catalog, so the caller passes the known target ids. Nothing is fetched:
 * the store only writes rows.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { loadMigrations } from "../../src/state/db.ts";
import { EvidenceError, SqliteEvidenceStore, type VideoSegmentInput } from "../../src/state/evidence-store.ts";

const KNOWN_TARGETS = ["ponder-bragg-2theta", "cubic-dhkl"];

function validSegment(overrides: Partial<VideoSegmentInput> = {}): VideoSegmentInput {
  return {
    segmentId: "seg-1",
    url: "https://www.youtube.com/watch?v=abc123",
    startSec: 60,
    endSec: 150,
    title: "Lei de Bragg em 5 minutos",
    provenance: "Canal Cristalografia Aberta; encontrado em 2026-11-20",
    targetIds: ["ponder-bragg-2theta"],
    ...overrides,
  };
}

function isEvidenceError(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof EvidenceError && error.code === code;
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-100 — video segments", () => {
  it("a segment needs https, a valid interval, provenance and known targets", () => {
    const store = new SqliteEvidenceStore(":memory:");
    try {
      const stored = store.addVideoSegment(validSegment(), KNOWN_TARGETS);
      assert.equal(stored.segmentId, "seg-1");
      assert.equal(stored.url, "https://www.youtube.com/watch?v=abc123");
      assert.equal(stored.startSec, 60);
      assert.equal(stored.endSec, 150);
      assert.equal(stored.title, "Lei de Bragg em 5 minutos");
      assert.equal(stored.provenance, "Canal Cristalografia Aberta; encontrado em 2026-11-20");
      assert.deepEqual(stored.targetIds, ["ponder-bragg-2theta"]);
      assert.match(stored.createdAt, /^\d{4}-\d{2}-\d{2}T/);

      store.addVideoSegment(
        validSegment({
          segmentId: "seg-2",
          url: "https://example.org/bragg.mp4",
          startSec: 0,
          endSec: 30,
          targetIds: ["cubic-dhkl", "ponder-bragg-2theta"],
        }),
        KNOWN_TARGETS,
      );

      assert.deepEqual(
        store.listVideoSegments().map((segment) => segment.segmentId),
        ["seg-1", "seg-2"],
      );
      assert.deepEqual(
        store.listVideoSegments("cubic-dhkl").map((segment) => segment.segmentId),
        ["seg-2"],
        "a target filter keeps only the segments attached to it",
      );
      assert.deepEqual(store.listVideoSegments("unknown-target"), []);
      assert.deepEqual(store.getVideoSegment("seg-1"), stored);

      assert.throws(
        () =>
          store.addVideoSegment(validSegment({ segmentId: "http", url: "http://example.org/a.mp4" }), KNOWN_TARGETS),
        isEvidenceError("invalid_video_segment"),
        "http is refused; only https is source material",
      );
      assert.throws(
        () => store.addVideoSegment(validSegment({ segmentId: "malformed", url: "not a url" }), KNOWN_TARGETS),
        isEvidenceError("invalid_video_segment"),
      );

      for (const [startSec, endSec] of [
        [-1, 10],
        [10, 10],
        [20, 10],
        [0.5, 10],
      ] as const) {
        assert.throws(
          () =>
            store.addVideoSegment(
              validSegment({ segmentId: `interval-${startSec}-${endSec}`, startSec, endSec }),
              KNOWN_TARGETS,
            ),
          isEvidenceError("invalid_video_segment"),
          `interval ${startSec}-${endSec} must be refused`,
        );
      }

      assert.throws(
        () => store.addVideoSegment(validSegment({ segmentId: "no-provenance", provenance: "   " }), KNOWN_TARGETS),
        (error: unknown) => error instanceof EvidenceError,
        "an empty provenance is refused",
      );

      assert.throws(
        () => store.addVideoSegment(validSegment({ segmentId: "unknown-target", targetIds: ["ghost"] }), KNOWN_TARGETS),
        isEvidenceError("unknown_target"),
        "a target id must exist in the catalog set",
      );
      assert.equal(store.getVideoSegment("http"), null, "a refused segment is not stored");
      assert.equal(store.getVideoSegment("unknown-target"), null);
    } finally {
      store.close();
    }
  });

  it("an evidence database at version 5 migrates to 6 without losing syntheses", () => {
    withTempDir("learnos-s100-migrate-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec("CREATE TABLE evidence_migrations (version INTEGER PRIMARY KEY)");
        for (const migration of loadMigrations("evidence").slice(0, 5)) {
          legacy.exec(migration.sql);
          legacy.prepare("INSERT INTO evidence_migrations (version) VALUES (?)").run(migration.version);
        }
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
        legacy
          .prepare(
            `INSERT INTO claims (claim_id, normalized_text, support_status, support_strength)
             VALUES (?, ?, ?, ?)`,
          )
          .run("claim-old", "O espaçamento cúbico depende de h, k, l e a.", "single_source", "weak");
        legacy
          .prepare(
            `INSERT INTO claim_evidence (claim_id, source_id, block_id, relation, anchor, author)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "claim-old",
            "source-old",
            "b-old",
            "supports",
            "A rede cúbica tem espaçamento 1/d² = (h² + k² + l²)/a².",
            "model",
          );
        legacy
          .prepare(
            `INSERT INTO syntheses
               (synthesis_id, target_id, version, status, source_ids_json, created_at, decided_at, helper_model,
                flagged_accepted)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "syn-old",
            "ponder-bragg-2theta",
            1,
            "approved",
            JSON.stringify(["source-old"]),
            "2026-11-20T12:00:00.000Z",
            "2026-11-20T12:30:00.000Z",
            "openai/gpt-6.1-sol",
            0,
          );
        legacy
          .prepare("INSERT INTO synthesis_statements (synthesis_id, position, claim_id, text) VALUES (?, ?, ?, ?)")
          .run("syn-old", 0, "claim-old", "O espaçamento cúbico depende de h, k, l e a.");
      } finally {
        legacy.close();
      }

      const store = new SqliteEvidenceStore(path);
      try {
        const synthesis = store.getSynthesis("syn-old");
        assert.ok(synthesis, "the approved synthesis survives the migration");
        assert.equal(synthesis.status, "approved");
        assert.equal(synthesis.version, 1);
        assert.deepEqual(synthesis.sourceIds, ["source-old"]);
        assert.deepEqual(synthesis.statements, [
          {
            claimId: "claim-old",
            text: "O espaçamento cúbico depende de h, k, l e a.",
            evidence: [{ sourceId: "source-old", blockId: "b-old", relation: "supports" }],
          },
        ]);
        assert.equal(store.latestApproved("ponder-bragg-2theta")?.synthesisId, "syn-old");
        assert.equal(store.getClaim("claim-old")?.normalizedText, "O espaçamento cúbico depende de h, k, l e a.");

        // The new table is usable on the migrated file.
        const segment = store.addVideoSegment(validSegment({ segmentId: "seg-after-migration" }), KNOWN_TARGETS);
        assert.equal(segment.segmentId, "seg-after-migration");
        assert.deepEqual(
          store.listVideoSegments("ponder-bragg-2theta").map((item) => item.segmentId),
          ["seg-after-migration"],
        );
      } finally {
        store.close();
      }

      const check = new DatabaseSync(path);
      try {
        assert.deepEqual(
          check
            .prepare("SELECT version FROM evidence_migrations ORDER BY version")
            .all()
            .map((row) => Number(row["version"])),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        );
        const tables = check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => String(row["name"]));
        assert.ok(tables.includes("video_segments"), "migration 6 adds video_segments");
        assert.ok(tables.includes("syntheses"), "the synthesis tables stay");
        assert.ok(tables.includes("synthesis_statements"));
      } finally {
        check.close();
      }
    });
  });
});
