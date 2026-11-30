/**
 * S-104 — pure draw and scoring for exam simulations.
 *
 * The draw keeps an official simulation free of AI-generated questions and is
 * deterministic for a seed, so the same target always reconstructs the same
 * exam. Discursive answers stay pending; only `true` is an acerto.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { drawQuestions, normalizeChoice, type QuestionMeta, scoreExam } from "../../src/core/exam.ts";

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

  it("normalizeChoice accepts c, C, c), (c), letra c and rejects f for five options", () => {
    for (const raw of ["c", "C", "c)", "(c)", "letra c", "(C)", "C."]) {
      assert.equal(normalizeChoice(raw, 5), "C", `${raw} records the letter C`);
    }
    assert.equal(normalizeChoice("e", 5), "E", "the last option of five is valid");
    assert.equal(normalizeChoice("f", 5), null, "F is beyond the five options");
    assert.equal(normalizeChoice("a)", 1), "A", "the only option is valid");
    assert.equal(normalizeChoice("b", 1), null, "a letter past the option count is not recorded");
    assert.equal(normalizeChoice("resposta c", 5), null, "prose is kept verbatim, never read as a letter");
    assert.equal(normalizeChoice("1", 5), null, "a digit is not a letter choice");
  });

  it("drawQuestions with kind multiple_choice never draws a discursive question", () => {
    const kinds: readonly QuestionMeta[] = [
      { questionId: "mc-1", origin: "official", kind: "multiple_choice", statement: "MC 1" },
      { questionId: "disc-1", origin: "official", kind: "discursive", statement: "Discursiva 1" },
      { questionId: "mc-2", origin: "official", kind: "multiple_choice", statement: "MC 2" },
      { questionId: "disc-2", origin: "official", kind: "discursive", statement: "Discursiva 2" },
      { questionId: "short-1", origin: "official", kind: "short_answer", statement: "Curta 1" },
    ];

    const objective = drawQuestions(kinds, 10, 7, { allowGenerated: true, kind: "multiple_choice" });
    assert.deepEqual([...objective].sort(), ["mc-1", "mc-2"], "only multiple-choice questions are eligible");
    for (const questionId of objective) {
      const question = kinds.find((entry) => entry.questionId === questionId);
      assert.equal(question?.kind, "multiple_choice", `${questionId} is objective`);
    }

    const discursive = drawQuestions(kinds, 10, 7, { allowGenerated: true, kind: "discursive" });
    assert.deepEqual([...discursive].sort(), ["disc-1", "disc-2"], "only discursive questions are eligible");

    const all = drawQuestions(kinds, 10, 7, { allowGenerated: true });
    assert.equal(all.length, kinds.length, "without a kind every question is eligible");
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
