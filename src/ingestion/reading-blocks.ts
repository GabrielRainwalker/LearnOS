/**
 * S-244 — reading blocks (ADR-022 §1–2), pure rules.
 *
 * An automatic plan is computed from the items' citations: each item belongs to
 * the block that holds its lowest cited page (`p<page>-<n>`), blocks tile the
 * chapter with no gaps, and at most 8 pages and 4 items fit in one automatic
 * block. A chapter without items is split into read-only blocks of 6 pages.
 * A `relacionar` item citing pages in more than one block belongs to the
 * chapter's closing step.
 */
export type PlanCategory = "reconhecer" | "aplicar" | "relacionar";

export interface PlanItem {
  itemId: string;
  category: PlanCategory;
  citations: readonly { blockId: string }[];
}

export interface PlannedBlock {
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
}

export interface ReadingPlan {
  blocks: PlannedBlock[];
}

export interface AssignedBlock extends PlannedBlock {
  index: number;
  itemIds: string[];
}

export const BLOCK_MAX_PAGES_AUTO = 8;
export const BLOCK_MAX_PAGES = 12;
export const BLOCK_MAX_ITEMS_AUTO = 4;
export const PLAN_MAX_BLOCKS = 12;

/** A chapter without items gets one read-only block per this many pages. */
const READ_ONLY_CHUNK_PAGES = 6;

/** A section heading such as "2.1 Estrutura cúbica". */
const SECTION_HEADING = /^\d+(?:\.\d+)+\s+\S/u;

