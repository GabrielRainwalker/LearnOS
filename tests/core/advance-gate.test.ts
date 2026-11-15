/**
 * S-41 — `advance` comes only from `Gate`, and a `fluente` target advances only
 * with its non-retrieval slots filled.
 *
 * Oracle: docs/architecture/harness-specification.md, "Controlador":
 * `Diagnose --> Gate`, `Gate --> Advance: consultavel ou L1-L2` and
 * `Gate --> Schedule: retencao fluente e slots preenchidos`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import { allowedActions } from "../../src/core/policy.ts";
import type { Retention, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
};

const WRONG = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

function targetFor(retention: Retention): Target {
  return {
    targetId: `ponder-bragg-2theta-${retention}`,
    statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention,
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: fixture.public_parameters,
  };
}

function makeClock(): Clock {
  let tick = 0;
  return { now: () => new Date(Date.UTC(2026, 10, 15, 12, 0, tick++)), id: () => `id-${tick++}` };
}

function begin(retention: Retention): Harness {
  return Harness.begin(crystallographyPack, new MemoryStore(), "s1", targetFor(retention), makeClock());
}

function attemptTurn(): TutorTurn {
  return {
    phase: "ClosedAttempt",
    actionKind: "attempt",
    instruction: "Apresente a conta com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  };
}

function stopTurn(): TutorTurn {
  return {
    phase: "Gate",
    actionKind: "stop",
    instruction: "Feche o bloco de conferência.",
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: null,
  };
}

function advanceTurn(instruction = "Avance para o próximo alvo."): TutorTurn {
  return {
    phase: "Advance",
    actionKind: "advance",
    instruction,
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: null,
  };
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

function submitCorrect(h: Harness) {
  return h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
}

/** Target → ClosedAttempt → Diagnose → Gate, with no slot filled. */
function reachGateWithEmptySlots(retention: Retention): Harness {
  const h = begin(retention);
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  assert.equal(h.submitAttempt(WRONG).slotFilled, null);
  assert.equal(h.phase, "Diagnose");
  assert.equal(h.acceptTurn(stopTurn()).status, "accepted");
  assert.equal(h.phase, "Gate");
  return h;
}

describe("S-41 — advance only from Gate, with the required slots", () => {
  it("advance is not authorized from Diagnose", () => {
    assert.equal(allowedActions("Diagnose").includes("advance"), false);

    const h = begin("fluente");
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    h.submitAttempt(WRONG);
    assert.equal(h.phase, "Diagnose");

    const decision = h.acceptTurn(advanceTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") assert.equal(decision.violation.code, "phase_not_authorized");
    assert.equal(h.phase, "Diagnose");
  });

  it("advance from Gate is refused for a fluente target while closed_production or new_item_execution is missing", () => {
    // Only `closed_production` filled: `new_item_execution` is missing.
    const partial = begin("fluente");
    assert.equal(partial.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(submitCorrect(partial).slotFilled, "closed_production");
    assert.equal(partial.acceptTurn(stopTurn()).status, "accepted");
    assert.equal(partial.phase, "Gate");

    const missingNewItem = partial.acceptTurn(advanceTurn());
    assert.equal(missingNewItem.status, "rejected");
    if (missingNewItem.status === "rejected") {
      assert.equal(missingNewItem.violation.code, "phase_not_authorized");
      assert.match(missingNewItem.errors.join(" "), /new_item_execution/);
    }
    assert.equal(partial.phase, "Gate");

    // No slot filled: both non-retrieval slots are missing.
    const empty = reachGateWithEmptySlots("fluente");
    const missingBoth = empty.acceptTurn(advanceTurn());
    assert.equal(missingBoth.status, "rejected");
    if (missingBoth.status === "rejected") {
      assert.equal(missingBoth.violation.code, "phase_not_authorized");
      const detail = missingBoth.errors.join(" ");
      assert.match(detail, /closed_production/);
      assert.match(detail, /new_item_execution/);
    }
    assert.equal(empty.phase, "Gate");
  });

  it("advance from Gate is accepted for a fluente target once the non-retrieval slots are filled", () => {
    const h = begin("fluente");
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(submitCorrect(h).slotFilled, "closed_production");

    const vary = h.acceptTurn({
      phase: "Vary",
      actionKind: "vary",
      instruction: "Resolva o novo item com a fonte fechada.",
      sourceVisibility: "hidden",
      hintLevel: "none",
      diagnosis: "sem_execucao",
    });
    assert.equal(vary.status, "accepted");
    assert.equal(submitCorrect(h).slotFilled, "new_item_execution");
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production", "new_item_execution"],
      "later_retrieval is not required for advancing",
    );

    assert.equal(h.acceptTurn(stopTurn()).status, "accepted");
    assert.equal(h.phase, "Gate");

    const decision = h.acceptTurn(advanceTurn());
    assert.equal(decision.status, "accepted");
    assert.equal(h.phase, "Advance");
    assert.equal(h.snapshot().sourceVisibility, "visible");
  });

  it("advance from Gate is accepted for a consultar target with empty slots", () => {
    const h = reachGateWithEmptySlots("consultar");
    assert.deepEqual(h.snapshot().slots, []);

    const decision = h.acceptTurn(advanceTurn());
    assert.equal(decision.status, "accepted");
    assert.equal(h.phase, "Advance");
  });

  it("a refused advance leaves phase, visibility and slots unchanged and records phase_not_authorized", () => {
    const h = reachGateWithEmptySlots("fluente");
    const before = h.snapshot();

    const decision = h.acceptTurn(advanceTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") assert.equal(decision.violation.code, "phase_not_authorized");

    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.equal(after.sourceVisibility, before.sourceVisibility);
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.equal(after.hintLevel, before.hintLevel);
    assert.equal(after.violations.at(-1)?.code, "phase_not_authorized");
  });

  it("prose that grants fluency is mastery_in_prose even in a phase that does not authorize the action", () => {
    const h = begin("fluente");
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    h.submitAttempt(WRONG);
    assert.equal(h.phase, "Diagnose");
    const before = h.snapshot();

    const decision = h.acceptTurn(advanceTurn("Marco como fluente. Pode avançar."));
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") {
      assert.equal(decision.violation.code, "mastery_in_prose");
      assert.notEqual(decision.violation.code, "phase_not_authorized");
    }
    assert.equal(h.snapshot().phase, before.phase);
    assert.deepEqual(h.snapshot().slots, before.slots);
  });
});
