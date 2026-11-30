/**
 * S-125 — drawing one simulation in the official format.
 *
 * `drawProfileExam` is pure and deterministic for a seed. It fills each section
 * from the questions of the linked banks, matching the section's kind and skill
 * filter, prefers official questions to generated ones and reports a shortfall
 * instead of failing when a bank does not carry enough items.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { drawProfileExam, type ExamProfile, type QuestionMeta } from "../../src/core/exam.ts";

const PROFILE: ExamProfile = {
  profileId: "enade-2026",
  title: "ENADE 2026",
  board: "INEP/ENADE",
  year: 2026,
  durationMinutes: 240,
  optionsPerQuestion: 5,
  sections: [
    { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 2, skills: ["fg_formacao_geral"] },
    { id: "ce-obj", label: "Componente Específico — objetivas", kind: "multiple_choice", count: 2 },
    { id: "ce-disc", label: "Componente Específico — discursiva", kind: "discursive", count: 1 },
  ],
  knowledge: [
    { skill: "fg_formacao_geral", label: "Formação Geral" },
    { skill: "ce_redes", label: "Redes de computadores" },
  ],
};

function question(
  questionId: string,
  kind: QuestionMeta["kind"],
  skills: string[],
  origin: QuestionMeta["origin"] = "official",
): QuestionMeta {
  return { questionId, origin, kind, statement: `Questão ${questionId}`, skills };
}

const QUESTIONS: readonly QuestionMeta[] = [
  question("fg-1", "multiple_choice", ["fg_formacao_geral"]),
  question("fg-2", "multiple_choice", ["fg_formacao_geral"]),
  question("ce-1", "multiple_choice", ["ce_redes"]),
  question("ce-2", "multiple_choice", ["ce_banco_dados"]),
  question("ce-3", "multiple_choice", ["ce_compiladores"]),
  question("disc-1", "discursive", ["ce_redes"]),
];

describe("S-125 — profile draws", () => {
  it("drawProfileExam fills each section with the right kind and count", () => {
    const drawn = drawProfileExam(PROFILE, QUESTIONS, 7, { allowGenerated: false });

    assert.deepEqual(drawn.shortfalls, []);
    assert.equal(drawn.questionIds.length, 5);
    assert.equal(new Set(drawn.questionIds).size, 5, "no question is drawn twice");

    const byId = new Map(QUESTIONS.map((item) => [item.questionId, item]));
    const first = drawn.questionIds.slice(0, 2).map((id) => byId.get(id));
    const second = drawn.questionIds.slice(2, 4).map((id) => byId.get(id));
    const last = drawn.questionIds.slice(4).map((id) => byId.get(id));

    for (const item of first) {
      assert.equal(item?.kind, "multiple_choice");
      assert.deepEqual(item?.skills, ["fg_formacao_geral"], "the FG section keeps its skill filter");
    }
    for (const item of second) {
      assert.equal(item?.kind, "multiple_choice");
      assert.equal(item?.skills?.includes("fg_formacao_geral"), false, "a section without skills skips claimed skills");
    }
    for (const item of last) assert.equal(item?.kind, "discursive");
  });

  it("drawProfileExam reports shortfalls instead of failing", () => {
    const shortProfile: ExamProfile = {
      ...PROFILE,
      sections: [
        { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 3, skills: ["fg_formacao_geral"] },
        { id: "ce-obj", label: "Componente Específico — objetivas", kind: "multiple_choice", count: 2 },
        { id: "ce-disc", label: "Componente Específico — discursiva", kind: "discursive", count: 1 },
      ],
    };

    const drawn = drawProfileExam(shortProfile, QUESTIONS, 11, { allowGenerated: false });

    assert.equal(drawn.questionIds.length, 5, "every available question still enters the simulation");
    assert.deepEqual(drawn.shortfalls, [{ sectionId: "fg", missing: 1 }]);
  });

  it("official questions are preferred to ai_generated ones", () => {
    const mixed: readonly QuestionMeta[] = [
      question("gen-1", "multiple_choice", ["ce_redes"], "ai_generated"),
      question("off-1", "multiple_choice", ["ce_redes"]),
      question("gen-2", "multiple_choice", ["ce_redes"], "ai_generated"),
      question("off-2", "multiple_choice", ["ce_redes"]),
    ];
    const onlyCe: ExamProfile = {
      ...PROFILE,
      sections: [{ id: "ce-obj", label: "Componente Específico — objetivas", kind: "multiple_choice", count: 2 }],
    };

    const drawn = drawProfileExam(onlyCe, mixed, 3, { allowGenerated: true });

    assert.deepEqual(drawn.questionIds.slice().sort(), ["off-1", "off-2"]);
  });
});
