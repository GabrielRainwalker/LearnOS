/**
 * S-196 — the place in the PDF each question came from.
 *
 * A question region starts at its header ("QUESTÃO 02", "Questão 2") and ends
 * at the next header or at the page footer. A question that continues on the
 * next page gets a second region there: from the first continuation block to
 * the next header (or the footer). The search is pure and uses the S-188
 * `pdfToBboxLayout` result, so no model call and no page render is needed to
 * decide where a question is.
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */
import type { Box } from "./figure-box.ts";
import { type PdfLayoutBlock, type PdfLayoutPage, parseBboxLayout } from "./pdf-layout.ts";

/** Where one question sits on one page, in PDF points, top to bottom. */
export interface QuestionRegion {
  page: number;
  y0: number;
  y1: number;
}

/** One question and the one or two regions it occupies. */
export interface QuestionRegionEntry {
  number: number;
  regions: QuestionRegion[];
}

/** The header the exam banks use, including "QUESTÃO DISCURSIVA 1". */
const QUESTION_HEADER = /(?:^|\s)(?:QUEST[ÃA]O|Quest[ãa]o)\s*(?:DISCURSIVA\s*)?(?:N[º°O.]?\s*)?(\d{1,3})\b/u;

/** A footer lives in the bottom band; the crop stops before it. */
const FOOTER_ZONE = 0.94;

/** A running head lives in the top band and is not a continuation block. */
const RUNNING_HEAD_ZONE = 0.06;

/** The question number a header line names, or null. */
export function questionHeaderNumber(text: string): number | null {
  const match = QUESTION_HEADER.exec(text);
  if (match?.[1] === undefined) return null;
  const number = Number(match[1]);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/** Reads a `pdftotext -bbox-layout` document and returns every question region. */
export function questionRegionsFromBbox(xhtml: string): QuestionRegionEntry[] {
  return findQuestionRegions(parseBboxLayout(xhtml));
}

/**
 * Finds each question's region, in reading order. A page with no header starts
 * no question; a question whose page has no following header continues on the
 * next page when that page begins with content before its own first header.
 */
export function findQuestionRegions(pages: readonly PdfLayoutPage[]): QuestionRegionEntry[] {
  const entries: QuestionRegionEntry[] = [];

  pages.forEach((page, index) => {
    const blocks = bodyBlocks(page);
    const headers = blocks.flatMap((block) => {
      const number = questionHeaderNumber(block.text);
      return number === null ? [] : [{ number, block }];
    });

    headers.forEach((header, position) => {
      const next = headers[position + 1];
      const y0 = header.block.yMin;
      const y1 = next === undefined ? pageBottom(page, blocks) : next.block.yMin;
      const regions: QuestionRegion[] = [];
      if (y1 > y0) regions.push({ page: index + 1, y0, y1 });

      if (next === undefined && index + 1 < pages.length) {
        const following = pages[index + 1];
        const continuation = following === undefined ? null : continuationRegion(following, index + 2);
        if (continuation !== null) regions.push(continuation);
      }

      if (regions.length > 0) entries.push({ number: header.number, regions });
    });
  });

  return entries;
}

/** The crop box of one region: the full page width, the region's own height. */
export function regionBox(region: QuestionRegion, page: { w: number; h: number }): Box {
  const top = Math.max(0, Math.min(page.h, region.y0));
  const bottom = Math.max(top, Math.min(page.h, region.y1));
  return { x: 0, y: top, w: Math.max(1, page.w), h: Math.max(1, bottom - top) };
}

/**
 * The deterministic asset id of one region crop. `/bank build`, `/bank regions`
 * and the web view all derive it from the bank and question ids, so the browser
 * can ask the asset route for a crop without a second table.
 */
export function regionCropAssetId(bankId: string, questionId: string, ord: number): string {
  return `${safeSegment(bankId)}-${safeSegment(questionId)}-crop${ord}`;
}

/** Bank ids may carry spaces; the crop folder and file names stay plain. */
export function safeSegment(value: string): string {
  return value.replaceAll(/[^A-Za-z0-9._-]+/gu, "-") || "bank";
}

function continuationRegion(page: PdfLayoutPage, pageNumber: number): QuestionRegion | null {
  const blocks = bodyBlocks(page);
  const firstHeader = blocks.find((block) => questionHeaderNumber(block.text) !== null);
  const limit = firstHeader?.yMin ?? pageBottom(page, blocks);
  const continuation = blocks.filter((block) => block.yMin < limit && block.yMin >= page.height * RUNNING_HEAD_ZONE);
  if (continuation.length === 0) return null;
  const y0 = Math.min(...continuation.map((block) => block.yMin));
  return limit > y0 ? { page: pageNumber, y0, y1: limit } : null;
}

/** Body blocks in vertical reading order; margin notes are never question text. */
function bodyBlocks(page: PdfLayoutPage): PdfLayoutBlock[] {
  return page.blocks
    .filter((block) => block.kind === "body")
    .sort((left, right) => left.yMin - right.yMin || left.xMin - right.xMin);
}

/** The top of the footer band, or the page bottom when no footer block exists. */
function pageBottom(page: PdfLayoutPage, blocks: readonly PdfLayoutBlock[]): number {
  const footer = blocks.filter((block) => block.yMin >= page.height * FOOTER_ZONE);
  if (footer.length === 0) return page.height;
  return Math.min(...footer.map((block) => block.yMin));
}
