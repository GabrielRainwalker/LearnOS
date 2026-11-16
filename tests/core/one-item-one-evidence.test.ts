/**
 * S-46 — one item, one piece of evidence (live L1a run 5).
 *
 * Only the first correct unaided attempt on an item can fill a slot. Repeating
 * an item the learner already answered correctly credits nothing, even when
 * the hint is back to `none` and the item is no longer "corrected". The rule
 * comes from `solvedBefore`: an earlier passing attempt on the same `itemId`
 * blocks the slot, exactly as `correctedBefore` and `taintedAtProduction` do.
 *
 * `later_retrieval` is unchanged: it is by design a later re-answer of the
 * original item, on its own path through the schedule.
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

const START = Date.UTC(2026, 10, 16, 12, 0, 0);
let nowMs = START;
let tick = 0;
const clock: Clock = {
  now: () => new Date(nowMs),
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
  nowMs = START;
  const h = Harness.begin(crystallographyPack, store, sessionId, target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

describe("S-46 — one item, one piece of evidence", () => {
  it("a retry on an isomorph already answered correctly fills no closed_production", () => {
    const h = startClosedAttempt("s-one-item-isomorph");

    // Wrong on the original, corrected once: no slot (S-39).
    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    assert.equal(h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters)).slotFilled, null);

    // The isomorph fills `new_item_execution`: its first correct attempt.
    assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
    const isomorph = h.snapshot().currentItem;
    assert.equal(isomorph.kind, "isomorph");
    const first = h.submitAttempt(answerFor(isomorph.publicParameters));
    assert.equal(first.verification.ok, true);
    assert.equal(first.slotFilled, "new_item_execution");

    // Repeating the very same isomorph is not new evidence. The retry stays
    // authorized (S-43) and the answer is numerically right, but one item is
    // one piece of evidence.
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    const later = h.submitAttempt(answerFor(isomorph.publicParameters));
    assert.equal(later.verification.ok, true);
    assert.equal(later.attempt.itemId, first.attempt.itemId, "still the same isomorph");
    assert.equal(later.slotFilled, null);
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["new_item_execution"],
    );
  });

  it("a retry on the original item after closed_production fills nothing new", () => {
    const h = startClosedAttempt("s-one-item-original");

    const first = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(first.verification.ok, true);
    assert.equal(first.slotFilled, "closed_production");

    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    const later = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(later.verification.ok, true);
    assert.equal(later.attempt.itemId, first.attempt.itemId, "still the original item");
    assert.equal(later.slotFilled, null);
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
    );
  });

  it("the first correct unaided attempt on a new item still fills its slot", () => {
    const h = startClosedAttempt("s-one-item-first");

    const closed = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(closed.verification.ok, true);
    assert.equal(closed.slotFilled, "closed_production");

    assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
    const isomorph = h.snapshot().currentItem;
    const varied = h.submitAttempt(answerFor(isomorph.publicParameters));
    assert.equal(varied.verification.ok, true);
    assert.equal(varied.slotFilled, "new_item_execution");
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production", "new_item_execution"],
    );
  });

  it("an upheld contest fills the contested attempt's slot and a later repeat of that item fills nothing", () => {
    const sessionId = "s-one-item-upheld";
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = startClosedAttempt(sessionId, store);

      // Fail on the original item, then vary: the isomorph is a new item.
      assert.equal(h.submitAttempt(WRONG).verification.ok, false);
      assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
      const failed = h.submitAttempt(WRONG);
      assert.equal(failed.verification.ok, false, "the isomorph attempt failed verification");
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

      // The contested attempt is now the first passing attempt on its item, so
      // it keeps the slot. A later repeat of that item is not new evidence.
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

  it("later_retrieval is still filled by the retrieval answer on the original item", () => {
    const h = startClosedAttempt("s-one-item-retrieval");

    // Fill both non-retrieval slots: the original item and then an isomorph.
    const closed = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(closed.slotFilled, "closed_production");
    assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
    assert.equal(
      h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters)).slotFilled,
      "new_item_execution",
    );

    const entry = h.scheduleIfFluent();
    assert.ok(entry);
    nowMs = new Date(entry.dueAt).getTime();
    assert.equal(h.startRetrievalSession("r-one-item", new Date(nowMs)).ok, true);

    // The retrieval re-answers the original item on its own path: crediting it
    // is not a repeat, it is the later retrieval the target requires.
    const retrieval = h.submitAttempt(answerFor(target.publicParameters));
    assert.equal(retrieval.verification.ok, true);
    assert.equal(retrieval.attempt.itemId, target.targetId);
    assert.equal(retrieval.slotFilled, "later_retrieval");
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production", "new_item_execution", "later_retrieval"],
    );
  });
});
