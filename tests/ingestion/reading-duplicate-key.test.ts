/**
 * S-184 — a chapter's items must ask different things.
 *
 * Generation discards a candidate whose normalized key repeats one already in
 * the same category (`duplicate_key`). At study time the Vary isomorph must not
 * carry the key of the item just answered: repeating it fills no slot.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Target } from "../../src/core/types.ts";
import { duplicateKeyProblem, type GeneratedItem, normalizeReadingKey } from "../../src/ingestion/reading-items.ts";
import {
  READING_ID,
  READING_VERSION,
  type ReadingCategory,
  type ReadingKey,
  type ReadingResolver,
  setReadingResolver,
  varyItem,
} from "../../src/packs/reading/index.ts";

const SOURCE = "livro";

function item(category: ReadingCategory, key: ReadingKey, prompt = "Qual é a resposta?"): GeneratedItem {
  return {
    kind: key.kind,
    category,
    prompt,
    key,
    citations: [{ blockId: "p11-1", quote: "A clorofila capta a luz." }],
  };
}

function shortKey(answer: string): ReadingKey {
  return { kind: "short", answer };
}

describe("S-184 — duplicate keys", () => {
  it("an item with the same key as an existing one is discarded as duplicate_key", () => {
    const existing = [item("reconhecer", shortKey("clorofila"), "Qual pigmento capta a luz?")];

    assert.equal(
      duplicateKeyProblem(item("reconhecer", shortKey("CLOROFILA"), "Que pigmento absorve a luz?"), existing),
      "duplicate_key",
      "case and accents do not hide a repeated key",
    );
    assert.equal(
      duplicateKeyProblem(item("reconhecer", shortKey("glicose"), "Qual açúcar a planta produz?"), existing),
      null,
      "a different answer is a different key",
    );
    assert.equal(
      duplicateKeyProblem(item("aplicar", shortKey("clorofila"), "Use o pigmento num experimento."), existing),
      null,
      "the same answer in another category is another target",
    );

    const choices = [
      item("aplicar", { kind: "multiple_choice", answer: "Fotossíntese" }, "Qual processo transforma luz?"),
    ];
    assert.equal(
      duplicateKeyProblem(
        item("aplicar", { kind: "multiple_choice", answer: "fotossintese" }, "O que converte luz em energia?"),
        choices,
      ),
      "duplicate_key",
    );
    assert.equal(normalizeReadingKey(shortKey("Clorofila")), normalizeReadingKey(shortKey("clorofila")));
  });

  it("the Vary isomorph never has the key of the item just answered", () => {
    const keys: Record<string, ReadingKey> = {
      "item-clorofila": shortKey("clorofila"),
      "item-clorofila-2": shortKey("clorofila"),
      "item-glicose": shortKey("glicose"),
    };
    const pool = ["item-clorofila", "item-clorofila-2", "item-glicose"];
    const resolver: ReadingResolver = {
      key: (itemId) => keys[itemId] ?? null,
      pool: () => pool,
      prompt: (itemId) => ({ text: itemId }),
    };
    setReadingResolver(resolver);

    const base = target("item-clorofila").publicParameters;
    for (const seed of [0, 1, 2, 7]) {
      const varied = varyItem(base, seed);
      assert.equal(
        varied.publicParameters["itemId"],
        "item-glicose",
        "the only item with a different key is the only possible isomorph",
      );
    }

    // The pool has no item with a different key: the summary says so instead of
    // pretending a repetition is a new item; the bound item is the current one.
    const onlyRepeats = ["item-clorofila", "item-clorofila-2"];
    setReadingResolver({ ...resolver, pool: () => onlyRepeats });
    const exhausted = varyItem(base, 0);
    assert.equal(exhausted.publicParameters["itemId"], "item-clorofila");
    assert.match(exhausted.summary, /chave diferente|aguard/i);
  });
});

function target(itemId: string): Target {
  return {
    targetId: `${SOURCE}-cap1-reconhecer`,
    statement: "Reconhecer os conceitos do capítulo 1.",
    domainId: READING_ID,
    domainVersion: READING_VERSION,
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE, chapterOrd: 1, category: "reconhecer", itemId },
  };
}

afterEach(() => setReadingResolver(null));
