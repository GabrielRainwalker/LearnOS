/**
 * S-188 — clean text from real PDF pages.
 *
 * `pdftotext -layout` keeps the visual layout but merges the side glossary of a
 * textbook into the body line ("todos imperfeição os materiais contêm"). The
 * `-bbox-layout` output of Poppler carries every block's coordinates, so this
 * module can:
 *
 *  - classify narrow blocks that sit consistently in the outer margin as
 *    margin notes (`kind: "margin"`), never part of the body sentence;
 *  - order body blocks by column, then by vertical position;
 *  - join words split by a line-break hyphen while keeping real compounds;
 *  - remove C0 controls and private-use glyphs, expand ligatures and apply
 *    NFKC, keeping a map back into the stored bytes.
 *
 * Everything here is pure: no filesystem, no Poppler, no store.
 */
import type { EvidenceBlockInput } from "../state/evidence-store.ts";

export type PdfLayoutBlockKind = "body" | "margin";

export interface PdfLayoutBlock {
  kind: PdfLayoutBlockKind;
  /** `0` for the left body column, `1` for the right one, `-1` for a margin note. */
  column: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  /** Cleaned visual lines, in the order the page reads them. */
  lines: string[];
  /** The lines joined into one paragraph, line-break hyphenation resolved. */
  text: string;
}

export interface PdfLayoutPage {
  width: number;
  height: number;
  /** Body blocks first (column, then vertical order), margin notes afterwards. */
  blocks: PdfLayoutBlock[];
}

export interface CleanedText {
  text: string;
  /** `map[i]` is the offset in the input that produced `text[i]`; the last entry is the input length. */
  map: number[];
}

/** One stored citation: the block it points at and its verbatim quote. */
export interface CitationRef {
  blockId: string;
  quote: string;
}

/** The part of a reading item `reextract` needs to check its citations. */
export interface CitedItem {
  itemId: string;
  citations: readonly CitationRef[];
}

export interface ReextractKeptItem {
  itemId: string;
  /** Citations repointed at the rebuilt blocks; the item id itself is unchanged. */
  citations: CitationRef[];
}

export interface ReextractReviewItem {
  itemId: string;
  /** Quotes no rebuilt block contains any more. */
  missing: string[];
}

export interface ReextractReport {
  kept: ReextractKeptItem[];
  review: ReextractReviewItem[];
}

const LIGATURES: Readonly<Record<string, string>> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

/**
 * Removes the characters Poppler can leak from a broken font: C0/C1 controls
 * (U+0007 in "Capítulo 5 \u0007Difusão"), DEL, zero-width marks, BOM and
 * private-use glyphs. Tab becomes a space; the newline survives so the caller
 * can still see line breaks and a soft hyphen can still mark a word break.
 * Ligatures are expanded and every remaining code point goes through NFKC.
 * `map` allows a citation written against the stored bytes to be found in the
 * cleaned text.
 */
export function cleanText(raw: string): CleanedText {
  const chars: string[] = [];
  const map: number[] = [];
  let offset = 0;

  for (const char of raw) {
    const sourceOffset = offset;
    offset += char.length;
    if (isRemoved(char)) continue;

    const replaced = char === "\t" ? " " : (LIGATURES[char] ?? char);
    const expanded = replaced === char ? char.normalize("NFKC") : replaced;
    for (const piece of expanded) {
      chars.push(piece);
      map.push(sourceOffset);
    }
  }

  map.push(raw.length);
  return { text: chars.join(""), map };
}

function isRemoved(char: string): boolean {
  const code = char.codePointAt(0);
  if (code === undefined) return false;
  if (code === 0x09 || code === 0x0a) return false;
  if (code < 0x20 || code === 0x7f) return true;
  if (code >= 0x80 && code <= 0x9f) return true;
  if (code === 0x200b || code === 0x200c || code === 0x200d || code === 0xfeff) return true;
  return isPrivateUse(code);
}

