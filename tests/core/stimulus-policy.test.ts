/**
 * S-136 core — an approved book figure is part of the current item (ADR-014 §4).
 *
 * `figureVisible` already knows the phase rule (invariant 3) and the bank
 * stimulus of a running simulation (S-124). S-136 adds one exception: while the
 * phase hides the source, the figure the current item names stays visible when
 * the learner approved it as a stimulus. Approval alone is not enough, and
 * naming alone is not enough.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { figureVisible } from "../../src/core/policy.ts";

const ITEM = "item-livro-1";
const FIGURE = "manual-p12-1";
const OTHER_FIGURE = "manual-p12-2";

function closed(assetId: string, questionFigureIds: readonly string[], approvedStimulus: boolean): boolean {
  return figureVisible({
    phase: "ClosedAttempt",
    mode: "study",
    assetId,
    currentQuestionId: ITEM,
    questionFigureIds,
    approvedStimulus,
  });
}

describe("S-136 — approved stimulus figures", () => {
  it("an approved figure named by the current item is visible in the closed phase", () => {
    assert.equal(closed(FIGURE, [FIGURE], true), true);

    for (const phase of ["ClosedAttempt", "Diagnose", "Intervene", "Vary", "ModelSelect", "Gate"] as const) {
      assert.equal(
        figureVisible({
          phase,
          mode: "study",
          assetId: FIGURE,
          currentQuestionId: ITEM,
          questionFigureIds: [FIGURE],
          approvedStimulus: true,
        }),
        true,
        `phase ${phase}`,
      );
    }

    // The source text itself is unaffected: the phase rule still decides it.
    assert.equal(
      figureVisible({
        phase: "Target",
        mode: "study",
        assetId: FIGURE,
        currentQuestionId: ITEM,
        questionFigureIds: [FIGURE],
        approvedStimulus: true,
      }),
      true,
      "an open phase shows the figure as before",
    );
  });

  it("an unapproved figure stays hidden in the closed phase", () => {
    assert.equal(closed(FIGURE, [FIGURE], false), false);
  });

  it("an approved figure not named by the current item stays hidden", () => {
    assert.equal(closed(OTHER_FIGURE, [FIGURE], true), false, "another item's figure");

    assert.equal(
      figureVisible({
        phase: "ClosedAttempt",
        mode: "study",
        assetId: OTHER_FIGURE,
        currentQuestionId: null,
        questionFigureIds: [],
        approvedStimulus: true,
      }),
      false,
      "an approved figure outside any current item",
    );

    // The S-124 simulation rule is unchanged: an approved figure of another
    // question of the same bank still follows the item, not the approval.
    assert.equal(
      figureVisible({
        phase: "ClosedAttempt",
        mode: "exam_simulation",
        assetId: OTHER_FIGURE,
        currentQuestionId: "q-1",
        questionFigureIds: [FIGURE],
        approvedStimulus: true,
      }),
      false,
    );
  });
});
