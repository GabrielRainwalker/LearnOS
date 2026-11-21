/**
 * S-69 — transversal skills and typed relations in the catalog.
 *
 * Oracle: docs/specs/S-69.md. Every target may name the skills it exercises and
 * the relations it has beyond prerequisites (`deepening`, `application`).
 * `deps` stays the single source for `prerequisite`; both repository catalogs
 * and profile overlays are validated by the same loader.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { loadCatalogSet, parseCatalog, targetsWithSkill } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

function withOverlay(name: string, file: unknown, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-catalog-skills-"));
  try {
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(file));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function overlayTarget(targetId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    targetId,
    statement: "Calcular d_hkl cúbico para um item do percurso do aprendiz.",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      a_nm: 0.4049,
      hkl: [4, 0, 0],
      wavelength_nm: 0.1542,
      order: 1,
    },
    discipline: "Cristalografia",
    ...extra,
  };
}

function overlayFile(entries: Record<string, unknown>): Record<string, unknown> {
  return {
    packId: crystallographyPack.id,
    version: crystallographyPack.version,
    targets: [],
    courses: [],
    ...entries,
  };
}

describe("S-69 — catalog skills and typed relations", () => {
  it("repository targets carry their skills and relations", () => {
    const { targets } = loadCatalogSet();

    const braggTargets = ["ponder-bragg-2theta", "aluminium-bragg-200", "nickel-bragg-220"];
    for (const targetId of braggTargets) {
      const target = targets.find((candidate) => candidate.targetId === targetId);
      assert.ok(target, `${targetId} is in the catalog`);
      assert.deepEqual(target.skills, ["dhkl-cubic", "bragg-law", "two-theta"]);
    }

    const nickel = targets.find((target) => target.targetId === "nickel-bragg-220");
    assert.ok(nickel, "the nickel target is in the catalog");
    assert.deepEqual(nickel.relations, [{ kind: "application", target: "ponder-bragg-2theta" }]);

    const arithmetic = ["adicao-tres-grupos", "adicao-tres-grupos-02", "adicao-tres-grupos-03"];
    for (const targetId of arithmetic) {
      const target = targets.find((candidate) => candidate.targetId === targetId);
      assert.ok(target, `${targetId} is in the catalog`);
      assert.deepEqual(target.skills, ["adicao-com-reagrupamento"]);
    }

    for (const targetId of ["adicao-tres-grupos-02", "adicao-tres-grupos-03"]) {
      const target = targets.find((candidate) => candidate.targetId === targetId);
      assert.ok(target, `${targetId} is in the catalog`);
      assert.deepEqual(target.relations, [{ kind: "deepening", target: "adicao-tres-grupos" }]);
    }
    assert.equal(targets.find((target) => target.targetId === "adicao-tres-grupos")?.relations, undefined);
  });

  it("an overlay may add skills and relations to its own targets", () => {
    withOverlay(
      "overlay",
      overlayFile({
        targets: [
          overlayTarget("overlay-bragg-400", {
            skills: ["bragg-law", "unit-cell"],
            relations: [
              { kind: "deepening", target: "overlay-bragg-311" },
              { kind: "application", target: "ponder-bragg-2theta" },
            ],
          }),
          overlayTarget("overlay-bragg-311"),
        ],
      }),
      (dir) => {
        const { targets } = loadCatalogSet(dir);

        const added = targets.find((target) => target.targetId === "overlay-bragg-400");
        assert.ok(added, "the overlay target is loaded");
        assert.deepEqual(added.skills, ["bragg-law", "unit-cell"]);
        assert.deepEqual(added.relations, [
          { kind: "deepening", target: "overlay-bragg-311" },
          { kind: "application", target: "ponder-bragg-2theta" },
        ]);
      },
    );
  });

  it("bad skill ids, unknown or self relations, duplicates and kind prerequisite are refused", () => {
    const badSkill = overlayFile({
      targets: [overlayTarget("overlay-a", { skills: ["Bragg-Law"] })],
    });
    withOverlay("bad-skill", badSkill, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /skill id/);
    });

    const unknownRelation = overlayFile({
      targets: [
        overlayTarget("overlay-a", {
          relations: [{ kind: "deepening", target: "missing-target" }],
        }),
      ],
    });
    withOverlay("unknown-relation", unknownRelation, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /missing-target/);
    });

    const selfRelation = overlayFile({
      targets: [
        overlayTarget("overlay-a", {
          relations: [{ kind: "application", target: "overlay-a" }],
        }),
      ],
    });
    withOverlay("self-relation", selfRelation, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /itself/);
    });

    const duplicateSkills = overlayFile({
      targets: [overlayTarget("overlay-a", { skills: ["bragg-law", "bragg-law"] })],
    });
    withOverlay("duplicate-skills", duplicateSkills, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /duplicate skill/);
    });

    const duplicateRelations = overlayFile({
      targets: [
        overlayTarget("overlay-a", {
          relations: [
            { kind: "deepening", target: "ponder-bragg-2theta" },
            { kind: "deepening", target: "ponder-bragg-2theta" },
          ],
        }),
      ],
    });
    withOverlay("duplicate-relations", duplicateRelations, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /duplicate relation/);
    });

    const prerequisite = overlayFile({
      targets: [
        overlayTarget("overlay-a", {
          relations: [{ kind: "prerequisite", target: "ponder-bragg-2theta" }],
        }),
      ],
    });
    withOverlay("prerequisite", prerequisite, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /use deps/);
    });

    const otherKind = overlayFile({
      targets: [
        overlayTarget("overlay-a", {
          relations: [{ kind: "related", target: "ponder-bragg-2theta" }],
        }),
      ],
    });
    withOverlay("other-kind", otherKind, (dir) => {
      assert.throws(() => loadCatalogSet(dir), /kind/);
    });
  });

  it("targetsWithSkill returns every target that exercises the skill", () => {
    const set = loadCatalogSet();

    assert.deepEqual(
      targetsWithSkill(set, "bragg-law").map((target) => target.targetId),
      ["ponder-bragg-2theta", "aluminium-bragg-200", "nickel-bragg-220", "bragg-derivation"],
    );
    assert.deepEqual(
      targetsWithSkill(set, "derivation-reasoning").map((target) => target.targetId),
      ["bragg-derivation"],
    );
    assert.deepEqual(
      targetsWithSkill(set, "adicao-com-reagrupamento").map((target) => target.targetId),
      ["adicao-tres-grupos", "adicao-tres-grupos-02", "adicao-tres-grupos-03"],
    );
    assert.deepEqual(targetsWithSkill(set, "unknown-skill"), []);
  });

  it("a catalog without the new fields loads exactly as before", () => {
    const catalog = {
      packId: crystallographyPack.id,
      version: crystallographyPack.version,
      targets: [
        {
          targetId: "legacy-target",
          statement: "Calcular d_hkl cúbico e θ pela Lei de Bragg.",
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: [],
          publicParameters: {
            a_nm: 0.3615,
            hkl: [1, 1, 1],
            wavelength_nm: 0.1542,
            order: 1,
          },
        },
      ],
    };

    const parsed = parseCatalog(crystallographyPack.id, catalog);
    assert.deepEqual(parsed, {
      targets: [
        {
          targetId: "legacy-target",
          statement: "Calcular d_hkl cúbico e θ pela Lei de Bragg.",
          domainId: crystallographyPack.id,
          domainVersion: crystallographyPack.version,
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: [],
          publicParameters: {
            a_nm: 0.3615,
            hkl: [1, 1, 1],
            wavelength_nm: 0.1542,
            order: 1,
          },
        },
      ],
    });

    const target = parsed.targets[0];
    assert.ok(target);
    assert.equal("skills" in target, false);
    assert.equal("relations" in target, false);
  });
});
