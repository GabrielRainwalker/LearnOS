/**
 * S-60 — figure assets carry exactly one ADR-009 class and its provenance.
 *
 * The store is the only writer of the class: an original points at a source and
 * a locator, a reconstruction at an existing original plus what changed, and a
 * generated figure at its brief and at least one claim. The evidence database
 * gains version 3 with the `assets` table.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import {
  EvidenceError,
  type FigureAssetInput,
  type SourceInput,
  SqliteEvidenceStore,
} from "../../src/state/evidence-store.ts";

const source: SourceInput = {
  sourceId: "manual",
  hash: "sha256:manual",
  role: "primary",
  authority: 1,
  lineage: "independent",
};

const original: FigureAssetInput = {
  assetId: "manual-p12-1",
  figureClass: "original_source_figure",
  file: "manual/manual-p12-1.png",
  sha256: "sha256:figure",
  sourceId: "manual",
  locator: "p. 12, fig. 1",
};

function open(): SqliteEvidenceStore {
  const store = new SqliteEvidenceStore(":memory:");
  store.addSource(source);
  return store;
}

function isInvalidAsset(error: unknown): boolean {
  return error instanceof EvidenceError && error.code === "invalid_asset";
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-60 — figure assets", () => {
  it("an asset is refused unless it carries exactly one ADR-009 class", () => {
    const store = open();
    try {
      assert.throws(
        () =>
          store.addAsset({
            ...original,
            assetId: "bad-class",
            figureClass: "figure" as never,
          }),
        isInvalidAsset,
      );
      assert.equal(store.getAsset("bad-class"), null, "nothing was stored under a made-up class");

      const stored = store.addAsset(original);
      assert.equal(stored.figureClass, "original_source_figure");
      assert.deepEqual(store.getAsset(original.assetId), stored);
      assert.deepEqual(
        store.listAssets().map((asset) => asset.assetId),
        [original.assetId],
      );
    } finally {
      store.close();
    }
  });

  it("an original figure needs a source and a locator and cannot carry a brief", () => {
    const store = open();
    try {
      const { sourceId: _sourceId, ...withoutSource } = original;
      const { locator: _locator, ...withoutLocator } = original;
      assert.throws(() => store.addAsset({ ...withoutSource, assetId: "no-source" }), isInvalidAsset);
      assert.throws(() => store.addAsset({ ...withoutLocator, assetId: "no-locator" }), isInvalidAsset);
      assert.throws(
        () => store.addAsset({ ...original, assetId: "unknown-source", sourceId: "missing" }),
        isInvalidAsset,
      );
      assert.throws(
        () => store.addAsset({ ...original, assetId: "with-brief", brief: "a generated caption" }),
        isInvalidAsset,
      );
      assert.throws(
        () => store.addAsset({ ...original, assetId: "with-claims", claimIds: ["claim-1"] }),
        isInvalidAsset,
      );

      const stored = store.addAsset(original);
      assert.equal(stored.sourceId, "manual");
      assert.equal(stored.locator, "p. 12, fig. 1");
      assert.equal(stored.brief, undefined);
      assert.equal(stored.claimIds, undefined);
      assert.deepEqual(
        store.listAssets("manual").map((asset) => asset.assetId),
        [original.assetId],
      );
      assert.deepEqual(store.listAssets("other"), []);
    } finally {
      store.close();
    }
  });

  it("a reconstruction must point at an existing original and say what changed", () => {
    const store = open();
    try {
      store.addAsset(original);

      assert.throws(
        () =>
          store.addAsset({
            assetId: "reconstruction-unknown",
            figureClass: "reconstructed_figure",
            file: "manual/reconstruction-unknown.svg",
            sha256: "sha256:reconstruction",
            derivedFrom: "missing-original",
            changes: "simplified the axes",
          }),
        isInvalidAsset,
      );
      assert.throws(
        () =>
          store.addAsset({
            assetId: "reconstruction-no-changes",
            figureClass: "reconstructed_figure",
            file: "manual/reconstruction-no-changes.svg",
            sha256: "sha256:reconstruction",
            derivedFrom: original.assetId,
          }),
        isInvalidAsset,
      );
      assert.throws(
        () =>
          store.addAsset({
            assetId: "reconstruction-empty-changes",
            figureClass: "reconstructed_figure",
            file: "manual/reconstruction-empty-changes.svg",
            sha256: "sha256:reconstruction",
            derivedFrom: original.assetId,
            changes: "   ",
          }),
        isInvalidAsset,
      );

      const reconstruction: FigureAssetInput = {
        assetId: "manual-p12-1-reconstructed",
        figureClass: "reconstructed_figure",
        file: "manual/manual-p12-1-reconstructed.svg",
        sha256: "sha256:reconstruction",
        derivedFrom: original.assetId,
        changes: "rotated the axes and dropped the grid",
      };
      const stored = store.addAsset(reconstruction);
      assert.equal(stored.derivedFrom, original.assetId);
      assert.equal(stored.changes, "rotated the axes and dropped the grid");
      assert.equal(stored.sourceId, undefined);

      // A reconstruction is not an original: nothing may derive from it.
      assert.throws(
        () =>
          store.addAsset({
            assetId: "reconstruction-of-reconstruction",
            figureClass: "reconstructed_figure",
            file: "manual/reconstruction-of-reconstruction.svg",
            sha256: "sha256:reconstruction",
            derivedFrom: reconstruction.assetId,
            changes: "second pass",
          }),
        isInvalidAsset,
      );
    } finally {
      store.close();
    }
  });

  it("a generated figure needs a brief and claims and cannot carry a source locator", () => {
    const store = open();
    try {
      const generated: FigureAssetInput = {
        assetId: "generated-p12-1",
        figureClass: "ai_generated_figure",
        file: "manual/generated-p12-1.svg",
        sha256: "sha256:generated",
        brief: "show the cubic planes along [100]",
        claimIds: ["claim-cubic-planes"],
      };

      const { brief: _brief, ...withoutBrief } = generated;
      assert.throws(() => store.addAsset({ ...withoutBrief, assetId: "no-brief" }), isInvalidAsset);
      assert.throws(() => store.addAsset({ ...generated, assetId: "no-claims", claimIds: [] }), isInvalidAsset);
      assert.throws(
        () => store.addAsset({ ...generated, assetId: "with-locator", locator: "p. 12, fig. 1" }),
        isInvalidAsset,
      );
      assert.throws(() => store.addAsset({ ...generated, assetId: "with-source", sourceId: "manual" }), isInvalidAsset);

      const stored = store.addAsset(generated);
      assert.equal(stored.brief, generated.brief);
      assert.deepEqual(stored.claimIds, ["claim-cubic-planes"]);
      assert.equal(stored.sourceId, undefined);
      assert.equal(stored.locator, undefined);
      assert.equal(store.getAsset(generated.assetId)?.figureClass, "ai_generated_figure");
    } finally {
      store.close();
    }
  });

  it("an evidence database at version 2 gains the assets table without losing sources or blocks", () => {
    withTempDir("learning-os-s60-migration-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec(`
          CREATE TABLE sources (
            source_id      TEXT PRIMARY KEY,
            hash           TEXT NOT NULL,
            role           TEXT NOT NULL,
            authority      INTEGER NOT NULL,
            lineage        TEXT NOT NULL,
            lineage_reason TEXT,
            title          TEXT,
            edition        TEXT,
            pages          INTEGER,
            origin         TEXT
          );
          CREATE TABLE evidence (
            source_id             TEXT NOT NULL,
            block_id              TEXT NOT NULL,
            locator               TEXT NOT NULL,
            verbatim              TEXT NOT NULL,
            extraction_confidence TEXT NOT NULL,
            PRIMARY KEY (source_id, block_id)
          );
          CREATE TABLE claims (
            claim_id         TEXT PRIMARY KEY,
            normalized_text  TEXT NOT NULL,
            support_status   TEXT NOT NULL,
            support_strength TEXT NOT NULL
          );
          CREATE TABLE claim_evidence (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            claim_id   TEXT NOT NULL,
            source_id  TEXT NOT NULL,
            block_id   TEXT NOT NULL,
            relation   TEXT NOT NULL,
            anchor     TEXT NOT NULL,
            author     TEXT NOT NULL
          );
          CREATE TABLE evidence_migrations (version INTEGER PRIMARY KEY);
          INSERT INTO evidence_migrations (version) VALUES (1), (2);
          INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason)
            VALUES ('legado', 'sha256:old', 'primary', 1, 'independent', NULL);
          INSERT INTO evidence (source_id, block_id, locator, verbatim, extraction_confidence)
            VALUES ('legado', 'b-old', 'p. 7, §1', 'Texto anterior aos assets.', 'high');
        `);
      } finally {
        legacy.close();
      }

      const store = new SqliteEvidenceStore(path);
      try {
        assert.deepEqual(
          store.listSources().map((entry) => entry.sourceId),
          ["legado"],
          "the old source survives migration 3",
        );
        assert.deepEqual(
          store.listBlocks("legado").map((block) => block.verbatim),
          ["Texto anterior aos assets."],
        );
        assert.deepEqual(store.listAssets(), [], "the new table starts empty");

        const store2 = store.addAsset({
          ...original,
          assetId: "legado-p7-1",
          sourceId: "legado",
          locator: "p. 7, fig. 1",
        });
        assert.equal(store2.figureClass, "original_source_figure");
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
        const table = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'assets'").get();
        assert.ok(table, "the assets table exists");
      } finally {
        check.close();
      }
    });
  });
});
