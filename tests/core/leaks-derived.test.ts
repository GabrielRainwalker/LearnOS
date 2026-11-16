/**
 * S-48 — the leak check sees through worked arithmetic and narrow intervals.
 *
 * In live L1a run 7 a hint labelled H1 handed the learner the expected 2θ as
 * `2 × 21,68°` plus the window "entre 42° e 45°". `revealsExpectedValue` only
 * compared literal tokens and accepted it. Invariant 4 says an expression that
 * evaluates to the value, or a window that pins it, is the value.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore, type TurnDecision } from "../../src/core/controller.ts";
import { derivedNumbers, narrowIntervals, revealsExpectedValue } from "../../src/core/leaks.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
};

const braggTarget: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: fixture.public_parameters,
};

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 16, 12, 0, tick++)), id: () => `id-${tick++}` };

/** begin → read → attempt: the source is closed and the target item is bound. */
function startClosedAttempt(): Harness {
  const h = Harness.begin(crystallographyPack, new MemoryStore(), `s-${tick}`, braggTarget, clock);
  assert.equal(
    h.acceptTurn({
      phase: "Input",
      actionKind: "read",
      instruction: "Leia o bloco indicado.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  assert.equal(
    h.acceptTurn({
      phase: "ClosedAttempt",
      actionKind: "attempt",
      instruction: "Apresente sua tentativa com a fonte fechada.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  return h;
}

function rejectedViolation(decision: TurnDecision) {
  if (decision.status !== "rejected") assert.fail(`expected a rejection, got ${decision.status}`);
  return decision.violation;
}

const wrongBragg = "d = 0.2087; theta = 21.68; 2theta = 41.361";

const runSevenHint =
  "d e θ estão corretos, mas 2θ deve ser simplesmente 2 × θ = 2 × 21,68°. " +
  "Refaça só essa multiplicação e confira se o resultado está entre 42° e 45°.";

function hint(instruction: string) {
  return {
    phase: "Intervene" as const,
    actionKind: "hint" as const,
    instruction,
    sourceVisibility: "hidden" as const,
    hintLevel: "H1" as const,
    diagnosis: "sem_execucao" as const,
  };
}

describe("S-48 — worked arithmetic and narrow windows are early reveals", () => {
  it("a hint with the worked product 2 × 21,68° for a failed 2θ is early_reveal", () => {
    const h = startClosedAttempt();
    const failed = h.submitAttempt(wrongBragg);
    assert.deepEqual(failed.verification.failedFields, ["two_theta_deg"]);

    const instruction = "Refaça a multiplicação 2 × 21,68°.";
    assert.deepEqual(derivedNumbers(instruction), [43.36]);
    assert.equal(revealsExpectedValue(instruction, failed.verification), "two_theta_deg");

    const violation = rejectedViolation(h.acceptTurn(hint(instruction)));
    assert.equal(violation.code, "early_reveal");
    assert.match(violation.detail, /two_theta_deg/);
  });

  it("a hint with a narrow window around the expected 2θ is early_reveal", () => {
    const h = startClosedAttempt();
    const failed = h.submitAttempt(wrongBragg);
    assert.deepEqual(failed.verification.failedFields, ["two_theta_deg"]);

    const instruction = "Seu 2θ está próximo: confira entre 42° e 45°.";
    assert.deepEqual(narrowIntervals(instruction), [[42, 45]]);
    assert.equal(revealsExpectedValue(instruction, failed.verification), "two_theta_deg");

    const violation = rejectedViolation(h.acceptTurn(hint(instruction)));
    assert.equal(violation.code, "early_reveal");
    assert.match(violation.detail, /two_theta_deg/);
  });

  it("the run-7 H1 hint text is rejected and the hint level stays unchanged", () => {
    const h = startClosedAttempt();
    h.submitAttempt(wrongBragg);
    const before = h.snapshot();

    assert.deepEqual(derivedNumbers(runSevenHint), [43.36]);
    assert.deepEqual(narrowIntervals(runSevenHint), [[42, 45]]);

    const violation = rejectedViolation(h.acceptTurn(hint(runSevenHint)));
    assert.equal(violation.code, "early_reveal");
    assert.match(violation.detail, /two_theta_deg/);

    const after = h.snapshot();
    assert.equal(after.hintLevel, before.hintLevel);
    assert.equal(after.phase, before.phase);
    assert.equal(after.itemTainted, before.itemTainted);
    assert.equal(after.violations.length, before.violations.length + 1);
  });

  it("a symbolic operation hint without the worked numbers is accepted", () => {
    const h = startClosedAttempt();
    const failed = h.submitAttempt(wrongBragg);
    assert.deepEqual(failed.verification.failedFields, ["two_theta_deg"]);

    for (const instruction of [
      "2θ é o dobro de θ.",
      "Confira a última operação: com θ ≈ 21,68°, como se obtém 2θ a partir dele?",
    ]) {
      assert.equal(revealsExpectedValue(instruction, failed.verification), null);
      assert.equal(h.acceptTurn(hint(instruction)).status, "accepted");
    }
    assert.equal(h.snapshot().hintLevel, "H1");
  });

  it("restating a correct field's value is accepted and a wide window is not a leak", () => {
    const h = startClosedAttempt();
    const failed = h.submitAttempt(wrongBragg);
    assert.deepEqual(failed.verification.failedFields, ["two_theta_deg"]);

    // θ passed, so restating it is not a leak of a failed field's value.
    const restated = "θ = 21,68° está correto; o problema está em 2θ.";
    assert.equal(revealsExpectedValue(restated, failed.verification), null);
    assert.equal(h.acceptTurn(hint(restated)).status, "accepted");

    // The window contains 43,36 but is 10° wide: more than 10 % of |43,36|.
    const wide = "Compare seu 2θ com a faixa entre 38° e 48°.";
    assert.deepEqual(narrowIntervals(wide), [[38, 48]]);
    assert.equal(revealsExpectedValue(wide, failed.verification), null);
    assert.equal(h.acceptTurn(hint(wide)).status, "accepted");
  });
});
