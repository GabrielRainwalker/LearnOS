/**
 * S-124 core — `figureVisible` (ADR-014 §2).
 *
 * During a simulation the source stays closed, but the figures the current
 * question needs are part of the item: they are visible while every other
 * figure, including another question's figure of the same bank, follows the
 * phase rule (invariant 3). Outside a simulation the phase rule is unchanged.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { figureVisible, visibilityForPhase } from "../../src/core/policy.ts";
import type { Phase } from "../../src/core/types.ts";

const CURRENT_QUESTION = "q-circuito";
const OTHER_QUESTION_FIGURE = "banco-figuras-q-grafico-f1";
const CURRENT_FIGURE = "banco-figuras-q-circuito-f1";

function duringExam(assetId: string, phase: Phase = "ClosedAttempt"): boolean {
  return figureVisible({
    phase,
    mode: "exam_simulation",
    assetId,
    currentQuestionId: CURRENT_QUESTION,
    questionFigureIds: [CURRENT_FIGURE],
    approvedStimulus: false,
  });
}

describe("S-124 — figure visibility", () => {
  it("during a simulation only the current question's figures are visible", () => {
    assert.equal(duringExam(CURRENT_FIGURE), true, "the current question's figure is part of the item");
    assert.equal(duringExam(OTHER_QUESTION_FIGURE), false, "an unlinked figure stays hidden");
    assert.equal(duringExam("figura-de-outra-fonte"), false);
    assert.equal(duringExam(CURRENT_FIGURE, "Diagnose"), true);
    assert.equal(duringExam(CURRENT_FIGURE, "Target"), true);
    assert.equal(
      duringExam(OTHER_QUESTION_FIGURE, "Target"),
      false,
      "even an open phase lists only the item's figures",
    );
  });

  it("a figure of another question in the same bank stays hidden", () => {
    // Both assets belong to `bank:banco-figuras`; only the one linked to the
    // question in front of the learner opens, in every exam phase.
    for (const phase of ["Target", "ClosedAttempt", "Diagnose", "Intervene"] as const) {
      assert.equal(duringExam(OTHER_QUESTION_FIGURE, phase), false, `phase ${phase}`);
      assert.equal(duringExam(CURRENT_FIGURE, phase), true, `phase ${phase}`);
    }
  });

  it("outside a simulation the phase rule decides as before", () => {
    for (const phase of ["Target", "Input", "Prerequisite", "Advance"] as const) {
      assert.equal(
        figureVisible({
          phase,
          mode: "study",
          assetId: CURRENT_FIGURE,
          currentQuestionId: null,
          questionFigureIds: [],
          approvedStimulus: false,
        }),
        visibilityForPhase(phase) === "visible",
        `study phase ${phase} follows visibilityForPhase`,
      );
    }
    for (const phase of ["ClosedAttempt", "Diagnose", "Intervene", "Gate"] as const) {
      assert.equal(
        figureVisible({
          phase,
          mode: "study",
          assetId: CURRENT_FIGURE,
          currentQuestionId: null,
          questionFigureIds: [],
          approvedStimulus: false,
        }),
        false,
        `study phase ${phase} keeps the source closed`,
      );
    }
    assert.equal(
      figureVisible({
        phase: "ClosedAttempt",
        mode: "study",
        assetId: CURRENT_FIGURE,
        currentQuestionId: CURRENT_QUESTION,
        questionFigureIds: [CURRENT_FIGURE],
        approvedStimulus: false,
      }),
      false,
      "a question link never opens a figure outside an exam simulation",
    );
  });
});
