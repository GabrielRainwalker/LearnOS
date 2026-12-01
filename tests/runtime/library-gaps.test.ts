/**
 * S-146 — the library gaps are pure: they compare the coverage report, the
 * edital knowledge objects and the imported sources, and only name what is
 * missing. No store, no Pi host and no model call.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { libraryGaps, type SourceSummary } from "../../extensions/learning-os/library-gaps.ts";
import type { ExamProfile } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import { coverage } from "../../src/ingestion/coverage.ts";

function target(targetId: string, sourceIds: string[], discipline: string): Target {
  return {
    targetId,
    statement: `Estudar ${targetId}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    discipline,
    sourceIds,
  };
}

const PROFILE: ExamProfile = {
  profileId: "enade-2026",
  title: "ENADE 2026",
  board: "INEP",
  year: 2026,
  durationMinutes: 240,
  optionsPerQuestion: 5,
  sections: [],
  knowledge: [{ skill: "arvores-avl", label: "Árvores AVL" }],
};

describe("S-146 — library gaps", () => {
  it("an edital object with no source is a no_source gap", () => {
    const report = coverage({ targets: [] }, []);
    const gaps = libraryGaps({ coverage: report, profiles: [PROFILE], sources: [] });

    assert.deepEqual(gaps, [
      {
        kind: "no_source",
        label: "Árvores AVL",
        discipline: null,
        origin: "edital",
        profileId: "enade-2026",
      },
    ]);
  });

  it("one source covering under three pages is a thin_source gap", () => {
    const avl = target("avl", ["s1"], "Ciência de dados");
    const report = coverage({ targets: [avl] }, [{ sourceId: "s1", blocks: 2 }]);

    const thin: SourceSummary = {
      sourceId: "s1",
      title: "Estruturas de dados",
      pages: 40,
      blocks: 2,
      covers: [{ targetId: "avl", discipline: "Ciência de dados" }],
      blockPages: [10, 11],
    };
    const gaps = libraryGaps({ coverage: report, profiles: [], sources: [thin] });
    assert.deepEqual(gaps, [
      {
        kind: "thin_source",
        label: "avl",
        discipline: "Ciência de dados",
        origin: "catalog",
      },
    ]);

    // The same target covered across four pages is not thin.
    const deep: SourceSummary = { ...thin, blockPages: [10, 11, 12, 13] };
    assert.deepEqual(libraryGaps({ coverage: report, profiles: [], sources: [deep] }), []);
  });
});
