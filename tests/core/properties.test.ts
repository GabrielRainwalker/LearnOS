/**
 * S-12: property-based tests for the harness core (fast-check).
 *
 * These complement, never replace, tests/core/ponder.test.ts: the canonical
 * fixture stays the oracle; the properties state rules that must hold for any
 * input, not just the fixture's.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";

import { mayCreateSchedule, slotForAttempt } from "../../src/core/policy.ts";
import { isSingleInstruction } from "../../src/core/tutor-turn.ts";
import type { HintLevel, Phase, Retention, SlotKind, Target } from "../../src/core/types.ts";
import {
  expectedValues,
  readParameters,
  TOLERANCE_D_NM,
  TOLERANCE_DEG,
  verify,
} from "../../src/packs/crystallography/index.ts";

const RUNS = 250;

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

const SLOT_KINDS: readonly SlotKind[] = [
  "closed_production",
  "distinction",
  "new_item_execution",
  "unlabelled_selection",
  "later_retrieval",
];

const HINTS_ABOVE_H0: readonly HintLevel[] = ["H1", "H2", "H3", "H4", "reveal"];

const IMPERATIVES: readonly string[] = [
  "Read",
  "Solve",
  "Explain",
  "Compute",
  "Derive",
  "Write",
  "Compare",
  "Draw",
  "Close",
  "Open",
  "Try",
  "Repeat",
  "Predict",
  "Critique",
  "Implement",
  "Reread",
];

/** Phrases with no list marker and no sequencing connector. */
const OBJECTS: readonly string[] = [
  "the block on Bragg's law",
  "the value of two theta",
  "the cubic relation for copper",
  "the angle reported by the diffractometer",
  "the first block of the source",
  "the method that applies here",
  "the calculation for this item",
  "the plane spacing for this reflection",
  "the formula in your own words",
  "the source text with the closed attempt",
];

const braggTarget: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: "crystallography.cubic-bragg",
  domainVersion: "1.0.0",
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const arbitraryTarget = (retention: fc.Arbitrary<Retention>): fc.Arbitrary<Target> =>
  fc.record({
    targetId: fc.string({ minLength: 1 }),
    statement: fc.string(),
    domainId: fc.string(),
    domainVersion: fc.string(),
    retention,
    requiredSlots: fc.uniqueArray(fc.constantFrom(...SLOT_KINDS), { maxLength: SLOT_KINDS.length }),
    hiddenCues: fc.array(fc.string()),
    publicParameters: fc.constant({}),
  });

describe("harness core properties", () => {
  it("isSingleInstruction accepts any single imperative sentence without list markers or sequencing connectors", () => {
    fc.assert(
      fc.property(fc.constantFrom(...IMPERATIVES), fc.constantFrom(...OBJECTS), (verb, object) => {
        const sentence = `${verb} ${object}.`;
        assert.equal(isSingleInstruction(sentence), true, sentence);
      }),
      { numRuns: RUNS },
    );
  });

  it("isSingleInstruction rejects any text with two numbered items", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 100, max: 999 }),
        fc.constantFrom(...IMPERATIVES),
        fc.constantFrom(...IMPERATIVES),
        fc.constantFrom(...OBJECTS),
        fc.constantFrom(...OBJECTS),
        (first, second, verbA, verbB, objectA, objectB) => {
          const text = `${first}. ${verbA} ${objectA}.\n${second}. ${verbB} ${objectB}.`;
          assert.equal(isSingleInstruction(text), false, text);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("verify accepts every (d, θ, 2θ) within tolerance of expectedValues and rejects any outside", () => {
    const expected = expectedValues(readParameters(braggTarget.publicParameters));
    const tolerance = { dhkl_nm: TOLERANCE_D_NM, theta_deg: TOLERANCE_DEG, two_theta_deg: TOLERANCE_DEG };

    // Perturbations follow S-12: d in [-0.05, 0.05] nm, angles in [-0.1, 0.1] degrees.
    fc.assert(
      fc.property(
        fc.double({ min: -0.05, max: 0.05, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -0.1, max: 0.1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -0.1, max: 0.1, noNaN: true, noDefaultInfinity: true }),
        (dDelta, thetaDelta, twoThetaDelta) => {
          // Keep a hair away from the boundary so floating point cannot decide the property.
          const deltas = { dhkl_nm: dDelta, theta_deg: thetaDelta, two_theta_deg: twoThetaDelta };
          for (const [field, delta] of Object.entries(deltas)) {
            fc.pre(Math.abs(Math.abs(delta) - tolerance[field as keyof typeof tolerance]) > 1e-9);
          }
          const allWithin = Object.entries(deltas).every(
            ([field, delta]) => Math.abs(delta) <= tolerance[field as keyof typeof tolerance],
          );
          const result = verify(braggTarget, {
            dhkl_nm: expected.dhkl_nm + dDelta,
            theta_deg: expected.theta_deg + thetaDelta,
            two_theta_deg: expected.two_theta_deg + twoThetaDelta,
          });
          assert.equal(result.ok, allWithin, JSON.stringify(deltas));
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("slotForAttempt never returns a slot when hint rank > H0, for any phase and target", () => {
    fc.assert(
      fc.property(
        arbitraryTarget(fc.constantFrom<Retention>("descartar", "consultar", "fluente")),
        fc.constantFrom(...PHASES),
        fc.constantFrom(...HINTS_ABOVE_H0),
        fc.boolean(),
        fc.boolean(),
        (target, phase, hint, verifiedOk, repeatsCorrectedItem) => {
          assert.equal(slotForAttempt(target, phase, hint, verifiedOk, repeatsCorrectedItem), null);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("mayCreateSchedule is false for every target with retention != fluente", () => {
    fc.assert(
      fc.property(
        arbitraryTarget(fc.constantFrom<Retention>("descartar", "consultar")),
        fc.uniqueArray(fc.constantFrom(...SLOT_KINDS), { maxLength: SLOT_KINDS.length }),
        (target, filled) => {
          assert.equal(
            mayCreateSchedule(
              target,
              filled.map((slot) => ({ slot })),
            ),
            false,
          );
        },
      ),
      { numRuns: RUNS },
    );
  });
});
