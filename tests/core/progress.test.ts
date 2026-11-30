/**
 * S-120 — the pure aggregation behind `/progress`.
 *
 * Simulations are the only source here: each stored `ExamResult` is folded into
 * per-skill accuracy (unanswered objective items count as wrong, discursive
 * items only after grading) and per-bank last/best scores. No recurrence is
 * invented, and no item leaks a key.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildExamResult, type ExamResult, type ExamResultInput } from "../../src/core/exam.ts";
import { summarizeProgress } from "../../src/core/progress.ts";

const BASE: ExamResultInput = {
  examId: "exam-base",
  bankId: "concurso-2024",
  profileId: null,
  startedAt: "2026-11-24T10:00:00.000Z",
  submittedAt: "2026-11-24T10:10:00.000Z",
  minutes: 10,
  skills: null,
  reportText: "Learning_OS: resultado do simulado",
  questions: [],
};

function exam(overrides: Partial<ExamResultInput>): ExamResult {
  return buildExamResult({ ...BASE, ...overrides });
}

function stored(examId: string, bankId: string, submittedAt: string, correct: number, total: number): ExamResult {
  return {
    examId,
    bankId,
    profileId: null,
    startedAt: submittedAt,
    submittedAt,
    minutes: 10,
    n: total,
    skillsFilter: null,
    correct,
    total,
    pending: 0,
    items: [],
    reportText: "",
  };
}

describe("S-120 — progress aggregation", () => {
  it("skills are ordered weakest first and unanswered counts as wrong", () => {
    const older = exam({
      examId: "exam-older",
      submittedAt: "2026-11-20T10:10:00.000Z",
      questions: [
        { questionId: "q-weak", kind: "multiple_choice", skills: ["weak-skill"], answer: "A", ok: true },
        { questionId: "q-strong-ok", kind: "multiple_choice", skills: ["strong-skill"], answer: "A", ok: true },
        // Left blank: an unanswered objective item is wrong, never absent.
        { questionId: "q-strong-blank", kind: "multiple_choice", skills: ["strong-skill"] },
      ],
    });
    const newer = exam({
      examId: "exam-newer",
      submittedAt: "2026-11-24T10:10:00.000Z",
      questions: [
        { questionId: "q-weak-wrong", kind: "multiple_choice", skills: ["weak-skill"], answer: "B", ok: false },
        { questionId: "q-strong-ok-2", kind: "multiple_choice", skills: ["strong-skill"], answer: "A", ok: true },
      ],
    });

    // The input order must not matter: the trend is oldest → newest.
    const summary = summarizeProgress([newer, older], []);
    assert.deepEqual(
      summary.skills.map((entry) => entry.skill),
      ["weak-skill", "strong-skill"],
      "the lowest accuracy comes first",
    );

    const weak = summary.skills[0];
    assert.ok(weak);
    assert.equal(weak.correct, 1);
    assert.equal(weak.answered, 2);
    assert.equal(weak.accuracy, 0.5);
    assert.deepEqual(weak.lastThree, [1, 0], "one accuracy per simulation that exercised the skill");

    const strong = summary.skills[1];
    assert.ok(strong);
    assert.equal(strong.correct, 2);
    assert.equal(strong.answered, 3, "the unanswered item is counted as wrong");
    assert.ok(Math.abs(strong.accuracy - 2 / 3) < 1e-9);
    assert.deepEqual(
      strong.lastThree.map((value) => Number(value.toFixed(2))),
      [0.5, 1],
    );
    assert.equal(summary.examCount, 2);
  });

  it("a pending discursive item does not count until graded", () => {
    const result = exam({
      questions: [
        {
          questionId: "q-pending",
          kind: "discursive",
          skills: ["pending-skill"],
          answer: "Ainda sem nota.",
        },
        {
          questionId: "q-graded",
          kind: "discursive",
          skills: ["graded-skill"],
          answer: "Resposta corrigida.",
          rubricScore: 4,
          rubricMax: 5,
        },
      ],
    });

    const summary = summarizeProgress([result], []);
    assert.deepEqual(
      summary.skills.map((entry) => entry.skill),
      ["graded-skill"],
      "a pending discursive answer is not evidence yet",
    );
    const graded = summary.skills[0];
    assert.ok(graded);
    assert.equal(graded.answered, 1);
    assert.ok(Math.abs(graded.correct - 0.8) < 1e-9, "the rubric ratio is the credit");
    assert.ok(Math.abs(graded.accuracy - 0.8) < 1e-9);
  });

  it("an item with two skills counts for both", () => {
    const result = exam({
      questions: [
        {
          questionId: "q-two-skills",
          kind: "multiple_choice",
          skills: ["dhkl-cubic", "bragg-law"],
          answer: "A",
          ok: true,
        },
      ],
    });

    const summary = summarizeProgress([result], []);
    assert.deepEqual(
      summary.skills.map((entry) => entry.skill),
      ["bragg-law", "dhkl-cubic"],
    );
    for (const skill of summary.skills) {
      assert.equal(skill.answered, 1);
      assert.equal(skill.correct, 1);
      assert.equal(skill.accuracy, 1);
    }
  });

  it("bank performance reports last and best scores", () => {
    const first = stored("exam-1", "concurso-2024", "2026-11-20T10:10:00.000Z", 2, 5);
    const second = stored("exam-2", "concurso-2024", "2026-11-22T10:10:00.000Z", 4, 5);
    const third = stored("exam-3", "concurso-2024", "2026-11-24T10:10:00.000Z", 3, 4);
    const other = stored("exam-4", "outro-banco", "2026-11-25T10:10:00.000Z", 1, 2);

    const summary = summarizeProgress([third, first, other, second], []);
    assert.deepEqual(
      summary.banks.map((entry) => entry.bankId),
      ["concurso-2024", "outro-banco"],
    );
    const bank = summary.banks[0];
    assert.ok(bank);
    assert.equal(bank.exams, 3);
    assert.deepEqual(bank.last, { correct: 3, total: 4, at: "2026-11-24T10:10:00.000Z" });
    assert.deepEqual(bank.best, { correct: 4, total: 5 });
    assert.equal(summary.examCount, 4);
  });
});