function isPrivateUse(code: number): boolean {
  return (
    (code >= 0xe000 && code <= 0xf8ff) || (code >= 0xf0000 && code <= 0xffffd) || (code >= 0x100000 && code <= 0x10fffd)
  );
}

/**
 * Heads that are words on their own in pt/en/es. A line ending in one of them
 * keeps the hyphen only when the next fragment is also a full word, so
 * "bem-sucedido" survives and "orde-/nação" becomes "ordenação".
 */
const COMPOUND_HEADS: ReadonlySet<string> = new Set([
  "além",
  "alto",
  "anti",
  "aquém",
  "auto",
  "baixo",
  "bem",
  "contra",
  "entre",
  "extra",
  "livre",
  "macro",
  "mal",
  "meio",
  "micro",
  "mini",
  "multi",
  "neo",
  "pós",
  "pré",
  "pró",
  "pseudo",
  "quase",
  "recém",
  "semi",
  "sobre",
  "sub",
  "super",
  "supra",
  "trans",
  "ultra",
  "vice",
  "all",
  "co",
  "cross",
  "ex",
  "half",
  "inter",
  "intra",
  "non",
  "over",
  "post",
  "pre",
  "re",
  "self",
  "under",
  "well",
  "bien",
  "medio",
]);

/** Fragments that end a word rather than start one; they never make a compound. */
const FRAGMENT_TAILS: ReadonlySet<string> = new Set([
  "ação",
  "ções",
  "ção",
  "dade",
  "dades",
  "mente",
  "ndo",
  "ando",
  "endo",
  "indo",
  "ado",
  "ada",
  "ido",
  "ida",
  "ar",
  "er",
  "ir",
  "or",
  "al",
  "ais",
  "oso",
  "osa",
]);

const HYPHENATED_BREAK = /(\p{L}+)[\u00AD\u2010\u2011-]\n(\p{L}[\p{L}\p{N}]*)/gu;

/**
 * Joins visual lines into one paragraph. A hyphen at the end of a line is a
 * break, not a compound, unless both sides are full words. The next line must
 * start lowercase (or with a digit) to be considered a continuation.
 */
export function joinDehyphenated(lines: readonly string[]): string {
  const text = lines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");

  const joined = text.replace(HYPHENATED_BREAK, (_match, left: string, right: string) => {
    if (!/^\p{Ll}/u.test(right)) return `${left}-${right}`;
    return isCompoundWord(left, right) ? `${left}-${right}` : `${left}${right}`;
  });

  return joined
    .replace(/\s*\n\s*/gu, " ")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/\u00AD/gu, "")
    .trim();
}

function isCompoundWord(left: string, right: string): boolean {
  if (!COMPOUND_HEADS.has(left.toLocaleLowerCase("pt-BR"))) return false;
  if (!/^\p{L}{3,}$/u.test(right)) return false;
  return !FRAGMENT_TAILS.has(right.toLocaleLowerCase("pt-BR"));
}

const PAGE_TAG = /<page\b([^>]*)>([\s\S]*?)<\/page>/giu;
const BLOCK_TAG = /<block\b([^>]*)>([\s\S]*?)<\/block>/giu;
const LINE_TAG = /<line\b[^>]*>([\s\S]*?)<\/line>/giu;
const WORD_TAG = /<word\b[^>]*>([\s\S]*?)<\/word>/giu;
const ATTRIBUTE = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/gu;

const MARGIN_ZONE = 0.22;
const MARGIN_MAX_WIDTH = 0.35;

type MarginSide = "left" | "right";

interface RawBlock {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  lines: string[];
}

interface RawPage {
  width: number;
  height: number;
  blocks: RawBlock[];
}

/**
 * Parses `pdftotext -bbox-layout` XHTML into pages of ordered blocks. A block
 * that is narrow and hugs the same outer margin on at least half the pages is a
 * margin note; every other block is body text. Body blocks are ordered by
 * column, then by vertical position, and margin notes follow.
 */
export function parseBboxLayout(xhtml: string): PdfLayoutPage[] {
  const rawPages = parseRawPages(xhtml);
  const sides = documentMarginSides(rawPages);
  return rawPages.map((page) => buildPage(page, sides));
}

