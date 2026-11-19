/**
 * S-60 — `/library import` also extracts embedded raster figures.
 *
 * The fixture PDFs are built at test time with an uncompressed RGB XObject;
 * `pdfimages` is the real Poppler binary. Every kept image becomes one
 * `original_source_figure` with a page locator and the PNG's sha256.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { importPdf } from "../../src/ingestion/pdf-import.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("S-60 — pdf figures", () => {
  it("importing a PDF with an embedded image stores one original_source_figure with its page locator and sha256", () => {
    withTempDir("learning-os-s60-figures-", (dir) => {
      const pdfPath = join(dir, "artigo.pdf");
      writePdf(pdfPath, [["Rede cubica e figura.", "", "Lei de Bragg."]], {
        images: [{ page: 1, width: 40, height: 40 }],
      });
      const sourcesDir = join(dir, "sources");
      const figuresDir = join(dir, "figures");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        const report = importPdf(pdfPath, sourcesDir, store, {}, figuresDir);

        assert.equal(report.sourceId, "artigo");
        assert.equal(report.figures, 1);
        assert.equal(report.skippedFigures, 0);

        const assets = store.listAssets(report.sourceId);
        assert.equal(assets.length, 1);
        const asset = assets[0];
        assert.ok(asset);
        assert.equal(asset.assetId, "artigo-p1-1");
        assert.equal(asset.figureClass, "original_source_figure");
        assert.equal(asset.sourceId, "artigo");
        assert.equal(asset.locator, "p. 1, fig. 1");
        assert.equal(asset.file, "artigo/artigo-001-000.png");
        assert.equal(asset.derivedFrom, undefined);
        assert.equal(asset.brief, undefined);

        const figurePath = join(figuresDir, asset.file);
        assert.ok(existsSync(figurePath), "the extracted PNG is kept under the figures directory");
        assert.equal(asset.sha256, sha256Of(figurePath));
        assert.equal(asset.sha256.length, 64);
      } finally {
        store.close();
      }
    });
  });

  it("re-importing the same PDF does not duplicate figure assets", () => {
    withTempDir("learning-os-s60-reimport-", (dir) => {
      const pdfPath = join(dir, "manual.pdf");
      writePdf(pdfPath, [["Manual com figura."]], {
        images: [{ page: 1, width: 40, height: 40 }],
      });
      const sourcesDir = join(dir, "sources");
      const figuresDir = join(dir, "figures");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        const first = importPdf(pdfPath, sourcesDir, store, {}, figuresDir);
        assert.equal(first.figures, 1);
        const assetsBefore = store.listAssets(first.sourceId);

        const second = importPdf(pdfPath, sourcesDir, store, {}, figuresDir);
        assert.equal(second.alreadyImported, true);
        assert.equal(second.figures, 1);

        const assetsAfter = store.listAssets(first.sourceId);
        assert.equal(assetsAfter.length, 1, "the same source still has one figure asset");
        assert.deepEqual(assetsAfter, assetsBefore);
      } finally {
        store.close();
      }
    });
  });

  it("tiny images are skipped and counted", () => {
    withTempDir("learning-os-s60-tiny-", (dir) => {
      const pdfPath = join(dir, "regua.pdf");
      writePdf(pdfPath, [["Texto com regua e figura."]], {
        images: [
          { page: 1, width: 8, height: 8 },
          { page: 1, width: 40, height: 40 },
        ],
      });
      const sourcesDir = join(dir, "sources");
      const figuresDir = join(dir, "figures");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        const report = importPdf(pdfPath, sourcesDir, store, {}, figuresDir);

        assert.equal(report.figures, 1);
        assert.equal(report.skippedFigures, 1);
        const assets = store.listAssets(report.sourceId);
        assert.deepEqual(
          assets.map((asset) => ({ assetId: asset.assetId, locator: asset.locator })),
          [{ assetId: "regua-p1-1", locator: "p. 1, fig. 1" }],
        );

        const files = readdirSync(join(figuresDir, report.sourceId)).filter((name) => name.endsWith(".png"));
        assert.equal(files.length, 1, "the tiny image is removed from the figures directory");
        assert.equal(files[0], "regua-001-001.png", "the kept image is the 40×40, not the rule");
      } finally {
        store.close();
      }
    });
  });
});
