/**
 * S-247 — coverage per page range: every span of up to 6 pages with text must
 * hold at least one kept item. Pure rules, no model and no store.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { uncoveredSpans } from "../../src/ingestion/reading-items.ts";

function item(page: number): { citations: { blockId: string }[] } {
  return { citations: [{ blockId: `p${page}-1` }] };
}

describe("S-247 — uncovered spans", () => {
  it("a 6-page span with text and no cited item is uncovered", () => {
    const chapter = { startPage: 1, endPage: 6 };
    const textPages = [1, 2, 3, 4, 5, 6];

    assert.deepEqual(uncoveredSpans(chapter, [], textPages), [{ startPage: 1, endPage: 6 }]);
    assert.deepEqual(uncoveredSpans(chapter, [item(3)], textPages), []);
  });

  it("pages without text never make a span uncovered", () => {
    const chapter = { startPage: 1, endPage: 12 };
    const textPages = [1, 2];

    assert.deepEqual(
      uncoveredSpans(chapter, [item(1)], textPages),
      [],
      "the second 6-page chunk has no text, so it is not a coverage gap",
    );
    assert.deepEqual(uncoveredSpans(chapter, [item(1)], []), [], "a chapter with no text has no uncovered span");
  });
});
