/**
 * S-17: `/resume` reattaches an exercise after Pi restarts.
 *
 * `listExercises` is the store-side discovery the command uses; `Harness.resume`
 * must restore phase, hint, item and slots exactly as they were before the
 * restart (AGENTS.md invariant 6). The SQLite file is the process boundary.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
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

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 10, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

/** A submission the pack verifies as correct for the given public parameters. */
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

const hintTurn = (hintLevel: "H0" | "H2", instruction: string) => ({
  phase: "Intervene" as const,
  actionKind: "hint" as const,
  instruction,
  sourceVisibility: "hidden" as const,
  hintLevel,
  diagnosis: "sem_execucao" as const,
});

function pause(ms = 10): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTempDir(run: (path: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-resume-"));
  try {
    await run(join(dir, "learner.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-17 /resume", () => {
  it("listExercises returns the most recently updated exercise first", async () => {
    await withTempDir(async (path) => {
      const store = new SqliteLearnerStore(path);
      try {
        Harness.begin(crystallographyPack, store, "s-older", target, clock);
        await pause();
        Harness.begin(crystallographyPack, store, "s-newer", target, clock);

        const latest = store.listExercises(1);
        assert.equal(latest.length, 1);
        assert.equal(latest[0]?.sessionId, "s-newer");
        assert.equal(latest[0]?.targetId, target.targetId);
        assert.equal(latest[0]?.domainId, crystallographyPack.id);
        assert.equal(latest[0]?.phase, "Target");
        assert.match(latest[0]?.updatedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);

        assert.deepEqual(
          store.listExercises(5).map((exercise) => exercise.sessionId),
          ["s-newer", "s-older"],
        );

        // Touching the older exercise makes it the most recently updated one.
        await pause();
        Harness.resume(crystallographyPack, store, "s-older", clock).closeSource();
        assert.equal(store.listExercises(1)[0]?.sessionId, "s-older");
      } finally {
        store.close();
      }
    });
  });

  it("Harness.resume of the listed session restores phase, hint in force, current item and slots after a restart", async () => {
    await withTempDir((path) => {
      let before: ExerciseState;
      const first = new SqliteLearnerStore(path);
      try {
        const harness = Harness.begin(crystallographyPack, first, "s-resume", target, clock);
        assert.equal(harness.acceptTurn(readTurn()).status, "accepted");
        assert.equal(harness.acceptTurn(attemptTurn()).status, "accepted");

        const outcome = harness.submitAttempt(answerFor(harness.snapshot().currentItem.publicParameters));
        assert.equal(outcome.verification.ok, true);
        assert.equal(outcome.slotFilled, "closed_production");

        // Ponder up to an H2 correction on the original item: phase, hint, item
        // and the slot filled so far must all survive the restart.
        const hint = harness.acceptTurn(hintTurn("H2", "Use a relação entre θ e o ângulo que o difratômetro reporta."));
        assert.equal(hint.status, "accepted");

        before = harness.snapshot();
        assert.equal(before.phase, "Intervene");
        assert.equal(before.hintLevel, "H2");
        assert.deepEqual(before.currentItem, {
          itemId: target.targetId,
          publicParameters: target.publicParameters,
          kind: "original",
        });
        assert.deepEqual(
          before.slots.map((slot) => slot.slot),
          ["closed_production"],
        );
      } finally {
        first.close();
      }

      // A new store instance over the same file stands for a new process.
      const second = new SqliteLearnerStore(path);
      try {
        const listed = second.listExercises(1);
        assert.equal(listed.length, 1);
        assert.equal(listed[0]?.sessionId, "s-resume");
        assert.equal(listed[0]?.targetId, target.targetId);
        assert.equal(listed[0]?.domainId, crystallographyPack.id);
        assert.equal(listed[0]?.phase, before.phase);

        const latest = listed[0];
        assert.ok(latest);
        const resumed = Harness.resume(crystallographyPack, second, latest.sessionId, clock);
        assert.deepEqual(resumed.snapshot(), before);
      } finally {
        second.close();
      }
    });
  });
});
