/**
 * S-138 — `reading.generic`: a deterministic verifier over harness-held keys.
 *
 * The resolver here is in-memory; the store-backed one is exercised by
 * tests/state/reading-items.test.ts and tests/runtime/reading-contest-runtime.test.ts.
 * The catalog and every target carry only the item id, never a key.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import {
  parseSubmission,
  READING_ID,
  READING_VERSION,
  type ReadingCategory,
  type ReadingKey,
  type ReadingResolver,
  readingPack,
  setReadingResolver,
  varyItem,
} from "../../src/packs/reading/index.ts";
import { getPack, registeredPacks } from "../../src/packs/registry.ts";

const SOURCE = "livro-intro";

interface FixtureItem {
  itemId: string;
  chapterOrd: number;
  category: ReadingCategory;
  prompt: string;
  options?: string[];
  key: ReadingKey;
}

const ITEMS: readonly FixtureItem[] = [
  {
    itemId: "item-mc",
    chapterOrd: 1,
    category: "reconhecer",
    prompt: "Qual processo transforma luz em energia química?",
    options: ["Respiração", "Fotossíntese", "Digestão"],
    key: { kind: "multiple_choice", answer: "Fotossíntese" },
  },
  {
    itemId: "item-tf",
    chapterOrd: 1,
    category: "reconhecer",
    prompt: "A fotossíntese libera oxigênio.",
    key: { kind: "true_false", answer: true },
  },
  {
    itemId: "item-short",
    chapterOrd: 1,
    category: "reconhecer",
    prompt: "Nomeie o pigmento que capta a luz.",
    key: { kind: "short", answer: "clorofila", accepted: ["chlorophyll"] },
  },
  {
    itemId: "item-numeric",
    chapterOrd: 1,
    category: "aplicar",
    prompt: "Com g = 9,81 m/s², qual a aceleração de queda livre em m/s²?",
    key: { kind: "numeric", answer: 9.81, tolerance: 0.05 },
  },
  {
    itemId: "item-outro-cap",
    chapterOrd: 2,
    category: "reconhecer",
    prompt: "Qual organela produz ATP?",
    key: { kind: "short", answer: "mitocôndria" },
  },
];

function fixture(itemId: string): FixtureItem {
  const item = ITEMS.find((candidate) => candidate.itemId === itemId);
  assert.ok(item, `fixture '${itemId}' exists`);
  return item;
}

const resolver: ReadingResolver = {
  key(itemId) {
    return ITEMS.find((item) => item.itemId === itemId)?.key ?? null;
  },
  pool(sourceId, chapterOrd, category) {
    if (sourceId !== SOURCE) return [];
    return ITEMS.filter((item) => item.chapterOrd === chapterOrd && item.category === category).map(
      (item) => item.itemId,
    );
  },
  prompt(itemId) {
    const item = ITEMS.find((candidate) => candidate.itemId === itemId);
    if (!item) return null;
    return item.options === undefined ? { text: item.prompt } : { text: item.prompt, options: item.options };
  },
};

function target(itemId: string, chapterOrd = 1, category: ReadingCategory = "reconhecer"): Target {
  return {
    targetId: `${SOURCE}-cap${chapterOrd}-${category}`,
    statement: "Responder, com a fonte fechada, ao item do capítulo.",
    domainId: READING_ID,
    domainVersion: READING_VERSION,
    retention: "fluente",
    requiredSlots: readingPack.defaultSlots("fluente"),
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE, chapterOrd, category, itemId },
  };
}

function verify(itemId: string, written: string): boolean {
  const parsed = parseSubmission(written);
  assert.equal(parsed.formatError, null, `'${written}' is an answer`);
  return readingPack.verify(target(itemId), parsed.values).ok;
}

beforeEach(() => setReadingResolver(resolver));
afterEach(() => setReadingResolver(null));

describe("S-138 — reading.generic pack", () => {
  it("verify accepts the key and rejects another answer for each kind", () => {
    // multiple choice: the letter of the correct option, or its text.
    assert.equal(verify("item-mc", "b"), true);
    assert.equal(verify("item-mc", "(B)"), true);
    assert.equal(verify("item-mc", "Fotossíntese"), true);
    assert.equal(verify("item-mc", "a"), false, "another letter is wrong");
    assert.equal(verify("item-mc", "Respiração"), false, "another option is wrong");

    // true/false: v/f, verdadeiro/falso, true/false.
    for (const right of ["v", "V", "verdadeiro", "Verdadeiro.", "true", "TRUE"]) {
      assert.equal(verify("item-tf", right), true, `'${right}' should verify`);
    }
    for (const wrong of ["f", "falso", "false", "talvez"]) {
      assert.equal(verify("item-tf", wrong), false, `'${wrong}' must not verify`);
    }

    // short exact answer.
    assert.equal(verify("item-short", "clorofila"), true);
    assert.equal(verify("item-short", "clorofila"), true);
    assert.equal(verify("item-short", "clorofila."), false, "the comparison is exact, not fuzzy");
    assert.equal(verify("item-short", "hemoglobina"), false);

    // numeric with tolerance.
    assert.equal(verify("item-numeric", "9.81"), true);
    assert.equal(verify("item-numeric", "9.84"), true, "inside the 0.05 tolerance");
    assert.equal(verify("item-numeric", "9.9"), false, "outside the tolerance");
  });

  it("short answers ignore case and accents and accept listed forms", () => {
    for (const written of ["clorofila", "CLOROFILA", "  Clorofila  ", "clorófila", "clorofila "]) {
      assert.equal(verify("item-short", written), true, `'${written}' should verify`);
    }
    assert.equal(verify("item-short", "chlorophyll"), true, "a listed form verifies");
    assert.equal(verify("item-short", "Chlorophyl"), false, "a near miss does not");

    // The accent-insensitive rule applies to multiple-choice option texts too.
    assert.equal(verify("item-mc", "FOTOSSINTESE"), true);
  });

  it("numeric answers use the tolerance and accept a comma decimal", () => {
    assert.equal(verify("item-numeric", "9,81"), true, "a comma decimal works");
    assert.equal(verify("item-numeric", " 9,81 "), true);
    assert.equal(verify("item-numeric", "9.86"), true, "0.05 from the key is inside the tolerance");
    assert.equal(verify("item-numeric", "9.87"), false, "0.06 from the key is outside the tolerance");
    assert.equal(verify("item-numeric", "nove"), false, "a non-number never verifies");
  });

  it("without a resolver or for a retired item verify never passes", () => {
    setReadingResolver(null);
    const noResolver = readingPack.verify(target("item-mc"), parseSubmission("b").values);
    assert.equal(noResolver.ok, false);
    assert.deepEqual(noResolver.failedFields, ["item indisponível"]);

    // The store-backed resolver answers null for a retired item.
    setReadingResolver({ ...resolver, key: () => null });
    const retired = readingPack.verify(target("item-mc"), parseSubmission("b").values);
    assert.equal(retired.ok, false);
    assert.deepEqual(retired.failedFields, ["item indisponível"]);

    // An item id the resolver does not know (and the retired item) yield no pool.
    setReadingResolver(resolver);
    const unknown = readingPack.verify(target("item-unknown"), parseSubmission("b").values);
    assert.equal(unknown.ok, false);

    assert.deepEqual(
      parseSubmission("   ").formatError,
      "no answer found",
      "an empty production is a format error, not a wrong answer",
    );
  });

  it("the target and catalog contain no key", () => {
    const catalogUrl = new URL("../../src/packs/reading/catalog.json", import.meta.url);
    const catalog = JSON.parse(readFileSync(catalogUrl, "utf8")) as {
      packId: string;
      version: string;
      targets: unknown[];
      courses: unknown[];
    };
    assert.equal(catalog.packId, READING_ID);
    assert.equal(catalog.version, READING_VERSION);
    assert.deepEqual(catalog.targets, [], "targets come from overlays (S-139)");
    assert.deepEqual(catalog.courses, []);

    assert.equal(getPack(READING_ID).version, READING_VERSION);
    assert.ok(
      registeredPacks().some((pack) => pack.id === READING_ID),
      "the pack is registered and its catalog is enumerated",
    );

    // Nothing tutor-visible carries the key: the target has ids and no answers.
    for (const item of ITEMS) {
      const visible = JSON.stringify(target(item.itemId, item.chapterOrd, item.category));
      for (const secret of [String(item.key.answer), ...(item.key.accepted ?? [])]) {
        assert.equal(
          visible.includes(secret),
          false,
          `target for '${item.itemId}' must not contain the key '${secret}'`,
        );
        assert.equal(JSON.stringify(catalog).includes(secret), false, `catalog must not contain '${secret}'`);
      }
    }

    assert.deepEqual(
      readingPack.defaultSlots("fluente"),
      ["closed_production", "new_item_execution", "later_retrieval"],
      "core slot kinds only",
    );
    assert.deepEqual(readingPack.defaultSlots("consultar"), ["closed_production"]);
    assert.deepEqual(readingPack.defaultSlots("descartar"), []);
    assert.equal(readingPack.id, READING_ID);
    assert.equal(readingPack.version, READING_VERSION);
  });

  it("varyItem stays in the same chapter and category", () => {
    const base = target("item-mc").publicParameters;
    const first = varyItem(base, 0);
    assert.equal(first.publicParameters["itemId"], "item-tf", "seed 0 takes the next active item of the pool");
    assert.equal(first.publicParameters["chapterOrd"], 1);
    assert.equal(first.publicParameters["category"], "reconhecer");
    assert.equal(first.publicParameters["sourceId"], SOURCE);

    const second = varyItem(base, 1);
    assert.equal(second.publicParameters["itemId"], "item-short");
    assert.equal(second.publicParameters["chapterOrd"], 1);
    assert.equal(second.publicParameters["category"], "reconhecer");

    // Never the item of another chapter or category.
    assert.notEqual(first.publicParameters["itemId"], "item-outro-cap");
    assert.notEqual(first.publicParameters["itemId"], "item-numeric");

    // The apply pool has a single item: the summary reports the exhaustion and
    // the least recent item is repeated.
    const exhausted = varyItem(target("item-numeric", 1, "aplicar").publicParameters, 7);
    assert.equal(exhausted.publicParameters["itemId"], "item-numeric");
    assert.match(exhausted.summary, /esgotado/i);
    assert.equal(exhausted.publicParameters["category"], "aplicar");
    assert.equal(exhausted.publicParameters["chapterOrd"], 1);
  });
});
