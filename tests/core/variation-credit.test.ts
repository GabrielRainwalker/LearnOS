/**
 * S-47 — no `vary`/`select_model` when the slot it could fill is already filled
 * (live L1a run 6).
 *
 * A second `vary` after `new_item_execution` was filled can credit nothing: the
 * attempt that follows happens in `Vary` and can only refill the same slot. The
 * only way into `ClosedAttempt` is a `retry` on an item already attempted, which
 * `correctedBefore`/`solvedBefore` block (S-39/S-46). The extra item costs the
 * learner time and requests, so the harness refuses it deterministically.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import type { DomainPack } from "../../src/packs/pack.ts";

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

/** A target that requires the unlabelled selection instead of a new item. */
const selectionTarget: Target = {
  ...target,
  targetId: "ponder-bragg-selection",
  requiredSlots: ["closed_production", "unlabelled_selection", "later_retrieval"],
};

const WRONG = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

const START = Date.UTC(2026, 10, 17, 12, 0, 0);
let tick = 0;
const clock: Clock = {
  now: () => new Date(START + tick++ * 1000),
  id: () => `id-${tick++}`,
};

/** A submission the pack verifies as correct for the given parameters. */
function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

const readTurn = (): TutorTurn => ({
  phase: "Input",
  actionKind: "read",
  instruction: "Leia o bloco sobre a relação cúbica.",
  sourceVisibility: "visible",
  hintLevel: "none",
  diagnosis: null,
});

const attemptTurn = (): TutorTurn => ({
  phase: "ClosedAttempt",
  actionKind: "attempt",
  instruction: "Apresente a conta com a fonte fechada.",
  sourceVisibility: "visible",
  hintLevel: "none",
  diagnosis: null,
});

const stopTurn = (): TutorTurn => ({
  phase: "Diagnose",
  actionKind: "stop",
  instruction: "Pare por aqui.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: null,
});

const varyTurn = (): TutorTurn => ({
  phase: "Diagnose",
  actionKind: "vary",
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: null,
});

const selectModelTurn = (): TutorTurn => ({
  phase: "Diagnose",
  actionKind: "select_model",
  instruction: "Decida qual método se aplica e justifique antes de resolver.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: null,
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function startClosedAttempt(
  sessionId: string,
  bound: Target = target,
  pack: DomainPack = crystallographyPack,
): Harness {
  const h = Harness.begin(pack, new MemoryStore(), sessionId, bound, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

/** Wrong attempt, an accepted vary and a correct answer on the isomorph. */
function filledNewItemExecution(sessionId: string, pack: DomainPack = crystallographyPack): Harness {
  const h = startClosedAttempt(sessionId, target, pack);
  assert.equal(h.submitAttempt(WRONG).verification.ok, false);
  assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
  const item = h.snapshot().currentItem;
  assert.equal(item.kind, "isomorph");
  assert.equal(h.submitAttempt(answerFor(item.publicParameters)).slotFilled, "new_item_execution");
  assert.equal(h.phase, "Diagnose");
  return h;
}

/** Wrong attempt, an accepted select_model and a correct answer on the selection. */
function filledUnlabelledSelection(sessionId: string): Harness {
  const h = startClosedAttempt(sessionId, selectionTarget);
  assert.equal(h.submitAttempt(WRONG).verification.ok, false);
  assert.equal(h.acceptTurn(selectModelTurn()).status, "accepted");
  const item = h.snapshot().currentItem;
  assert.equal(item.kind, "selection");
  assert.equal(h.submitAttempt(answerFor(item.publicParameters)).slotFilled, "unlabelled_selection");
  assert.equal(h.phase, "Diagnose");
  return h;
}

describe("S-47 — a new item is refused when it can credit nothing", () => {
  it("after new_item_execution is filled, vary is refused and no item is drawn", () => {
    const drawn = { count: 0 };
    const counted: DomainPack = {
      ...crystallographyPack,
      varyItem: (base, seed) => {
        drawn.count += 1;
        return crystallographyPack.varyItem(base, seed);
      },
    };
    const h = filledNewItemExecution("s-credit-no-draw", counted);

    drawn.count = 0;
    const decision = h.acceptTurn(varyTurn());

    assert.equal(decision.status, "rejected");
    if (decision.status !== "rejected") return;
    assert.equal(decision.violation.code, "phase_not_authorized");
    assert.match(decision.errors.join(" "), /nothing left to credit with a new item: stop \(Gate\)/);
    assert.equal(drawn.count, 0, "the pack was never asked for another item");
  });

  it("before new_item_execution is filled, vary is accepted from Diagnose and from Gate", () => {
    const diagnosed = startClosedAttempt("s-credit-diagnose");
    assert.equal(diagnosed.submitAttempt(WRONG).verification.ok, false);
    assert.equal(diagnosed.phase, "Diagnose");
    assert.equal(diagnosed.acceptTurn(varyTurn()).status, "accepted");
    assert.equal(diagnosed.phase, "Vary");
    assert.equal(diagnosed.snapshot().currentItem.kind, "isomorph");

    const gated = startClosedAttempt("s-credit-gate");
    assert.equal(gated.submitAttempt(WRONG).verification.ok, false);
    assert.equal(gated.acceptTurn(stopTurn()).status, "accepted");
    assert.equal(gated.phase, "Gate");
    assert.equal(gated.acceptTurn(varyTurn()).status, "accepted");
    assert.equal(gated.phase, "Vary");
    assert.equal(gated.snapshot().currentItem.kind, "isomorph");
  });

  it("after unlabelled_selection is filled, select_model is refused", () => {
    const h = filledUnlabelledSelection("s-credit-selection");

    const decision = h.acceptTurn(selectModelTurn());

    assert.equal(decision.status, "rejected");
    if (decision.status !== "rejected") return;
    assert.equal(decision.violation.code, "phase_not_authorized");
    assert.match(decision.errors.join(" "), /nothing left to credit with a new item: stop \(Gate\)/);
    assert.equal(h.phase, "Diagnose");
  });

  it("a refused vary leaves phase, item, hint and slots unchanged and records phase_not_authorized", () => {
    const h = filledNewItemExecution("s-credit-unchanged");
    const before = h.snapshot();

    const decision = h.acceptTurn(varyTurn());

    assert.equal(decision.status, "rejected");
    if (decision.status !== "rejected") return;
    assert.equal(decision.violation.code, "phase_not_authorized");

    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.equal(after.hintLevel, before.hintLevel);
    assert.equal(after.itemTainted, before.itemTainted);
    assert.equal(after.sourceVisibility, before.sourceVisibility);
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.equal(after.violations.length, before.violations.length + 1);
    assert.equal(after.violations.at(-1)?.code, "phase_not_authorized");
  });
});
