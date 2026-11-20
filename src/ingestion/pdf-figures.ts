/**
 * Embedded raster figures (S-60).
 *
 * `pdfimages -list` gives each image's page and size; `pdfimages -png -p` writes
 * the bytes. Every kept image becomes an `original_source_figure` asset with the
 * page locator and the PNG's sha256. Rule lines and bullets are not figures, so
 * anything smaller than 32×32 px is skipped and counted. Nothing here renders a
 * page or invents a reconstruction: ADR-009's other classes are store-only for
 * now.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

import type { FigureAssetInput, SqliteEvidenceStore } from "../state/evidence-store.ts";
import { type PdfImageInfo, pdfImagesExtract, pdfImagesList } from "./poppler.ts";

/** Smallest edge that counts as a figure; below this it is a rule or a bullet. */
export const MIN_FIGURE_EDGE = 32;

export interface FigureExtractionReport {
  /** Assets stored (or refreshed) by this run. */
  figures: number;
  /** Listed images skipped for being smaller than 32×32 px. */
  skipped: number;
}

/**
 * Extracts the PDF's embedded images into `<figuresDir>/<sourceId>/` and stores
 * one asset per kept image. Running it again for the same source overwrites the
 * same files and upserts the same asset ids, so a re-import never duplicates.
 */
export function extractFigures(
  pdfPath: string,
  sourceId: string,
  figuresDir: string,
  store: SqliteEvidenceStore,
): FigureExtractionReport {
  const directory = join(figuresDir, sourceId);
  mkdirSync(directory, { recursive: true });

  const listed = pdfImagesList(pdfPath);
  if (listed.length === 0) return { figures: 0, skipped: 0 };

  const files = pdfImagesExtract(pdfPath, join(directory, sourceId));
  const filesByImage = new Map(files.map((file) => [imageKey(file.page, file.index), file.path]));
  const kept = listed.filter(isFigure).sort((left, right) => left.page - right.page || left.index - right.index);
  const keptKeys = new Set(kept.map((image) => imageKey(image.page, image.index)));

  // Do not leave rules and bullets behind as if they were figures.
  for (const file of files) {
    if (!keptKeys.has(imageKey(file.page, file.index))) rmSync(file.path, { force: true });
  }

  const perPage = new Map<number, number>();
  const assets: FigureAssetInput[] = [];
  for (const image of kept) {
    const path = filesByImage.get(imageKey(image.page, image.index));
    if (!path) throw new Error(`pdfimages did not write the image at page ${image.page}, number ${image.index}`);
    const k = (perPage.get(image.page) ?? 0) + 1;
    perPage.set(image.page, k);
    assets.push({
      assetId: `${sourceId}-p${image.page}-${k}`,
      figureClass: "original_source_figure",
      file: relative(figuresDir, path).replaceAll("\\", "/"),
      sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
      sourceId,
      locator: `p. ${image.page}, fig. ${k}`,
    });
  }

  for (const asset of assets) store.addAsset(asset);
  return { figures: assets.length, skipped: listed.length - kept.length };
}

function isFigure(image: PdfImageInfo): boolean {
  return image.width >= MIN_FIGURE_EDGE && image.height >= MIN_FIGURE_EDGE;
}

function imageKey(page: number, index: number): string {
  return `${page}-${index}`;
}