function parseRawPages(xhtml: string): RawPage[] {
  const pages: RawPage[] = [];
  for (const match of xhtml.matchAll(PAGE_TAG)) {
    const attributes = parseAttributes(match[1] ?? "");
    const blocks = parseRawBlocks(match[2] ?? "");
    pages.push({
      width: pageDimension(attributes, "width", blocks, 612),
      height: pageDimension(attributes, "height", blocks, 792),
      blocks,
    });
  }
  return pages;
}

function pageDimension(
  attributes: ReadonlyMap<string, string>,
  name: "width" | "height",
  blocks: readonly RawBlock[],
  fallback: number,
): number {
  const declared = numberAttribute(attributes, name);
  if (declared > 0) return declared;
  const largest = blocks.reduce((max, block) => Math.max(max, name === "width" ? block.xMax : block.yMax), 0);
  return largest > 0 ? largest : fallback;
}

function parseRawBlocks(content: string): RawBlock[] {
  const blocks: RawBlock[] = [];
  for (const match of content.matchAll(BLOCK_TAG)) {
    const attributes = parseAttributes(match[1] ?? "");
    const lines = parseLines(match[2] ?? "");
    if (lines.length === 0) continue;
    blocks.push({
      xMin: numberAttribute(attributes, "xMin"),
      yMin: numberAttribute(attributes, "yMin"),
      xMax: numberAttribute(attributes, "xMax"),
      yMax: numberAttribute(attributes, "yMax"),
      lines,
    });
  }
  return blocks;
}

function parseLines(content: string): string[] {
  const lines: string[] = [];
  for (const match of content.matchAll(LINE_TAG)) {
    const line = parseWords(match[1] ?? "").join(" ");
    if (line !== "") lines.push(line);
  }
  if (lines.length === 0) {
    const words = parseWords(content);
    if (words.length > 0) lines.push(words.join(" "));
  }
  return lines;
}

function parseWords(content: string): string[] {
  const words: string[] = [];
  for (const match of content.matchAll(WORD_TAG)) {
    const word = cleanText(decodeXml(stripTags(match[1] ?? ""))).text.trim();
    if (word !== "") words.push(word);
  }
  return words;
}

function documentMarginSides(pages: readonly RawPage[]): ReadonlySet<MarginSide> {
  const pagesWithSide: Record<MarginSide, number> = { left: 0, right: 0 };
  for (const page of pages) {
    const seen = new Set<MarginSide>();
    for (const block of page.blocks) {
      const side = marginSideOf(block, page.width);
      if (side !== null) seen.add(side);
    }
    for (const side of seen) pagesWithSide[side] += 1;
  }

  const threshold = Math.max(1, Math.ceil(pages.length / 2));
  const sides = new Set<MarginSide>();
  if (pagesWithSide.left >= threshold) sides.add("left");
  if (pagesWithSide.right >= threshold) sides.add("right");
  return sides;
}

function marginSideOf(block: RawBlock, width: number): MarginSide | null {
  if (width <= 0) return null;
  const blockWidth = block.xMax - block.xMin;
  if (blockWidth <= 0 || blockWidth > width * MARGIN_MAX_WIDTH) return null;
  if (block.xMax <= width * MARGIN_ZONE) return "left";
  if (block.xMin >= width * (1 - MARGIN_ZONE)) return "right";
  return null;
}

function buildPage(page: RawPage, sides: ReadonlySet<MarginSide>): PdfLayoutPage {
  const body: PdfLayoutBlock[] = [];
  const margin: PdfLayoutBlock[] = [];

  for (const block of page.blocks) {
    const text = joinDehyphenated(block.lines);
    if (text === "") continue;
    const side = marginSideOf(block, page.width);
    const isMargin = side !== null && sides.has(side);
    const ordered: PdfLayoutBlock = {
      kind: isMargin ? "margin" : "body",
      column: isMargin ? -1 : columnOf(block, page.width),
      xMin: block.xMin,
      yMin: block.yMin,
      xMax: block.xMax,
      yMax: block.yMax,
      lines: block.lines,
      text,
    };
    if (isMargin) margin.push(ordered);
    else body.push(ordered);
  }

  body.sort(compareBlocks);
  margin.sort(compareBlocks);
  return { width: page.width, height: page.height, blocks: [...body, ...margin] };
}

