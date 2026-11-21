/**
 * S-79 — runtime behaviour of `derivation.bragg` through the real harness:
 * invariant 4 refuses a hint that states a step, reveal waits for the second
 * attempt and records exposure, and a correct unaided derivation fills exactly
 * its own slot.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore, type TurnDecision } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalog } from "../../src/packs/catalog.ts";
import { DERIVATION_ID, derivationPack } from "../../src/packs/derivation/index.ts";

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 21, 12, 0, tick++)), id: () => `id-${tick++}` };

const CORRECT = [
  "1. diferença de percurso = 2 d sen θ",
  "2) interferência construtiva ⇔ diferença de percurso = n λ",
  "Passo 3: n λ = 2 d sen θ",
].join("\n");

const WRONG = ["1. diferença de percurso = 2 d sen θ", "2. interferência destrutiva = 0", "3. d = 0"].join("\n");

function catalogTarget(): Target {
  const { targets } = loadCatalog(DERIVATION_ID);
  const target = targets.find((candidate) => candidate.targetId === "bragg-derivation");
  assert.ok(target, "bragg-derivation is in the derivation catalog");
  return target;
}

/** begin → read → attempt: the source is hidden and the learner owes one production. */
function openAttempt(): Harness {
  const harness = Harness.begin(derivationPack, new MemoryStore(), `s-${tick}`, catalogTarget(), clock);
  const read = harness.acceptTurn({
    phase: "Input",
    actionKind: "read",
    instruction: "Leia o bloco indicado.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(read.status, "accepted");
  const attempt = harness.acceptTurn({
    phase: "ClosedAttempt",
    actionKind: "attempt",
    instruction: "Reconstrua a dedução em passos numerados, com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(attempt.status, "accepted");
  return harness;
}

function rejectedViolation(decision: TurnDecision) {
  if (decision.status !== "rejected") assert.fail(`expected a rejection, got ${decision.status}`);
  return decision.violation;
}

describe("S-79 — derivation.bragg through the harness", () => {
  it("a hint that states step 2 is refused as a hidden-cue leak", () => {
    const harness = openAttempt();
    const failed = harness.submitAttempt(WRONG);
    assert.equal(failed.verification.ok, false);
    assert.deepEqual(failed.verification.failedFields, ["step_2", "step_3"]);
    assert.equal(harness.phase, "Diagnose");

    const violation = rejectedViolation(
      harness.acceptTurn({
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "A condição é que a diferença de percurso seja nλ.",
        sourceVisibility: "hidden",
        hintLevel: "H1",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(violation.code, "hidden_cue_leaked");
    assert.equal(harness.snapshot().phase, "Diagnose", "a rejected hint changes no phase");
    assert.deepEqual(harness.snapshot().slots, [], "a rejected hint writes no slot");
  });

  it("reveal is refused before the second attempt and recorded as exposure after it", () => {
    const harness = openAttempt();
    const first = harness.submitAttempt(WRONG);
    assert.equal(first.verification.ok, false);

    const early = rejectedViolation(
      harness.acceptTurn({
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "Mostre a dedução completa.",
        sourceVisibility: "hidden",
        hintLevel: "reveal",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(early.code, "early_reveal");
    assert.equal(harness.snapshot().itemTainted, false, "a refused reveal records no exposure");

    const retry = harness.acceptTurn({
      phase: "Diagnose",
      actionKind: "retry",
      instruction: "Apresente sua nova dedução, em passos numerados.",
      sourceVisibility: "hidden",
      hintLevel: "none",
      diagnosis: "sem_execucao",
    });
    assert.equal(retry.status, "accepted");

    const second = harness.submitAttempt(WRONG);
    assert.equal(second.verification.ok, false);
    assert.equal(harness.snapshot().attempts.length, 2, "the learner insisted twice");

    const reveal = harness.acceptTurn({
      phase: "Diagnose",
      actionKind: "hint",
      instruction: "Mostre a dedução completa.",
      sourceVisibility: "hidden",
      hintLevel: "reveal",
      diagnosis: "sem_execucao",
    });
    assert.equal(reveal.status, "accepted");
    const state = harness.snapshot();
    assert.equal(state.hintLevel, "reveal");
    assert.equal(state.itemTainted, true, "reveal is recorded as exposure");
    assert.deepEqual(state.slots, [], "the reveal itself writes no slot");
  });

  it("a correct unaided derivation fills closed_production", () => {
    const harness = openAttempt();
    const outcome = harness.submitAttempt(CORRECT);

    assert.equal(outcome.verification.ok, true);
    assert.deepEqual(outcome.verification.failedFields, []);
    assert.equal(outcome.slotFilled, "closed_production");
    assert.deepEqual(
      harness.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
    );
    assert.deepEqual(outcome.slotsRemaining, ["new_item_execution", "later_retrieval"]);
  });
});
