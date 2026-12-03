/**
 * S-62 — disciplines, target dependencies and courses in the catalog, plus the
 * per-profile overlay in `<profile>/catalog/`.
 *
 * Oracle: docs/specs/S-62.md. The repository catalogs gain the new optional
 * fields; `loadCatalogSet` merges them with the overlay and refuses a bad
 * overlay instead of trusting it. `loadCatalog(packId)` keeps its result.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { arithmeticPack } from "../../src/packs/arithmetic/index.ts";
import { loadCatalog, loadCatalogSet, parseCatalog } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

function withOverlay(name: string, file: unknown, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-catalog-"));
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
    publicParameters: { a_nm: 0.4049, hkl: [4, 0, 0], wavelength_nm: 0.1542, order: 1 },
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

describe("S-62 — catalog disciplines, deps and courses", () => {
  it("repository catalogs load with disciplines, deps and one course per pack", () => {
    const { targets, courses } = loadCatalogSet();

    assert.ok(targets.length >= 6, "both repository packs contribute their targets");
    for (const target of targets) {
      assert.ok(
        typeof target.discipline === "string" && target.discipline.trim() !== "",
        `${target.targetId} declares a discipline`,
      );
    }

    const ponder = targets.find((target) => target.targetId === "ponder-bragg-2theta");
    assert.ok(ponder, "the Ponder target is in the catalog");
    assert.equal(ponder.discipline, "Cristalografia");
    assert.equal(ponder.deps, undefined, "the first target of the course has no prerequisite");

    const nickel = targets.find((target) => target.targetId === "nickel-bragg-220");
    assert.ok(nickel, "the nickel target is in the catalog");
    assert.deepEqual(nickel.deps, ["ponder-bragg-2theta"]);
    assert.equal(nickel.discipline, "Cristalografia");

    for (const target of targets.filter((candidate) => candidate.domainId === arithmeticPack.id)) {
      assert.equal(target.discipline, "Aritmética", `${target.targetId} belongs to Aritmética`);
    }

    assert.equal(courses.length, 4, "one course per repository pack that declares one");
    assert.equal(new Set(courses.map((course) => course.courseId)).size, 4);

    const crystallographyCourse = courses.find((course) => course.discipline === "Cristalografia");
    assert.ok(crystallographyCourse, "the crystallography course is present");
    assert.deepEqual(crystallographyCourse.targets, ["ponder-bragg-2theta", "aluminium-bragg-200", "nickel-bragg-220"]);

    const arithmeticCourse = courses.find((course) => course.discipline === "Aritmética");
    assert.ok(arithmeticCourse, "the arithmetic course is present");
    assert.deepEqual(arithmeticCourse.targets, [
      "adicao-tres-grupos",
      "adicao-tres-grupos-02",
      "adicao-tres-grupos-03",
    ]);

    // Existing callers keep their signature and their result.
    const single = loadCatalog(crystallographyPack.id);
    assert.deepEqual(Object.keys(single), ["targets"]);
    assert.equal(single.targets.length, 3);
  });

  it("an overlay file adds targets and a course bound to a registered pack", () => {
    withOverlay(
      "overlay",
      overlayFile({
        targets: [
          overlayTarget("overlay-bragg-400", {
            deps: ["nickel-bragg-220"],
            sourceIds: ["source-local-1"],
          }),
        ],
        courses: [
          {
            courseId: "overlay-course",
            title: "Percurso do aprendiz",
            discipline: "Cristalografia",
            targets: ["ponder-bragg-2theta", "overlay-bragg-400"],
          },
        ],
      }),
      (dir) => {
        const { targets, courses } = loadCatalogSet(dir);

        const added = targets.find((target) => target.targetId === "overlay-bragg-400");
        assert.ok(added, "the overlay target is loaded");
        assert.equal(added.domainId, crystallographyPack.id, "the overlay is bound to the registered pack");
        assert.equal(added.domainVersion, crystallographyPack.version);
        assert.equal(added.discipline, "Cristalografia");
        assert.deepEqual(added.deps, ["nickel-bragg-220"]);
        assert.deepEqual(added.sourceIds, ["source-local-1"]);
        assert.equal(
          targets.length,
          14,
          "three crystallography + three arithmetic + one derivation + two language.en + four language.es + one overlay target",
        );

        const course = courses.find((candidate) => candidate.courseId === "overlay-course");
        assert.ok(course, "the overlay course is loaded");
        assert.deepEqual(course.targets, ["ponder-bragg-2theta", "overlay-bragg-400"]);
        assert.equal(courses.length, 5, "one repository course per pack that declares one plus the overlay course");
      },
    );
  });

  it("the overlay is refused for an unknown pack, a duplicate id, an unknown dep, a cycle or a mixed-discipline course", () => {
    withOverlay("unknown-pack", overlayFile({ packId: "missing.pack" }), (dir) => {
      assert.throws(() => loadCatalogSet(dir), /unknown domain pack|missing\.pack/);
    });

    withOverlay("duplicate-target", overlayFile({ targets: [overlayTarget("ponder-bragg-2theta")] }), (dir) => {
      assert.throws(() => loadCatalogSet(dir), /duplicate targetId 'ponder-bragg-2theta'/);
    });

    withOverlay(
      "duplicate-course",
      overlayFile({
        courses: [
          { courseId: "overlay-course", title: "Um", discipline: "Cristalografia", targets: [] },
          { courseId: "overlay-course", title: "Dois", discipline: "Cristalografia", targets: [] },
        ],
      }),
      (dir) => {
        assert.throws(() => loadCatalogSet(dir), /duplicate courseId 'overlay-course'/);
      },
    );

    withOverlay(
      "unknown-dep",
      overlayFile({ targets: [overlayTarget("overlay-bragg-400", { deps: ["missing-target"] })] }),
      (dir) => {
        assert.throws(() => loadCatalogSet(dir), /missing-target/);
      },
    );

    withOverlay(
      "cycle",
      overlayFile({
        targets: [
          overlayTarget("overlay-a", { deps: ["overlay-b"] }),
          overlayTarget("overlay-b", { deps: ["overlay-a"] }),
        ],
      }),
      (dir) => {
        assert.throws(() => loadCatalogSet(dir), /cycle/);
      },
    );

    withOverlay(
      "mixed-discipline-course",
      overlayFile({
        targets: [overlayTarget("overlay-a", { discipline: "Cristalografia" })],
        courses: [
          {
            courseId: "mixed-course",
            title: "Percurso misto",
            discipline: "Cristalografia",
            targets: ["overlay-a", "adicao-tres-grupos"],
          },
        ],
      }),
      (dir) => {
        assert.throws(() => loadCatalogSet(dir), /discipline/);
      },
    );
  });

  it("targets without the new fields load exactly as before", () => {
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
          publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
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
          publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
        },
      ],
    });

    const target = parsed.targets[0];
    assert.ok(target);
    assert.equal("discipline" in target, false);
    assert.equal("deps" in target, false);
    assert.equal("sourceIds" in target, false);
  });
});