/** A block that crosses the page centre belongs to the left, full-width flow. */
function columnOf(block: RawBlock, width: number): number {
  if (block.xMin < width / 2 && block.xMax > width / 2) return 0;
  return (block.xMin + block.xMax) / 2 < width / 2 ? 0 : 1;
}

function compareBlocks(left: PdfLayoutBlock, right: PdfLayoutBlock): number {
  return left.column - right.column || left.yMin - right.yMin || left.xMin - right.xMin;
}

/**
 * One block per bbox block. Body ids are `p<page>-<n>` with locator
 * `p. <page>, §<n>`; margin notes get `p<page>-m<n>` and `p. <page>, margem <n>`
 * so a glossary never shares the paragraph numbering of the body.
 */
export function layoutPagesToBlocks(pages: readonly PdfLayoutPage[]): {
  blocks: EvidenceBlockInput[];
  pagesWithoutText: number[];
} {
  const blocks: EvidenceBlockInput[] = [];
  const pagesWithoutText: number[] = [];

  pages.forEach((page, index) => {
    const pageNumber = index + 1;
    let body = 0;
    let margin = 0;
    for (const block of page.blocks) {
      if (block.kind === "margin") {
        margin += 1;
        blocks.push({
          blockId: `p${pageNumber}-m${margin}`,
          locator: `p. ${pageNumber}, margem ${margin}`,
          verbatim: block.text,
          extractionConfidence: "medium",
        });
        continue;
      }
      body += 1;
      blocks.push({
        blockId: `p${pageNumber}-${body}`,
        locator: `p. ${pageNumber}, §${body}`,
        verbatim: block.text,
        extractionConfidence: "medium",
      });
    }
    if (body === 0 && margin === 0) pagesWithoutText.push(pageNumber);
  });

  return { blocks, pagesWithoutText };
}

/**
 * Compares every stored citation with the rebuilt blocks. An item whose quotes
 * all still exist keeps its id and gets its citations repointed; an item with a
 * quote no block contains any more is listed for review. Nothing is deleted:
 * calling `reextract` can only report, never retire.
 */
export function reconcileReadingItems(
  items: readonly CitedItem[],
  blocks: readonly Pick<EvidenceBlockInput, "blockId" | "verbatim">[],
): ReextractReport {
  const keys = blocks.map((block) => ({ blockId: block.blockId, key: citationKey(block.verbatim) }));
  const kept: ReextractKeptItem[] = [];
  const review: ReextractReviewItem[] = [];

  for (const item of items) {
    const citations: CitationRef[] = [];
    const missing: string[] = [];

    for (const citation of item.citations) {
      const needle = citationKey(citation.quote);
      const found = needle === "" ? undefined : keys.find((block) => block.key.includes(needle));
      if (found === undefined) {
        missing.push(citation.quote);
        continue;
      }
      citations.push({ blockId: found.blockId, quote: citation.quote });
    }

    if (missing.length > 0 || citations.length === 0) review.push({ itemId: item.itemId, missing });
    else kept.push({ itemId: item.itemId, citations });
  }

  return { kept, review };
}

/** Whitespace and hyphenation are presentation, not content: compare the letters. */
function citationKey(value: string): string {
  return cleanText(value)
    .text.normalize("NFKC")
    .replace(/[\s\u00AD\u2010\u2011-]+/gu, "");
}

function parseAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(ATTRIBUTE)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) attributes.set(name, value);
  }
  return attributes;
}

function numberAttribute(attributes: ReadonlyMap<string, string>, name: string): number {
  const raw = attributes.get(name);
  const value = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, "");
}

function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
