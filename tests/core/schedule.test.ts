/**
 * S-07: later retrievals (docs/specs/S-07.md).
 *
 * A schedule entry exists only for fluent targets whose non-retrieval slots are
 * filled. Retrievals happen with the source hidden; a correct unaided retrieval
 * in a session distinct from the one that filled `closed_production` counts,
 * three of them archive the entry. A failure keeps the count and postpones.
 *
 * Oracle: docs/architecture/learner-state.md ("Schedule") and
 * docs/architecture/mastery-and-evaluation.md.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import { nextDueAt, RETRIEVALS_TO_ARCHIVE, recordRetrieval } from "../../src/core/schedule.ts";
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

/** Mutable clock: retrieval due dates drive the scenario, not wall time. */
let nowMs = Date.UTC(2026, 10, 11, 12, 0, 0);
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

/** Fluent target with both non-retrieval slots filled, ready for `requestSchedule`. */
function readyForSchedule(store: LearnerStore = new MemoryStore()): Harness {
  const harness = beginAndFillClosedProduction("s-primary", "fluente", store);
  assert.equal(harness.acceptTurn(varyTurn()).status, "accepted");
  const outcome = harness.submitAttempt(answerFor(harness.snapshot().currentItem.publicParameters));
  assert.equal(outcome.verification.ok, true);
  assert.equal(outcome.slotFilled, "new_item_execution");
  return harness;
}

