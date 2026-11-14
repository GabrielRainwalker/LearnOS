/**
 * S-17: the schedule is reachable from the product.
 *
 * `requestSchedule` stays the explicit, violation-recording request. The input
 * hook calls `scheduleIfFluent` after a successful attempt: it creates the entry
 * once the fluent target's non-retrieval slots are filled, and does nothing (no
 * violation) otherwise. From then on `/retrieve` has something to retrieve.
 *
 * Oracle: docs/specs/S-17.md, docs/architecture/learner-state.md ("Schedule").
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import { nextDueAt } from "../../src/core/schedule.ts";
import type { Retention, Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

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

const START = Date.UTC(2026, 11, 1, 12, 0, 0);
let nowMs = START;
let tick = 0;
const clock: Clock = {
  now: () => new Date(nowMs),
  id: () => `id-${tick++}`,
};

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

/** A production the verifier accepts for the item currently bound to the harness. */
function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; θ = ${expected.theta_deg.toFixed(2)}°; 2θ = ${expected.two_theta_deg.toFixed(2)}°`;
}

function beginAndFillClosedProduction(
  sessionId: string,
  retention: Retention,
  store: LearnerStore = new MemoryStore(),
): Harness {
  const harness = Harness.begin(
    crystallographyPack,
    store,
    sessionId,
    { ...target, retention, requiredSlots: crystallographyPack.defaultSlots(retention) },
    clock,
  );
  assert.equal(harness.acceptTurn(readTurn()).status, "accepted");
  assert.equal(harness.acceptTurn(attemptTurn()).status, "accepted");
  const outcome = harness.submitAttempt(answerFor(harness.snapshot().currentItem.publicParameters));
  assert.equal(outcome.verification.ok, true);
  assert.equal(outcome.slotFilled, "closed_production");
  return harness;
}

/** Fluent target with both non-retrieval slots filled, ready for `scheduleIfFluent`. */
function readyForSchedule(store: LearnerStore = new MemoryStore()): Harness {
  const harness = beginAndFillClosedProduction("s-primary", "fluente", store);
  assert.equal(harness.acceptTurn(varyTurn()).status, "accepted");
  const outcome = harness.submitAttempt(answerFor(harness.snapshot().currentItem.publicParameters));
  assert.equal(outcome.verification.ok, true);
  assert.equal(outcome.slotFilled, "new_item_execution");
  return harness;
}

describe("S-17 schedule wiring", () => {
  it("scheduleIfFluent creates the entry once both non-retrieval slots are filled, with the target statement as question", () => {
    nowMs = START;
    const pending = beginAndFillClosedProduction("s-wiring-pending", "fluente");
    assert.equal(pending.scheduleIfFluent(), null, "new_item_execution is still missing");
    assert.equal(pending.snapshot().schedule, null);

    const harness = readyForSchedule();
    const entry = harness.scheduleIfFluent();
    assert.ok(entry);
    assert.equal(entry.targetId, target.targetId);
    assert.equal(entry.question, target.statement);
    assert.equal(entry.retrievals, 0);
    assert.equal(entry.archived, false);
    assert.equal(entry.dueAt, nextDueAt(0, new Date(nowMs)).toISOString());
    assert.equal(new Date(entry.dueAt).getTime() - nowMs, DAY_MS);
    assert.deepEqual(harness.snapshot().schedule, entry);
    assert.equal(harness.snapshot().phase, "Diagnose", "scheduling does not change the phase");
  });

  it("scheduleIfFluent returns null and records no violation for consultar targets or missing slots", () => {
    const consultar = beginAndFillClosedProduction("s-wiring-consultar", "consultar");
    const consultarViolations = consultar.snapshot().violations.length;
    assert.equal(consultar.scheduleIfFluent(), null);
    assert.equal(consultar.snapshot().schedule, null);
    assert.equal(consultar.snapshot().violations.length, consultarViolations);

    const incomplete = beginAndFillClosedProduction("s-wiring-incomplete", "fluente");
    const incompleteViolations = incomplete.snapshot().violations.length;
    assert.equal(incomplete.scheduleIfFluent(), null, "new_item_execution is still missing");
    assert.equal(incomplete.snapshot().schedule, null);
    assert.equal(incomplete.snapshot().violations.length, incompleteViolations);
  });

  it("scheduleIfFluent is idempotent: a second call keeps the first entry unchanged", () => {
    nowMs = START;
    const harness = readyForSchedule();
    const first = harness.scheduleIfFluent();
    assert.ok(first);
    const scheduled = harness.snapshot();

    assert.equal(harness.scheduleIfFluent(), null);
    assert.deepEqual(harness.snapshot(), scheduled);
    assert.deepEqual(harness.snapshot().schedule, first);
  });

  it("after scheduleIfFluent the entry is listed by due() at its dueAt and a /retrieve-style sitting fills later_retrieval", () => {
    nowMs = START;
    const store = new SqliteLearnerStore(":memory:");
    try {
      const harness = readyForSchedule(store);
      const entry = harness.scheduleIfFluent();
      assert.ok(entry);

      assert.deepEqual(store.due(new Date(nowMs)), [], "nothing is due before dueAt");
      const listed = store.due(new Date(entry.dueAt));
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.sessionId, "s-primary");
      assert.equal(listed[0]?.target.targetId, target.targetId);
      assert.equal(listed[0]?.entry.question, target.statement);

      // `/retrieve` resumes the bound session and opens a distinct sitting.
      nowMs = new Date(entry.dueAt).getTime();
      const resumed = Harness.resume(crystallographyPack, store, "s-primary", clock);
      assert.equal(resumed.startRetrievalSession("r-wiring", new Date(nowMs)).ok, true);
      // The sitting asks the target statement (the original item), not the varied item.
      const outcome = resumed.submitAttempt(answerFor(target.publicParameters));
      assert.equal(outcome.verification.ok, true);
      assert.equal(outcome.slotFilled, "later_retrieval");
      assert.equal(resumed.snapshot().schedule?.retrievals, 1);
      assert.equal(resumed.snapshot().schedule?.archived, false);
    } finally {
      store.close();
    }
  });
});
