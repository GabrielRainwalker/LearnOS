/**
 * S-59 — pure mapping from `pdftotext` output to verbatim blocks.
 * No filesystem, no Poppler: the shape of the corpus is decided here.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pagesToBlocks, splitPages } from "../../src/ingestion/pdf-text.ts";

describe("S-59 pdf-text", () => {
  it("splitPages maps the n-th form-feed chunk to page n", () => {
    assert.deepEqual(splitPages("primeira página\n\fsegunda página\n\f"), ["primeira página\n", "segunda página\n"]);
    assert.deepEqual(splitPages("um\f\ftres\f"), ["um", "", "tres"]);
    assert.deepEqual(splitPages(""), []);
  });

  it("pagesToBlocks keeps paragraph text verbatim with locator p. N, §k", () => {
    const pages = ["Rede cúbica.\n1/d² = (h² + k² + l²)/a².   \n\n\nLei de Bragg: 2d sen θ = λ.\n", "Outra página.\n"];
    const { blocks, pagesWithoutText } = pagesToBlocks(pages);

    assert.deepEqual(pagesWithoutText, []);
    assert.deepEqual(blocks, [
      {
        blockId: "p1-1",
        locator: "p. 1, §1",
        verbatim: "Rede cúbica.\n1/d² = (h² + k² + l²)/a².",
        extractionConfidence: "medium",
      },
      {
        blockId: "p1-2",
        locator: "p. 1, §2",
        verbatim: "Lei de Bragg: 2d sen θ = λ.",
        extractionConfidence: "medium",
      },
      {
        blockId: "p2-1",
        locator: "p. 2, §1",
        verbatim: "Outra página.",
        extractionConfidence: "medium",
      },
    ]);
  });

  it("pages without text produce no block and are reported", () => {
    const { blocks, pagesWithoutText } = pagesToBlocks(["", "  \n\t\n", "Texto final.\n"]);

    assert.deepEqual(
      blocks.map((block) => ({ blockId: block.blockId, locator: block.locator })),
      [{ blockId: "p3-1", locator: "p. 3, §1" }],
    );
    assert.deepEqual(pagesWithoutText, [1, 2]);
  });
});
