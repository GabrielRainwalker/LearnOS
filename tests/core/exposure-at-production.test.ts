/**
 * S-33 — an attempt records the exposure it met, not the exposure inferred
 * later from earlier attempts' hints (audit C-01, probe P11).
 *
 * `wasItemTaintedBefore` only sees a hint if an attempt was produced under it,
 * so `H3` → `H0` → `retry` → failed answer looked clean and an upheld contest
 * filled `closed_production`. The attempt now carries `itemTaintedAtProduction`,
 * read before it could change the taint (AGENTS.md invariant 1).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, HarnessError, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import { taintedAtProduction, wasItemTaintedBefore } from "../../src/core/policy.ts";
import { type ContestStore, decide, openContest } from "../../src/core/reviews.ts";
import type { Attempt, ExerciseState, HintLevel, Target, TutorTurn } from "../../src/core/types.ts";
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

const hintTurn = (
  hintLevel: HintLevel,
  instruction = "Considere a relação entre os ângulos envolvidos.",
): TutorTurn => ({
  phase: "Intervene",
  actionKind: "hint",
  instruction,
  sourceVisibility: "hidden",
  hintLevel,
  diagnosis: "sem_execucao",
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function startClosedAttempt(store: LearnerStore = new MemoryStore(), sessionId = "s-exposure"): Harness {
  const h = Harness.begin(crystallographyPack, store, sessionId, target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

function accept(h: Harness, turn: TutorTurn): void {
  assert.equal(h.acceptTurn(turn).status, "accepted");
}

/** Audit probe P11: the exposure happens between two attempts. */
function driveProbeP11(h: Harness): ReturnType<Harness["submitAttempt"]> {
  const first = h.submitAttempt(WRONG);
  assert.equal(first.verification.ok, false);
  accept(h, hintTurn("H3"));
  accept(h, hintTurn("H0", "Releia a relação de Bragg."));
  accept(h, retryTurn());
  const contested = h.submitAttempt(WRONG);
  assert.equal(contested.verification.ok, false);
  assert.equal(contested.attempt.phase, "ClosedAttempt");
  assert.equal(contested.attempt.hintLevel, "H0");
  return contested;
}

/** Opens and upholds a verification contest against one attempt. */
function uphold(
  h: Harness,
  attemptId: string,
  store: ContestStore,
): { contest: { contestId: string; outcome: string }; state: ExerciseState } {
  const state = h.snapshot();
  const contest = openContest(attemptId, "verification", "justificativa do aprendiz", state, store, clock);
  return decide(contest.contestId, "upheld", "decisão do host", state, store, clock);
}

function isReviewMismatch(error: unknown): boolean {
  return error instanceof HarnessError && error.code === "review_mismatch";
}

function attemptAt(index: number, itemId: string, hintLevel: HintLevel): Attempt {
  return {
    attemptId: `a-${index}`,
    targetId: target.targetId,
    sessionId: "s-legacy-taint",
    phase: "ClosedAttempt",
    itemId,
    production: "x",
    values: {},
    sourceVisibility: "hidden",
    hintLevel,
    createdAt: `2026-11-14T00:00:0${index}.000Z`,
  };
}

