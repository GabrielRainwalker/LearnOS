/**
 * S-99 — the pure writing rubric.
 *
 * A rubric is data the harness keeps; the model's grade is only a proposal. The
 * validator refuses anything outside the rubric's own levels, so a model can
 * never invent a criterion, a score or a long justification.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseRubric, type Rubric, validateRubricResult } from "../../src/core/rubric.ts";

const RUBRIC: Rubric = {
  rubricId: "writing-basic",
  official: false,
  criteria: [
    {
      id: "task",
      title: "Tarefa",
      levels: [
        { score: 0, descriptor: "Não responde ao que foi pedido." },
        { score: 1, descriptor: "Responde em parte." },
        { score: 2, descriptor: "Responde ao que foi pedido." },
      ],
    },
    {
      id: "organization",
      title: "Organização",
      levels: [
        { score: 0, descriptor: "Sem ordem reconhecível." },
        { score: 1, descriptor: "Ordem parcial." },
        { score: 2, descriptor: "Ordem clara." },
      ],
    },
    {
      id: "language",
      title: "Língua",
      levels: [
        { score: 0, descriptor: "Erros impedem a compreensão." },
        { score: 1, descriptor: "Erros frequentes, mas compreensível." },
        { score: 2, descriptor: "Poucos erros." },
      ],
    },
  ],
};

const SCORES = [
  { criterionId: "task", score: 2, justification: "Responde à proposta." },
  { criterionId: "organization", score: 1, justification: "Ordem parcial, sem fecho." },
  { criterionId: "language", score: 2, justification: "Poucos desvios." },
];

describe("S-99 — writing rubric", () => {
  it("results outside the rubric levels or missing a criterion are refused", () => {
    assert.deepEqual(parseRubric(RUBRIC), RUBRIC, "the inline rubric is the schema the file keeps");

    const result = validateRubricResult(RUBRIC, { rubricId: "writing-basic", scores: SCORES });
    assert.equal(result.total, 5);
    assert.equal(result.max, 6);
    assert.deepEqual(
      result.scores.map((score) => score.criterionId),
      ["task", "organization", "language"],
      "the result keeps the rubric's criterion order",
    );

    assert.throws(
      () =>
        validateRubricResult(RUBRIC, {
          rubricId: "writing-basic",
          scores: [SCORES[0], SCORES[1], { ...SCORES[2], score: 5 }],
        }),
      /fora dos níveis/,
      "a score the rubric does not offer is refused",
    );

    assert.throws(
      () => validateRubricResult(RUBRIC, { rubricId: "writing-basic", scores: SCORES.slice(0, 2) }),
      /faltam critérios/,
      "every criterion must be graded",
    );

    assert.throws(
      () =>
        validateRubricResult(RUBRIC, {
          rubricId: "writing-basic",
          scores: [SCORES[0], SCORES[1], { ...SCORES[2], justification: "x".repeat(401) }],
        }),
      /400/,
      "a justification longer than 400 characters is refused",
    );
  });

  it("a non-official rubric always yields label formativa", () => {
    const formative = validateRubricResult(RUBRIC, { rubricId: "writing-basic", scores: SCORES });
    assert.equal(formative.label, "formativa");

    const official = validateRubricResult({ ...RUBRIC, official: true }, { rubricId: "writing-basic", scores: SCORES });
    assert.equal(official.label, "oficial", "only a rubric marked official yields the official label");
  });
});
