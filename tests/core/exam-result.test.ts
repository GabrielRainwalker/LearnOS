/**
 * S-119 — the pure exam result builder.
 *
 * The result counts outcomes apart, derives per-question time from the attempt
 * timestamps, and carries the learner's answer and an outcome — never a bank
 * key. `/exam history` can therefore list a simulation without leaking it.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildExamResult, type ExamResultInput } from "../../src/core/exam.ts";

const BASE: ExamResultInput = {
  examId: "exam-result-base",
  bankId: "concurso-2024",
  profileId: null,
  startedAt: "2026-11-24T10:00:00.000Z",
  submittedAt: "2026-11-24T10:10:00.000Z",
  minutes: 10,
  skills: null,
  reportText: "Learning_OS: resultado do simulado",
  questions: [],
};

describe("S-119 — exam result builder", () => {
  it("buildExamResult counts correct, wrong, unanswered and pending items", () => {
    const result = buildExamResult({
      ...BASE,
      questions: [
        {
          questionId: "q-correct",
          kind: "multiple_choice",
          skills: ["dhkl-cubic"],
          answer: "a)",
          ok: true,
          answeredAt: "2026-11-24T10:01:00.000Z",
        },
        {
          questionId: "q-wrong",
          kind: "short_answer",
          skills: ["bragg-law"],
          answer: "43,0°",
          ok: false,
          answeredAt: "2026-11-24T10:02:30.000Z",
        },
        {
          questionId: "q-pending",
          kind: "discursive",
          skills: ["writing"],
          answer: "O alargamento vem do tamanho finito do cristalito.",
          answeredAt: "2026-11-24T10:05:00.000Z",
        },
        { questionId: "q-unanswered", kind: "multiple_choice", skills: [] },
      ],
    });

    assert.equal(result.n, 4);
    assert.equal(result.correct, 1);
    assert.equal(result.total, 3, "only answered questions count towards the score denominator");
    assert.equal(result.pending, 1);
    assert.deepEqual(
      result.items.map((item) => item.outcome),
      ["correct", "wrong", "pending", "unanswered"],
    );
    assert.equal(result.items[0]?.answer, "A", "a multiple-choice answer is stored as its normalized letter");
    assert.equal(result.items[0]?.kind, "multiple_choice");
    assert.equal(result.items[1]?.kind, "multiple_choice", "short answers are objective and never discursive");
    assert.equal(result.items[2]?.kind, "discursive");
    assert.deepEqual(
      result.items.map((item) => item.seconds),
      [60, 90, 150, 0],
      "time comes from attempt deltas, the first question from the exam start",
    );
    assert.deepEqual(result.items[0]?.skills, ["dhkl-cubic"]);
    assert.equal(result.reportText, BASE.reportText);

    const graded = buildExamResult({
      ...BASE,
      questions: [
        {
          questionId: "q-graded",
          kind: "discursive",
          answer: "Texto",
          answeredAt: "2026-11-24T10:03:00.000Z",
          rubricScore: 4,
          rubricMax: 5,
        },
      ],
    });
    assert.equal(graded.items[0]?.outcome, "graded");
    assert.equal(graded.items[0]?.rubricScore, 4);
    assert.equal(graded.items[0]?.rubricMax, 5);
    assert.equal(graded.pending, 0);
    assert.equal(graded.correct, 0, "a rubric grade never becomes a verification");
    assert.equal(graded.total, 1);
  });

  it("an exam result never contains the expected answer of a question", () => {
    const expected = "SEGREDO-DA-BANCA-42";
    // A caller may hand extra fields; the builder picks only the documented
    // pieces, so a key can never ride along into the stored row.
    const input = {
      ...BASE,
      questions: [
        {
          questionId: "q-mc",
          kind: "multiple_choice",
          answer: "B",
          ok: true,
          answeredAt: "2026-11-24T10:01:00.000Z",
          key: expected,
          expectedAnswer: expected,
        },
      ],
    } as unknown as ExamResultInput;

    const result = buildExamResult(input);
    const serialized = JSON.stringify(result);

    assert.equal(result.items[0]?.answer, "B");
    assert.equal(serialized.includes(expected), false, "no expected answer crosses into the result");
    assert.equal(serialized.includes("expected"), false, "the result has no expected-answer field at all");
  });
});
