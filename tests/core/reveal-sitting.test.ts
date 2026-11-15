/**
 * S-33 — `reveal` counts only the attempts of the current retrieval sitting
 * (audit C-02, probe P12).
 *
 * `startRetrievalSession` pins `currentItem` back to the original item, so the
 * attempts of the first sitting share the retrieval attempt's `itemId`. The
 * retrieval attempt is the only one tagged with its `retrievalSessionId`:
 * counting backwards and stopping right after the first tagged attempt keeps
 * older sittings out (AGENTS.md invariant 4).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import { attemptsInCurrentSitting } from "../../src/core/policy.ts";
import type { Attempt, HintLevel, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";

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

const START = Date.UTC(2026, 10, 14, 12, 0, 0);
let nowMs = START;
let tick = 0;
const clock: Clock = {
  now: () => new Date(nowMs),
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

const varyTurn = (): TutorTurn => ({
  phase: "Vary",
  actionKind: "vary",
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: "sem_execucao",
});

const revealTurn = (): TutorTurn => ({
  phase: "Diagnose",
  actionKind: "hint",
  instruction: "Solução: reveja o cálculo do ângulo duplicado.",
  sourceVisibility: "hidden",
  hintLevel: "reveal",
  diagnosis: "sem_execucao",
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function startClosedAttempt(sessionId: string): Harness {
  const h = Harness.begin(crystallographyPack, new MemoryStore(), sessionId, target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

/**
 * Two attempts on the original item fill `closed_production` (audit probe P12:
 * the original item already has ≥2 attempts before the retrieval sitting), then
 * `vary` fills `new_item_execution` and the schedule becomes due.
 *
 * The first attempt is correct and fills the slot; the second one (a retry) is
 * wrong. "Wrong, then correct" would be the item being corrected, which fills
 * nothing (S-39).
 */
function readyForRetrieval(sessionId: string): Harness {
  const h = startClosedAttempt(sessionId);
  const closed = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
  assert.equal(closed.slotFilled, "closed_production");
  assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
  assert.equal(h.submitAttempt(WRONG).verification.ok, false);

  assert.equal(h.acceptTurn(varyTurn()).status, "accepted");
  const varied = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
  assert.equal(varied.slotFilled, "new_item_execution");

  const entry = h.scheduleIfFluent();
  assert.ok(entry);
  nowMs = new Date(entry.dueAt).getTime();
  assert.equal(h.startRetrievalSession(`${sessionId}-r1`, new Date(nowMs)).ok, true);
  return h;
}

function attemptAt(index: number, itemId: string, retrievalSessionId?: string): Attempt {
  return {
    attemptId: `a-${index}`,
    targetId: target.targetId,
    sessionId: "s-pure-sitting",
    phase: "ClosedAttempt",
    itemId,
    production: "x",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none" as HintLevel,
    createdAt: `2026-11-14T00:00:0${index}.000Z`,
    ...(retrievalSessionId === undefined ? {} : { retrievalSessionId }),
  };
}

