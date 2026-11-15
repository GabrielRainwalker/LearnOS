/**
 * S-43 — a spent item cannot be retried, and a `retry` carries no hint level
 * (live L1a run 3).
 *
 * A passing attempt that could fill no slot — because the item had just been
 * corrected (`correctedBefore`) or was exposed to a hint above H0
 * (`taintedAtProduction`) — makes the item spent. Only a new item
 * (`vary`/`select_model`), stop or read can follow; another `retry` would loop
 * the learner on evidence the harness can never credit.
 *
 * The same run produced a `retry` labelled `hintLevel: "H1"`, which the harness
 * silently ignored. Teaching content belongs to `hint`, not to `retry`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import type { HintLevel, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";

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

const WRONG = "d = 0.1 nm; theta = 10; 2theta = 20";

const START = Date.UTC(2026, 10, 15, 12, 0, 0);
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

const retryTurn = (hintLevel: HintLevel = "none"): TutorTurn => ({
  phase: "ClosedAttempt",
  actionKind: "retry",
  instruction: "Refaça a conta com a fonte fechada.",
  sourceVisibility: "hidden",
  hintLevel,
  diagnosis: null,
});

const hintTurn = (hintLevel: HintLevel): TutorTurn => ({
  phase: "Intervene",
  actionKind: "hint",
  instruction: "Considere a relação entre os ângulos envolvidos.",
  sourceVisibility: "hidden",
  hintLevel,
  diagnosis: "sem_execucao",
});

const varyTurn = (): TutorTurn => ({
  phase: "Vary",
  actionKind: "vary",
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: null,
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function startClosedAttempt(sessionId: string, store: LearnerStore = new MemoryStore()): Harness {
  const h = Harness.begin(crystallographyPack, store, sessionId, target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

describe("S-43 — a spent item cannot be retried and a retry carries no hint level", () => {
  it("after a correct answer on a corrected item, retry is not authorized and vary is", () => {
    const h = startClosedAttempt("s-spent-corrected");

    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");

    const corrected = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(corrected.verification.ok, true);
    assert.equal(corrected.slotFilled, null, "the corrected item can fill no slot");
    assert.equal(h.phase, "Diagnose");

    const before = h.snapshot();
    const decision = h.acceptTurn(retryTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") {
      assert.equal(decision.violation.code, "phase_not_authorized");
      assert.match(decision.errors.join(" "), /spent/);
      assert.match(decision.errors.join(" "), /vary or select_model/);
    }

    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.equal(after.sourceVisibility, before.sourceVisibility);
    assert.equal(after.hintLevel, before.hintLevel);
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.equal(after.violations.at(-1)?.code, "phase_not_authorized");

    assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
    assert.equal(h.snapshot().currentItem.kind, "isomorph");
  });

  it("after a correct answer on a hint-tainted item, retry is not authorized", () => {
    const h = startClosedAttempt("s-spent-tainted");

    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(h.acceptTurn(hintTurn("H2")).status, "accepted");

    const corrected = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(corrected.verification.ok, true);
    assert.equal(corrected.attempt.itemTaintedAtProduction, true, "the item was exposed before production");
    assert.equal(corrected.slotFilled, null, "the tainted item can fill no slot");
    assert.equal(h.phase, "Diagnose");

    const before = h.snapshot();
    const decision = h.acceptTurn(retryTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") assert.equal(decision.violation.code, "phase_not_authorized");
    assert.match(
      decision.status === "rejected" ? decision.errors.join(" ") : "",
      /the current item is spent: vary or select_model, stop or read/,
    );

    assert.deepEqual(h.snapshot().slots, before.slots);
    assert.equal(h.snapshot().phase, before.phase);
    assert.equal(h.snapshot().hintLevel, before.hintLevel);
  });

  it("after a correct answer that filled closed_production, retry is still authorized", () => {
    const h = startClosedAttempt("s-spent-first-pass");

    const first = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(first.verification.ok, true);
    assert.equal(first.slotFilled, "closed_production");
    assert.equal(h.phase, "Diagnose");

    const decision = h.acceptTurn(retryTurn());
    assert.equal(decision.status, "accepted");
    assert.equal(h.phase, "ClosedAttempt");
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
    );
  });

  it("a retry turn with hintLevel above H0 is rejected as invalid_turn_object and changes no state", () => {
    const h = startClosedAttempt("s-spent-retry-hint");
    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(h.phase, "Diagnose");

    const before = h.snapshot();
    const decision = h.acceptTurn(retryTurn("H1"));
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") {
      assert.equal(decision.violation.code, "invalid_turn_object");
      assert.match(decision.errors.join(" "), /content that teaches is a hint: use actionKind 'hint' with that level/);
    }

    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.equal(after.sourceVisibility, before.sourceVisibility);
    assert.equal(after.hintLevel, before.hintLevel);
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.equal(after.violations.length, before.violations.length + 1);
    assert.equal(after.violations.at(-1)?.code, "invalid_turn_object");
  });
});
