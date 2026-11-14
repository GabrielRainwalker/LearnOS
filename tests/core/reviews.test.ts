/**
 * S-08 — `/contest`: reviews of verification/diagnosis with history.
 *
 * A contest is the learner's challenge to a judgment the harness made. The
 * harness records the challenge, its justification, the decision and its
 * rationale. An upheld verification contest re-runs slot assignment for that
 * attempt only; a rejected contest changes no pedagogical state but stays in
 * the history. The tutor never adjudicates: the decision is a host action.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import { decide, openContest } from "../../src/core/reviews.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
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

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 11, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

/** Harness in ClosedAttempt, waiting for the learner's production. */
function closedAttempt(): Harness {
  const h = Harness.begin(crystallographyPack, new MemoryStore(), "s-contest", target, clock);
  const read = h.acceptTurn({
    phase: "Input",
    actionKind: "read",
    instruction: "Leia o bloco sobre a relação cúbica.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(read.status, "accepted");
  const attempt = h.acceptTurn({
    phase: "ClosedAttempt",
    actionKind: "attempt",
    instruction: "Apresente a conta com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(attempt.status, "accepted");
  return h;
}

describe("S-08 — contests", () => {
  it("an upheld verification contest re-runs slot assignment for that attempt only", () => {
    const h = closedAttempt();
    const failed = h.submitAttempt("d = 0.2087 nm; theta = 21.68; 2theta = 41.361");
    assert.deepEqual(failed.verification.failedFields, ["two_theta_deg"]);
    assert.equal(failed.slotFilled, null);

    // A later, numerically correct production under H2 is not unaided: even an
    // upheld contest must not turn it into evidence of mastery.
    const hint = h.acceptTurn({
      phase: "Intervene",
      actionKind: "hint",
      instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
      sourceVisibility: "hidden",
      hintLevel: "H2",
      diagnosis: "sem_execucao",
    });
    assert.equal(hint.status, "accepted");
    const hinted = h.submitAttempt("d = 0.2087 nm; theta = 21.68; 2theta = 43.361");
    assert.equal(hinted.verification.ok, true);
    assert.equal(hinted.slotFilled, null);

    const store = new SqliteLearnerStore(":memory:");
    try {
      const state = h.snapshot();
      const contest = openContest(
        failed.attempt.attemptId,
        "verification",
        "O 2θ era 43,361°; o verificador desconsiderou o valor que eu apresentei.",
        state,
        store,
        clock,
      );
      const decision = decide(
        contest.contestId,
        "upheld",
        "A produção foi reavaliada: o 2θ apresentado satisfaz a tolerância. A tentativa sob H2 continua sem preencher slot.",
        state,
        store,
        clock,
      );

      assert.deepEqual(
        decision.state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
        [{ slot: "closed_production", attemptId: failed.attempt.attemptId }],
      );
      assert.equal(
        decision.state.slots.some((slot) => slot.attemptId === hinted.attempt.attemptId),
        false,
        "the hinted attempt stays unaided-free",
      );
      assert.equal(decision.contest.outcome, "upheld");
      assert.equal(decision.contest.attemptId, failed.attempt.attemptId);
    } finally {
      store.close();
    }
  });

  it("a rejected contest changes nothing but is kept in history", () => {
    const h = closedAttempt();
    const failed = h.submitAttempt("d = 0.2087 nm; theta = 21.68; 2theta = 41.361");
    const before = h.snapshot();

    const store = new SqliteLearnerStore(":memory:");
    try {
      const contest = openContest(
        failed.attempt.attemptId,
        "verification",
        "Acho que 41,361° também vale como 2θ.",
        before,
        store,
        clock,
      );
      const rationale = "O verificador reconferiu: 41,361° está fora da tolerância de ±0,05° para 43,36°.";
      const decision = decide(contest.contestId, "rejected", rationale, before, store, clock);

      assert.deepEqual(decision.state.slots, before.slots);
      assert.deepEqual(decision.state.attempts, before.attempts);
      assert.equal(decision.state.phase, before.phase);
      assert.equal(decision.state.lastDiagnosis, before.lastDiagnosis);

      const history = store.listContests(before.sessionId);
      assert.equal(history.length, 1);
      assert.equal(history[0]?.contestId, contest.contestId);
      assert.equal(history[0]?.outcome, "rejected");
      assert.equal(history[0]?.rationale, rationale);
      assert.equal(history[0]?.justification, "Acho que 41,361° também vale como 2θ.");
      assert.equal(history[0]?.attemptId, failed.attempt.attemptId);
    } finally {
      store.close();
    }
  });

  it("contest history is readable in order", () => {
    const h = closedAttempt();
    const failed = h.submitAttempt("d = 0.2087 nm; theta = 21.68; 2theta = 41.361");
    const hint = h.acceptTurn({
      phase: "Intervene",
      actionKind: "hint",
      instruction: "Pense no que o difratômetro mede.",
      sourceVisibility: "hidden",
      hintLevel: "H1",
      diagnosis: "sem_execucao",
    });
    assert.equal(hint.status, "accepted");

    const store = new SqliteLearnerStore(":memory:");
    try {
      const state = h.snapshot();
      const first = openContest(
        failed.attempt.attemptId,
        "verification",
        "primeira justificativa",
        state,
        store,
        clock,
      );
      const second = openContest(failed.attempt.attemptId, "diagnosis", "segunda justificativa", state, store, clock);
      decide(first.contestId, "rejected", "primeira decisão", state, store, clock);

      const history = store.listContests(state.sessionId);
      assert.deepEqual(
        history.map((contest) => contest.contestId),
        [first.contestId, second.contestId],
      );
      assert.deepEqual(
        history.map((contest) => contest.justification),
        ["primeira justificativa", "segunda justificativa"],
      );
      assert.deepEqual(
        history.map((contest) => contest.kind),
        ["verification", "diagnosis"],
      );
      assert.deepEqual(
        history.map((contest) => contest.outcome),
        ["rejected", "pending"],
      );
      assert.equal(history[0]?.decidedAt !== null, true);
      assert.equal(history[1]?.decidedAt, null);
    } finally {
      store.close();
    }
  });
});
