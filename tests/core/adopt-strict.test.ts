/**
 * S-23 — `adoptReviewedState` accepts only what a contest decision can
 * legitimately change: slots an upheld verification earns by the same rule
 * `reapply` uses, and a cleared contested diagnosis. It refuses every other
 * difference so a bug or a crafted state cannot rewrite phase, visibility,
 * hint, schedule, taint, violations or attempts.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, HarnessError, type LearnerStore } from "../../src/core/controller.ts";
import { wasItemTaintedBefore } from "../../src/core/policy.ts";
import { type ContestStore, decide, openContest } from "../../src/core/reviews.ts";
import type { Attempt, ExerciseState, HintLevel, SlotKind, Target } from "../../src/core/types.ts";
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
  now: () => new Date(Date.UTC(2026, 10, 14, 12, 0, tick++)),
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

const hintTurn = (hintLevel: HintLevel, instruction: string) => ({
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

/** A copy of the live state with one extra slot appended. */
function addingSlot(h: Harness, slot: SlotKind, attemptId: string, filledAt: string): ExerciseState {
  const next = h.snapshot();
  next.slots.push({ targetId: next.target.targetId, slot, attemptId, filledAt });
  return next;
}

function isReviewMismatch(error: unknown): boolean {
  return error instanceof HarnessError && error.code === "review_mismatch";
}

