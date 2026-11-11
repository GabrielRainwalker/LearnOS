/**
 * S-06 — arithmetic pack (integer addition of three groups, V1 UAT) and
 * derived practice identity/lineage.
 *
 * Oracle: docs/specs/S-06.md. The arithmetic verifier is exact integer
 * addition, never an LLM oracle: an off-by-one sum is wrong. A derived practice
 * is a new item with its own identity and a recorded parent; it is not a rename
 * of the original passage.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { derivePractice } from "../../src/ingestion/derived-practice.ts";
import { arithmeticPack, readParameters, sumAddends } from "../../src/packs/arithmetic/index.ts";
import { loadCatalog } from "../../src/packs/catalog.ts";

const target: Target = {
  targetId: "adicao-tres-grupos",
  statement: "Determine o total de fósforos. Registre a soma dos três grupos e o resultado, no formato de uma igualdade.",
  domainId: arithmeticPack.id,
  domainVersion: arithmeticPack.version,
  retention: "consultar",
  requiredSlots: arithmeticPack.defaultSlots("consultar"),
  hiddenCues: [],
  publicParameters: { addends: [5, 7, 2] },
};

describe("arithmetic pack", () => {
  it("verifies exact integer sums and refuses off-by-one", () => {
    const labelled = arithmeticPack.parseSubmission("soma = 14");
    assert.equal(labelled.formatError, null);
    assert.equal(labelled.values["sum"], 14);
    assert.equal(arithmeticPack.verify(target, labelled.values).ok, true);

    for (const raw of ["14", "5 + 7 + 2 = 14", "total: 14"]) {
      const parsed = arithmeticPack.parseSubmission(raw);
      assert.equal(parsed.formatError, null, raw);
      assert.equal(arithmeticPack.verify(target, parsed.values).ok, true, raw);
    }

    for (const wrong of [13, 15]) {
      const verification = arithmeticPack.verify(target, { sum: wrong });
      assert.equal(verification.ok, false, `sum ${wrong} must not verify`);
      assert.deepEqual(verification.failedFields, ["sum"]);
    }
    assert.equal(arithmeticPack.verify(target, { sum: 14.5 }).ok, false, "the sum must be an exact integer");
  });

  it("derived practice has a distinct itemId and keeps lineage to the original", () => {
    const { targets } = loadCatalog(arithmeticPack.id);
    const original = targets.find((candidate) => candidate.targetId === "adicao-tres-grupos");
    assert.ok(original, "the original Kiselev target is in the arithmetic catalog");

    const derived = derivePractice(original, { itemId: "adicao-tres-grupos-02", addends: [4, 9, 3] }, "consultar");

    assert.equal(derived.itemId, "adicao-tres-grupos-02");
    assert.notEqual(derived.itemId, original.targetId);
    assert.equal(derived.targetId, derived.itemId, "the derived practice has its own target identity");
    assert.deepEqual(derived.lineage, { from: original.targetId });
    assert.deepEqual(derived.publicParameters, { addends: [4, 9, 3] });
    assert.equal(arithmeticPack.verify(derived, { sum: 16 }).ok, true);
    assert.equal(arithmeticPack.verify(derived, { sum: 14 }).ok, false, "the parent's answer does not verify");
  });

  it("fluent derived target requires closed_production, new_item_execution, later_retrieval", () => {
    const { targets } = loadCatalog(arithmeticPack.id);
    const original = targets.find((candidate) => candidate.targetId === "adicao-tres-grupos");
    assert.ok(original);

    const derived = derivePractice(original, { itemId: "adicao-tres-grupos-03", addends: [8, 6, 5] }, "fluente");

    assert.equal(derived.retention, "fluente");
    assert.deepEqual(derived.requiredSlots, [
      "closed_production",
      "new_item_execution",
      "later_retrieval",
    ]);
    assert.deepEqual(derived.requiredSlots, arithmeticPack.defaultSlots("fluente"));
  });

  it("varyItem produces new addends whose total the old answer cannot verify", () => {
    const varied = arithmeticPack.varyItem(target.publicParameters, 1);
    const variedSum = sumAddends(readParameters(varied.publicParameters).addends);

    assert.notEqual(variedSum, 14, "the varied item requires a new total");
    assert.equal(arithmeticPack.verify({ ...target, publicParameters: varied.publicParameters }, { sum: 14 }).ok, false);
    assert.deepEqual(arithmeticPack.varyItem(target.publicParameters, 1), varied, "deterministic for the same seed");
  });
});
