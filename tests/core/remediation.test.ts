/**
 * S-73 — the remediation plan and the retest rule, pure.
 *
 * The microlesson is a `consultar` derived practice: a fresh item from the
 * pack, its own item id, and lineage to the original target and to the
 * attempts that confirmed the gap. Only the derived target's closed production
 * closes the gap.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Gap } from "../../src/core/gaps.ts";
import { retestPassed } from "../../src/core/remediation.ts";
import type { Target } from "../../src/core/types.ts";
import { planRemediation } from "../../src/ingestion/remediation.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

const ORIGINAL: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg para Cu (111)",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: ["Bragg", "nλ = 2d"],
  publicParameters: { material: "Cu", a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
  skills: ["dhkl-cubic", "bragg-law"],
};

const GAP: Gap = {
  skill: "dhkl-cubic",
  diagnosis: "sem_modelo",
  attempts: ["a-1", "a-2"],
  sessions: 2,
  openedAt: "2026-11-19T12:00:00.000Z",
};

const vary = crystallographyPack.varyItem.bind(crystallographyPack);

describe("S-73 — remediation plan", () => {
  it("the microlesson is a derived target with lineage to the original and a new item id", () => {
    const plan = planRemediation(GAP, { targets: [ORIGINAL] }, vary, new Set(), 1);

    assert.equal(plan.skill, "dhkl-cubic");
    assert.equal(plan.diagnosis, "sem_modelo");
    assert.equal(plan.fromTargetId, ORIGINAL.targetId);
    assert.deepEqual(plan.gapAttemptIds, ["a-1", "a-2"]);

    assert.equal(plan.derived.targetId, "ponder-bragg-2theta-rem-1");
    assert.equal(plan.derived.itemId, plan.derived.targetId, "the item id names the derived target");
    assert.deepEqual(plan.derived.lineage, { from: ORIGINAL.targetId });
    assert.equal(plan.derived.retention, "consultar");
    assert.deepEqual(plan.derived.requiredSlots, ["closed_production"], "the retest needs one closed production");
    assert.notDeepEqual(
      plan.derived.publicParameters,
      ORIGINAL.publicParameters,
      "the pack produced a new item, not a copy of the original",
    );
    assert.deepEqual(plan.derived.skills, ORIGINAL.skills, "the derived item still exercises the gap's skill");
  });

  it("planRemediation never reuses an item the learner already attempted", () => {
    const spent = new Set(["ponder-bragg-2theta-rem-1", "ponder-bragg-2theta-rem-2", "ponder-bragg-2theta"]);

    const plan = planRemediation(GAP, { targets: [ORIGINAL] }, vary, spent, 1);

    assert.equal(plan.derived.itemId, "ponder-bragg-2theta-rem-3", "the sequence advances past every spent item");
    assert.equal(plan.remediationId, "rem-ponder-bragg-2theta-3");
    assert.equal(spent.has(plan.derived.itemId), false);

    // After the learner attempts that item, the next remediation skips it too.
    spent.add(plan.derived.itemId);
    const next = planRemediation(GAP, { targets: [ORIGINAL] }, vary, spent, 3);
    assert.equal(next.derived.itemId, "ponder-bragg-2theta-rem-4");
  });

  it("retestPassed requires the derived target's closed_production slot", () => {
    assert.equal(retestPassed(["closed_production"]), true);
    assert.equal(retestPassed(["later_retrieval", "closed_production"]), true);
    assert.equal(retestPassed(["new_item_execution"]), false);
    assert.equal(retestPassed(["unlabelled_selection", "later_retrieval"]), false);
    assert.equal(retestPassed([]), false);
  });
});
