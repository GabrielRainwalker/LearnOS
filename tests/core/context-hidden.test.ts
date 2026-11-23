/**
 * S-68: the `context` hook hides by kind.
 *
 * `hiddenKinds` answers which kinds the harness hides now (only the source,
 * while the source is closed). `shouldDrop` decides per tool-result details and
 * accepts the legacy `learningOsSource` flag. Unknown kinds and malformed
 * details are never dropped: a typo cannot hide arbitrary content.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type HiddenKind, hiddenKinds, shouldDrop } from "../../src/core/context.ts";
import { INVESTIGATION_PHASES } from "../../src/core/investigation.ts";
import { visibilityForPhase } from "../../src/core/policy.ts";
import type { Phase } from "../../src/core/types.ts";

const PHASES: readonly Phase[] = [
  "Target",
  "Input",
  "ClosedAttempt",
  "Diagnose",
  "Intervene",
  "Vary",
  "ModelSelect",
  "Gate",
  "Schedule",
  "Advance",
  "Prerequisite",
];

describe("context hidden kinds", () => {
  it("hiddenKinds hides the source exactly when visibilityForPhase says hidden", () => {
    for (const phase of PHASES) {
      const kinds = hiddenKinds({ sourceVisibility: visibilityForPhase(phase) });
      assert.equal(
        kinds.has("source"),
        visibilityForPhase(phase) === "hidden",
        `source hiding follows visibilityForPhase in ${phase}`,
      );
      assert.equal(kinds.has("figure"), false, `figure is never hidden yet (${phase})`);
      assert.equal(kinds.has("expected_solution"), false, `expected_solution is never hidden yet (${phase})`);
    }
  });

  it("shouldDrop accepts the legacy learningOsSource flag and the new learningOsHidden kind", () => {
    const hidden = hiddenKinds({ sourceVisibility: "hidden" });
    const visible = hiddenKinds({ sourceVisibility: "visible" });

    assert.equal(shouldDrop({ learningOsSource: true }, hidden), true);
    assert.equal(shouldDrop({ learningOsHidden: { kind: "source" } }, hidden), true);
    assert.equal(shouldDrop({ learningOsSource: true }, visible), false);
    assert.equal(shouldDrop({ learningOsHidden: { kind: "source" } }, visible), false);
  });

  it("expected_solution is hidden exactly during evaluation", () => {
    for (const phase of INVESTIGATION_PHASES) {
      const kinds = hiddenKinds({ sourceVisibility: "visible", investigationPhase: phase });
      assert.equal(
        kinds.has("expected_solution"),
        phase === "evaluation",
        `expected_solution hiding follows the investigation phase in ${phase}`,
      );
      assert.equal(kinds.has("source"), false, `an investigation never hides the source (${phase})`);
    }

    // The source rule keeps working while an investigation is in evaluation.
    const together = hiddenKinds({ sourceVisibility: "hidden", investigationPhase: "evaluation" });
    assert.equal(together.has("source"), true);
    assert.equal(together.has("expected_solution"), true);

    // No open investigation: the prediction is not hidden by the source rule.
    const noInvestigation = hiddenKinds({ sourceVisibility: "hidden", investigationPhase: null });
    assert.equal(noInvestigation.has("source"), true);
    assert.equal(noInvestigation.has("expected_solution"), false);
  });

  it("unknown kinds and malformed details are never dropped", () => {
    const all: ReadonlySet<HiddenKind> = new Set(["source", "figure", "expected_solution"]);
    const malformed: readonly unknown[] = [
      undefined,
      null,
      "learningOsSource",
      42,
      [],
      {},
      { learningOsSource: false },
      { learningOsHidden: null },
      { learningOsHidden: "source" },
      { learningOsHidden: {} },
      { learningOsHidden: { kind: 42 } },
      { learningOsHidden: { kind: "solution" } },
      { learningOsHidden: { kind: "source " } },
    ];

    for (const details of malformed) {
      assert.equal(shouldDrop(details, all), false, `not dropped: ${JSON.stringify(details)}`);
    }

    // A named kind is dropped only when the harness currently hides it.
    assert.equal(shouldDrop({ learningOsHidden: { kind: "figure" } }, all), true);
    assert.equal(
      shouldDrop({ learningOsHidden: { kind: "figure" } }, hiddenKinds({ sourceVisibility: "hidden" })),
      false,
    );
  });
});