describe("S-33 — exposure recorded at production", () => {
  it("a submitted attempt records the taint the item had when it was produced", () => {
    const h = startClosedAttempt();

    const clean = h.submitAttempt(WRONG);
    assert.equal(clean.attempt.itemTaintedAtProduction, false, "the item was clean when this attempt was produced");

    accept(h, hintTurn("H3"));
    accept(h, hintTurn("H0", "Releia a relação de Bragg."));
    accept(h, retryTurn());

    const tainted = h.submitAttempt(WRONG);
    assert.equal(tainted.attempt.hintLevel, "H0", "the hint in force was lowered back to H0");
    assert.equal(tainted.attempt.itemTaintedAtProduction, true, "the H3 exposure is recorded on the attempt");
    assert.equal(h.snapshot().itemTainted, true);
  });

  it("wrong answer, hint H3, hint H0, retry, wrong answer, contest upheld fills no closed_production", () => {
    const h = startClosedAttempt();
    const contested = driveProbeP11(h);
    const before = h.snapshot();
    assert.deepEqual(before.slots, []);

    const store = new SqliteLearnerStore(":memory:");
    try {
      const decision = uphold(h, contested.attempt.attemptId, store);
      assert.equal(decision.contest.outcome, "upheld");
      assert.equal(
        decision.state.slots.some((slot) => slot.slot === "closed_production"),
        false,
        "an upheld contest cannot fill a slot for an attempt produced on a tainted item",
      );
      assert.deepEqual(decision.state.slots, []);

      h.adoptReviewedState(decision.state);
      assert.deepEqual(h.snapshot().slots, [], "the live state gained no slot either");
    } finally {
      store.close();
    }
  });

  it("a contest upheld on a clean first attempt still fills closed_production", () => {
    const h = startClosedAttempt(new MemoryStore(), "s-exposure-control");
    const failed = h.submitAttempt(WRONG);
    assert.equal(failed.attempt.itemTaintedAtProduction, false);

    const store = new SqliteLearnerStore(":memory:");
    try {
      const decision = uphold(h, failed.attempt.attemptId, store);
      assert.deepEqual(
        decision.state.slots.map((slot) => ({ slot: slot.slot, attemptId: slot.attemptId })),
        [{ slot: "closed_production", attemptId: failed.attempt.attemptId }],
      );

      h.adoptReviewedState(decision.state);
      assert.deepEqual(
        h.snapshot().slots.map((slot) => slot.slot),
        ["closed_production"],
      );
    } finally {
      store.close();
    }
  });

  it("adoptReviewedState refuses a state that fills a slot for an attempt produced on a tainted item", () => {
    const h = startClosedAttempt(new MemoryStore(), "s-exposure-adopt");
    const contested = driveProbeP11(h);
    const before = h.snapshot();
    assert.equal(contested.attempt.itemTaintedAtProduction, true);

    const next = structuredClone(before);
    next.slots.push({
      targetId: next.target.targetId,
      slot: "closed_production",
      attemptId: contested.attempt.attemptId,
      filledAt: contested.attempt.createdAt,
    });

    assert.throws(() => h.adoptReviewedState(next), isReviewMismatch);
    assert.deepEqual(h.snapshot(), before);
  });

  it("the recorded taint survives Harness.resume", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-exposure-at-production-"));
    const path = join(dir, "learner.sqlite");
    try {
      let contestedAttemptId: string;
      const first = new SqliteLearnerStore(path);
      try {
        const h = startClosedAttempt(first, "s-exposure-restart");
        const contested = driveProbeP11(h);
        contestedAttemptId = contested.attempt.attemptId;
        assert.equal(contested.attempt.itemTaintedAtProduction, true);
      } finally {
        first.close();
      }

      // A new store instance over the same file stands for a new process.
      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-exposure-restart", clock);
        const restored = resumed.snapshot().attempts.at(-1);
        assert.ok(restored);
        assert.equal(restored.attemptId, contestedAttemptId);
        assert.equal(restored.itemTaintedAtProduction, true, "the recorded exposure survives the restart");

        const decision = uphold(resumed, contestedAttemptId, second);
        assert.deepEqual(decision.state.slots, []);
        resumed.adoptReviewedState(decision.state);
        assert.deepEqual(resumed.snapshot().slots, []);
      } finally {
        second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an attempt without a recorded taint falls back to the earlier-hints inference", () => {
    const attempts: Attempt[] = [
      attemptAt(0, "item-a", "H0"),
      attemptAt(1, "item-a", "H2"),
      attemptAt(2, "item-b", "H3"),
      attemptAt(3, "item-a", "none"),
      attemptAt(4, "item-a", "H0"),
    ];

    for (let index = 0; index < attempts.length; index++) {
      assert.equal(
        taintedAtProduction(attempts, index),
        wasItemTaintedBefore(attempts, index),
        `index ${index} falls back to the legacy inference`,
      );
    }
    assert.equal(taintedAtProduction(attempts, 3), true, "the earlier H2 on the same item still taints");
    assert.equal(taintedAtProduction(attempts, 4), true);
    assert.equal(taintedAtProduction(attempts, 5), false, "there is no attempt at that index");
  });
});
