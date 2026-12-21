/**
 * S-91 — scan attachments stored in the profile.
 *
 * A photo or scan is copied into `<profile>/scans/` with its sha256, size and
 * type; a one-page PDF is rasterized to PNG with Poppler. The type comes from
 * the magic bytes, never the extension. The file is registered in the learner
 * store (learner migration 0010) linked to the session; only a transcription
 * can be confirmed, and a confirmed row never changes.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { MIGRATIONS, openDatabase } from "../../src/state/db.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { SCAN_MAX_BYTES, storeScan } from "../../src/state/scans.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const NOW = new Date("2026-11-23T12:00:00.000Z");

function pngBytes(payload: string): Buffer {
  return Buffer.concat([PNG_SIGNATURE, Buffer.from(payload, "utf8")]);
}

function jpegBytes(payload: string): Buffer {
  return Buffer.concat([JPEG_SIGNATURE, Buffer.from(payload, "utf8")]);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-scans-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

/** Builds the schema of version 9 (migrations 1–9) with one exercise row. */
function buildVersion9(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.slice(0, 9)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
    legacy
      .prepare(
        `INSERT INTO exercises
           (session_id, target_json, phase, source_visibility, hint_level, last_diagnosis, rejection_streak, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("s-legacy-v9", JSON.stringify(target), "Diagnose", "hidden", "none", null, 0, "2026-11-22T12:00:00.000Z");
  } finally {
    legacy.close();
  }
}

describe("S-91 — scan attachments", () => {
  it("a png or jpg is copied into scans/ with its sha256 and detected by magic bytes", () => {
    withTempDir((dir) => {
      const scansDir = join(dir, "scans");

      // No extension at all: the type comes from the bytes.
      const pngPath = join(dir, "resposta");
      const png = pngBytes("primeira resposta");
      writeFileSync(pngPath, png);

      const pngScan = storeScan(pngPath, scansDir, "s-1", NOW);
      assert.equal(pngScan.sessionId, "s-1");
      assert.equal(pngScan.mime, "image/png");
      assert.equal(pngScan.originalName, "resposta");
      assert.equal(pngScan.bytes, png.length);
      assert.equal(pngScan.sha256, sha256(png));
      assert.equal(pngScan.createdAt, NOW.toISOString());
      assert.match(pngScan.scanId, /^scan-/);
      assert.ok(pngScan.file.endsWith(".png"), "the stored file is named after its real type");
      assert.deepEqual(readFileSync(join(scansDir, pngScan.file)), png, "the bytes are copied verbatim");

      // A JPEG that pretends to be a PNG is still a JPEG.
      const jpgPath = join(dir, "foto.png");
      const jpg = jpegBytes("segunda resposta");
      writeFileSync(jpgPath, jpg);

      const jpgScan = storeScan(jpgPath, scansDir, "s-1", NOW);
      assert.equal(jpgScan.mime, "image/jpeg");
      assert.equal(jpgScan.originalName, "foto.png");
      assert.equal(jpgScan.bytes, jpg.length);
      assert.equal(jpgScan.sha256, sha256(jpg));
      assert.ok(jpgScan.file.endsWith(".jpg"));
      assert.deepEqual(readFileSync(join(scansDir, jpgScan.file)), jpg);

      const store = new SqliteLearnerStore(":memory:");
      try {
        store.addScan(pngScan);
        const registered = store.getScan(pngScan.scanId);
        assert.equal(registered?.status, "stored");
        assert.equal(registered?.file, pngScan.file);
        assert.equal(registered?.sha256, pngScan.sha256);
        assert.equal(registered?.sessionId, "s-1");
        assert.equal(registered?.transcription, null);
        assert.equal(registered?.confirmedText, null);
      } finally {
        store.close();
      }
    });
  });

  it("a one-page pdf is stored as png; a two-page pdf is refused", () => {
    withTempDir((dir) => {
      const scansDir = join(dir, "scans");

      const onePage = join(dir, "uma-pagina.pdf");
      writePdf(onePage, [["Resposta manuscrita em uma página."]]);

      const scan = storeScan(onePage, scansDir, "s-2", NOW);
      assert.equal(scan.mime, "image/png", "the PDF is stored as its rasterized first page");
      assert.equal(scan.originalName, "uma-pagina.pdf");
      assert.ok(scan.file.endsWith(".png"));
      const stored = readFileSync(join(scansDir, scan.file));
      assert.deepEqual(stored.subarray(0, PNG_SIGNATURE.length), PNG_SIGNATURE);
      assert.equal(scan.bytes, stored.length, "size is the size of the stored PNG");
      assert.equal(scan.sha256, sha256(stored), "sha256 is the hash of the stored PNG");

      const twoPages = join(dir, "duas-paginas.pdf");
      writePdf(twoPages, [["página um"], ["página dois"]]);
      assert.throws(
        () => storeScan(twoPages, scansDir, "s-2", NOW),
        (error: unknown) => error instanceof Error && /páginas/.test(error.message),
        "a two-page pdf is refused with a pt-BR message",
      );
      assert.deepEqual(readdirSync(scansDir), [scan.file], "the refused pdf wrote nothing");
    });
  });

  it("an oversized or unknown file is refused and nothing is written", () => {
    withTempDir((dir) => {
      const scansDir = join(dir, "scans");

      const oversized = join(dir, "grande.png");
      writeFileSync(oversized, Buffer.concat([PNG_SIGNATURE, Buffer.alloc(SCAN_MAX_BYTES)]));
      assert.throws(
        () => storeScan(oversized, scansDir, "s-3", NOW),
        (error: unknown) => error instanceof Error && /grande demais/.test(error.message),
        "a file over the limit is refused with a pt-BR message",
      );

      const unknown = join(dir, "nota.png");
      writeFileSync(unknown, "isto não é uma imagem");
      assert.throws(
        () => storeScan(unknown, scansDir, "s-3", NOW),
        (error: unknown) => error instanceof Error && /Tipo de arquivo/.test(error.message),
        "an unknown type is refused with a pt-BR message",
      );

      assert.equal(existsSync(scansDir), false, "nothing was written for either refusal");
    });
  });

  it("status moves stored → transcribed → confirmed and a confirmed scan never changes", () => {
    withTempDir((dir) => {
      const scansDir = join(dir, "scans");
      const source = join(dir, "resposta.png");
      writeFileSync(source, pngBytes("resposta"));
      const scan = storeScan(source, scansDir, "s-4", NOW);

      const path = join(dir, "learner.sqlite");
      const store = new SqliteLearnerStore(path);
      try {
        store.addScan(scan);
        assert.equal(store.getScan(scan.scanId)?.status, "stored");

        store.setScanTranscription(scan.scanId, "texto transcrito");
        let current = store.getScan(scan.scanId);
        assert.equal(current?.status, "transcribed");
        assert.equal(current?.transcription, "texto transcrito");
        assert.equal(current?.confirmedText, null);

        // `/scan edit` replaces the pending transcription before confirmation.
        store.setScanTranscription(scan.scanId, "texto editado");
        assert.equal(store.getScan(scan.scanId)?.transcription, "texto editado");

        store.confirmScan(scan.scanId, "texto confirmado");
        const confirmed = store.getScan(scan.scanId);
        assert.equal(confirmed?.status, "confirmed");
        assert.equal(confirmed?.transcription, "texto editado");
        assert.equal(confirmed?.confirmedText, "texto confirmado");

        assert.throws(() => store.setScanTranscription(scan.scanId, "outro texto"), /não muda/);
        assert.throws(() => store.confirmScan(scan.scanId, "de novo"), /transcrição pendente/);
        assert.deepEqual(store.getScan(scan.scanId), confirmed, "a confirmed scan never changes");
      } finally {
        store.close();
      }

      // The table itself refuses to rewrite a confirmed row.
      const raw = new DatabaseSync(path);
      try {
        const confirmedAt = raw.prepare("SELECT confirmed_at FROM scans WHERE scan_id = ?").get(scan.scanId);
        assert.ok(confirmedAt?.["confirmed_at"], "confirmation records when it happened");
        assert.throws(
          () => raw.prepare("UPDATE scans SET confirmed_text = 'outro' WHERE scan_id = ?").run(scan.scanId),
          /confirmed scans never change/,
        );
      } finally {
        raw.close();
      }
    });
  });

  it("a learner database at version 9 migrates to 10 and keeps every exercise", () => {
    withTempDir((dir) => {
      const path = join(dir, "learner.sqlite");
      buildVersion9(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);

        const columns = db
          .prepare("PRAGMA table_info(scans)")
          .all()
          .map((row) => String(row["name"]));
        assert.deepEqual(columns, [
          "scan_id",
          "session_id",
          "file",
          "sha256",
          "bytes",
          "mime",
          "original_name",
          "status",
          "transcription",
          "confirmed_text",
          "created_at",
          "confirmed_at",
        ]);
        assert.equal(
          Number(db.prepare("SELECT COUNT(*) AS count FROM exercises").get()?.["count"]),
          1,
          "the exercise row survives the migration",
        );
      } finally {
        db.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const loaded = store.load("s-legacy-v9");
        assert.ok(loaded, "the migrated exercise still loads");
        assert.equal(loaded.target.targetId, target.targetId);
        assert.equal(store.getScan("scan-ausente"), null, "the new table starts empty");
      } finally {
        store.close();
      }
    });
  });
});
