/**
 * S-154 — the pure diagnostic training step machine.
 *
 * A wrong answer stops the training on its question: diagnose, remediate and
 * retest with another bank question of the same skill. The retest never repeats
 * the missed question; when the bank has no other question of that skill it is
 * skipped and the training continues.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type DiagnosticStepState, nextDiagnosticStep, type QuestionMeta } from "../../src/core/exam.ts";

const BANK: readonly QuestionMeta[] = [
  {
    questionId: "q-bragg-1",
    origin: "official",
    kind: "multiple_choice",
    statement: "Qual é o ângulo de Bragg para (111)?",
    options: ["21,68°", "31,00°"],
    skills: ["bragg-law"],
  },
  {
    questionId: "q-bragg-2",
    origin: "official",
    kind: "multiple_choice",
    statement: "Calcule 2θ para a reflexão (200).",
    options: ["25,30°", "50,60°"],
    skills: ["bragg-law"],
  },
  {
    questionId: "q-dhkl-1",
    origin: "official",
    kind: "short_answer",
    statement: "Qual é o espaçamento interplanar de (111)?",
    skills: ["dhkl-cubic"],
  },
  {
    questionId: "q-other",
    origin: "official",
    kind: "multiple_choice",
    statement: "Qual é a ordem de reflexão?",
    options: ["1", "2"],
    skills: ["order-of-reflection"],
  },
];

describe("S-154 — diagnostic training steps", () => {
  it("a wrong answer moves to diagnose, then remediate, then retest", () => {
    const drawn = ["q-bragg-1", "q-other"];
    const asked: DiagnosticStepState = {
      drawn,
      answered: { "q-bragg-1": false },
      phase: "ask",
      current: "q-bragg-1",
    };

    assert.deepEqual(nextDiagnosticStep(asked, BANK), {
      kind: "diagnose",
      questionId: "q-bragg-1",
      skill: "bragg-law",
    });

    assert.deepEqual(nextDiagnosticStep({ ...asked, phase: "diagnose" }, BANK), {
      kind: "remediate",
      skill: "bragg-law",
    });

    assert.deepEqual(nextDiagnosticStep({ ...asked, phase: "remediate" }, BANK), {
      kind: "retest",
      questionId: "q-bragg-2",
      skill: "bragg-law",
    });
  });

  it("the retest question is a different question of the same skill", () => {
    const state: DiagnosticStepState = {
      drawn: ["q-bragg-1"],
      answered: { "q-bragg-1": false },
      phase: "remediate",
      current: "q-bragg-1",
    };

    const step = nextDiagnosticStep(state, BANK);
    assert.equal(step.kind, "retest");
    assert.ok(step.kind === "retest");
    assert.notEqual(step.questionId, "q-bragg-1", "the retest never repeats the missed question");
    assert.equal(step.skill, "bragg-law");
    const retest = BANK.find((question) => question.questionId === step.questionId);
    assert.ok(retest?.skills?.includes("bragg-law"), "the retest exercises the same skill");
  });

  it("with no other question of the skill the retest is skipped with a note", () => {
    const state: DiagnosticStepState = {
      drawn: ["q-dhkl-1", "q-other"],
      answered: { "q-dhkl-1": false },
      phase: "remediate",
      current: "q-dhkl-1",
    };

    // No other `dhkl-cubic` question in the bank: the step skips the retest and
    // resumes the draw on the next question, where the caller adds the note.
    const step = nextDiagnosticStep(state, BANK);
    assert.notEqual(step.kind, "retest");
    assert.deepEqual(step, { kind: "ask", questionId: "q-other" });

    const lastQuestion: DiagnosticStepState = {
      drawn: ["q-dhkl-1"],
      answered: { "q-dhkl-1": false },
      phase: "remediate",
      current: "q-dhkl-1",
    };
    assert.deepEqual(nextDiagnosticStep(lastQuestion, BANK), { kind: "done" });
  });

  it("a correct answer continues to the next drawn question, then finishes", () => {
    assert.deepEqual(
      nextDiagnosticStep(
        { drawn: ["q-bragg-1", "q-other"], answered: { "q-bragg-1": true }, phase: "ask", current: "q-bragg-1" },
        BANK,
      ),
      { kind: "ask", questionId: "q-other" },
    );
    assert.deepEqual(
      nextDiagnosticStep(
        {
          drawn: ["q-bragg-1", "q-other"],
          answered: { "q-bragg-1": true, "q-other": true },
          phase: "ask",
          current: "q-other",
        },
        BANK,
      ),
      { kind: "done" },
    );
  });
});
