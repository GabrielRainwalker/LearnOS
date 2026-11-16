/**
 * S-39 — an item corrected after a failed attempt fills no new slot until
 * `vary` (live L1a, 2026-11-15).
 *
 * The third clause of the slot rule: "Hint, solução revelada ou o mesmo item
 * que acabou de ser corrigido não preenchem slot novo"
 * (docs/architecture/mastery-and-evaluation.md). A retry with no hint (or with
 * content the tutor did not label as a hint) still leaves the learner on the
 * item that was just corrected; a correct answer there is not new evidence.
 * `correctedBefore` derives the rule from the stored attempts, so no migration
 * is needed. `vary`/`select_model` bind a new item and end it, and a contest
 * that upholds the earlier failure lifts it.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import { decide, openContest } from "../../src/core/reviews.ts";
import type { Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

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

const retryTurn = (): TutorTurn => ({
  phase: "ClosedAttempt",
  actionKind: "retry",
  instruction: "Refaça a conta com a fonte fechada.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: null,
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

describe("S-39 — an item corrected after a failed attempt fills no new slot", () => {
  it("a wrong answer, a retry with no hint and a correct answer on the same item fills no closed_production", () => {
    const h = startClosedAttempt("s-corrected-retry");

    const wrong = h.submitAttempt(WRONG);
    assert.equal(wrong.verification.ok, false);
    assert.equal(wrong.slotFilled, null);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");

    const corrected = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(corrected.verification.ok, true, "the retry is numerically correct");
    assert.equal(corrected.attempt.itemId, wrong.attempt.itemId, "the same item was corrected");
    assert.equal(corrected.attempt.hintLevel, "none", "the retry carried no hint");
    assert.equal(corrected.slotFilled, null);
    assert.deepEqual(h.snapshot().slots, []);
  });

  it("after vary, an unaided correct answer on the new item fills new_item_execution", () => {
    const h = startClosedAttempt("s-corrected-vary");

    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    assert.equal(h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters)).slotFilled, null);
    assert.deepEqual(h.snapshot().slots, []);

    assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
    const varied = h.snapshot().currentItem;
    assert.equal(varied.kind, "isomorph");
    const outcome = h.submitAttempt(answerFor(varied.publicParameters));
    assert.equal(outcome.verification.ok, true);
    assert.equal(outcome.slotFilled, "new_item_execution");
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["new_item_execution"],
    );
  });

  it("a correct answer on the first attempt still fills closed_production", () => {
    const h = startClosedAttempt("s-corrected-first");

    const first = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(first.verification.ok, true);
    assert.equal(first.slotFilled, "closed_production");
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
    );
  });

  it("an upheld contest of the failed attempt fills its slot, and a later repeat of that item fills nothing", () => {
    const sessionId = "s-corrected-upheld";
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = startClosedAttempt(sessionId, store);

      // Fail on the original item, then vary: the isomorph is a new item.
      assert.equal(h.submitAttempt(WRONG).verification.ok, false);
      assert.equal(h.acceptTurn(varyTurn()).status, "accepted");

      const failed = h.submitAttempt(WRONG);
      assert.equal(failed.verification.ok, false, "the isomorph attempt failed verification");
      assert.equal(failed.attempt.phase, "Vary");
      assert.deepEqual(h.snapshot().slots, []);

      // The learner contests the isomorph attempt; the host upholds it.
      const state = h.snapshot();
      const contest = openContest(
        failed.attempt.attemptId,
        "verification",
        "O 2θ apresentado está dentro da tolerância.",
        state,
        store,
        clock,
      );
      const decision = decide(
        contest.contestId,
        "upheld",
        "O verificador reconferiu: a produção satisfaz a tolerância.",
        state,
        store,
        clock,
      );
      assert.deepEqual(
        decision.state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
        [{ slot: "new_item_execution", attemptId: failed.attempt.attemptId }],
      );
      h.adoptReviewedState(decision.state);
      assert.equal(h.snapshot().attempts[1]?.verification?.ok, true, "the earlier failure was lifted");

      // A retry keeps the same item. The contest upheld it, so it is no longer
      // a correction of a failed attempt — but the item already passed once,
      // and one item is one piece of evidence: the repeat fills nothing.
      assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
      const later = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
      assert.equal(later.verification.ok, true);
      assert.equal(later.attempt.itemId, failed.attempt.itemId, "still the same isomorph");
      assert.equal(later.slotFilled, null);
      assert.deepEqual(
        h.snapshot().slots.map((slot) => slot.slot),
        ["new_item_execution"],
      );
    } finally {
      store.close();
    }
  });

  it("correctedBefore survives Harness.resume", () => {
    const sessionId = "s-corrected-resume";
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = startClosedAttempt(sessionId, store);
      const wrong = h.submitAttempt(WRONG);
      assert.equal(wrong.verification.ok, false);
      assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
      assert.equal(h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters)).slotFilled, null);

      const resumed = Harness.resume(crystallographyPack, store, sessionId, clock);
      assert.equal(resumed.snapshot().attempts.length, 2);
      assert.equal(resumed.snapshot().attempts[0]?.verification?.ok, false);

      // The resumed harness still sees the item as corrected: a retry is
      // refused as spent, and a new item is the only way forward.
      const rejected = resumed.acceptTurn(retryTurn());
      assert.equal(rejected.status, "rejected");
      if (rejected.status === "rejected") assert.equal(rejected.violation.code, "phase_not_authorized");
      assert.equal(resumed.acceptTurn(varyTurn()).status, "accepted");
      assert.deepEqual(resumed.snapshot().slots, []);
    } finally {
      store.close();
    }
  });
});
