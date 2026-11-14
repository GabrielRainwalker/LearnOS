/**
 * S-21 — a retrieval sitting verifies exactly the item it asks.
 *
 * `/retrieve` shows the schedule's `question`, which is the target statement —
 * the original item. `startRetrievalSession` must therefore pin `currentItem` to
 * that original item, whatever item (original, isomorph, selection) was current
 * after the Vary attempt. Otherwise the learner answers the question and the
 * verifier checks the varied item: a correct retrieval is recorded as a failure
 * and `later_retrieval` is unreachable (audit B-01, probes P6 and P6b).
 *
 * Oracle: docs/specs/S-21.md, docs/architecture/learner-state.md ("Schedule").
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import type { Retention, Target } from "../../src/core/types.ts";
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

const START = Date.UTC(2026, 10, 14, 12, 0, 0);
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

/** A production the verifier accepts for the item described by `parameters`. */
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

/** Fluent target with both non-retrieval slots filled; `currentItem` is the varied isomorph. */
function readyForSchedule(store: LearnerStore = new MemoryStore()): Harness {
  const harness = beginAndFillClosedProduction("s-primary", "fluente", store);
  assert.equal(harness.acceptTurn(varyTurn()).status, "accepted");
  assert.equal(harness.snapshot().currentItem.kind, "isomorph");
  const outcome = harness.submitAttempt(answerFor(harness.snapshot().currentItem.publicParameters));
  assert.equal(outcome.verification.ok, true);
  assert.equal(outcome.slotFilled, "new_item_execution");
  return harness;
}

describe("S-21 retrieval sittings verify the item they ask", () => {
  it("after vary and a scheduled entry, startRetrievalSession pins the original item and the statement's answer fills later_retrieval", () => {
    nowMs = START;
    const harness = readyForSchedule();
    const varied = harness.snapshot().currentItem;
    const entry = harness.scheduleIfFluent();
    assert.ok(entry);
    assert.equal(entry.question, target.statement);

    nowMs = new Date(entry.dueAt).getTime();
    assert.equal(harness.startRetrievalSession("r-statement", new Date(nowMs)).ok, true);

    const pinned = harness.snapshot().currentItem;
    assert.deepEqual(pinned, {
      itemId: target.targetId,
      publicParameters: target.publicParameters,
      kind: "original",
    });
    assert.notEqual(pinned.itemId, varied.itemId, "the isomorph is no longer current");

    // The learner answers the question `/retrieve` shows: the original statement.
    const outcome = harness.submitAttempt(answerFor(target.publicParameters));
    assert.equal(outcome.verification.ok, true);
    assert.equal(outcome.slotFilled, "later_retrieval");
    assert.equal(outcome.attempt.itemId, target.targetId);
    assert.equal(harness.snapshot().schedule?.retrievals, 1);
    assert.equal(harness.snapshot().schedule?.archived, false);
  });

  it("an answer to the varied item during a retrieval sitting is a failed retrieval: the count stays 0 and dueAt moves", () => {
    nowMs = START;
    const harness = readyForSchedule();
    const varied = harness.snapshot().currentItem;
    const entry = harness.scheduleIfFluent();
    assert.ok(entry);

    nowMs = new Date(entry.dueAt).getTime();
    assert.equal(harness.startRetrievalSession("r-varied", new Date(nowMs)).ok, true);

    const failed = harness.submitAttempt(answerFor(varied.publicParameters));
    assert.equal(failed.verification.ok, false, "the varied item's numbers do not answer the statement");
    assert.equal(failed.slotFilled, null);

    const state = harness.snapshot();
    assert.equal(
      state.slots.some((slot) => slot.slot === "later_retrieval"),
      false,
    );
    assert.equal(state.schedule?.retrievals, 0);
    assert.ok(
      new Date(state.schedule!.dueAt).getTime() > new Date(entry.dueAt).getTime(),
      "a failed retrieval postpones the next due date",
    );
  });

  it("startRetrievalSession leaves currentItem untouched when it refuses", () => {
    nowMs = START;

    // No schedule entry.
    const unscheduled = readyForSchedule();
    const beforeNoEntry = unscheduled.snapshot();
    assert.equal(beforeNoEntry.currentItem.kind, "isomorph");
    assert.equal(unscheduled.startRetrievalSession("r-none", new Date(nowMs)).ok, false);
    assert.deepEqual(unscheduled.snapshot(), beforeNoEntry);

    // Not due yet.
    const early = readyForSchedule();
    const earlyEntry = early.scheduleIfFluent();
    assert.ok(earlyEntry);
    const beforeNotDue = early.snapshot();
    assert.equal(beforeNotDue.currentItem.kind, "isomorph");
    assert.equal(early.startRetrievalSession("r-early", new Date(nowMs)).ok, false);
    assert.deepEqual(early.snapshot(), beforeNotDue);

    // Sitting already open.
    const open = readyForSchedule();
    const openEntry = open.scheduleIfFluent();
    assert.ok(openEntry);
    nowMs = new Date(openEntry.dueAt).getTime();
    assert.equal(open.startRetrievalSession("r-open", new Date(nowMs)).ok, true);
    const beforeAlreadyOpen = open.snapshot();
    assert.equal(open.startRetrievalSession("r-open-again", new Date(nowMs)).ok, false);
    assert.deepEqual(open.snapshot(), beforeAlreadyOpen);

    // Archived after three correct retrievals in distinct sittings.
    const archived = readyForSchedule();
    const archivedEntry = archived.scheduleIfFluent();
    assert.ok(archivedEntry);
    for (const sessionId of ["r-a", "r-b", "r-c"]) {
      const due = new Date(archived.snapshot().schedule!.dueAt);
      nowMs = due.getTime();
      assert.equal(archived.startRetrievalSession(sessionId, due).ok, true);
      assert.equal(archived.submitAttempt(answerFor(target.publicParameters)).verification.ok, true);
    }
    assert.equal(archived.snapshot().schedule?.archived, true);
    const beforeArchived = archived.snapshot();
    assert.equal(archived.startRetrievalSession("r-after-archive", new Date(nowMs)).ok, false);
    assert.deepEqual(archived.snapshot(), beforeArchived);
  });

  it("the pinned original item survives Harness.resume with an open sitting", () => {
    nowMs = START;
    const dir = mkdtempSync(join(tmpdir(), "learnos-s21-retrieval-item-"));
    const path = join(dir, "learner.sqlite");
    try {
      const first = new SqliteLearnerStore(path);
      let due: string;
      try {
        const harness = readyForSchedule(first);
        const entry = harness.scheduleIfFluent();
        assert.ok(entry);
        due = entry.dueAt;
        nowMs = new Date(due).getTime();
        assert.equal(harness.startRetrievalSession("r-survives", new Date(nowMs)).ok, true);
      } finally {
        first.close();
      }

      // A new store instance over the same file stands for a new process.
      const second = new SqliteLearnerStore(path);
      try {
        const resumed = Harness.resume(crystallographyPack, second, "s-primary", clock);
        assert.deepEqual(resumed.snapshot().currentItem, {
          itemId: target.targetId,
          publicParameters: target.publicParameters,
          kind: "original",
        });
        assert.equal(resumed.snapshot().retrievalSessionId, "r-survives");

        const outcome = resumed.submitAttempt(answerFor(target.publicParameters));
        assert.equal(outcome.verification.ok, true);
        assert.equal(outcome.slotFilled, "later_retrieval");
        assert.equal(resumed.snapshot().schedule?.retrievals, 1);
      } finally {
        second.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
