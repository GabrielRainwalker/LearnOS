/**
 * S-85 — `mergeIntoOverlay` is the pure half of `/library review approve`.
 *
 * It adds or replaces targets by `targetId` in the profile overlay document and
 * creates the schema `loadCatalogSet` reads when the file does not exist yet.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

const TARGET: Target = {
  targetId: "overlay-nickel-222",
  statement: "Calcular d_hkl, θ e 2θ do Ni (222) pela Lei de Bragg",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "consultar",
  requiredSlots: ["closed_production"],
  hiddenCues: ["Bragg"],
  publicParameters: { material: "Ni", a_nm: 0.3524, hkl: [2, 2, 2], wavelength_nm: 0.1542, order: 1 },
  discipline: "Cristalografia",
  skills: ["dhkl-cubic", "bragg-law"],
  sourceIds: ["manual"],
};

describe("S-85 — catalog overlay", () => {
  it("mergeIntoOverlay creates a valid overlay and replaces a target with the same id", () => {
    const created = mergeIntoOverlay(null, crystallographyPack.id, [TARGET]);
    const document = JSON.parse(created) as {
      packId: string;
      version: string;
      targets: Target[];
      courses: unknown[];
    };

    assert.equal(document.packId, crystallographyPack.id);
    assert.equal(document.version, crystallographyPack.version);
    assert.deepEqual(document.courses, []);
    assert.equal(document.targets.length, 1);
    assert.equal(document.targets[0]?.targetId, TARGET.targetId);

    // The created document is a profile overlay `loadCatalogSet` accepts.
    const dir = mkdtempSync(join(tmpdir(), "learnos-s85-overlay-"));
    try {
      writeFileSync(join(dir, "manual.crystallography.cubic-bragg.json"), created, "utf8");
      const catalog = loadCatalogSet(dir);
      const added = catalog.targets.find((target) => target.targetId === TARGET.targetId);
      assert.ok(added, "the overlay target is loaded");
      assert.equal(added.domainId, crystallographyPack.id);
      assert.equal(added.statement, TARGET.statement);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const edited: Target = { ...TARGET, statement: "Novo enunciado para o mesmo alvo" };
    const replaced = mergeIntoOverlay(created, crystallographyPack.id, [edited]);
    const after = JSON.parse(replaced) as { targets: Target[] };
    assert.equal(after.targets.length, 1, "the same targetId is replaced, not duplicated");
    assert.equal(after.targets[0]?.targetId, TARGET.targetId);
    assert.equal(after.targets[0]?.statement, edited.statement);
  });
});
