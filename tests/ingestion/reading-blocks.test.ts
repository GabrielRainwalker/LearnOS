/**
 * S-244 — reading blocks: automatic plan, validation, item assignment and
 * section titles (ADR-022 §2).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  assignItems,
  autoPlan,
  BLOCK_MAX_ITEMS_AUTO,
  BLOCK_MAX_PAGES_AUTO,
  type PlanItem,
  type ReadingPlan,
  validatePlan,
} from "../../src/ingestion/reading-blocks.ts";

const CHAPTER = { startPage: 10, endPage: 30 };

function item(
  itemId: string,
  page: number | null,
  category: PlanItem["category"] = "reconhecer",
  extraPages: number[] = [],
): PlanItem {
  const citations =
    page === null
      ? [{ blockId: "not-a-page" }]
      : [page, ...extraPages].map((cited, index) => ({ blockId: `p${cited}-${index + 1}` }));
  if (page === null && extraPages.length > 0) {
    for (const cited of extraPages) citations.push({ blockId: `p${cited}-${citations.length + 1}` });
  }
  return { itemId, category, citations };
}

describe("S-244 — reading blocks", () => {
  it("the automatic plan tiles the chapter with no gap", () => {
    const items = [
      item("a", 10),
      item("b", 15),
      item("c", 18),
      item("d", 22),
      item("e", 27),
      item("f", 30),
      item("g", 25),
    ];
    const plan = autoPlan(CHAPTER, items, new Map());

    assert.ok(plan.blocks.length >= 2);
    assert.equal(plan.blocks[0]?.startPage, CHAPTER.startPage);
    for (let index = 0; index < plan.blocks.length - 1; index++) {
      const block = plan.blocks[index];
      const next = plan.blocks[index + 1];
      assert.ok(block && next);
      assert.equal(next.startPage, block.endPage + 1, "each block starts right after the previous one");
    }
    assert.equal(plan.blocks.at(-1)?.endPage, CHAPTER.endPage);
    assert.equal(validatePlan(CHAPTER, plan, items).ok, true);
  });

  it("an automatic block spans at most 8 pages and holds at most 4 items", () => {
    const items = Array.from({ length: 12 }, (_, index) => item(`i${index}`, 10 + index));
    const plan = autoPlan(CHAPTER, items, new Map());
    const assignment = assignItems(plan, items);

    for (const block of plan.blocks) {
      assert.ok(
        block.endPage - block.startPage + 1 <= BLOCK_MAX_PAGES_AUTO,
        `block ${block.startPage}-${block.endPage} spans at most ${BLOCK_MAX_PAGES_AUTO} pages`,
      );
    }
    for (const block of assignment.blocks) {
      assert.ok(
        block.itemIds.length <= BLOCK_MAX_ITEMS_AUTO,
        `block ${block.index} holds at most ${BLOCK_MAX_ITEMS_AUTO} items, got ${block.itemIds.length}`,
      );
    }
    for (const entry of items) {
      assert.ok(
        assignment.blocks.some((block) => block.itemIds.includes(entry.itemId)),
        `${entry.itemId} is assigned to a block`,
      );
    }
  });

  it("a chapter with no items is split into read-only blocks", () => {
    const plan = autoPlan(CHAPTER, [], new Map());
    assert.ok(plan.blocks.length > 0);
    assert.equal(plan.blocks[0]?.startPage, CHAPTER.startPage);
    assert.equal(plan.blocks.at(-1)?.endPage, CHAPTER.endPage);
    for (const block of plan.blocks) {
      assert.equal(block.readOnly, true);
      assert.ok(block.endPage - block.startPage + 1 <= 6, "one read-only block per 6 pages");
    }
    assert.equal(validatePlan(CHAPTER, plan, []).ok, true);
  });

  it("validatePlan refuses gaps, overlaps, pages outside the chapter, blocks over 12 pages and question-less blocks not marked read-only", () => {
    const items = [item("a", 10), item("b", 20), item("c", 25)];
    const valid: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 18, title: null, readOnly: false },
        { startPage: 19, endPage: 30, title: null, readOnly: false },
      ],
    };
    assert.equal(validatePlan(CHAPTER, valid, items).ok, true);

    const gap: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 15, title: null, readOnly: false },
        { startPage: 17, endPage: 30, title: null, readOnly: false },
      ],
    };
    assert.equal(validatePlan(CHAPTER, gap, items).ok, false);

    const overlap: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 20, title: null, readOnly: false },
        { startPage: 20, endPage: 30, title: null, readOnly: false },
      ],
    };
    assert.equal(validatePlan(CHAPTER, overlap, items).ok, false);

    const outside: ReadingPlan = {
      blocks: [
        { startPage: 9, endPage: 20, title: null, readOnly: false },
        { startPage: 21, endPage: 31, title: null, readOnly: false },
      ],
    };
    assert.equal(validatePlan(CHAPTER, outside, items).ok, false);

    const tooLong: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 22, title: null, readOnly: false },
        { startPage: 23, endPage: 30, title: null, readOnly: false },
      ],
    };
    assert.equal(validatePlan(CHAPTER, tooLong, items).ok, false);

    const withoutQuestion: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 14, title: null, readOnly: false },
        { startPage: 15, endPage: 24, title: null, readOnly: false },
        { startPage: 25, endPage: 30, title: null, readOnly: true },
      ],
    };
    const refused = validatePlan(CHAPTER, withoutQuestion, [item("a", 10)]);
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.reasons.join(" "), /read-only/i);

    const readOnlyOk: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 14, title: null, readOnly: false },
        { startPage: 15, endPage: 24, title: null, readOnly: true },
        { startPage: 25, endPage: 30, title: null, readOnly: true },
      ],
    };
    assert.equal(validatePlan(CHAPTER, readOnlyOk, [item("a", 10)]).ok, true);
  });

  it("assignItems sends cross-block relacionar items to the closing step", () => {
    const plan: ReadingPlan = {
      blocks: [
        { startPage: 10, endPage: 19, title: null, readOnly: false },
        { startPage: 20, endPage: 30, title: null, readOnly: false },
      ],
    };
    const items: PlanItem[] = [
      item("first", 12),
      item("second", 24),
      item("bridge", 12, "relacionar", [24]),
      item("local", 12, "relacionar", [15]),
      item("uncited", null),
    ];
    const assigned = assignItems(plan, items);

    assert.deepEqual(assigned.blocks[0]?.itemIds, ["first", "local"]);
    assert.deepEqual(assigned.blocks[1]?.itemIds, ["second"]);
    assert.deepEqual(assigned.closingItemIds, ["bridge"]);
    assert.deepEqual(
      assigned.blocks.map((block) => block.index),
      [0, 1],
    );
    assert.equal(
      assigned.blocks.some((block) => block.itemIds.includes("uncited")),
      false,
      "an uncited item belongs to no block",
    );
  });

  it("the title comes from a section-heading line, otherwise null", () => {
    const lines = new Map<number, string>([
      [10, "Introdução ao capítulo"],
      [12, "1.2 Estrutura cúbica"],
      [20, "2 Sem subseção"],
      [25, "2.3.1 Detalhe"],
    ]);
    const headingChapter = { startPage: 10, endPage: 25 };
    const plan = autoPlan(headingChapter, [item("a", 10), item("b", 25)], lines);
    assert.ok(plan.blocks.length >= 1);
    assert.equal(plan.blocks[0]?.startPage, 10);
    assert.equal(plan.blocks[0]?.title, "1.2 Estrutura cúbica");
    assert.equal(plan.blocks.at(-1)?.title, "2.3.1 Detalhe");

    const noHeading = autoPlan(headingChapter, [item("a", 10)], new Map([[10, "Apenas texto corrido."]]));
    assert.equal(noHeading.blocks[0]?.title, null);
  });
});
