/**
 * S-12: property-based tests for the harness core (fast-check).
 *
 * These complement, never replace, tests/core/ponder.test.ts: the canonical
 * fixture stays the oracle for behaviour; these properties pin the edges of the
 * pure functions around it.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";

import { mayCreateSchedule, slotForAttempt } from "../../src/core/policy.ts";
import { isSingleInstruction } from "../../src/core/tutor-turn.ts";
import type { HintLevel, Phase, Retention, SlotKind, Target } from "../../src/core/types.ts";
import {
  crystallographyPack,
  expectedValues,
  readParameters,
  TOLERANCE_D_NM,
  TOLERANCE_DEG,
  verify,
} from "../../src/packs/crystallography/index.ts";

const NUM_RUNS = 200;

const PHASES: readonly Phase[] = [
  "Target",
  "Input",
  "ClosedAttempt",
  "Diagnose",
  "Intervene",
  "Vary",
  "ModelSelect",
  "Gate",
  "Schedule",
  "Advance",
  "Prerequisite",
];

const SLOTS: readonly SlotKind[] = [
  "closed_production",
  "distinction",
  "new_item_execution",
  "unlabelled_selection",
  "later_retrieval",
];

const AIDED_HINTS: readonly HintLevel[] = ["H1", "H2", "H3", "H4", "reveal"];

const RETENTIONS: readonly Retention[] = ["descartar", "consultar", "fluente"];

const IMPERATIVES: readonly string[] = [
  "Leia",
  "Resolva",
  "Explique",
  "Calcule",
  "Compare",
  "Escreva",
  "Reveja",
  "Tente",
  "Reconstrua",
  "Preveja",
];

const COMPLEMENTS: readonly string[] = [
  "o bloco indicado",
  "a conta no papel",
  "a relação cúbica",
  "o resultado final",
  "a fórmula de Bragg",
  "o novo item",
  "a questão proposta",
  "o valor de d_hkl",
  "o plano (111)",
  "o ângulo de difração",
];

const targetArbitrary: fc.Arbitrary<Target> = fc.record({
  targetId: fc.string({ minLength: 1, maxLength: 12 }),
  statement: fc.string({ minLength: 1, maxLength: 40 }),
  domainId: fc.constant(crystallographyPack.id),
  domainVersion: fc.constant(crystallographyPack.version),
  retention: fc.constantFrom(...RETENTIONS),
  requiredSlots: fc.uniqueArray(fc.constantFrom(...SLOTS), { maxLength: SLOTS.length }),
  hiddenCues: fc.constant([] as readonly string[]),
  publicParameters: fc.constant({} as Readonly<Record<string, unknown>>),
});

function filledSlotsArbitrary(): fc.Arbitrary<readonly { slot: SlotKind }[]> {
  return fc
    .uniqueArray(fc.constantFrom(...SLOTS), { maxLength: SLOTS.length })
    .map((slots) => slots.map((slot) => ({ slot })));
}

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const expected = expectedValues(readParameters(target.publicParameters));

/** Perturbation inside the verifier tolerance, never on the boundary. */
const insideArbitrary = fc.double({ min: -0.99, max: 0.99, noNaN: true });

/** Perturbation outside the verifier tolerance, still inside the spec's range. */
const outsideFactorArbitrary = fc.double({ min: 1.01, max: 2, noNaN: true });
const signArbitrary = fc.constantFrom(-1, 1);

describe("S-12 properties", () => {
  it("isSingleInstruction accepts any single imperative sentence without list markers or sequencing connectors", () => {
    fc.assert(
      fc.property(fc.constantFrom(...IMPERATIVES), fc.constantFrom(...COMPLEMENTS), (verb, complement) => {
        const instruction = `${verb} ${complement}.`;
        assert.equal(isSingleInstruction(instruction), true, instruction);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("isSingleInstruction rejects any text with two numbered items", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...IMPERATIVES),
        fc.constantFrom(...COMPLEMENTS),
        fc.constantFrom(...IMPERATIVES),
        fc.constantFrom(...COMPLEMENTS),
        (verb1, complement1, verb2, complement2) => {
          const instruction = `1. ${verb1} ${complement1}.\n2. ${verb2} ${complement2}.`;
          assert.equal(isSingleInstruction(instruction), false, instruction);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("verify accepts every (d, θ, 2θ) within tolerance of expectedValues and rejects any outside", () => {
    fc.assert(
      fc.property(insideArbitrary, insideArbitrary, insideArbitrary, (d, theta, twoTheta) => {
        const within: Record<string, number> = {
          dhkl_nm: expected.dhkl_nm + d * TOLERANCE_D_NM,
          theta_deg: expected.theta_deg + theta * TOLERANCE_DEG,
          two_theta_deg: expected.two_theta_deg + twoTheta * TOLERANCE_DEG,
        };
        const result = verify(target, within);
        assert.equal(result.ok, true, JSON.stringify(within));
        assert.deepEqual(result.failedFields, []);
      }),
      { numRuns: NUM_RUNS },
    );

    const fieldArbitrary = fc.constantFrom("dhkl_nm", "theta_deg", "two_theta_deg");

    fc.assert(
      fc.property(fieldArbitrary, outsideFactorArbitrary, signArbitrary, (field, factor, sign) => {
        const values: Record<string, number> = {
          dhkl_nm: expected.dhkl_nm,
          theta_deg: expected.theta_deg,
          two_theta_deg: expected.two_theta_deg,
        };
        const tolerance = field === "dhkl_nm" ? TOLERANCE_D_NM : TOLERANCE_DEG;
        values[field] = (values[field] as number) + sign * factor * tolerance;
        const result = verify(target, values);
        assert.equal(result.ok, false, JSON.stringify(values));
        assert.deepEqual(result.failedFields, [field]);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("slotForAttempt never returns a slot when hint rank > H0, for any phase and target", () => {
    fc.assert(
      fc.property(
        targetArbitrary,
        fc.constantFrom(...PHASES),
        fc.constantFrom(...AIDED_HINTS),
        fc.boolean(),
        (generatedTarget, phase, hint, repeatsCorrectedItem) => {
          assert.equal(slotForAttempt(generatedTarget, phase, hint, true, repeatsCorrectedItem), null);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("mayCreateSchedule is false for every target with retention != fluente", () => {
    fc.assert(
      fc.property(
        targetArbitrary.filter((t) => t.retention !== "fluente"),
        filledSlotsArbitrary(),
        (generatedTarget, filled) => {
          assert.equal(mayCreateSchedule(generatedTarget, filled), false);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
