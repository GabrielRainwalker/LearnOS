/**
 * S-104 — pure draw and scoring for exam simulations.
 *
 * The draw keeps an official simulation free of AI-generated questions and is
 * deterministic for a seed, so the same target always reconstructs the same
 * exam. Discursive answers stay pending; only `true` is an acerto.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { drawQuestions, type QuestionMeta, scoreExam } from "../../src/core/exam.ts";

function question(index: number, origin: QuestionMeta["origin"], skills: string[] = []): QuestionMeta {
  return {
    questionId: `q-${index}`,
    origin,
    kind: "short_answer",
    statement: `Questão ${index}`,
    skills,
  };
}

const OFFICIAL: readonly QuestionMeta[] = Array.from({ length: 6 }, (_, index) =>
  question(index, "official", index % 2 === 0 ? ["bragg-law"] : ["dhkl-cubic"]),
);
const GENERATED: readonly QuestionMeta[] = Array.from({ length: 4 }, (_, index) =>
  question(100 + index, "ai_generated", ["bragg-law"]),
);
const MIXED: readonly QuestionMeta[] = [...OFFICIAL, ...GENERATED];

describe("S-104 — pure exam draw", () => {
  it("drawQuestions never draws AI-generated questions into an official simulation", () => {
    const drawn = drawQuestions(MIXED, 10, 42, { allowGenerated: false });
    const generatedIds = new Set(GENERATED.map((entry) => entry.questionId));

    assert.equal(drawn.length, OFFICIAL.length, "an official simulation draws only the official pool");
    for (const questionId of drawn) {
      assert.equal(generatedIds.has(questionId), false, `${questionId} is not an AI-generated question`);
    }
    assert.deepEqual(
      [...drawn].sort(),
      OFFICIAL.map((entry) => entry.questionId).sort(),
      "every official question is eligible",
    );

    // Naming an AI bank explicitly is the only path that lets generated questions in.
    const generatedDraw = drawQuestions(MIXED, 10, 42, { allowGenerated: true });
    assert.equal(generatedDraw.length, MIXED.length);
    assert.ok(generatedDraw.some((questionId) => generatedIds.has(questionId)));

    // Skills narrow the official pool without ever widening it to generated questions.
    const filtered = drawQuestions(MIXED, 10, 42, { allowGenerated: false, skills: ["bragg-law"] });
    assert.deepEqual(
      [...filtered].sort(),
      OFFICIAL.filter((entry) => entry.skills?.includes("bragg-law"))
        .map((entry) => entry.questionId)
        .sort(),
    );
  });

  it("the same seed draws the same questions", () => {
    const first = drawQuestions(MIXED, 7, 1234, { allowGenerated: true });
    const second = drawQuestions(MIXED, 7, 1234, { allowGenerated: true });

    assert.deepEqual(second, first, "the same seed and filters draw the same questions");
    assert.equal(first.length, 7);
    assert.equal(new Set(first).size, first.length, "a question is never drawn twice");
  });

  it("scoreExam counts correct, wrong and pending answers apart", () => {
    const score = scoreExam([
      { questionId: "q-1", ok: true },
      { questionId: "q-2", ok: false },
      { questionId: "q-3", ok: null },
      { questionId: "q-4", ok: true },
    ]);
    assert.deepEqual(score, { correct: 2, total: 4, pending: 1 });
  });
});
