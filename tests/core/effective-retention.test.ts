/**
 * S-248 — selective retention in the core: a reading target is `consultar`
 * until a pick is confirmed; a confirmed pick promotes it to fluent and only
 * then enters the schedule, with the picked item as the question.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Harness, MemoryStore } from "../../src/core/controller.ts";
import { effectiveRetention, mayCreateSchedule } from "../../src/core/policy.ts";
import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { READING_ID, readingPack } from "../../src/packs/reading/index.ts";

const TARGET: Target = {
  targetId: "livro-cap2-reconhecer",
  statement: "Reconhecer os conceitos do capítulo 2: Estruturas",
  domainId: READING_ID,
  domainVersion: readingPack.version,
  retention: "consultar",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: {
    sourceId: "livro",
    chapterOrd: 2,
    category: "reconhecer",
    itemId: "livro-cap2-reconhecer-1",
  },
  discipline: "Biologia Geral",
  sourceIds: ["livro"],
};

const PICK = {
  sourceId: "livro",
  chapterOrd: 2,
  targetId: TARGET.targetId,
  itemId: "livro-cap2-reconhecer-2",
  pointerPage: 216,
  pointerLine: "A clorofila capta a luz.",
  reason: "A definição central do capítulo.",
  kind: "central" as const,
};

function stateWith(sessionId: string, slots: readonly SlotKind[]): ExerciseState {
  return {
    sessionId,
    target: TARGET,
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: TARGET.targetId, publicParameters: TARGET.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot, index) => ({
      targetId: TARGET.targetId,
      slot,
      attemptId: `seed-${index}`,
      filledAt: "2026-12-20T10:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

describe("S-248 — effective retention", () => {
  it("a reading target is consultar until a pick is confirmed", () => {
    assert.equal(effectiveRetention(TARGET, []), "consultar");
    const proposed = { ...PICK, status: "proposed", createdAt: "2026-12-20T10:00:00.000Z", decidedAt: null };
    const declined = { ...proposed, status: "declined" };
    const confirmed = { ...proposed, status: "confirmed" };
    assert.equal(effectiveRetention(TARGET, [proposed]), "consultar");
    assert.equal(effectiveRetention(TARGET, [declined]), "consultar");
    assert.equal(effectiveRetention(TARGET, [confirmed]), "fluente");

    const full = ["closed_production", "new_item_execution"] as const;
    assert.equal(
      mayCreateSchedule(
        TARGET,
        full.map((slot) => ({ slot })),
      ),
      false,
    );
    assert.equal(
      mayCreateSchedule(
        TARGET,
        full.map((slot) => ({ slot })),
        [proposed],
      ),
      false,
    );
    assert.equal(
      mayCreateSchedule(
        TARGET,
        full.map((slot) => ({ slot })),
        [confirmed],
      ),
      true,
    );
  });

  it("a confirmed pick schedules only when the non-retrieval slots are full", () => {
    const store = new MemoryStore();
    store.save(stateWith("s-1", ["closed_production"]));
    store.recordRetentionPick({ ...PICK, status: "confirmed" });

    const waiting = Harness.resume(readingPack, store, "s-1");
    assert.equal(waiting.scheduleIfFluent(), null, "new_item_execution is still missing");
    assert.equal(waiting.snapshot().schedule, null);

    store.save(stateWith("s-1", ["closed_production", "new_item_execution"]));
    const ready = Harness.resume(readingPack, store, "s-1");
    const entry = ready.scheduleIfFluent();
    assert.ok(entry, "the confirmed pick schedules once the slots fill");
    assert.equal(entry.targetId, TARGET.targetId);
  });

  it("the schedule question names the picked item, not the target statement", () => {
    const store = new MemoryStore();
    store.save(stateWith("s-2", ["closed_production", "new_item_execution"]));
    store.recordRetentionPick({ ...PICK, status: "confirmed" });
    const harness = Harness.resume(readingPack, store, "s-2");
    const entry = harness.scheduleIfFluent();
    assert.ok(entry);
    assert.equal(entry.question, `item:${PICK.itemId}`);
    assert.notEqual(entry.question, TARGET.statement);

    const started = harness.startRetrievalSession("r-sitting", new Date(entry.dueAt));
    assert.equal(started.ok, true);
    const snapshot = harness.snapshot();
    assert.equal(snapshot.currentItem.itemId, PICK.itemId);
    assert.equal(snapshot.currentItem.publicParameters["itemId"], PICK.itemId);
  });
});
