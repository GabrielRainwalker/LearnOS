/**
 * S-139 — the pure half of `/library items`: citation checks, the give-away
 * check and the chapter targets. No model, no store, no Pi.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Chapter } from "../../src/ingestion/chapters.ts";
import { chapterTargets, citationsValid, type GeneratedItem, givesAway } from "../../src/ingestion/reading-items.ts";

function chapter(overrides: Partial<Chapter> = {}): Chapter {
  return { ord: 2, title: "Estruturas", startPage: 10, endPage: 20, origin: "manual", ...overrides };
}

function item(overrides: Partial<GeneratedItem> = {}): GeneratedItem {
  return {
    kind: "short",
    category: "reconhecer",
    prompt: "Qual pigmento capta a luz?",
    key: { kind: "short", answer: "clorofila" },
    citations: [{ blockId: "b1", quote: "A clorofila capta a luz." }],
    ...overrides,
  };
}

const BLOCKS = [
  { blockId: "b1", page: 12, text: "A clorofila capta a luz.\nA fotossíntese converte luz em energia química." },
  { blockId: "outside", page: 25, text: "A clorofila capta a luz." },
];

describe("S-139 reading items", () => {
  it("a quote that is not verbatim in a chapter block is invalid", () => {
    assert.equal(citationsValid(item(), BLOCKS, chapter()), true);

    // Whitespace is normalized, so a PDF line break inside the quote is fine.
    assert.equal(
      citationsValid(
        item({ citations: [{ blockId: "b1", quote: "A clorofila capta a luz.   A fotossíntese converte" }] }),
        BLOCKS,
        chapter(),
      ),
      true,
    );

    assert.equal(
      citationsValid(
        item({ citations: [{ blockId: "b1", quote: "A clorofila transforma a luz em energia." }] }),
        BLOCKS,
        chapter(),
      ),
      false,
      "a paraphrase is not a verbatim quote",
    );
    assert.equal(
      citationsValid(
        item({ citations: [{ blockId: "missing", quote: "A clorofila capta a luz." }] }),
        BLOCKS,
        chapter(),
      ),
      false,
      "an unknown block is not a citation",
    );
    assert.equal(
      citationsValid(item({ citations: [] }), BLOCKS, chapter()),
      false,
      "an item with no citation is never valid",
    );
  });

  it("a block outside the chapter's pages is invalid", () => {
    const outside = item({ citations: [{ blockId: "outside", quote: "A clorofila capta a luz." }] });
    assert.equal(citationsValid(outside, BLOCKS, chapter()), false);

    assert.equal(citationsValid(outside, BLOCKS, chapter({ startPage: 21, endPage: 30 })), true);
  });

  it("an item whose prompt contains the answer is a give-away", () => {
    assert.equal(givesAway(item({ prompt: "A clorofila é o pigmento. Qual pigmento capta a luz?" })), true);
    assert.equal(givesAway(item({ prompt: "Qual pigmento capta a luz?" })), false);

    const multipleChoice = item({
      kind: "multiple_choice",
      prompt: "A fotossíntese ocorre no cloroplasto. Qual processo transforma luz em energia química?",
      options: ["Respiração", "Fotossíntese", "Digestão", "Fermentação", "Osmose"],
      key: { kind: "multiple_choice", answer: "Fotossíntese" },
    });
    assert.equal(givesAway(multipleChoice), true, "a prompt repeating the correct option gives it away");

    // "Verdadeiro ou falso" in the instruction must not flag every true/false item.
    assert.equal(
      givesAway(
        item({
          kind: "true_false",
          prompt: "Verdadeiro ou falso: a clorofila capta a luz.",
          key: { kind: "true_false", answer: true },
        }),
      ),
      false,
    );
  });

  it("chapterTargets creates one target per category with at least two items and links the previous chapter", () => {
    const kept: GeneratedItem[] = [
      item({ category: "reconhecer" }),
      item({ prompt: "O que a clorofila absorve?", category: "reconhecer" }),
      item({ prompt: "Que pigmento usar num experimento de luz azul?", category: "aplicar" }),
      item({ prompt: "Como prever a taxa de fotossíntese com pouca luz?", category: "aplicar" }),
      item({ prompt: "Ligue pigmento e comprimento de onda.", category: "relacionar" }),
    ];

    const targets = chapterTargets("livro", "Biologia Geral", chapter(), kept, [
      "livro-cap1-reconhecer",
      "livro-cap1-aplicar",
    ]);

    assert.deepEqual(
      targets.map((target) => target.targetId),
      ["livro-cap2-reconhecer", "livro-cap2-aplicar"],
      "only categories with at least two items become targets",
    );
    assert.equal(targets[0]?.statement, "Reconhecer os conceitos do capítulo 2: Estruturas");
    assert.equal(targets[1]?.statement, "Aplicar os conceitos do capítulo 2: Estruturas");

    for (const target of targets) {
      assert.equal(target.domainId, "reading.generic");
      assert.equal(target.retention, "fluente");
      assert.deepEqual(target.requiredSlots, ["closed_production", "new_item_execution", "later_retrieval"]);
      assert.deepEqual(target.hiddenCues, []);
      assert.deepEqual(target.sourceIds, ["livro"]);
      assert.equal(target.discipline, "Biologia Geral");
      assert.equal(target.publicParameters["sourceId"], "livro");
      assert.equal(target.publicParameters["chapterOrd"], 2);
      assert.equal(target.publicParameters["itemId"], `${target.targetId}-1`);
    }
    assert.deepEqual(targets[0]?.deps, ["livro-cap1-reconhecer"]);
    assert.deepEqual(targets[1]?.deps, ["livro-cap1-aplicar"]);

    const first = chapterTargets("livro", "Biologia Geral", chapter({ ord: 1, startPage: 1, endPage: 9 }), kept, []);
    assert.equal(first[0]?.deps, undefined, "the first chapter has no previous target");
  });
});
