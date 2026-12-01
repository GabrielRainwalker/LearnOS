/**
 * S-137 — the chapter list in the evidence store: one transaction per list,
 * and the list survives reopening the database.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Chapter } from "../../src/ingestion/chapters.ts";
import { EvidenceError, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

const FIRST: readonly Chapter[] = [
  { ord: 1, title: "Introdução", startPage: 1, endPage: 18, origin: "manual" },
  { ord: 2, title: "Estruturas", startPage: 19, endPage: 54, origin: "manual" },
];

const SECOND: readonly Chapter[] = [
  { ord: 1, title: "Capa e sumário", startPage: 1, endPage: 6, origin: "outline" },
  { ord: 2, title: "Redes cúbicas", startPage: 7, endPage: 30, origin: "outline" },
  { ord: 3, title: "Difração", startPage: 31, endPage: 54, origin: "outline" },
];

describe("S-137 source chapters", () => {
  it("setChapters replaces the list atomically and survives reopening", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-s137-chapters-"));
    const path = join(dir, "evidence.sqlite");
    try {
      let store = new SqliteEvidenceStore(path);
      try {
        store.addSource({
          sourceId: "livro",
          hash: "sha256:livro",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Livro",
          pages: 54,
        });

        store.setChapters("livro", FIRST);
        assert.deepEqual(store.chapters("livro"), FIRST);
        assert.deepEqual(store.chapters("outra"), [], "an unknown source has no chapters to show");

        // An invalid list is refused before the transaction: the old one stays.
        assert.throws(
          () =>
            store.setChapters("livro", [
              { ord: 1, title: "Introdução", startPage: 1, endPage: 30, origin: "manual" },
              { ord: 2, title: "Estruturas", startPage: 20, endPage: 54, origin: "manual" },
            ]),
          (error: unknown) => error instanceof EvidenceError && error.code === "invalid_chapters",
        );
        assert.deepEqual(store.chapters("livro"), FIRST, "the failed replacement changed nothing");

        store.setChapters("livro", SECOND);
        assert.deepEqual(store.chapters("livro"), SECOND, "the new list replaced the old one");
      } finally {
        store.close();
      }

      store = new SqliteEvidenceStore(path);
      try {
        assert.deepEqual(store.chapters("livro"), SECOND, "the list survives reopening");
        assert.throws(
          () => store.setChapters("fantasma", FIRST),
          (error: unknown) => error instanceof EvidenceError && error.code === "unknown_source",
        );
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
