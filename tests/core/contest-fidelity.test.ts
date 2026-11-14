/**
 * S-18 — an upheld verification contest is judged exactly as the attempt was
 * produced (its own phase, its own hint, its item's taint), and the host can
 * adopt the reviewed state durably.
 *
 * The audit probe P5: an attempt produced in `Vary` used to receive "the first
 * missing required slot" (`closed_production`). The phase decides the slot.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, HarnessError, type LearnerStore } from "../../src/core/controller.ts";
import { type ContestStore, decide, openContest } from "../../src/core/reviews.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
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

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 13, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

/** A submission the pack verifies as correct for the given parameters. */
function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

const readTurn = () => ({
  phase: "Input" as const,
  actionKind: "read" as const,
  instruction: "Leia o bloco sobre a relação cúbica.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const attemptTurn = () => ({
  phase: "ClosedAttempt" as const,
  actionKind: "attempt" as const,
  instruction: "Apresente a conta com a fonte fechada.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const varyTurn = () => ({
  phase: "Vary" as const,
  actionKind: "vary" as const,
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const hintTurn = (hintLevel: "H0" | "H2", instruction: string) => ({
  phase: "Intervene" as const,
  actionKind: "hint" as const,
  instruction,
  sourceVisibility: "hidden" as const,
  hintLevel,
  diagnosis: "sem_execucao" as const,
});

const retryTurn = () => ({
  phase: "ClosedAttempt" as const,
  actionKind: "retry" as const,
  instruction: "Refaça a conta com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function start(store: LearnerStore, sessionId: string): Harness {
  const h = Harness.begin(crystallographyPack, store, sessionId, target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

/** Opens and upholds a verification contest against one attempt. */
function uphold(
  h: Harness,
  attemptId: string,
  store: ContestStore,
  rationale = "decisão do host",
): { contest: { contestId: string; outcome: string }; state: ExerciseState } {
  const state = h.snapshot();
  const contest = openContest(attemptId, "verification", "justificativa do aprendiz", state, store, clock);
  return decide(contest.contestId, "upheld", rationale, state, store, clock);
}

function isReviewMismatch(error: unknown): boolean {
  return error instanceof HarnessError && error.code === "review_mismatch";
}

async function withTempDir(run: (path: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-contest-fidelity-"));
  try {
    await run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-18 — contest fidelity", () => {
  it("an upheld contest on a Vary attempt fills new_item_execution, not closed_production", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-vary-contest");

      // `closed_production` is still missing: the old "first missing slot" rule
      // would fill it even though the contested attempt was produced in `Vary`.
      const failedOriginal = h.submitAttempt(WRONG);
      assert.equal(failedOriginal.verification.ok, false);
      assert.equal(h.snapshot().slots.length, 0);

      assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
      const varied = h.submitAttempt(WRONG);
      assert.equal(varied.attempt.phase, "Vary");
      assert.equal(varied.verification.ok, false);

      const decision = uphold(h, varied.attempt.attemptId, store);
      assert.deepEqual(
        decision.state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
        [{ slot: "new_item_execution", attemptId: varied.attempt.attemptId }],
      );
    } finally {
      store.close();
    }
  });

  it("an upheld contest on an attempt produced after a hinted correction of the same item fills nothing", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-tainted-contest");
      const first = h.submitAttempt(WRONG);
      assert.equal(first.verification.ok, false);

      assert.equal(
        h.acceptTurn(hintTurn("H2", "Use a relação entre θ e o ângulo que o difratômetro reporta.")).status,
        "accepted",
      );
      const corrected = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
      assert.equal(corrected.verification.ok, true);
      assert.equal(corrected.slotFilled, null, "a correct answer under H2 fills nothing");

      // Lowering the hint to H0 does not untaint the item: the earlier H2
      // correction on this same item still blocks the slot. A retry puts the
      // attempt back in `ClosedAttempt`, where the phase alone would allow it.
      assert.equal(h.acceptTurn(hintTurn("H0", "Releia a relação de Bragg.")).status, "accepted");
      assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
      const afterCorrection = h.submitAttempt(WRONG);
      assert.equal(afterCorrection.verification.ok, false);
      assert.equal(afterCorrection.attempt.itemId, first.attempt.itemId);
      assert.equal(afterCorrection.attempt.phase, "ClosedAttempt");
      assert.equal(afterCorrection.attempt.hintLevel, "H0");

      const decision = uphold(h, afterCorrection.attempt.attemptId, store);
      assert.deepEqual(decision.state.slots, []);
    } finally {
      store.close();
    }
  });

  it("an upheld contest never fills later_retrieval", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-retrieval-contest");

      const original = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
      assert.equal(original.slotFilled, "closed_production");

      assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
      const varied = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
      assert.equal(varied.slotFilled, "new_item_execution");

      const scheduled = h.scheduleIfFluent();
      assert.ok(scheduled);
      assert.equal(h.startRetrievalSession("r-contest", new Date(scheduled.dueAt)).ok, true);
      const retrieval = h.submitAttempt(WRONG);
      assert.equal(retrieval.verification.ok, false);

      const decision = uphold(h, retrieval.attempt.attemptId, store);
      assert.deepEqual(
        decision.state.slots.map((slot) => slot.slot),
        ["closed_production", "new_item_execution"],
      );
      assert.equal(
        decision.state.slots.some((slot) => slot.slot === "later_retrieval"),
        false,
      );
    } finally {
      store.close();
    }
  });

  it("adoptReviewedState persists the decision and survives Harness.resume", async () => {
    await withTempDir((path) => {
      let before: ExerciseState;
      const first = new SqliteLearnerStore(path);
      try {
        const h = start(first, "s-review-restart");
        const failed = h.submitAttempt(WRONG);
        const decision = uphold(h, failed.attempt.attemptId, first);
        h.adoptReviewedState(decision.state);

        before = h.snapshot();
        assert.deepEqual(
          before.slots.map((slot) => slot.slot),
          ["closed_production"],
        );
        assert.equal(first.listContests(before.sessionId)[0]?.outcome, "upheld");
      } finally {
        first.close();
      }

      // A new store instance over the same file stands for a new process.
      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-review-restart", clock);
        assert.deepEqual(resumed.snapshot(), before);
        assert.deepEqual(
          resumed.snapshot().slots.map((slot) => slot.slot),
          ["closed_production"],
        );

        const contests = second.listContests("s-review-restart");
        assert.equal(contests.length, 1);
        assert.equal(contests[0]?.outcome, "upheld");
        assert.equal(contests[0]?.rationale, "decisão do host");
      } finally {
        second.close();
      }
    });
  });

  it("adoptReviewedState refuses a state that drops a slot or changes the attempts", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-review-guard");
      const filled = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
      assert.equal(filled.slotFilled, "closed_production");
      const before = h.snapshot();

      const droppedSlot = structuredClone(before);
      droppedSlot.slots = [];
      assert.throws(() => h.adoptReviewedState(droppedSlot), isReviewMismatch);
      assert.deepEqual(h.snapshot(), before);

      const changedAttempts = structuredClone(before);
      const firstAttempt = changedAttempts.attempts[0];
      assert.ok(firstAttempt);
      changedAttempts.attempts[0] = { ...firstAttempt, attemptId: "tampered" };
      assert.throws(() => h.adoptReviewedState(changedAttempts), isReviewMismatch);
      assert.deepEqual(h.snapshot(), before);

      const droppedAttempt = structuredClone(before);
      droppedAttempt.attempts = [];
      assert.throws(() => h.adoptReviewedState(droppedAttempt), isReviewMismatch);
      assert.deepEqual(h.snapshot(), before);
    } finally {
      store.close();
    }
  });
});