describe("S-07 schedule and later retrievals", () => {
  it("schedule is refused for consultar targets and for fluente targets with slots missing", () => {
    const consultar = beginAndFillClosedProduction("s-consultar", "consultar");
    const refusedConsultar = consultar.requestSchedule("Enuncie d_hkl e 2θ.", new Date(nowMs));
    assert.equal(refusedConsultar.ok, false);
    assert.equal(consultar.snapshot().schedule, null);
    assert.equal(consultar.snapshot().violations.at(-1)?.code, "schedule_without_fluency");

    const missingSlot = beginAndFillClosedProduction("s-fluent-incomplete", "fluente");
    assert.deepEqual(
      missingSlot
        .snapshot()
        .target.requiredSlots.filter((slot) => !missingSlot.snapshot().slots.some((filled) => filled.slot === slot)),
      ["new_item_execution", "later_retrieval"],
    );
    const refusedFluent = missingSlot.requestSchedule("Enuncie d_hkl e 2θ.", new Date(nowMs));
    assert.equal(refusedFluent.ok, false);
    assert.equal(missingSlot.snapshot().schedule, null);
    assert.equal(missingSlot.snapshot().violations.at(-1)?.code, "schedule_without_fluency");
  });

  it("three correct retrievals in three distinct sessions archive the entry; a failure does not reset to zero but postpones", () => {
    // Heuristic intervals, not a 1-7-30 algorithm: ~1 day, ~1 week, ~1 month.
    const base = new Date("2026-11-11T00:00:00.000Z");
    assert.equal(nextDueAt(0, base).getTime() - base.getTime(), DAY_MS);
    assert.equal(nextDueAt(1, base).getTime() - base.getTime(), 7 * DAY_MS);
    assert.equal(nextDueAt(2, base).getTime() - base.getTime(), 30 * DAY_MS);

    // `recordRetrieval` is pure: the failure path keeps the count, never resets it.
    const pending = { targetId: "t", question: "q", dueAt: base.toISOString(), retrievals: 2, archived: false };
    const failedEntry = recordRetrieval(pending, false, "s-other", base).entry;
    assert.equal(failedEntry.retrievals, 2);
    assert.equal(failedEntry.archived, false);
    assert.equal(new Date(failedEntry.dueAt).getTime(), base.getTime() + 30 * DAY_MS);
    assert.equal(pending.retrievals, 2, "the input entry is not mutated");

    const harness = readyForSchedule();
    // A retrieval sitting asks the target statement, so it is answered from the
    // target's original item, not from the isomorph the Vary attempt left current.
    const parameters = target.publicParameters;
    const due = new Date(Date.UTC(2026, 10, 12, 12, 0, 0));
    const scheduled = harness.requestSchedule("Enuncie d_hkl e 2θ para o item atual.", due);
    assert.equal(scheduled.ok, true);

    nowMs = due.getTime();
    assert.equal(harness.startRetrievalSession("s-retrieval-1", new Date(nowMs)).ok, true);
    const first = harness.submitAttempt(answerFor(parameters));
    assert.equal(first.verification.ok, true);
    assert.equal(first.slotFilled, "later_retrieval");
    let state = harness.snapshot();
    assert.equal(state.schedule?.retrievals, 1);
    assert.equal(state.schedule?.archived, false);

    // A failure keeps the count and pushes the next due date forward.
    const failedAt = new Date(state.schedule!.dueAt);
    nowMs = failedAt.getTime();
    assert.equal(harness.startRetrievalSession("s-retrieval-2", failedAt).ok, true);
    const failed = harness.submitAttempt("d = 0,1 nm; θ = 1,00°; 2θ = 2,00°");
    assert.equal(failed.verification.ok, false);
    state = harness.snapshot();
    assert.equal(state.schedule?.retrievals, 1, "a failure does not reset the count");
    assert.ok(new Date(state.schedule!.dueAt).getTime() > failedAt.getTime(), "a failure postpones the next retrieval");

    for (const sessionId of ["s-retrieval-3", "s-retrieval-4"]) {
      const nextDue = new Date(harness.snapshot().schedule!.dueAt);
      nowMs = nextDue.getTime();
      assert.equal(harness.startRetrievalSession(sessionId, nextDue).ok, true);
      const outcome = harness.submitAttempt(answerFor(parameters));
      assert.equal(outcome.verification.ok, true);
    }

    state = harness.snapshot();
    assert.equal(state.schedule?.retrievals, RETRIEVALS_TO_ARCHIVE);
    assert.equal(state.schedule?.archived, true);

    const afterArchive = harness.startRetrievalSession("s-retrieval-5", new Date(nowMs));
    assert.equal(afterArchive.ok, false);
    assert.match(afterArchive.reason ?? "", /archived/);
  });

  it("a retrieval in the same session as closed_production does not count", () => {
    const harness = readyForSchedule();
    // A retrieval sitting asks the target statement, so it is answered from the
    // target's original item, not from the isomorph the Vary attempt left current.
    const parameters = target.publicParameters;
    const due = new Date(Date.UTC(2026, 10, 12, 12, 0, 0));
    assert.equal(harness.requestSchedule("Enuncie d_hkl e 2θ para o item atual.", due).ok, true);

    // "s-primary" is the session that filled closed_production.
    nowMs = due.getTime();
    assert.equal(harness.startRetrievalSession("s-primary", new Date(nowMs)).ok, true);
    const sameSession = harness.submitAttempt(answerFor(parameters));
    assert.equal(sameSession.verification.ok, true);
    let state = harness.snapshot();
    assert.equal(state.schedule?.retrievals, 0, "same-session retrieval does not count");
    assert.equal(
      state.slots.some((slot) => slot.slot === "later_retrieval"),
      false,
    );

    // A distinct session on the same due date does count.
    assert.equal(harness.startRetrievalSession("s-retrieval-other", new Date(nowMs)).ok, true);
    const distinct = harness.submitAttempt(answerFor(parameters));
    assert.equal(distinct.slotFilled, "later_retrieval");
    state = harness.snapshot();
    assert.equal(state.schedule?.retrievals, 1);
  });

  it("the persisted schedule is due only after dueAt and leaves due() once archived", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      nowMs = Date.UTC(2026, 10, 11, 12, 0, 0);
      const harness = readyForSchedule(store);
      const due = new Date(nowMs + DAY_MS);
      const question = "Enuncie d_hkl e 2θ sem consultar a fonte.";
      assert.equal(harness.requestSchedule(question, due).ok, true);

      assert.deepEqual(store.due(new Date(nowMs)), [], "nothing is due before dueAt");
      const listed = store.due(due);
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.sessionId, "s-primary");
      assert.equal(listed[0]?.target.targetId, target.targetId);
      assert.equal(listed[0]?.entry.question, question);
      assert.equal(listed[0]?.entry.retrievals, 0);

      // `/retrieve` resumes from the store; three sittings archive the persisted entry.
      // (S-11 persists the live item; until then a resumed exercise verifies the target's original item.)
      const resumed = Harness.resume(crystallographyPack, store, "s-primary", clock);
      const resumedAnswer = answerFor(target.publicParameters);
      for (const sessionId of ["r-a", "r-b", "r-c"]) {
        const next = new Date(resumed.snapshot().schedule!.dueAt);
        nowMs = next.getTime();
        assert.equal(resumed.startRetrievalSession(sessionId, next).ok, true);
        assert.equal(resumed.submitAttempt(resumedAnswer).verification.ok, true);
      }
      assert.equal(resumed.snapshot().schedule?.archived, true);
      assert.deepEqual(store.due(new Date(nowMs + 365 * DAY_MS)), []);
    } finally {
      store.close();
    }
  });
});