async function withTempDir(run: (path: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-adopt-strict-"));
  try {
    await run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function attemptAt(index: number, itemId: string, hintLevel: HintLevel): Attempt {
  return {
    attemptId: `a-${index}`,
    targetId: target.targetId,
    sessionId: "s-taint",
    phase: "ClosedAttempt",
    itemId,
    production: "x",
    values: {},
    sourceVisibility: "hidden",
    hintLevel,
    createdAt: `2026-11-14T00:00:0${index}.000Z`,
  };
}

describe("S-23 — strict adoption of a reviewed state", () => {
  it("refuses a reviewed state that adds a later_retrieval slot", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-adopt-later-retrieval");
      const failed = h.submitAttempt(WRONG);
      const before = h.snapshot();

      const next = addingSlot(h, "later_retrieval", failed.attempt.attemptId, failed.attempt.createdAt);
      assert.throws(() => h.adoptReviewedState(next), isReviewMismatch);
      assert.deepEqual(h.snapshot(), before);
    } finally {
      store.close();
    }
  });

  it("refuses a reviewed state that changes phase, source visibility, hint, schedule, taint, violations or the retrieval sitting", async (t) => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-adopt-fields");
      const failed = h.submitAttempt(WRONG);
      assert.equal(failed.verification.ok, false);
      const before = h.snapshot();
      assert.equal(before.phase, "Diagnose");
      assert.equal(before.sourceVisibility, "hidden");

      const cases: ReadonlyArray<readonly [string, (state: ExerciseState) => void]> = [
        [
          "phase",
          (state) => {
            state.phase = "Gate";
          },
        ],
        [
          "source visibility",
          (state) => {
            state.sourceVisibility = "visible";
          },
        ],
        [
          "hint",
          (state) => {
            state.hintLevel = "H1";
          },
        ],
        [
          "schedule",
          (state) => {
            state.schedule = {
              targetId: state.target.targetId,
              question: "q",
              dueAt: "2026-11-20T00:00:00.000Z",
              retrievals: 0,
              archived: false,
            };
          },
        ],
        [
          "taint",
          (state) => {
            state.itemTainted = !state.itemTainted;
          },
        ],
        [
          "violations",
          (state) => {
            state.violations = [
              ...state.violations,
              { code: "mastery_in_prose", detail: "forged", at: "2026-11-14T00:00:00.000Z" },
            ];
          },
        ],
        [
          "retrieval sitting",
          (state) => {
            state.retrievalSessionId = "forged-sitting";
          },
        ],
      ];

      for (const [name, mutate] of cases) {
        await t.test(name, () => {
          const next = structuredClone(before);
          mutate(next);
          assert.throws(() => h.adoptReviewedState(next), isReviewMismatch);
          assert.deepEqual(h.snapshot(), before);
        });
      }
    } finally {
      store.close();
    }
  });

  it("refuses a new slot whose attempt is in the wrong phase, was aided, was already a passing attempt or already owns a slot", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      // Wrong phase: an attempt produced in `Intervene` earns no slot.
      const wrongPhase = start(store, "s-adopt-wrong-phase");
      assert.equal(wrongPhase.submitAttempt(WRONG).verification.ok, false);
      assert.equal(wrongPhase.acceptTurn(hintTurn("H0", "Releia a relação de Bragg.")).status, "accepted");
      const intervene = wrongPhase.submitAttempt(WRONG).attempt;
      assert.equal(intervene.phase, "Intervene");
      const beforeWrongPhase = wrongPhase.snapshot();
      assert.throws(
        () =>
          wrongPhase.adoptReviewedState(
            addingSlot(wrongPhase, "closed_production", intervene.attemptId, intervene.createdAt),
          ),
        isReviewMismatch,
      );
      assert.deepEqual(wrongPhase.snapshot(), beforeWrongPhase);

      // Aided: a failed production under H2.
      const aided = start(store, "s-adopt-aided");
      assert.equal(aided.submitAttempt(WRONG).verification.ok, false);
      assert.equal(
        aided.acceptTurn(hintTurn("H2", "Use a relação entre θ e o ângulo que o difratômetro reporta.")).status,
        "accepted",
      );
      const aidedAttempt = aided.submitAttempt(WRONG).attempt;
      assert.equal(aidedAttempt.hintLevel, "H2");
      const beforeAided = aided.snapshot();
      assert.throws(
        () =>
          aided.adoptReviewedState(
            addingSlot(aided, "closed_production", aidedAttempt.attemptId, aidedAttempt.createdAt),
          ),
        isReviewMismatch,
      );
      assert.deepEqual(aided.snapshot(), beforeAided);

      // Already passing: a correct production under H0 in `Intervene`.
      const passing = start(store, "s-adopt-passing");
      assert.equal(passing.submitAttempt(WRONG).verification.ok, false);
      assert.equal(passing.acceptTurn(hintTurn("H0", "Releia a relação de Bragg.")).status, "accepted");
      const passed = passing.submitAttempt(answerFor(passing.snapshot().currentItem.publicParameters));
      assert.equal(passed.verification.ok, true);
      assert.equal(passed.slotFilled, null);
      const beforePassing = passing.snapshot();
      assert.throws(
        () =>
          passing.adoptReviewedState(
            addingSlot(passing, "closed_production", passed.attempt.attemptId, passed.attempt.createdAt),
          ),
        isReviewMismatch,
      );
      assert.deepEqual(passing.snapshot(), beforePassing);

      // Already owns a slot: an upheld contest attached `closed_production` to it.
      const owning = start(store, "s-adopt-owns-slot");
      const failedOwning = owning.submitAttempt(WRONG);
      const decision = uphold(owning, failedOwning.attempt.attemptId, store);
      owning.adoptReviewedState(decision.state);
      const beforeOwning = owning.snapshot();
      assert.equal(beforeOwning.slots.length, 1);
      assert.throws(
        () =>
          owning.adoptReviewedState(
            addingSlot(owning, "new_item_execution", failedOwning.attempt.attemptId, failedOwning.attempt.createdAt),
          ),
        isReviewMismatch,
      );
      assert.deepEqual(owning.snapshot(), beforeOwning);
    } finally {
      store.close();
    }
  });

  it("refuses a new slot of a kind that is already filled, or a slot with a forged filledAt or targetId", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      // Already filled: a second failed closed attempt cannot fill it again.
      const filled = start(store, "s-adopt-kind-filled");
      const first = filled.submitAttempt(answerFor(filled.snapshot().currentItem.publicParameters));
      assert.equal(first.slotFilled, "closed_production");
      assert.equal(filled.acceptTurn(retryTurn()).status, "accepted");
      const second = filled.submitAttempt(WRONG);
      assert.equal(second.verification.ok, false);
      const beforeFilledKind = filled.snapshot();
      assert.throws(
        () =>
          filled.adoptReviewedState(
            addingSlot(filled, "closed_production", second.attempt.attemptId, second.attempt.createdAt),
          ),
        isReviewMismatch,
      );
      assert.deepEqual(filled.snapshot(), beforeFilledKind);

      // Forged filledAt and targetId on an otherwise legitimate slot.
      const forged = start(store, "s-adopt-forged-slot");
      const failed = forged.submitAttempt(WRONG);
      const beforeForged = forged.snapshot();

      const badFilledAt = structuredClone(beforeForged);
      badFilledAt.slots.push({
        targetId: badFilledAt.target.targetId,
        slot: "closed_production",
        attemptId: failed.attempt.attemptId,
        filledAt: "1999-01-01T00:00:00.000Z",
      });
      assert.throws(() => forged.adoptReviewedState(badFilledAt), isReviewMismatch);

      const badTargetId = structuredClone(beforeForged);
      badTargetId.slots.push({
        targetId: "forged-target",
        slot: "closed_production",
        attemptId: failed.attempt.attemptId,
        filledAt: failed.attempt.createdAt,
      });
      assert.throws(() => forged.adoptReviewedState(badTargetId), isReviewMismatch);

      assert.deepEqual(forged.snapshot(), beforeForged);
    } finally {
      store.close();
    }
  });

  it("refuses a reviewed state that alters or adds a diagnosis, or rewrites an attempt's verification", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      // Alter an existing diagnosis.
      const alteredSession = start(store, "s-adopt-alter-diagnosis");
      assert.equal(alteredSession.submitAttempt(WRONG).verification.ok, false);
      assert.equal(
        alteredSession.acceptTurn(hintTurn("H2", "Use a relação entre θ e o ângulo que o difratômetro reporta."))
          .status,
        "accepted",
      );
      const beforeAltered = alteredSession.snapshot();
      assert.equal(beforeAltered.attempts[0]?.diagnosis, "sem_execucao");
      const altered = structuredClone(beforeAltered);
      const alteredAttempt = altered.attempts[0];
      assert.ok(alteredAttempt);
      alteredAttempt.diagnosis = "sem_modelo";
      assert.throws(() => alteredSession.adoptReviewedState(altered), isReviewMismatch);
      assert.deepEqual(alteredSession.snapshot(), beforeAltered);

      // Add a diagnosis where the harness recorded none.
      const addedSession = start(store, "s-adopt-add-diagnosis");
      assert.equal(addedSession.submitAttempt(WRONG).verification.ok, false);
      const beforeAdded = addedSession.snapshot();
      assert.equal(beforeAdded.attempts[0]?.diagnosis, undefined);
      const added = structuredClone(beforeAdded);
      const addedAttempt = added.attempts[0];
      assert.ok(addedAttempt);
      addedAttempt.diagnosis = "sem_execucao";
      assert.throws(() => addedSession.adoptReviewedState(added), isReviewMismatch);
      assert.deepEqual(addedSession.snapshot(), beforeAdded);

      // Rewrite a recorded verification.
      const rewriteSession = start(store, "s-adopt-rewrite-verification");
      assert.equal(rewriteSession.submitAttempt(WRONG).verification.ok, false);
      const beforeRewrite = rewriteSession.snapshot();
      const rewritten = structuredClone(beforeRewrite);
      const rewrittenAttempt = rewritten.attempts[0];
      assert.ok(rewrittenAttempt);
      rewrittenAttempt.verification = { ok: true, fields: [], failedFields: [] };
      assert.throws(() => rewriteSession.adoptReviewedState(rewritten), isReviewMismatch);
      assert.deepEqual(rewriteSession.snapshot(), beforeRewrite);
    } finally {
      store.close();
    }
  });

  it("accepts the state produced by decide(upheld) on a Vary attempt, and it survives Harness.resume", async () => {
    await withTempDir((path) => {
      let before: ExerciseState;
      const first = new SqliteLearnerStore(path);
      try {
        const h = start(first, "s-adopt-restart");
        assert.equal(h.submitAttempt(WRONG).verification.ok, false);
        assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
        const varied = h.submitAttempt(WRONG);
        assert.equal(varied.attempt.phase, "Vary");
        assert.equal(varied.verification.ok, false);

        const decision = uphold(h, varied.attempt.attemptId, first);
        assert.deepEqual(
          decision.state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
          [{ slot: "new_item_execution", attemptId: varied.attempt.attemptId }],
        );
        h.adoptReviewedState(decision.state);

        before = h.snapshot();
        assert.deepEqual(
          before.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
          [{ slot: "new_item_execution", attemptId: varied.attempt.attemptId }],
        );
      } finally {
        first.close();
      }

      // A new store instance over the same file stands for a new process.
      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-adopt-restart", clock);
        assert.deepEqual(resumed.snapshot(), before);
        assert.equal(second.listContests("s-adopt-restart")[0]?.outcome, "upheld");
      } finally {
        second.close();
      }
    });
  });

  it("accepts a diagnosis contest that clears the diagnosis and lastDiagnosis", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-adopt-diagnosis-cleared");
      assert.equal(h.submitAttempt(WRONG).verification.ok, false);
      assert.equal(
        h.acceptTurn(hintTurn("H2", "Use a relação entre θ e o ângulo que o difratômetro reporta.")).status,
        "accepted",
      );
      const state = h.snapshot();
      assert.equal(state.lastDiagnosis, "sem_execucao");
      const contested = state.attempts.at(-1);
      assert.ok(contested?.diagnosis);

      const contest = openContest(contested.attemptId, "diagnosis", "O erro não foi de execução.", state, store, clock);
      const decision = decide(contest.contestId, "upheld", "O diagnóstico não se sustenta.", state, store, clock);
      assert.equal(decision.state.lastDiagnosis, null);
      assert.equal(
        decision.state.attempts.some((attempt) => attempt.diagnosis !== undefined),
        false,
      );

      h.adoptReviewedState(decision.state);
      const after = h.snapshot();
      assert.equal(after.lastDiagnosis, null);
      assert.equal(after.attempts[0]?.diagnosis, undefined);
    } finally {
      store.close();
    }
  });

  it("accepts a rejected contest: the reviewed state equals the live one", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const h = start(store, "s-adopt-rejected");
      const failed = h.submitAttempt(WRONG);
      const before = h.snapshot();

      const contest = openContest(
        failed.attempt.attemptId,
        "verification",
        "O valor estaria correto.",
        before,
        store,
        clock,
      );
      const decision = decide(
        contest.contestId,
        "rejected",
        "O verificador reconferiu a tolerância.",
        before,
        store,
        clock,
      );
      assert.deepEqual(decision.state, before);

      h.adoptReviewedState(decision.state);
      assert.deepEqual(h.snapshot(), before);
    } finally {
      store.close();
    }
  });

  it("wasItemTaintedBefore is true only for an earlier attempt on the same item under a hint above H0", () => {
    const attempts: Attempt[] = [
      attemptAt(0, "item-a", "H0"),
      attemptAt(1, "item-a", "H2"),
      attemptAt(2, "item-b", "H3"),
      attemptAt(3, "item-a", "none"),
    ];

    assert.equal(wasItemTaintedBefore(attempts, 0), false);
    assert.equal(wasItemTaintedBefore(attempts, 1), false, "an earlier H0 is not above H0");
    assert.equal(wasItemTaintedBefore(attempts, 2), false, "another item's hint does not taint");
    assert.equal(wasItemTaintedBefore(attempts, 3), true, "an earlier H2 on the same item taints");
    assert.equal(wasItemTaintedBefore(attempts, 4), false, "there is no attempt at that index");
  });
});
