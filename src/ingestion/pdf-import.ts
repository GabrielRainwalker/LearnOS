/**
 * PDF import (S-59): file → source corpus on disk → evidence store.
 *
 * The corpus on disk is the same one `source_read` already knows: a directory
 * `<sourcesDir>/<sourceId>/` with `original.pdf` and a `blocks.json` in the
 * S-04 format plus the optional source metadata (`title`, `edition`, `pages`,
 * `origin`). Nothing here decides visibility or mastery; the harness does that
 * from the phase, exactly as for a hand-written corpus.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

import {
  type EvidenceBlockInput,
  EvidenceError,
  type SourceInput,
  type SourceRole,
  type SqliteEvidenceStore,
} from "../state/evidence-store.ts";
import { extractFigures } from "./pdf-figures.ts";
import { pagesToBlocks, splitPages } from "./pdf-text.ts";
import { pdfToText } from "./poppler.ts";
import { ingestSourceCorpus, loadSourceCorpus, type SourceCorpus } from "./source-pages.ts";

export interface ImportOptions {
  sourceId?: string;
  title?: string;
  edition?: string;
  role?: SourceRole;
}

export interface ImportReport {
  sourceId: string;
  pages: number;
  blocks: number;
  pagesWithoutText: number[];
  /** `original_source_figure` assets stored for this source. */
  figures: number;
  /** Embedded images too small to be figures (rules, bullets). */
  skippedFigures: number;
  alreadyImported: boolean;
}

/**
 * `sha256` of the bytes; `sourceId` defaults to a slug of the file name.
 * Writes `original.pdf` and `blocks.json`, then ingests the corpus. Same id and
 * same hash is a no-op for the text (`alreadyImported`); same id and a different
 * hash is `source_conflict` — a new edition needs a new id. A PDF with no
 * extractable text is refused before anything is written. `figuresDir`, when
 * given, receives the embedded images as `original_source_figure` assets.
 */
export function importPdf(
  pdfPath: string,
  sourcesDir: string,
  store: SqliteEvidenceStore,
  options: ImportOptions = {},
  figuresDir?: string,
): ImportReport {
  const bytes = readFileSync(pdfPath);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const sourceId = options.sourceId?.trim() || sourceIdFromFileName(pdfPath);

  const existing = readExistingCorpus(sourceId, sourcesDir);
  if (existing) {
    if (existing.source.hash !== hash) {
      throw new EvidenceError(
        "source_conflict",
        `A fonte '${sourceId}' já existe com outro hash. Uma nova edição precisa de um novo id.`,
      );
    }
    // Files stay untouched; ingesting is an upsert and keeps a fresh database
    // able to serve the corpus that already exists on disk. Figure extraction
    // is an upsert too, so a source imported before S-60 gains its assets.
    ingestSourceCorpus(store, sourceId, sourcesDir);
    const extraction = figuresDir === undefined ? null : extractFigures(pdfPath, sourceId, figuresDir, store);
    const pages = existing.source.pages ?? pagesCoveredBy(existing.blocks);
    const figures = store.listAssets(sourceId).length;
    return {
      sourceId,
      pages,
      blocks: existing.blocks.length,
      pagesWithoutText: pagesWithoutText(pages, existing.blocks),
      figures,
      skippedFigures: extraction?.skipped ?? 0,
      alreadyImported: true,
    };
  }

  const pages = splitPages(pdfToText(pdfPath));
  const { blocks, pagesWithoutText: emptyPages } = pagesToBlocks(pages);
  if (blocks.length === 0) {
    throw new EvidenceError(
      "no_extractable_text",
      `Nenhum texto extraível em '${basename(pdfPath)}': PDF digitalizado ou sem camada de texto. ` +
        "Aplique OCR antes de importar; nada foi gravado.",
    );
  }

  const source: SourceInput = {
    sourceId,
    hash,
    role: options.role ?? "primary",
    authority: 1,
    lineage: "unknown",
    pages: pages.length,
    origin: basename(pdfPath),
    ...(options.title?.trim() ? { title: options.title.trim() } : {}),
    ...(options.edition?.trim() ? { edition: options.edition.trim() } : {}),
  };

  const directory = join(sourcesDir, sourceId);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "original.pdf"), bytes);
  writeFileSync(join(directory, "blocks.json"), `${JSON.stringify({ source, blocks }, null, 2)}\n`, "utf8");

  ingestSourceCorpus(store, sourceId, sourcesDir);
  const extraction =
    figuresDir === undefined ? { figures: 0, skipped: 0 } : extractFigures(pdfPath, sourceId, figuresDir, store);

  return {
    sourceId,
    pages: pages.length,
    blocks: blocks.length,
    pagesWithoutText: emptyPages,
    figures: extraction.figures,
    skippedFigures: extraction.skipped,
    alreadyImported: false,
  };
}

/** Lowercase ASCII slug of the file name without its extension. */
export function sourceIdFromFileName(filePath: string): string {
  const base = basename(filePath, extname(filePath));
  const slug = base
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "source";
}

function readExistingCorpus(sourceId: string, sourcesDir: string): SourceCorpus | null {
  const path = resolve(sourcesDir, sourceId, "blocks.json");
  return existsSync(path) ? loadSourceCorpus(sourceId, sourcesDir) : null;
}

/** Highest page named by a block id (`p<page>-<n>`). */
function pagesCoveredBy(blocks: readonly EvidenceBlockInput[]): number {
  let pages = 0;
  for (const block of blocks) {
    const match = /^p(\d+)-/.exec(block.blockId);
    if (match) pages = Math.max(pages, Number(match[1]));
  }
  return pages;
}

function pagesWithoutText(pages: number, blocks: readonly EvidenceBlockInput[]): number[] {
  const covered = new Set<number>();
  for (const block of blocks) {
    const match = /^p(\d+)-/.exec(block.blockId);
    if (match) covered.add(Number(match[1]));
  }
  const missing: number[] = [];
  for (let page = 1; page <= pages; page++) {
    if (!covered.has(page)) missing.push(page);
  }
  return missing;
}
