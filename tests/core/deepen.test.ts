/**
 * S-160 — the pure rule that opens Aprofundar (ADR-017 §6).
 *
 * A subject opens only for `retention: "fluente"` with every non-retrieval slot
 * filled. That is the schedule's condition (invariant 5), so the test pins the
 * same boundary: `later_retrieval` is never required, and a filled slot set
 * never overrides a non-fluent retention.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { deepenUnlocked } from "../../src/core/deepen.ts";
import type { Retention, SlotKind, Target } from "../../src/core/types.ts";

function target(retention: Retention, requiredSlots: readonly SlotKind[] = []): Target {
  return {
    targetId: "cmp-bragg",
    statement: "Comparar a Lei de Bragg com outros manuais sobre difração.",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention,
    requiredSlots,
    hiddenCues: [],
    publicParameters: { sourceId: "manual", chapterOrd: 1, category: "reconhecer", itemId: "manual-cap1-1" },
  };
}

describe("S-160 — deepenUnlocked", () => {
  it("a non-fluent target is locked", () => {
    for (const retention of ["descartar", "consultar"] as const) {
      const candidate = target(retention, ["closed_production", "new_item_execution", "later_retrieval"]);
      assert.equal(
        deepenUnlocked(candidate, ["closed_production", "new_item_execution", "later_retrieval"]),
        false,
        `${retention} never opens Aprofundar, even with every slot filled`,
      );
    }
  });

  it("a fluent target with every non-retrieval slot filled is unlocked", () => {
    const candidate = target("fluente", ["closed_production", "new_item_execution", "later_retrieval"]);

    assert.equal(deepenUnlocked(candidate, ["closed_production", "new_item_execution"]), true);
    assert.equal(
      deepenUnlocked(candidate, ["closed_production", "new_item_execution", "later_retrieval"]),
      true,
      "later_retrieval is the schedule's job and never blocks the subject",
    );
    assert.equal(
      deepenUnlocked(candidate, ["closed_production"]),
      false,
      "one missing non-retrieval slot still locks the subject",
    );
  });
});
