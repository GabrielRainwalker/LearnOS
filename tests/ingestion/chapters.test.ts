/**
 * S-137 — chapter rules: validation, manual specs, the printed→PDF offset and
 * the top-level outline parse. Pure: no Poppler, no model, no database.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type Chapter,
  chaptersFromOutline,
  chaptersFromToc,
  pageOffset,
  parseChapterProposal,
  parseChapterSpec,
  parseOutlineXml,
  validateChapters,
} from "../../src/ingestion/chapters.ts";

function chapter(overrides: Partial<Chapter> = {}): Chapter {
  return { ord: 1, title: "Introdução", startPage: 1, endPage: 10, origin: "manual", ...overrides };
}

describe("S-137 chapters", () => {
  it("validateChapters rejects overlaps, empty titles and pages beyond the document", () => {
    const valid: Chapter[] = [
      chapter({ ord: 1, startPage: 1, endPage: 10 }),
      chapter({ ord: 2, title: "Estruturas", startPage: 11, endPage: 20 }),
    ];
    assert.deepEqual(validateChapters(valid, 20), []);

    // Gaps are allowed: page 11 belongs to no chapter.
    assert.deepEqual(
      validateChapters([chapter({ ord: 1, endPage: 10 }), chapter({ ord: 2, startPage: 11, endPage: 20 })], 30),
      [],
    );

    const overlap = validateChapters(
      [chapter({ ord: 1, startPage: 1, endPage: 12 }), chapter({ ord: 2, startPage: 12, endPage: 20 })],
      20,
    );
    assert.ok(overlap.length > 0, "the overlapping list has problems");
    assert.match(overlap.join("\n"), /overlaps/);

    const emptyTitle = validateChapters([chapter({ title: "   " })], 20);
    assert.ok(emptyTitle.length > 0, "an empty title is refused");
    assert.match(emptyTitle.join("\n"), /title is empty/);

    const beyond = validateChapters([chapter({ startPage: 15, endPage: 21 })], 20);
    assert.ok(beyond.length > 0, "a page past the last one is refused");
    assert.match(beyond.join("\n"), /beyond the 20-page document/);

    const outOfOrder = validateChapters([chapter({ ord: 2 })], 20);
    assert.ok(outOfOrder.length > 0, "ord must follow the list position");
  });

  it("parseChapterSpec reads 'n|título|a-b' and rejects malformed specs", () => {
    assert.deepEqual(parseChapterSpec("1|Introdução|1-18"), {
      ord: 1,
      title: "Introdução",
      startPage: 1,
      endPage: 18,
    });
    assert.deepEqual(parseChapterSpec(" 2 | Estruturas cristalinas | 19 - 54 "), {
      ord: 2,
      title: "Estruturas cristalinas",
      startPage: 19,
      endPage: 54,
    });

    for (const malformed of [
      "",
      "1|Introdução",
      "1|Introdução|1-18|extra",
      "x|Introdução|1-18",
      "0|Introdução|1-18",
      "1||1-18",
      "1|Introdução|18-1",
      "1|Introdução|0-18",
      "1|Introdução|1..18",
    ]) {
      assert.equal(parseChapterSpec(malformed), null, `'${malformed}' is malformed`);
    }
  });

  it("pageOffset finds the shift between printed and PDF page numbers", () => {
    const pageTexts = [
      "Sumário\nIntrodução .... 1\nEstruturas .... 2",
      "Introdução ao estudo das redes",
      "As estruturas cristalinas e suas células",
      "Apêndice",
    ];
    const entries = [
      { title: "Introdução", printedPage: 1 },
      { title: "Estruturas", printedPage: 2 },
    ];
    assert.equal(pageOffset(entries, pageTexts), 1, "printed 1 is PDF page 2");

    assert.equal(
      pageOffset(
        [
          { title: "Introdução", printedPage: 7 },
          { title: "Estruturas", printedPage: 8 },
        ],
        pageTexts,
      ),
      -5,
    );
    assert.equal(pageOffset([{ title: "Inexistente", printedPage: 1 }], pageTexts), null);
    assert.equal(pageOffset([], pageTexts), null);
  });

  it("parseOutlineXml reads top-level items and ignores sub-chapters", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<pdf2xml producer="poppler" version="22.12.0">',
      '<page number="1"><text>Capa &amp; sumário</text></page>',
      "<outline>",
      '<item page="2">Introdução</item>',
      "<outline>",
      '<item page="7">Subseção</item>',
      "</outline>",
      '<item page="9">A &lt;estrutura&gt; cúbica</item>',
      "</outline>",
      "</pdf2xml>",
    ].join("\n");

    assert.deepEqual(parseOutlineXml(xml), [
      { title: "Introdução", page: 2 },
      { title: "A <estrutura> cúbica", page: 9 },
    ]);
    assert.deepEqual(parseOutlineXml('<pdf2xml><page number="1"/></pdf2xml>'), []);
  });

  it("chaptersFromOutline and chaptersFromToc close each chapter on the next one's previous page", () => {
    assert.deepEqual(
      chaptersFromOutline(
        [
          { title: "Introdução", page: 2 },
          { title: "Estruturas", page: 5 },
        ],
        9,
      ),
      [
        { ord: 1, title: "Introdução", startPage: 2, endPage: 4, origin: "outline" },
        { ord: 2, title: "Estruturas", startPage: 5, endPage: 9, origin: "outline" },
      ],
    );

    assert.deepEqual(
      chaptersFromToc(
        [
          { title: "Introdução", printedPage: 1 },
          { title: "Estruturas", printedPage: 20 },
        ],
        4,
        30,
      ),
      [
        { ord: 1, title: "Introdução", startPage: 5, endPage: 23, origin: "ai" },
        { ord: 2, title: "Estruturas", startPage: 24, endPage: 30, origin: "ai" },
      ],
    );
  });

  it("parseChapterProposal keeps well-formed entries and drops the rest", () => {
    const answer = [
      "```json",
      JSON.stringify({
        chapters: [
          { title: "Introdução", printedPage: 1 },
          { title: "", printedPage: 2 },
          { title: "Estruturas", printedPage: "3" },
          { title: "Quebrado", printedPage: -1 },
        ],
      }),
      "```",
    ].join("\n");
    assert.deepEqual(parseChapterProposal(answer), [
      { title: "Introdução", printedPage: 1 },
      { title: "Estruturas", printedPage: 3 },
    ]);
    assert.deepEqual(parseChapterProposal("sem json"), []);
  });
});
