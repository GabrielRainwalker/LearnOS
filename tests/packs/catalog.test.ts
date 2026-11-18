/**
 * S-05 — exercise catalog: targets and items come from the versioned catalog
 * file of each pack, never from parameters hard-coded in `/study`.
 *
 * Oracle: docs/specs/S-05.md. The loader binds the catalog to the registered
 * pack version and refuses a target that widens the pack's slots for its
 * retention.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadCatalog, parseCatalog } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

describe("exercise catalog", () => {
  it("loads the crystallography catalog and every target references the registered pack version", () => {
    const { targets } = loadCatalog(crystallographyPack.id);

    assert.equal(targets.length, 3);
    assert.ok(
      targets.some((target) => target.targetId === "ponder-bragg-2theta"),
      "the Ponder target is in the catalog",
    );

    for (const target of targets) {
      assert.equal(target.domainId, crystallographyPack.id);
      assert.equal(target.domainVersion, crystallographyPack.version);
      assert.ok(target.statement.trim().length > 0, `${target.targetId} has a statement`);
      assert.ok(
        target.requiredSlots.every((slot) => crystallographyPack.defaultSlots(target.retention).includes(slot)),
        `${target.targetId} requiredSlots stay within defaultSlots(${target.retention})`,
      );
    }
  });

  it("rejects a target whose requiredSlots are not a subset of pack.defaultSlots(retention)", () => {
    const catalog = {
      packId: crystallographyPack.id,
      version: crystallographyPack.version,
      targets: [
        {
          targetId: "widens-consultar",
          statement: "Calcular d_hkl e θ para um item de consulta.",
          retention: "consultar",
          // consultar allows only closed_production; this target asks for more.
          requiredSlots: ["closed_production", "new_item_execution"],
          hiddenCues: [],
          publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
        },
      ],
    };

    assert.throws(() => parseCatalog(crystallographyPack.id, catalog), /requiredSlots/);
  });
});
