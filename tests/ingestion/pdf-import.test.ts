/**
 * S-59 — PDF import against the real `pdftotext`.
 *
 * Fixtures are built at test time by `tests/fixtures/pdf/make-pdf.ts`; no
 * binary is committed. The corpus on disk is the same S-04 format used by a
 * hand-written source, so `source_read` does not need a second path.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { importPdf } from "../../src/ingestion/pdf-import.ts";
import { loadSourceBlocks, loadSourceCorpus } from "../../src/ingestion/source-pages.ts";
import { EvidenceError, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function hashOf(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("S-59 pdf-import", () => {
  it("a two-page PDF becomes blocks with page locators and the file's sha256", () => {
    withTempDir("learning-os-s59-import-", (dir) => {
      const pdfPath = join(dir, "Curso de Difração.pdf");
      writePdf(pdfPath, [
        ["Rede cubica: 1/d^2 = (h^2 + k^2 + l^2)/a^2.", "Para o cobre, a = 0,3615 nm.", "", "Lei de Bragg."],
        ["Segunda pagina, sem equacoes."],
      ]);
      const sourcesDir = join(dir, "sources");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        const report = importPdf(pdfPath, sourcesDir, store, { title: "Manual de XRD", edition: "2" });

        assert.equal(report.sourceId, "curso-de-difracao");
        assert.equal(report.pages, 2);
        assert.equal(report.blocks, 3);
        assert.deepEqual(report.pagesWithoutText, []);
        assert.equal(report.alreadyImported, false);

        const source = store.getSource(report.sourceId);
        assert.ok(source);
        assert.equal(source.hash, hashOf(pdfPath));
        assert.equal(source.title, "Manual de XRD");
        assert.equal(source.edition, "2");
        assert.equal(source.pages, 2);
        assert.equal(source.origin, basename(pdfPath));
        assert.equal(source.role, "primary");
        assert.equal(source.authority, 1);
        assert.equal(source.lineage, "unknown");
        assert.deepEqual(
          store.listSources().map((entry) => entry.sourceId),
          [report.sourceId],
        );

        assert.deepEqual(
          store.listBlocks(report.sourceId).map((block) => ({
            blockId: block.blockId,
            locator: block.locator,
            confidence: block.extractionConfidence,
          })),
          [
            { blockId: "p1-1", locator: "p. 1, §1", confidence: "medium" },
            { blockId: "p1-2", locator: "p. 1, §2", confidence: "medium" },
            { blockId: "p2-1", locator: "p. 2, §1", confidence: "medium" },
          ],
        );

        const sourceDir = join(sourcesDir, report.sourceId);
        assert.ok(existsSync(join(sourceDir, "original.pdf")), "the original bytes are kept");
        assert.deepEqual(readFileSync(join(sourceDir, "original.pdf")), readFileSync(pdfPath));

        const parsed = JSON.parse(readFileSync(join(sourceDir, "blocks.json"), "utf8")) as {
          source: Record<string, unknown>;
          blocks: unknown[];
        };
        assert.equal(parsed.source["hash"], source.hash);
        assert.equal(parsed.source["title"], "Manual de XRD");
        assert.equal(parsed.source["edition"], "2");
        assert.equal(parsed.source["pages"], 2);
        assert.equal(parsed.source["origin"], basename(pdfPath));
        assert.equal(parsed.blocks.length, 3);
      } finally {
        store.close();
      }
    });
  });

  it("importing the same file twice is idempotent; a different file under the same id is refused", () => {
    withTempDir("learning-os-s59-idempotent-", (dir) => {
      const pdfPath = join(dir, "manual.pdf");
      writePdf(pdfPath, [["Texto original.", "", "Segundo paragrafo."]]);
      const otherPath = join(dir, "outra-edicao.pdf");
      writePdf(otherPath, [["Texto de outra edicao."]]);
      const sourcesDir = join(dir, "sources");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        const first = importPdf(pdfPath, sourcesDir, store);
        const blocksPath = join(sourcesDir, first.sourceId, "blocks.json");
        const bytesBefore = readFileSync(blocksPath);
        const pdfBefore = readFileSync(join(sourcesDir, first.sourceId, "original.pdf"));

        const second = importPdf(pdfPath, sourcesDir, store);
        assert.equal(second.alreadyImported, true);
        assert.equal(second.sourceId, first.sourceId);
        assert.equal(second.pages, first.pages);
        assert.equal(second.blocks, first.blocks);
        assert.deepEqual(second.pagesWithoutText, first.pagesWithoutText);
        assert.deepEqual(readFileSync(blocksPath), bytesBefore, "blocks.json was not rewritten");
        assert.deepEqual(
          readFileSync(join(sourcesDir, first.sourceId, "original.pdf")),
          pdfBefore,
          "original.pdf was not rewritten",
        );

        assert.throws(
          () => importPdf(otherPath, sourcesDir, store, { sourceId: first.sourceId }),
          (error: unknown) => error instanceof EvidenceError && error.code === "source_conflict",
        );
        assert.deepEqual(readFileSync(blocksPath), bytesBefore, "the conflict left the corpus untouched");
      } finally {
        store.close();
      }
    });
  });

  it("a PDF with no extractable text is refused and nothing is written", () => {
    withTempDir("learning-os-s59-scanned-", (dir) => {
      const pdfPath = join(dir, "digitalizado.pdf");
      writePdf(pdfPath, [[]]);
      const sourcesDir = join(dir, "sources");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        assert.throws(
          () => importPdf(pdfPath, sourcesDir, store),
          (error: unknown) =>
            error instanceof EvidenceError &&
            error.code === "no_extractable_text" &&
            /texto extraível/i.test(error.message),
        );
        assert.equal(existsSync(join(sourcesDir, "digitalizado")), false, "no corpus directory is created");
        assert.deepEqual(store.listSources(), [], "no source reaches the store");
      } finally {
        store.close();
      }
    });
  });

  it("the imported corpus is served by source_read exactly like a hand-written blocks.json", () => {
    withTempDir("learning-os-s59-served-", (dir) => {
      const pdfPath = join(dir, "servido.pdf");
      writePdf(pdfPath, [["Bloco um da fonte.", "", "Bloco dois da fonte."], ["Bloco da pagina dois."]]);
      const sourcesDir = join(dir, "sources");
      const handWrittenDir = join(dir, "hand-written");
      const store = new SqliteEvidenceStore(":memory:");

      try {
        const report = importPdf(pdfPath, sourcesDir, store);
        const imported = loadSourceBlocks(report.sourceId, sourcesDir);
        assert.deepEqual(imported, store.listBlocks(report.sourceId));

        const corpus = loadSourceCorpus(report.sourceId, sourcesDir);
        assert.deepEqual(
          imported.map(({ sourceId: _sourceId, ...block }) => block),
          corpus.blocks,
        );
        assert.deepEqual(
          imported.map((block) => block.locator),
          ["p. 1, §1", "p. 1, §2", "p. 2, §1"],
        );

        // A hand-written corpus with the same metadata and blocks serves the
        // same rows: source_read never learns where the text came from.
        const handDir = join(handWrittenDir, report.sourceId);
        mkdirSync(handDir, { recursive: true });
        writeFileSync(
          join(handDir, "blocks.json"),
          JSON.stringify({ source: corpus.source, blocks: corpus.blocks }, null, 2),
        );
        assert.deepEqual(loadSourceBlocks(report.sourceId, handWrittenDir), imported);
      } finally {
        store.close();
      }
    });
  });

  it("an evidence database at version 1 gains title, edition, pages and origin without losing sources", () => {
    withTempDir("learning-os-s59-migration-", (dir) => {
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
            lineage_reason TEXT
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
          INSERT INTO evidence_migrations (version) VALUES (1);
          INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason)
            VALUES ('legado', 'sha256:old', 'primary', 1, 'independent', NULL);
          INSERT INTO evidence (source_id, block_id, locator, verbatim, extraction_confidence)
            VALUES ('legado', 'b-old', 'p. 7, §1', 'Texto anterior a migracao.', 'high');
        `);
      } finally {
        legacy.close();
      }

      const store = new SqliteEvidenceStore(path);
      try {
        assert.deepEqual(
          store.listSources().map((source) => source.sourceId),
          ["legado"],
          "the old source survives the migration",
        );
        const before = store.getSource("legado");
        assert.ok(before);
        assert.equal(before.title, undefined);
        assert.equal(before.edition, undefined);
        assert.equal(before.pages, undefined);
        assert.equal(before.origin, undefined);
        assert.equal(store.listBlocks("legado").length, 1);

        store.addSource({
          ...before,
          title: "Manual antigo",
          edition: "3",
          pages: 120,
          origin: "manual-antigo.pdf",
        });

        const after = store.getSource("legado");
        assert.ok(after);
        assert.equal(after.title, "Manual antigo");
        assert.equal(after.edition, "3");
        assert.equal(after.pages, 120);
        assert.equal(after.origin, "manual-antigo.pdf");
        assert.equal(after.hash, "sha256:old");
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
      } finally {
        check.close();
      }
    });
  });
});
