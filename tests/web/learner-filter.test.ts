import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { disciplineLabel, isDemoTarget, isFrontMatterTarget, learnerTargets } from "../../web/views/learner-filter.ts";

function target(overrides: Partial<Target> = {}): Target {
  return {
    targetId: "livro-cap1-reconhecer",
    statement: "Reconhecer os conceitos do capítulo 1: Movimento",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: "livro", chapterOrd: 1, category: "reconhecer", itemId: "livro-cap1-1" },
    ...overrides,
  };
}

describe("S-221 — learner filter", () => {
  it("demo targets are recognised", () => {
    for (const id of [
      "ponder-bragg-2theta",
      "aluminium-bragg-111",
      "nickel-bragg-200",
      "bragg-derivation",
      "adicao-tres-grupos",
      "adicao-tres-grupos-2",
      "en-vocab-science",
      "es-reading-short",
      "en-listening",
      "es-writing",
    ]) {
      assert.equal(isDemoTarget(id), true, `${id} is a demo fixture`);
    }
    assert.equal(isDemoTarget("livro-cap1-reconhecer"), false, "a real chapter target is not a demo");
    assert.equal(isDemoTarget("enade-2026-redes"), false, "a concurso target is not a demo");
  });

  it("a LIST OF EXAMPLES chapter target is front matter", () => {
    const examples = target({
      targetId: "mechanics-cap4-reconhecer",
      statement: "Reconhecer os conceitos do capítulo 4: LIST OF EXAMPLES",
      publicParameters: {
        sourceId: "an-introduction-to-mechanics",
        chapterOrd: 4,
        category: "reconhecer",
        itemId: "mechanics-cap4-1",
      },
    });
    const real = target();
    assert.equal(isFrontMatterTarget(examples), true, "LIST OF EXAMPLES matches front/back matter");
    assert.equal(isFrontMatterTarget(real), false, "a real chapter is not front matter");

    const kept = learnerTargets([
      examples,
      real,
      target({ targetId: "ponder-bragg-2theta", statement: "Aplicar a lei de Bragg" }),
    ]);
    assert.deepEqual(
      kept.map((entry) => entry.targetId),
      [real.targetId],
      "learner lists drop demos and front matter",
    );
  });

  it("a source discipline is labelled by the source title", () => {
    const sources = [
      { sourceId: "an-introduction-to-mechanics", title: "An Introduction to Mechanics" },
      { sourceId: "callister", title: "Callister caps 4–5" },
    ];
    assert.equal(
      disciplineLabel("an-introduction-to-mechanics", sources),
      "An Introduction to Mechanics",
      "a source-backed discipline shows its title, never the id",
    );
    assert.equal(disciplineLabel("Cristalografia", sources), "Cristalografia", "a title passes through unchanged");
  });
});
