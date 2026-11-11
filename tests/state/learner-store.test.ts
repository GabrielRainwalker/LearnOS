/**
 * S-03: the SQLite LearnerStore. Acceptance tests named in docs/specs/S-03.md.
 *
 * The store is the only place pedagogical state survives a restart
 * (docs/architecture/learner-state.md, "O que sobrevive a um reinício").
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness, type Clock } from "../../src/core/controller.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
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
  now: () => new Date(Date.UTC(2026, 10, 10, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

/** A state that exercises every column, including the optional ones. */
function fullState(): ExerciseState {
  const sessionId = "s-round-trip";
  return {
    sessionId,
    target,
    phase: "Intervene",
    sourceVisibility: "hidden",
    hintLevel: "H2",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [
      {
        attemptId: "a-1",
        targetId: target.targetId,
        sessionId,
        production: "d = 0.2087 nm; θ = 21.68°; 2θ = 41.361°",
        values: { dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 41.361 },
        sourceVisibility: "hidden",
        hintLevel: "none",
        verification: {
          ok: false,
          fields: [
            { field: "dhkl_nm", expected: 0.20869, observed: 0.2087, tolerance: 0.02, ok: true },
            { field: "two_theta_deg", expected: 43.362, observed: undefined, tolerance: 0.05, ok: false },
          ],
          failedFields: ["two_theta_deg"],
        },
        diagnosis: "sem_execucao",
        createdAt: "2026-11-10T12:00:00.000Z",
      },
      {
        attemptId: "a-2",
        targetId: target.targetId,
        sessionId,
        production: "2θ = 43.361°",
        values: { two_theta_deg: 43.361 },
        sourceVisibility: "hidden",
        hintLevel: "H2",
        createdAt: "2026-11-10T12:00:01.000Z",
      },
    ],
    slots: [
      {
        targetId: target.targetId,
        slot: "closed_production",
        attemptId: "a-0",
        filledAt: "2026-11-10T11:59:00.000Z",
      },
    ],
    violations: [
      {
        code: "early_reveal",
        detail: "hint H2 contains the expected value for 'two_theta_deg'",
        at: "2026-11-10T12:00:02.000Z",
      },
    ],
    lastDiagnosis: "sem_execucao",
    schedule: {
      targetId: target.targetId,
      question: "Enuncie d_hkl e 2θ para Cu (111)",
      dueAt: "2026-11-17T12:00:00.000Z",
      retrievals: 1,
      archived: false,
    },
    rejectionStreak: 2,
  };
}

function withTempDir(fn: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-store-"));
  try {
    fn(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("SqliteLearnerStore", () => {
  it("round-trips an ExerciseState (deep equal) through save/load", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const state = fullState();
      store.save(state);
      assert.deepEqual(store.load(state.sessionId), state);
    } finally {
      store.close();
    }
  });

  it("Harness.resume on a new store instance over the same file restores hint, attempts, diagnosis and slots", () => {
    withTempDir((path) => {
      const first = new SqliteLearnerStore(path);
      try {
        const h = Harness.begin(crystallographyPack, first, "s-resume", target, clock);
        const read = h.acceptTurn({
          phase: "Input",
          actionKind: "read",
          instruction: "Leia o bloco sobre a relação cúbica.",
          sourceVisibility: "visible",
          hintLevel: "none",
          diagnosis: null,
        });
        assert.equal(read.status, "accepted");
        const attemptTurn = h.acceptTurn({
          phase: "ClosedAttempt",
          actionKind: "attempt",
          instruction: "Apresente a conta com a fonte fechada.",
          sourceVisibility: "visible",
          hintLevel: "none",
          diagnosis: null,
        });
        assert.equal(attemptTurn.status, "accepted");

        const outcome = h.submitAttempt("d = 0.2087 nm; θ = 21.68°; 2θ = 43.36°");
        assert.equal(outcome.verification.ok, true);
        assert.equal(outcome.slotFilled, "closed_production");

        const hint = h.acceptTurn({
          phase: "Intervene",
          actionKind: "hint",
          instruction: "Pense no que o difratômetro mede.",
          sourceVisibility: "hidden",
          hintLevel: "H1",
          diagnosis: "sem_execucao",
        });
        assert.equal(hint.status, "accepted");
      } finally {
        first.close();
      }

      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-resume", clock);
        const s = resumed.snapshot();
        assert.equal(s.hintLevel, "H1");
        assert.equal(s.attempts.length, 1);
        assert.equal(s.attempts[0]?.verification?.ok, true);
        assert.equal(s.attempts[0]?.diagnosis, "sem_execucao");
        assert.deepEqual(
          s.slots.map((slot) => slot.slot),
          ["closed_production"],
        );
      } finally {
        second.close();
      }
    });
  });

  it("migrations are idempotent: opening twice does not fail", () => {
    withTempDir((path) => {
      const state = fullState();
      const first = new SqliteLearnerStore(path);
      try {
        first.save(state);
      } finally {
        first.close();
      }

      const second = new SqliteLearnerStore(path);
      try {
        assert.deepEqual(second.load(state.sessionId), state);
      } finally {
        second.close();
      }
    });
  });

  it("save is atomic: a failing write inside the transaction leaves the previous state", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const good = fullState();
      store.save(good);

      const bad = structuredClone(good);
      const duplicate = structuredClone(good.attempts[0]);
      assert.ok(duplicate);
      bad.attempts.push({ ...duplicate, attemptId: "a-1" });
      assert.throws(() => store.save(bad));

      assert.deepEqual(store.load(good.sessionId), good);
    } finally {
      store.close();
    }
  });
});
