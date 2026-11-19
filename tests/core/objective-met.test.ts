/**
 * S-64 — one pure predicate for "the objective of this target is met".
 *
 * `objectiveMet` ignores `later_retrieval` (the schedule's job, invariant 5) and
 * requires every other slot. It must never claim an objective is met where
 * `advanceAllowed` (S-41) would refuse `advance` at Gate.
 *
 * Oracle: docs/specs/S-64.md, docs/architecture/harness-specification.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { advanceAllowed, objectiveMet } from "../../src/core/policy.ts";
import type { Retention, SlotKind, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

const SLOT_KINDS: readonly SlotKind[] = [
  "closed_production",
  "distinction",
  "new_item_execution",
  "unlabelled_selection",
  "later_retrieval",
];

function targetWith(requiredSlots: readonly SlotKind[], retention: Retention = "fluente"): Target {
  return {
    targetId: `objective-${retention}`,
    statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention,
    requiredSlots,
    hiddenCues: [],
    publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
  };
}

function filled(...slots: SlotKind[]): Array<{ slot: SlotKind }> {
  return slots.map((slot) => ({ slot }));
}

/** Every subset of the slot catalog, as filled-slot records. */
function everySubset(): Array<{ slot: SlotKind }>[] {
  const subsets: Array<{ slot: SlotKind }>[] = [];
  for (let mask = 0; mask < 1 << SLOT_KINDS.length; mask++) {
    const slots = SLOT_KINDS.filter((_, index) => (mask & (1 << index)) !== 0);
    subsets.push(filled(...slots));
  }
  return subsets;
}

describe("S-64 — explicit stop criterion", () => {
  it("objectiveMet ignores later_retrieval and needs every other required slot", () => {
    const fluent = targetWith(["closed_production", "new_item_execution", "later_retrieval"]);

    assert.equal(objectiveMet(fluent, []), false);
    assert.equal(objectiveMet(fluent, filled("later_retrieval")), false, "later_retrieval alone proves nothing");
    assert.equal(objectiveMet(fluent, filled("closed_production")), false);
    assert.equal(objectiveMet(fluent, filled("new_item_execution")), false, "closed_production is still required");
    assert.equal(objectiveMet(fluent, filled("closed_production", "later_retrieval")), false);
    assert.equal(objectiveMet(fluent, filled("closed_production", "new_item_execution")), true);
    assert.equal(
      objectiveMet(fluent, filled("closed_production", "new_item_execution", "later_retrieval")),
      true,
      "later_retrieval neither adds nor removes the objective",
    );

    // Every other required slot counts, not just the two production slots.
    const conceptual = targetWith(["closed_production", "distinction", "later_retrieval"]);
    assert.equal(objectiveMet(conceptual, filled("closed_production")), false);
    assert.equal(objectiveMet(conceptual, filled("closed_production", "distinction")), true);

    // A target whose only required slot is later_retrieval is met only after one
    // closed production; otherwise an empty requirement would be met too soon.
    const retrievalOnly = targetWith(["later_retrieval"]);
    assert.equal(objectiveMet(retrievalOnly, []), false);
    assert.equal(objectiveMet(retrievalOnly, filled("later_retrieval")), false);
    assert.equal(objectiveMet(retrievalOnly, filled("closed_production")), true);

    const descartar = targetWith([], "descartar");
    assert.equal(objectiveMet(descartar, []), false, "an empty requirement is not met before any evidence");
  });

  it("a consultar target with only closed_production is met after one unaided closed production", () => {
    const consultar = targetWith(["closed_production"], "consultar");

    assert.equal(objectiveMet(consultar, []), false);
    assert.equal(
      objectiveMet(consultar, filled("new_item_execution")),
      false,
      "an unrequired slot does not satisfy it",
    );
    assert.equal(objectiveMet(consultar, filled("later_retrieval")), false);
    assert.equal(objectiveMet(consultar, filled("closed_production")), true);
    assert.equal(objectiveMet(consultar, filled("closed_production", "later_retrieval")), true);
  });

  it("objectiveMet agrees with advanceAllowed at Gate for every fluente target in the catalogs", () => {
    const fluentTargets = loadCatalogSet().targets.filter((target) => target.retention === "fluente");
    assert.ok(fluentTargets.length > 0, "the catalogs contain fluente targets");

    const subsets = everySubset();
    for (const target of fluentTargets) {
      let metSubsets = 0;
      for (const subset of subsets) {
        const met = objectiveMet(target, subset);
        if (!met) continue;
        metSubsets += 1;
        assert.equal(
          advanceAllowed(target, "Gate", subset),
          true,
          `${target.targetId}: objectiveMet(${subset.map((entry) => entry.slot).join(", ") || "none"}) must imply advanceAllowed at Gate`,
        );
      }
      assert.ok(metSubsets > 0, `${target.targetId}: at least one filled subset meets the objective`);

      // The canonical way to meet it: the required slots minus later_retrieval.
      const requiredProduction = target.requiredSlots.filter((slot) => slot !== "later_retrieval");
      assert.equal(objectiveMet(target, filled(...requiredProduction)), true);
      assert.equal(advanceAllowed(target, "Gate", filled(...requiredProduction)), true);
    }
  });
});