/** The PDF page of a block id `p<page>-<n>`; null when unparsable. */
export function citationPage(blockId: string): number | null {
  const match = /^p(\d+)-/iu.exec(blockId.trim());
  if (match?.[1] === undefined) return null;
  const page = Number(match[1]);
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

function lowestCitedPage(item: PlanItem): number | null {
  let lowest: number | null = null;
  for (const citation of item.citations) {
    const page = citationPage(citation.blockId);
    if (page === null) continue;
    if (lowest === null || page < lowest) lowest = page;
  }
  return lowest;
}

function titleForRange(startPage: number, endPage: number, firstLines: ReadonlyMap<number, string>): string | null {
  for (let page = startPage; page <= endPage; page++) {
    const line = firstLines.get(page);
    if (typeof line !== "string") continue;
    const trimmed = line.trim();
    if (SECTION_HEADING.test(trimmed)) return trimmed;
  }
  return null;
}

function splitReadOnly(
  chapter: { startPage: number; endPage: number },
  firstLines: ReadonlyMap<number, string>,
): ReadingPlan {
  const blocks: PlannedBlock[] = [];
  for (let start = chapter.startPage; start <= chapter.endPage; start += READ_ONLY_CHUNK_PAGES) {
    const end = Math.min(chapter.endPage, start + READ_ONLY_CHUNK_PAGES - 1);
    blocks.push({
      startPage: start,
      endPage: end,
      title: titleForRange(start, end, firstLines),
      readOnly: true,
    });
  }
  return { blocks };
}

/**
 * ADR-022 §2 automatic plan. Items are placed by their lowest cited page,
 * ignoring pages outside the chapter; uncited items are not placed. The plan
 * always tiles the chapter without gaps or overlaps.
 */
export function autoPlan(
  chapter: { startPage: number; endPage: number },
  items: readonly PlanItem[],
  firstLines: ReadonlyMap<number, string>,
): ReadingPlan {
  const startPage = chapter.startPage;
  const endPage = chapter.endPage;
  if (!Number.isInteger(startPage) || !Number.isInteger(endPage) || endPage < startPage) {
    return { blocks: [] };
  }

  const placed = items
    .map((item, order) => {
      const lowest = lowestCitedPage(item);
      const page = lowest !== null && lowest >= startPage && lowest <= endPage ? lowest : null;
      return { item, order, page };
    })
    .filter((entry): entry is { item: PlanItem; order: number; page: number } => entry.page !== null)
    .sort((left, right) => left.page - right.page || left.order - right.order);

  if (placed.length === 0) return splitReadOnly({ startPage, endPage }, firstLines);

  const blocks: PlannedBlock[] = [];
  const remaining: typeof placed = [...placed];
  let cursor = startPage;

  while (cursor <= endPage) {
    const maxEnd = Math.min(endPage, cursor + BLOCK_MAX_PAGES_AUTO - 1);
    const inWindow = remaining.filter((entry) => entry.page >= cursor && entry.page <= maxEnd);

    const selected: typeof placed = [];
    let index = 0;
    while (index < inWindow.length) {
      const page = inWindow[index]?.page;
      if (page === undefined) break;
      const group: typeof placed = [];
      while (index < inWindow.length && inWindow[index]?.page === page) {
        const entry = inWindow[index];
        if (entry !== undefined) group.push(entry);
        index += 1;
      }
      if (selected.length > 0 && selected.length + group.length > BLOCK_MAX_ITEMS_AUTO) break;
      selected.push(...group);
    }

    const selectedIds = new Set(selected.map((entry) => entry.item.itemId));
    let end = maxEnd;
    if (selected.length > 0) {
      const next = inWindow.find((entry) => !selectedIds.has(entry.item.itemId));
      const lastPage = selected.at(-1)?.page ?? cursor;
      end = next === undefined ? maxEnd : Math.min(maxEnd, next.page - 1);
      if (end < lastPage) end = lastPage;
    }

    blocks.push({
      startPage: cursor,
      endPage: end,
      title: titleForRange(cursor, end, firstLines),
      readOnly: selected.length === 0,
    });

    for (const entry of selected) {
      const position = remaining.indexOf(entry);
      if (position !== -1) remaining.splice(position, 1);
    }
    cursor = end + 1;
  }

  // A block whose only items are cross-block `relacionar` items has no
  // question of its own: it is only reading until the closing step.
  const plan: ReadingPlan = { blocks };
  const assigned = assignItems(plan, items);
  plan.blocks.forEach((block, blockIndex) => {
    const itemsInBlock = assigned.blocks[blockIndex]?.itemIds.length ?? 0;
    if (itemsInBlock === 0) block.readOnly = true;
  });
  return plan;
}

/**
 * ADR-022 §2 rules for any plan, automatic or proposed by the tutor.
 */
export function validatePlan(
  chapter: { startPage: number; endPage: number },
  plan: ReadingPlan,
  items: readonly PlanItem[],
): { ok: true; plan: ReadingPlan } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  const blocks = Array.isArray(plan.blocks) ? plan.blocks : [];
  if (blocks.length > PLAN_MAX_BLOCKS) {
    reasons.push(`plan has ${blocks.length} blocks, more than the maximum of ${PLAN_MAX_BLOCKS}`);
  }

  if (blocks.length === 0) {
    reasons.push(`plan has no blocks to cover pages ${chapter.startPage}-${chapter.endPage}`);
    return { ok: false, reasons };
  }

  let expectedStart = chapter.startPage;
  blocks.forEach((block, index) => {
    const label = `block ${index + 1}`;
    const start = block.startPage;
    const end = block.endPage;
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      reasons.push(`${label} has non-integer page bounds`);
      return;
    }
    if (start > end) {
      reasons.push(`${label} starts at page ${start} after its end page ${end}`);
    }
    if (start < chapter.startPage || end > chapter.endPage) {
      reasons.push(`${label} (pages ${start}-${end}) leaves the chapter pages ${chapter.startPage}-${chapter.endPage}`);
    }
    if (start < expectedStart) {
      if (index === 0 && start < chapter.startPage) {
        // already reported as outside the chapter
      } else {
        reasons.push(`${label} overlaps the previous block at page ${start}`);
      }
    } else if (start > expectedStart) {
      reasons.push(`${label} leaves a gap between page ${expectedStart - 1} and page ${start}`);
    }
    if (end - start + 1 > BLOCK_MAX_PAGES) {
      reasons.push(`${label} spans ${end - start + 1} pages, more than the maximum of ${BLOCK_MAX_PAGES}`);
    }
    expectedStart = Math.max(expectedStart, end + 1);
  });

  const lastEnd = blocks.at(-1)?.endPage;
  if (typeof lastEnd === "number" && lastEnd < chapter.endPage) {
    reasons.push(`plan ends at page ${lastEnd}, leaving pages ${lastEnd + 1}-${chapter.endPage} uncovered`);
  }

  const assigned = assignItems(plan, items);
  blocks.forEach((block, index) => {
    const questionCount = assigned.blocks[index]?.itemIds.length ?? 0;
    if (questionCount === 0 && !block.readOnly) {
      reasons.push(`block ${index + 1} has no questions and is not marked read-only`);
    }
  });

  return reasons.length === 0 ? { ok: true, plan } : { ok: false, reasons };
}

/**
 * Assigns each item to the block that holds its lowest cited page. A
 * `relacionar` item whose cited pages span more than one block goes to the
 * closing step instead.
 */
export function assignItems(
  plan: ReadingPlan,
  items: readonly PlanItem[],
): { blocks: AssignedBlock[]; closingItemIds: string[] } {
  const blocks: AssignedBlock[] = plan.blocks.map((block, index) => ({
    ...block,
    index,
    itemIds: [],
  }));
  const closingItemIds: string[] = [];

  for (const item of items) {
    const pages = item.citations
      .map((citation) => citationPage(citation.blockId))
      .filter((page): page is number => page !== null);
    const blockIndexes = new Set<number>();
    for (const page of pages) {
      const blockIndex = blocks.findIndex((block) => page >= block.startPage && page <= block.endPage);
      if (blockIndex !== -1) blockIndexes.add(blockIndex);
    }
    if (item.category === "relacionar" && blockIndexes.size > 1) {
      closingItemIds.push(item.itemId);
      continue;
    }

    const lowest = pages.length === 0 ? null : Math.min(...pages);
    if (lowest === null) continue;
    const blockIndex = blocks.findIndex((block) => lowest >= block.startPage && lowest <= block.endPage);
    if (blockIndex === -1) continue;
    blocks[blockIndex]?.itemIds.push(item.itemId);
  }

  return { blocks, closingItemIds };
}
