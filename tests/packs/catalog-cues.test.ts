/**
 * S-19 — catalog hidden cues for the Bragg targets and lineage for derived
 * practices.
 *
 * The invariant-4 cue check must be exercised by real catalog targets, and a
 * derived practice in the catalog must record the target it came from.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore, type TurnDecision } from "../../src/core/controller.ts";
import { leaksHiddenCue } from "../../src/core/tutor-turn.ts";
import { ACTION_KINDS, HINT_LEVELS } from "../../src/core/types.ts";
import { arithmeticPack } from "../../src/packs/arithmetic/index.ts";
import { loadCatalog, parseCatalog } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { registeredPacks } from "../../src/packs/registry.ts";

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 12, 12, 0, tick++)), id: () => `id-${tick++}` };

function accepted(decision: TurnDecision): void {
  assert.equal(decision.status, "accepted");
}

function rejectedViolation(decision: TurnDecision) {
  if (decision.status !== "rejected") assert.fail(`expected a rejection, got ${decision.status}`);
  return decision.violation;
}

function targetEntry(targetId: string): Record<string, unknown> {
  return {
    targetId,
    statement: "Calcular d_hkl cúbico e θ pela Lei de Bragg.",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
  };
}

describe("S-19 — catalog cues and lineage", () => {
  it("every crystallography catalog target declares hidden cues", () => {
    const { targets } = loadCatalog(crystallographyPack.id);
    assert.ok(targets.length > 0, "the crystallography catalog has targets");

    for (const target of targets) {
      assert.ok(target.hiddenCues.length > 0, `${target.targetId} declares hidden cues`);
      assert.ok(target.hiddenCues.includes("Bragg"), `${target.targetId} hides the law's name`);
    }
  });

  it("no canonical instruction of any registered pack contains a hidden cue of its catalog", () => {
    for (const pack of registeredPacks()) {
      const { targets } = loadCatalog(pack.id);
      for (const action of ACTION_KINDS) {
        for (const hint of HINT_LEVELS) {
          const instruction = pack.canonicalInstruction(action, hint);
          for (const target of targets) {
            assert.equal(
              leaksHiddenCue(instruction, target.hiddenCues),
              null,
              `${pack.id} ${action}/${hint} leaks a cue of ${target.targetId}: ${instruction}`,
            );
          }
        }
      }
    }
  });

  it("a retry that names the Bragg law is rejected on a catalog target while the source is hidden", () => {
    const { targets } = loadCatalog(crystallographyPack.id);
    const target = targets.find((candidate) => candidate.targetId === "ponder-bragg-2theta");
    assert.ok(target, "the Ponder target is in the catalog");

    const h = Harness.begin(crystallographyPack, new MemoryStore(), "s-cue", target, clock);
    accepted(
      h.acceptTurn({
        phase: "Input",
        actionKind: "read",
        instruction: "Leia o bloco indicado.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
      }),
    );
    accepted(
      h.acceptTurn({
        phase: "ClosedAttempt",
        actionKind: "attempt",
        instruction: "Apresente sua tentativa com a fonte fechada.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
      }),
    );

    const failed = h.submitAttempt("d = 0.2087; theta = 21.68; 2theta = 41.361");
    assert.equal(failed.verification.ok, false);
    assert.equal(h.snapshot().sourceVisibility, "hidden");

    const violation = rejectedViolation(
      h.acceptTurn({
        phase: "Diagnose",
        actionKind: "retry",
        instruction: "Aplique a Lei de Bragg de novo.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: null,
      }),
    );
    assert.equal(violation.code, "hidden_cue_leaked");
  });

  it("derived catalog practices keep lineage to their original target", () => {
    const { targets } = loadCatalog(arithmeticPack.id);
    const original = targets.find((candidate) => candidate.targetId === "adicao-tres-grupos");
    assert.ok(original, "the original Kiselev target is in the arithmetic catalog");
    assert.equal(original.lineage, undefined, "the original target is not derived");

    for (const targetId of ["adicao-tres-grupos-02", "adicao-tres-grupos-03"]) {
      const derived = targets.find((candidate) => candidate.targetId === targetId);
      assert.ok(derived, `${targetId} is in the arithmetic catalog`);
      assert.deepEqual(derived.lineage, { from: original.targetId }, `${targetId} points at its original`);
      assert.ok(
        targets.some((candidate) => candidate.targetId === derived.lineage?.from),
        `${targetId} lineage names a target of the same catalog`,
      );
    }
  });

  it("a catalog lineage that points to an unknown target is rejected", () => {
    const base = { packId: crystallographyPack.id, version: crystallographyPack.version };

    const unknownParent = {
      ...base,
      targets: [targetEntry("original"), { ...targetEntry("derived"), lineage: { from: "missing" } }],
    };
    assert.throws(() => parseCatalog(crystallographyPack.id, unknownParent), /lineage/);

    const selfParent = {
      ...base,
      targets: [{ ...targetEntry("original"), lineage: { from: "original" } }],
    };
    assert.throws(() => parseCatalog(crystallographyPack.id, selfParent), /lineage/);
  });
});
