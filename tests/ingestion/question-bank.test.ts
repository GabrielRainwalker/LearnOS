/**
 * S-103 — question bank files, pure side.
 *
 * A bank needs its origin, its questions and either a key (multiple choice and
 * short answer) or a rubric (discursive). Problems are reported, never thrown,
 * so `/bank import` can show all of them at once. The key is never echoed in a
 * problem message.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseBankFile } from "../../src/ingestion/question-bank.ts";

const VALID_BANK = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  notice: { title: "Edital 1/2024", sourceId: "edital-2024", rubricIds: ["rub-discursiva"] },
  questions: [
    {
      questionId: "q-mc",
      statement: "Qual é o espaçamento interplanar de (111) para a = 0,3615 nm?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm", "0,2500 nm"],
      key: "A",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-short",
      statement: "Calcule 2θ para Cu Kα e (111).",
      kind: "short_answer",
      key: "43,358°",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-disc",
      statement: "Discuta o efeito do tamanho de cristalito no alargamento do pico.",
      kind: "discursive",
      rubricId: "rub-discursiva",
    },
  ],
};

describe("S-103 — question bank files", () => {
  it("questions without a key or rubric are reported as problems", () => {
    const { bank, problems } = parseBankFile(
      JSON.stringify({
        ...VALID_BANK,
        questions: [
          { questionId: "q-mc", statement: "Sem gabarito.", kind: "multiple_choice", options: ["a", "b"] },
          { questionId: "q-short", statement: "Sem gabarito.", kind: "short_answer" },
          { questionId: "q-disc", statement: "Sem rubrica.", kind: "discursive" },
        ],
      }),
    );

    assert.equal(bank.questions.length, 3, "the readable questions are still returned for the report");
    assert.equal(problems.length, 3);
    assert.equal(
      problems.some((problem) => problem.includes("q-mc") && problem.includes("needs a key")),
      true,
    );
    assert.equal(
      problems.some((problem) => problem.includes("q-short") && problem.includes("needs a key")),
      true,
    );
    assert.equal(
      problems.some((problem) => problem.includes("q-disc") && problem.includes("needs a rubricId")),
      true,
    );
  });

  it("a valid bank keeps origin, board, year, notice, options, skills and the key", () => {
    const { bank, problems } = parseBankFile(JSON.stringify(VALID_BANK));

    assert.deepEqual(problems, []);
    assert.equal(bank.bankId, "concurso-2024");
    assert.equal(bank.origin, "official");
    assert.equal(bank.board, "CEBRASPE");
    assert.equal(bank.year, 2024);
    assert.deepEqual(bank.notice, {
      title: "Edital 1/2024",
      sourceId: "edital-2024",
      rubricIds: ["rub-discursiva"],
    });
    assert.deepEqual(
      bank.questions.map((question) => question.questionId),
      ["q-mc", "q-short", "q-disc"],
    );
    assert.deepEqual(bank.questions[0]?.options, ["0,2087 nm", "0,1808 nm", "0,2500 nm"]);
    assert.equal(bank.questions[0]?.key, "A");
    assert.deepEqual(bank.questions[0]?.skills, ["dhkl-cubic"]);
    assert.equal(bank.questions[2]?.rubricId, "rub-discursiva");
  });

  it("an official bank cannot contain a question marked as generated", () => {
    const { problems } = parseBankFile(
      JSON.stringify({
        ...VALID_BANK,
        questions: [{ ...VALID_BANK.questions[1], origin: "ai_generated" }],
      }),
    );

    assert.equal(
      problems.some((problem) => problem.includes("generated questions live in their own bank")),
      true,
    );
  });

  it("malformed JSON is a problem, never a throw", () => {
    const { bank, problems } = parseBankFile("{not json");
    assert.equal(bank.questions.length, 0);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? "", /invalid JSON/);
  });
});
