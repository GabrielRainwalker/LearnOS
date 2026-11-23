/**
 * S-97 — the pure catalog × corpus comparison behind `/coverage`.
 *
 * The report names four gaps by id: targets the catalog declares without any
 * `sourceIds`, those `sourceIds` that were never imported (or imported with no
 * block), skills no sourced target exercises, and imported sources no target
 * references. No model call and no network.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { coverage } from "../../src/ingestion/coverage.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

function target(targetId: string, options: { sourceIds?: readonly string[]; skills?: readonly string[] } = {}): Target {
  return {
    targetId,
    statement: `Alvo de teste ${targetId}`,
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    ...(options.sourceIds === undefined ? {} : { sourceIds: [...options.sourceIds] }),
    ...(options.skills === undefined ? {} : { skills: [...options.skills] }),
  };
}

describe("S-97 — coverage", () => {
  it("reports targets without sources and sourceIds that were never imported", () => {
    const catalog = {
      targets: [
        target("sem-fontes"),
        target("fonte-importada", { sourceIds: ["manual"] }),
        target("fonte-fantasma", { sourceIds: ["fantasma"] }),
        target("fonte-vazia", { sourceIds: ["manual", "vazia"] }),
        target("lista-vazia", { sourceIds: [] }),
      ],
    };

    const report = coverage(catalog, [
      { sourceId: "manual", blocks: 3 },
      { sourceId: "vazia", blocks: 0 },
    ]);

    assert.deepEqual(report.targetsWithoutSources, ["sem-fontes", "lista-vazia"]);
    assert.deepEqual(report.missingSources, [
      { targetId: "fonte-fantasma", sourceId: "fantasma" },
      { targetId: "fonte-vazia", sourceId: "vazia" },
    ]);
  });

  it("a skill is uncovered when no target with imported sources exercises it", () => {
    const catalog = {
      targets: [
        target("com-fonte", { sourceIds: ["manual"], skills: ["bragg-law", "dhkl-cubic"] }),
        target("fonte-ausente", { sourceIds: ["fantasma"], skills: ["dhkl-cubic", "skill-sem-fonte"] }),
        target("fonte-vazia", { sourceIds: ["vazia"], skills: ["skill-fonte-vazia"] }),
        target("sem-fontes", { skills: ["skill-sem-fontes"] }),
      ],
    };

    const report = coverage(catalog, [
      { sourceId: "manual", blocks: 2 },
      { sourceId: "vazia", blocks: 0 },
    ]);

    assert.deepEqual(report.uncoveredSkills, ["skill-sem-fonte", "skill-fonte-vazia", "skill-sem-fontes"]);
  });

  it("an imported source no target references is listed as unused", () => {
    const catalog = {
      targets: [
        target("usa-manual", { sourceIds: ["manual"] }),
        target("aponta-fantasma", { sourceIds: ["fantasma"] }),
      ],
    };

    const report = coverage(catalog, [
      { sourceId: "manual", blocks: 4 },
      { sourceId: "nao-usada", blocks: 2 },
      { sourceId: "vazia", blocks: 0 },
    ]);

    assert.deepEqual(report.unusedSources, ["nao-usada", "vazia"]);
  });
});
