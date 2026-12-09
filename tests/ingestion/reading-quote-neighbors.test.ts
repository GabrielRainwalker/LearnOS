/**
 * S-185 — a quote is valid when it is found in its cited block or in the
 * concatenation of that block and its neighbours on the same page, in reading
 * order. The S-182 normalization applies to both sides.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Chapter } from "../../src/ingestion/chapters.ts";
import { citationProblem, citationsValid, type GeneratedItem } from "../../src/ingestion/reading-items.ts";

function chapter(overrides: Partial<Chapter> = {}): Chapter {
  return { ord: 5, title: "Difusão", startPage: 1, endPage: 10, origin: "manual", ...overrides };
}

function item(quote: string, blockId: string): GeneratedItem {
  return {
    kind: "short",
    category: "reconhecer",
    prompt: "Como se denomina a difusão de impurezas?",
    key: { kind: "short", answer: "interdifusão" },
    citations: [{ blockId, quote }],
  };
}

describe("S-185 — quotes that cross a block boundary", () => {
  it("a quote that crosses into the next block on the same page matches", () => {
    const blocks = [
      {
        blockId: "p2-1",
        page: 2,
        text: "Quando o átomo de soluto ocupa um sítio intersticial, o processo é denominado interdifusão,",
      },
      {
        blockId: "p2-2",
        page: 2,
        text: "ou difusão de impurezas, e depende da temperatura.",
      },
    ];

    const crossing = item("é denominado interdifusão, ou difusão de impurezas", "p2-1");
    assert.equal(citationsValid(crossing, blocks, chapter()), true);
    assert.equal(citationProblem(crossing, blocks, chapter()), null);
  });

  it("a quote found on another page still fails", () => {
    const blocks = [
      {
        blockId: "p2-1",
        page: 2,
        text: "Quando o átomo de soluto ocupa um sítio intersticial, o processo é denominado interdifusão,",
      },
      {
        blockId: "p3-1",
        page: 3,
        text: "ou difusão de impurezas, e depende da temperatura.",
      },
    ];

    const acrossPages = item("é denominado interdifusão, ou difusão de impurezas", "p2-1");
    assert.equal(citationsValid(acrossPages, blocks, chapter()), false);
    const problem = citationProblem(acrossPages, blocks, chapter());
    assert.ok(problem !== null);
    assert.match(problem, /citação não encontrada/);
  });
});
