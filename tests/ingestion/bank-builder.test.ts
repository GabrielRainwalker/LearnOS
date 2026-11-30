/**
 * S-127 — the pure bank assembly.
 *
 * Keys decide the origin; an annulled question is skipped, an objective
 * question without a key becomes practice, and a discursive rubric carries one
 * criterion per item with the item's own points. Skills outside the profile's
 * knowledge list never enter the bank.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ExamProfile } from "../../src/core/exam.ts";
import { assembleBank, bankQuestionId, buildDiscursiveRubric } from "../../src/ingestion/bank-builder.ts";
import type { DraftQuestion } from "../../src/ingestion/exam-pdf.ts";

function objective(number: number): DraftQuestion {
  return {
    number,
    discursive: false,
    page: 1,
    statement: `Enunciado da questão ${number}.`,
    options: ["A", "B", "C", "D", "E"],
    items: [],
    needsFigure: false,
    problems: [],
  };
}

const PROFILE: ExamProfile = {
  profileId: "enade-2026",
  title: "ENADE 2026",
  board: "INEP",
  year: 2026,
  durationMinutes: 240,
  optionsPerQuestion: 5,
  sections: [{ id: "obj", label: "Objetivas", kind: "multiple_choice", count: 2 }],
  knowledge: [
    { skill: "ce_redes", label: "Redes" },
    { skill: "ce_banco_dados", label: "Banco de dados" },
  ],
};

describe("S-127 bank builder", () => {
  it("annulled questions are skipped and listed", () => {
    const { bank, report } = assembleBank({
      bankId: "prova-2026",
      board: "INEP",
      year: 2026,
      profile: null,
      drafts: [objective(1), objective(2), objective(3)],
      keys: new Map([
        [1, "A"],
        [2, "ANULADA"],
        [3, "C"],
      ]),
      rubrics: new Map(),
      skills: new Map(),
    });

    assert.deepEqual(
      bank.questions.map((question) => question.questionId),
      ["prova-2026-q1", "prova-2026-q3"],
    );
    assert.deepEqual(report.skippedAnnulled, [2]);
    assert.equal(bank.origin, "official");
    assert.equal(report.imported, 2);
    assert.equal(report.withoutKey.length, 0);
  });

  it("without a complete gabarito the bank is not official and the report says why", () => {
    const partial = assembleBank({
      bankId: "prova-2026",
      board: "INEP",
      year: 2026,
      profile: null,
      drafts: [objective(1), objective(2)],
      keys: new Map([[1, "A"]]),
      rubrics: new Map(),
      skills: new Map(),
    });

    assert.equal(partial.bank.origin, "ai_generated");
    assert.deepEqual(partial.report.withoutKey, [2]);
    assert.ok(
      partial.report.problems.some((problem) => problem.problem.includes("gabarito incompleto")),
      "the report names the incomplete key",
    );
    assert.equal(partial.bank.questions[1]?.key, undefined, "no model supplies a missing key");

    const absent = assembleBank({
      bankId: "prova-2026",
      board: "INEP",
      year: 2026,
      profile: null,
      drafts: [objective(1)],
      keys: null,
      rubrics: new Map(),
      skills: new Map(),
    });

    assert.equal(absent.bank.origin, "ai_generated");
    assert.deepEqual(absent.report.withoutKey, [1]);
    assert.ok(absent.report.problems.some((problem) => problem.problem.includes("sem gabarito")));
  });

  it("a discursive rubric has one criterion per item with the item's points", () => {
    const draft: DraftQuestion = {
      number: 1,
      discursive: true,
      page: 2,
      statement: "A partir dos dados, responda aos itens.",
      options: [],
      items: [
        { letter: "a", text: "Explique a difração.", points: 2 },
        { letter: "b", text: "Calcule o espaçamento.", points: 4 },
      ],
      needsFigure: false,
      problems: [],
    };
    const standard = [
      "QUESTÃO DISCURSIVA 1",
      "a) Explique a difração pelos planos cristalinos.",
      "b) Calcule o espaçamento interplanar d(111).",
    ].join("\n");

    const { rubric, problems } = buildDiscursiveRubric("prova-2026", draft, standard);

    assert.deepEqual(problems, []);
    assert.equal(rubric.official, false, "a rubric built from the padrão is formative");
    assert.equal(rubric.criteria.length, 2, "one criterion per item");
    assert.deepEqual(
      rubric.criteria.map((criterion) => criterion.levels.map((level) => level.score)),
      [
        [0, 1, 2],
        [0, 2, 4],
      ],
    );
    assert.equal(rubric.criteria[0]?.levels[2]?.descriptor, "Explique a difração pelos planos cristalinos.");
    assert.equal(rubric.criteria[1]?.levels[2]?.descriptor, "Calcule o espaçamento interplanar d(111).");

    const { bank } = assembleBank({
      bankId: "prova-2026",
      board: "INEP",
      year: 2026,
      profile: null,
      drafts: [draft],
      keys: null,
      rubrics: new Map([[1, rubric]]),
      skills: new Map(),
    });
    assert.equal(bank.questions[0]?.rubricId, rubric.rubricId);
    assert.equal(bank.rubrics?.[0]?.criteria.length, 2);
  });

  it("skills outside the profile's knowledge list are dropped", () => {
    const draft = objective(1);
    const questionId = bankQuestionId("prova-2026", draft);

    const { bank, report } = assembleBank({
      bankId: "prova-2026",
      board: "INEP",
      year: 2026,
      profile: PROFILE,
      drafts: [draft],
      keys: new Map([[1, "A"]]),
      rubrics: new Map(),
      skills: new Map([[questionId, ["ce_redes", "ce_inventada"]]]),
    });

    assert.deepEqual(bank.questions[0]?.skills, ["ce_redes"]);
    assert.ok(
      report.problems.some((problem) => problem.question === questionId && problem.problem.includes("ce_inventada")),
      "the dropped id is reported",
    );
  });
});
