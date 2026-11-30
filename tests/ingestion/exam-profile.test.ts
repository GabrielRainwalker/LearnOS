/**
 * S-125 — exam profile files (the edital), pure side.
 *
 * A profile records the sections of an official exam, their kind and count,
 * the time, the number of options and the knowledge objects. Problems are
 * reported, never thrown, so `/concurso add` can show all of them at once.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseProfileFile } from "../../src/ingestion/exam-profile.ts";

const FIXTURE = new URL("../fixtures/profiles/enade-ecomp-2026.json", import.meta.url);

function fixtureJson(): string {
  return readFileSync(FIXTURE, "utf8");
}

describe("S-125 — exam profile files", () => {
  it("the ENADE 2026 fixture parses with 3 sections and 240 minutes", () => {
    const { profile, problems } = parseProfileFile(fixtureJson());

    assert.deepEqual(problems, []);
    assert.equal(profile.profileId, "enade-ecomp-2026");
    assert.equal(profile.title, "ENADE 2026 — Engenharia de Computação");
    assert.equal(profile.board, "INEP/ENADE");
    assert.equal(profile.year, 2026);
    assert.equal(profile.durationMinutes, 240);
    assert.equal(profile.optionsPerQuestion, 5);
    assert.deepEqual(
      profile.sections.map((section) => section.id),
      ["fg", "ce-obj", "ce-disc"],
    );
    assert.deepEqual(
      profile.sections.map((section) => section.count),
      [15, 30, 1],
    );
    assert.deepEqual(
      profile.sections.map((section) => section.kind),
      ["multiple_choice", "multiple_choice", "discursive"],
    );
    assert.deepEqual(profile.sections[0]?.skills, ["fg_formacao_geral"]);
    assert.equal(profile.sections[1]?.skills, undefined);
    assert.equal(profile.knowledge.length, 21);
    assert.match(profile.scoringNotes ?? "", /Nota final/);
  });

  it("a profile with a section count of zero or a duplicate section id is rejected", () => {
    const base = JSON.parse(fixtureJson()) as Record<string, unknown>;

    const zeroCount = {
      ...base,
      sections: [
        { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 0 },
        { id: "ce", label: "Componente Específico", kind: "multiple_choice", count: 3 },
      ],
    };
    const zero = parseProfileFile(JSON.stringify(zeroCount));
    assert.ok(
      zero.problems.some((problem) => problem.includes("count")),
      "a zero count is a problem",
    );

    const duplicateId = {
      ...base,
      sections: [
        { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 2 },
        { id: "fg", label: "Formação Geral de novo", kind: "multiple_choice", count: 3 },
      ],
    };
    const duplicate = parseProfileFile(JSON.stringify(duplicateId));
    assert.ok(
      duplicate.problems.some((problem) => problem.toLowerCase().includes("duplicate")),
      "a repeated section id is a problem",
    );
  });
});