describe("S-33 — reveal counts only the current retrieval sitting", () => {
  it("in a retrieval sitting, one wrong answer does not unlock reveal", () => {
    nowMs = START;
    const h = readyForRetrieval("s-reveal-sitting");
    assert.ok(
      h.snapshot().attempts.filter((attempt) => attempt.itemId === target.targetId).length >= 2,
      "the original item already has at least two attempts from the first sitting",
    );

    const retrieval = h.submitAttempt(WRONG);
    assert.equal(retrieval.verification.ok, false);
    assert.equal(retrieval.attempt.retrievalSessionId, "s-reveal-sitting-r1");
    assert.equal(attemptsInCurrentSitting(h.snapshot().attempts, target.targetId), 1);

    const decision = h.acceptTurn(revealTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") assert.equal(decision.violation.code, "early_reveal");
  });

  it("in a retrieval sitting, reveal is accepted after a second real attempt", () => {
    nowMs = START;
    const h = readyForRetrieval("s-reveal-second");
    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(attemptsInCurrentSitting(h.snapshot().attempts, target.targetId), 2);

    const decision = h.acceptTurn(revealTurn());
    assert.equal(decision.status, "accepted");
  });

  it("outside a retrieval, reveal still needs two attempts on the current item and counts only that item", () => {
    nowMs = START;

    // One attempt: refused.
    const one = startClosedAttempt("s-reveal-outside-one");
    assert.equal(one.submitAttempt(WRONG).verification.ok, false);
    const early = one.acceptTurn(revealTurn());
    assert.equal(early.status, "rejected");
    if (early.status === "rejected") assert.equal(early.violation.code, "early_reveal");

    // Two attempts on the same item: accepted.
    const two = startClosedAttempt("s-reveal-outside-two");
    assert.equal(two.submitAttempt(WRONG).verification.ok, false);
    assert.equal(two.acceptTurn(retryTurn()).status, "accepted");
    assert.equal(two.submitAttempt(WRONG).verification.ok, false);
    assert.equal(two.acceptTurn(revealTurn()).status, "accepted");

    // Two attempts on a previous item do not count toward the varied item.
    const varied = startClosedAttempt("s-reveal-outside-varied");
    assert.equal(varied.submitAttempt(WRONG).verification.ok, false);
    assert.equal(varied.acceptTurn(retryTurn()).status, "accepted");
    assert.equal(varied.submitAttempt(WRONG).verification.ok, false);
    assert.equal(varied.acceptTurn(varyTurn()).status, "accepted");
    assert.equal(varied.submitAttempt(WRONG).verification.ok, false);
    const stale = varied.acceptTurn(revealTurn());
    assert.equal(stale.status, "rejected");
    if (stale.status === "rejected") assert.equal(stale.violation.code, "early_reveal");
  });

  it("attemptsInCurrentSitting stops after the attempt that opened the sitting", () => {
    const attempts: Attempt[] = [
      attemptAt(0, "item-a"),
      attemptAt(1, "item-a"),
      attemptAt(2, "item-a", "r-1"),
      attemptAt(3, "item-a"),
      attemptAt(4, "item-b"),
    ];

    assert.equal(attemptsInCurrentSitting(attempts, "item-a"), 2, "the tagged attempt and the one after it");
    assert.equal(attemptsInCurrentSitting(attempts, "item-b"), 1);
    assert.equal(attemptsInCurrentSitting([], "item-a"), 0);

    // Legacy rows carry no sitting id anywhere: every attempt on the item counts.
    const legacy: Attempt[] = [attemptAt(0, "item-a"), attemptAt(1, "item-a"), attemptAt(2, "item-b")];
    assert.equal(attemptsInCurrentSitting(legacy, "item-a"), 2);
    assert.equal(attemptsInCurrentSitting(legacy, "item-c"), 0);
  });

  it("two retrieval sittings do not pool their attempts", () => {
    nowMs = START;
    const h = readyForRetrieval("s-reveal-pool");
    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(attemptsInCurrentSitting(h.snapshot().attempts, target.targetId), 1);
    assert.equal(h.acceptTurn(revealTurn()).status, "rejected");

    // A later `/retrieve` starts a fresh sitting; its first answer counts alone.
    const due = h.snapshot().schedule?.dueAt;
    assert.ok(due);
    nowMs = new Date(due).getTime();
    assert.equal(h.startRetrievalSession("s-reveal-pool-r2", new Date(nowMs)).ok, true);
    const second = h.submitAttempt(WRONG);
    assert.equal(second.attempt.retrievalSessionId, "s-reveal-pool-r2");
    assert.equal(
      attemptsInCurrentSitting(h.snapshot().attempts, target.targetId),
      1,
      "the old sitting is not pooled in",
    );

    // A second real attempt in the new sitting unlocks reveal.
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    assert.equal(h.submitAttempt(WRONG).verification.ok, false);
    assert.equal(attemptsInCurrentSitting(h.snapshot().attempts, target.targetId), 2);
    assert.equal(h.acceptTurn(revealTurn()).status, "accepted");
  });
});
