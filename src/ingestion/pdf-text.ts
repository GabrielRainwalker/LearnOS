/**
 * Poppler text → verbatim blocks (S-59, S-188).
 *
 * `pdftotext -layout` separates pages with a form feed and keeps the visual
 * layout inside a page. This module is pure: it never touches the filesystem,
 * the evidence store or a model. One block is one paragraph; the locator names
 * the page and the paragraph so the learner can go back to the source.
 *
 * S-188 — when the caller managed to read `-bbox-layout`, `blocksFromExtraction`
 * lets `pdf-layout` decide the blocks (margin notes separated, hyphenation
 * joined, controls removed). The `-layout` path stays as the fallback for a
 * host whose Poppler cannot produce the bbox XHTML.
 */
import type { EvidenceBlockInput } from "../state/evidence-store.ts";
import { layoutPagesToBlocks, parseBboxLayout } from "./pdf-layout.ts";

const FORM_FEED = "\f";

/**
 * `pdftotext` output: page N is the N-th form-feed chunk. A final empty chunk
 * is the separator after the last page, not a page of its own; empty chunks in
 * the middle are pages that carry no text.
 */
export function splitPages(pdftotextOutput: string): string[] {
  const chunks = pdftotextOutput.split(FORM_FEED);
  if (chunks.length > 0 && chunks[chunks.length - 1] === "") chunks.pop();
  return chunks;
}

/**
 * One block per paragraph (split on blank lines), whitespace at line ends
 * trimmed, text otherwise verbatim. Block ids are `p<page>-<n>` and locators
 * `p. <page>, §<n>`, both 1-based without padding. Layout text is unverified,
 * so every block is `medium`. A page with no text produces no block and is
 * listed in `pagesWithoutText`.
 */
export function pagesToBlocks(pages: readonly string[]): {
  blocks: EvidenceBlockInput[];
  pagesWithoutText: number[];
} {
  const blocks: EvidenceBlockInput[] = [];
  const pagesWithoutText: number[] = [];

  pages.forEach((page, index) => {
    const pageNumber = index + 1;
    const paragraphs = splitParagraphs(page);
    if (paragraphs.length === 0) {
      pagesWithoutText.push(pageNumber);
      return;
    }
    paragraphs.forEach((verbatim, paragraphIndex) => {
      const n = paragraphIndex + 1;
      blocks.push({
        blockId: `p${pageNumber}-${n}`,
        locator: `p. ${pageNumber}, §${n}`,
        verbatim,
        extractionConfidence: "medium",
      });
    });
  });

  return { blocks, pagesWithoutText };
}

/** Blank lines separate paragraphs; a paragraph keeps its internal line breaks. */
function splitParagraphs(page: string): string[] {
  const lines = page
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""));
  const paragraphs: string[] = [];
  let current: string[] = [];

  const flush = (): void => {
    if (current.length > 0) paragraphs.push(current.join("\n"));
    current = [];
  };

  for (const line of lines) {
    if (line.trim() === "") flush();
    else current.push(line);
  }
  flush();

  return paragraphs;
}

/** One extraction ready for `addBlocks`: blocks, empty pages and the page count. */
export interface ExtractedBlocks {
  blocks: EvidenceBlockInput[];
  pagesWithoutText: number[];
  pages: number;
}

/**
 * S-188 — the bbox layout wins when it could be read; the `-layout` extractor
 * is the fallback. `readFallback` is lazy so a successful bbox extraction never
 * runs `pdftotext -layout` as well.
 */
export function blocksFromExtraction(layoutXhtml: string | null, readFallback: () => string): ExtractedBlocks {
  if (layoutXhtml !== null) {
    const pages = parseBboxLayout(layoutXhtml);
    if (pages.length > 0) {
      const { blocks, pagesWithoutText } = layoutPagesToBlocks(pages);
      return { blocks, pagesWithoutText, pages: pages.length };
    }
  }

  const pages = splitPages(readFallback());
  const { blocks, pagesWithoutText } = pagesToBlocks(pages);
  return { blocks, pagesWithoutText, pages: pages.length };
}
