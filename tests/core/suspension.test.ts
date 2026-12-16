/**
 * S-231 — resuming a suspended exercise.
 *
 * A closed attempt resumed after a suspension has its item tainted before any
 * further attempt: the learner could have read the source while the exercise
 * was detached (invariant 1). An open-source phase resumes clean, and the taint
 * is persisted so it survives a restart (invariant 6).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import { SESSION_IDLE_MS, suspensionTaint } from "../../src/core/policy.ts";
import type { Target } from "../../src/core/types.ts";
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

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 10, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

const SUSPENDED_AT = "2026-11-10T11:00:00.000Z";

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

function closedAttemptIn(store: LearnerStore, sessionId: string, time: Clock = clock): Harness {
  const harness = Harness.begin(crystallographyPack, store, sessionId, target, time);
  const decision = harness.acceptTurn({
    phase: "Target",
    actionKind: "attempt",
    instruction: "Apresente a conta com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(decision.status, "accepted");
  assert.equal(harness.phase, "ClosedAttempt");
  assert.equal(harness.awaitingAttempt(), true);
  return harness;
}

function closedAttempt(store: MemoryStore, sessionId: string): Harness {
  return closedAttemptIn(store, sessionId);
}

describe("S-231 — suspension", () => {
  it("resuming a closed attempt after suspension taints the item before the next attempt", () => {
    const store = new MemoryStore();
    const _harness = closedAttempt(store, "s-susp-closed");
    store.setSuspendedAt("s-susp-closed", SUSPENDED_AT);

    const resumed = Harness.resume(crystallographyPack, store, "s-susp-closed", clock);
    assert.equal(resumed.snapshot().itemTainted, true, "the closed item is tainted before any attempt");
    assert.equal(resumed.snapshot().attempts.length, 0, "no attempt was produced by the resume");
    assert.equal(resumed.awaitingAttempt(), true, "the closed attempt is still waiting for its answer");
    assert.equal(
      suspensionTaint({ phase: "ClosedAttempt", sourceVisibility: "hidden", suspendedAt: SUSPENDED_AT }),
      true,
    );
    assert.equal(SESSION_IDLE_MS, 12 * 60 * 60 * 1000);
  });

  it("resuming an open-source phase does not taint", () => {
    const store = new MemoryStore();
    const harness = Harness.begin(crystallographyPack, store, "s-susp-input", target, clock);
    const decision = harness.acceptTurn({
      phase: "Input",
      actionKind: "read",
      instruction: "Leia o bloco sobre a relação cúbica.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    });
    assert.equal(decision.status, "accepted");
    assert.equal(harness.snapshot().sourceVisibility, "visible");
    store.setSuspendedAt("s-susp-input", SUSPENDED_AT);

    const resumed = Harness.resume(crystallographyPack, store, "s-susp-input", clock);
    assert.equal(resumed.snapshot().itemTainted, false, "an open-source phase resumes clean");
    assert.equal(resumed.snapshot().phase, "Input");
  });

  it("after a suspension taint an unaided correct answer on the same item fills no slot", () => {
    const store = new MemoryStore();
    closedAttempt(store, "s-susp-slot");
    store.setSuspendedAt("s-susp-slot", SUSPENDED_AT);
    const resumed = Harness.resume(crystallographyPack, store, "s-susp-slot", clock);

    const outcome = resumed.submitAttempt(answerFor(resumed.snapshot().currentItem.publicParameters));
    assert.equal(outcome.verification.ok, true, "the answer itself is correct");
    assert.equal(outcome.attempt.hintLevel, "none", "the attempt is unaided");
    assert.equal(outcome.slotFilled, null, "the suspended item cannot fill a slot");
    assert.deepEqual(resumed.snapshot().slots, []);
  });

  it("resume decides the idle rule with the injected clock, not the wall clock", () => {
    const hour = 60 * 60 * 1000;
    const base = Date.now();

    const makeClock = (start: number): { clock: Clock; set(ms: number): void } => {
      let now = start;
      let sequence = 0;
      return {
        clock: {
          now: () => new Date(now),
          id: () => `clock-${sequence++}`,
        },
        set: (ms) => {
          now = ms;
        },
      };
    };

    // 13 h on the injected clock: the save sits 30 days ahead of the wall clock,
    // so a resume that reads Date.now() would not see the exercise as idle.
    const future = makeClock(base + 30 * 24 * hour);
    const futureStore = new MemoryStore(future.clock);
    closedAttemptIn(futureStore, "s-clock-idle", future.clock);
    future.set(base + 30 * 24 * hour + 13 * hour);
    const idle = Harness.resume(crystallographyPack, futureStore, "s-clock-idle", future.clock);
    assert.equal(idle.snapshot().itemTainted, true, "13 h on the injected clock suspends and taints the item");

    // 1 h on the injected clock: the save sits 30 days behind the wall clock, so
    // a resume that reads Date.now() would wrongly suspend and taint the item.
    const past = makeClock(base - 30 * 24 * hour);
    const pastStore = new MemoryStore(past.clock);
    closedAttemptIn(pastStore, "s-clock-fresh", past.clock);
    past.set(base - 30 * 24 * hour + hour);
    const fresh = Harness.resume(crystallographyPack, pastStore, "s-clock-fresh", past.clock);
    assert.equal(fresh.snapshot().itemTainted, false, "1 h on the injected clock does not suspend");
  });

  it("the taint from a suspension survives Harness.resume", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-suspension-"));
    const path = join(dir, "learner.sqlite");
    try {
      const first = new SqliteLearnerStore(path);
      try {
        closedAttemptIn(first, "s-susp-restart");
        first.setSuspendedAt("s-susp-restart", SUSPENDED_AT);
      } finally {
        first.close();
      }

      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-susp-restart", clock);
        assert.equal(resumed.snapshot().itemTainted, true, "the suspension taint is applied on resume");
        const stored = second.load("s-susp-restart") as { suspendedAt?: string } | null;
        assert.equal(stored?.suspendedAt, undefined, "the suspension mark is cleared on resume");
      } finally {
        second.close();
      }

      const third = new SqliteLearnerStore(path);
      try {
        const resumedAgain = Harness.resume(crystallographyPack, third, "s-susp-restart", clock);
        assert.equal(resumedAgain.snapshot().itemTainted, true, "the applied taint survives another restart");
      } finally {
        third.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
