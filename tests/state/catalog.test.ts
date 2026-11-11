/**
 * S-05: the exercise catalog. Acceptance tests named in docs/specs/S-05.md.
 *
 * Targets and items are versioned data per pack. `/study` binds a catalog
 * target; it never invents one from CLI text.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CRYSTALLOGRAPHY_ID } from "../../src/packs/crystallography/index.ts";
import { getPack } from "../../src/packs/registry.ts";
import { CatalogError, loadCatalog, validateCatalog } from "../../src/state/catalog.ts";

describe("exercise catalog", () => {
  it("loads the crystallography catalog and every target references the registered pack version", () => {
    const pack = getPack(CRYSTALLOGRAPHY_ID);
    const { targets } = loadCatalog(CRYSTALLOGRAPHY_ID, pack);

    assert.ok(targets.length >= 3, `expected at least 3 targets, got ${targets.length}`);

    const seen = new Set<string>();
    for (const target of targets) {
      assert.equal(target.domainId, pack.id, `target ${target.targetId} names another pack`);
      assert.equal(target.domainVersion, pack.version, `target ${target.targetId} names another pack version`);
      assert.ok(!seen.has(target.targetId), `duplicate targetId ${target.targetId}`);
      seen.add(target.targetId);
      assert.ok(target.statement.length > 0, `target ${target.targetId} has no statement`);
      for (const slot of target.requiredSlots) {
        assert.ok(
          pack.defaultSlots(target.retention).includes(slot),
          `target ${target.targetId} requires slot ${slot} for retention ${target.retention}`,
        );
      }
    }

    const ponder = targets.find((target) => target.targetId === "ponder-bragg-2theta");
    assert.ok(ponder, "the Ponder target is in the catalog");
    assert.equal(ponder.retention, "fluente");
    assert.deepEqual(ponder.publicParameters, {
      material: "Cu",
      structure: "CFC",
      a_nm: 0.3615,
      hkl: [1, 1, 1],
      wavelength_nm: 0.1542,
      order: 1,
    });
  });

  it("rejects a target whose requiredSlots are not a subset of pack.defaultSlots(retention)", () => {
    const pack = getPack(CRYSTALLOGRAPHY_ID);
    const widened = {
      packId: pack.id,
      packVersion: pack.version,
      targets: [
        {
          targetId: "widens-slots",
          statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Al (220)",
          domainId: pack.id,
          domainVersion: pack.version,
          retention: "consultar",
          // `later_retrieval` belongs to fluente only; a target may narrow, never widen.
          requiredSlots: ["closed_production", "later_retrieval"],
          hiddenCues: [],
          publicParameters: { a_nm: 0.4049, hkl: [2, 2, 0], wavelength_nm: 0.1542, order: 1 },
        },
      ],
    };

    assert.throws(
      () => validateCatalog(pack, widened),
      (error: unknown) => error instanceof CatalogError && /requiredSlots/.test(error.message),
    );
  });
});
