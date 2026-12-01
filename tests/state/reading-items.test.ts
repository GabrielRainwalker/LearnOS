/**
 * S-138 — reading items in the evidence store: a batch is written atomically,
 * the rows survive reopening, and a retired item leaves the resolver's pool.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import {
  READING_ID,
  READING_VERSION,
  type ReadingResolver,
  readingPack,
  setReadingResolver,
} from "../../src/packs/reading/index.ts";
import { type ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

const SOURCE = "livro-intro";

const ITEMS: readonly ReadingItemInput[] = [
  {
    itemId: "r-rec-1",
    sourceId: SOURCE,
    chapterOrd: 1,
    kind: "multiple_choice",
    category: "reconhecer",
    prompt: "Qual processo transforma luz em energia química?",
    options: ["Respiração", "Fotossíntese", "Digestão"],
    key: { kind: "multiple_choice", answer: "Fotossíntese" },
    citations: [{ blockId: "b-1", quote: "A fotossíntese converte luz em energia química." }],
    origin: "ai",
  },
  {
    itemId: "r-rec-2",
    sourceId: SOURCE,
    chapterOrd: 1,
    kind: "true_false",
    category: "reconhecer",
    prompt: "A fotossíntese libera oxigênio.",
    key: { kind: "true_false", answer: true },
    citations: [{ blockId: "b-1", quote: "A fotossíntese libera oxigênio." }],
    origin: "ai",
  },
  {
    itemId: "r-rec-3",
    sourceId: SOURCE,
    chapterOrd: 1,
    kind: "short",
    category: "reconhecer",
    prompt: "Nomeie o pigmento que capta a luz.",
    key: { kind: "short", answer: "clorofila", accepted: ["chlorophyll"] },
    citations: [{ blockId: "b-1", quote: "A clorofila capta a luz." }],
    origin: "ai",
  },
  {
    itemId: "r-outro",
    sourceId: SOURCE,
    chapterOrd: 2,
    kind: "numeric",
    category: "aplicar",
    prompt: "Qual a aceleração de queda livre em m/s²?",
    key: { kind: "numeric", answer: 9.81, tolerance: 0.05 },
    citations: [{ blockId: "b-9", quote: "g = 9,81 m/s²." }],
    origin: "ai",
  },
];

/** The store-backed resolver as runtime.ts builds it, kept inline to avoid the Pi types. */
function resolverFor(store: SqliteEvidenceStore): ReadingResolver {
  return {
    key(itemId) {
      const item = store.readingItem(itemId);
      return item !== null && item.status === "active" ? item.key : null;
    },
    pool(sourceId, chapterOrd, category) {
      return store
        .readingItems({ sourceId, chapterOrd, status: "active" })
        .filter((item) => item.category === category)
        .map((item) => item.itemId);
    },
    prompt(itemId) {
      const item = store.readingItem(itemId);
      if (item === null || item.status !== "active") return null;
      return item.options === undefined ? { text: item.prompt } : { text: item.prompt, options: item.options };
    },
  };
}

function readingTarget(itemId: string): Target {
  return {
    targetId: `${SOURCE}-cap1-reconhecer`,
    statement: "Responder, com a fonte fechada, ao item do capítulo.",
    domainId: READING_ID,
    domainVersion: READING_VERSION,
    retention: "fluente",
    requiredSlots: readingPack.defaultSlots("fluente"),
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE, chapterOrd: 1, category: "reconhecer", itemId },
  };
}

afterEach(() => setReadingResolver(null));

describe("S-138 reading items", () => {
  it("reading items survive reopening and retired items leave the pool", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-s138-reading-"));
    const path = join(dir, "evidence.sqlite");
    try {
      let store = new SqliteEvidenceStore(path);
      try {
        store.addSource({
          sourceId: SOURCE,
          hash: "sha256:livro-intro",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Introdução",
          pages: 30,
        });
        store.addReadingItems(ITEMS);

        assert.deepEqual(
          store.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" }).map((item) => item.itemId),
          ["r-rec-1", "r-rec-2", "r-rec-3"],
          "the active pool of one chapter keeps a stable order",
        );
        assert.deepEqual(
          store.readingItems({ status: "active" }).map((item) => item.itemId),
          ["r-outro", "r-rec-1", "r-rec-2", "r-rec-3"],
          "items are ordered by creation, then id",
        );

        const stored = store.readingItem("r-rec-1");
        assert.ok(stored);
        assert.equal(stored.status, "active");
        assert.equal(stored.chapterOrd, 1);
        assert.deepEqual(stored.key, { kind: "multiple_choice", answer: "Fotossíntese" });
        assert.deepEqual(stored.options, ["Respiração", "Fotossíntese", "Digestão"]);
        assert.deepEqual(stored.citations, [
          { blockId: "b-1", quote: "A fotossíntese converte luz em energia química." },
        ]);

        setReadingResolver(resolverFor(store));
        assert.equal(readingPack.verify(readingTarget("r-rec-1"), { answer: "b" }).ok, true);

        // A batch with one invalid item writes nothing at all.
        assert.throws(() =>
          store.addReadingItems([{ ...ITEMS[0]!, itemId: "r-bad", key: { kind: "true_false", answer: true } }]),
        );
        assert.equal(store.readingItem("r-bad"), null, "the refused batch changed nothing");

        store.retireReadingItem("r-rec-2");
        assert.equal(store.readingItem("r-rec-2")?.status, "retired");
        assert.deepEqual(
          store.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" }).map((item) => item.itemId),
          ["r-rec-1", "r-rec-3"],
          "a retired item leaves the active pool",
        );

        // Re-adding a retired item keeps it retired: only a contest retires.
        store.addReadingItems([ITEMS[1]!]);
        assert.equal(store.readingItem("r-rec-2")?.status, "retired");
      } finally {
        store.close();
      }

      store = new SqliteEvidenceStore(path);
      try {
        assert.equal(store.readingItem("r-rec-1")?.status, "active", "active items survive reopening");
        assert.equal(store.readingItem("r-rec-2")?.status, "retired", "the retirement survives reopening");
        assert.deepEqual(
          store.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).map((item) => item.status),
          ["active", "retired", "active"],
        );

        setReadingResolver(resolverFor(store));
        assert.equal(store.readingItem("r-rec-3")?.key.kind, "short");
        assert.equal(readingPack.verify(readingTarget("r-rec-2"), { answer: "v" }).ok, false);

        const varied = readingPack.varyItem(readingTarget("r-rec-1").publicParameters, 0);
        assert.equal(varied.publicParameters["itemId"], "r-rec-3", "the retired item is never drawn");
        assert.equal(
          readingPack.verify(readingTarget("r-rec-2"), { boolean: true }).failedFields[0],
          "item indisponível",
        );
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
