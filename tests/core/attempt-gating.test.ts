/**
 * S-16 — only a real production is an attempt.
 *
 * A learner message becomes an `Attempt` only in a production phase and only
 * when it parses in the pack's format. Questions, chatter and malformed answers
 * are never recorded and never count toward the two attempts that unlock
 * `reveal` (audit 2026-11-11, finding A-07).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { type Clock, Harness, HarnessError, MemoryStore } from "../../src/core/controller.ts";
import type { Phase, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
};

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: fixture.public_parameters,
};

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 11, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

const WRONG = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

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
  instruction: "Resolva de novo o item atual.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: null,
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
function startClosedAttempt(): Harness {
  const h = Harness.begin(crystallographyPack, new MemoryStore(), "s-attempt-gating", target, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

function expectHarnessError(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof HarnessError && error.code === code;
}

function assertPhase(h: Harness, phase: Phase): void {
  assert.equal(h.snapshot().phase, phase);
}

describe("S-16 — only a real production is an attempt", () => {
  it("a message in Diagnose is not an attempt and leaves the state unchanged", () => {
    const h = startClosedAttempt();
    h.submitAttempt(WRONG);
    assertPhase(h, "Diagnose");
    const before = h.snapshot();

    assert.throws(() => h.submitAttempt("pode explicar de novo?"), expectHarnessError("not_awaiting_attempt"));

    assert.deepEqual(h.snapshot(), before, "state, attempts and violations are unchanged");
  });

  it("a malformed answer in ClosedAttempt is not recorded", () => {
    const h = startClosedAttempt();
    const before = h.snapshot();

    assert.throws(() => h.submitAttempt("não sei"), expectHarnessError("format_error"));

    assert.deepEqual(h.snapshot(), before, "nothing is recorded and nothing is persisted");
  });

  it("two non-answers do not unlock reveal", () => {
    const h = startClosedAttempt();
    h.submitAttempt(WRONG);
    assertPhase(h, "Diagnose");
    const before = h.snapshot();

    assert.throws(() => h.submitAttempt("pode explicar de novo?"), expectHarnessError("not_awaiting_attempt"));
    assert.throws(() => h.submitAttempt("não sei"), expectHarnessError("not_awaiting_attempt"));
    assert.deepEqual(h.snapshot(), before, "refused messages are not attempts and change nothing");

    const decision = h.acceptTurn(revealTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") assert.equal(decision.violation.code, "early_reveal");
  });

  it("reveal is accepted after two real attempts on the current item", () => {
    const h = startClosedAttempt();
    h.submitAttempt(WRONG);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    h.submitAttempt(WRONG);
    assert.equal(h.snapshot().attempts.length, 2);

    const decision = h.acceptTurn(revealTurn());
    assert.equal(decision.status, "accepted");
  });

  it("attempts on a previous item do not count toward reveal on the varied item", () => {
    const h = startClosedAttempt();
    h.submitAttempt(WRONG);
    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    h.submitAttempt(WRONG);

    const vary = h.acceptTurn({
      phase: "Diagnose",
      actionKind: "vary",
      instruction: "Resolva o novo item com a fonte fechada.",
      sourceVisibility: "hidden",
      hintLevel: "none",
      diagnosis: "sem_execucao",
    });
    assert.equal(vary.status, "accepted");

    h.submitAttempt(WRONG);
    const decision = h.acceptTurn(revealTurn());
    assert.equal(decision.status, "rejected");
    if (decision.status === "rejected") assert.equal(decision.violation.code, "early_reveal");
  });

  it("awaitingAttempt is true exactly in ClosedAttempt, Intervene, Vary and ModelSelect with the source hidden", () => {
    const h = Harness.begin(crystallographyPack, new MemoryStore(), "s-awaiting", target, clock);
    assert.equal(h.awaitingAttempt(), false, "Target is not waiting for a production");

    assert.equal(h.acceptTurn(readTurn()).status, "accepted");
    assert.equal(h.awaitingAttempt(), false, "Input is not waiting for a production");

    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assertPhase(h, "ClosedAttempt");
    assert.equal(h.awaitingAttempt(), true);

    h.submitAttempt(WRONG);
    assertPhase(h, "Diagnose");
    assert.equal(h.awaitingAttempt(), false, "Diagnose is not waiting for a production");

    const hint = h.acceptTurn({
      phase: "Diagnose",
      actionKind: "hint",
      instruction: "Considere a relação entre os ângulos envolvidos.",
      sourceVisibility: "hidden",
      hintLevel: "H1",
      diagnosis: "sem_execucao",
    });
    assert.equal(hint.status, "accepted");
    assertPhase(h, "Intervene");
    assert.equal(h.awaitingAttempt(), true, "Intervene is a production phase (the corrected answer)");

    assert.equal(h.acceptTurn(retryTurn()).status, "accepted");
    assertPhase(h, "ClosedAttempt");
    assert.equal(h.awaitingAttempt(), true);

    h.submitAttempt(WRONG);
    assert.equal(
      h.acceptTurn({
        phase: "Diagnose",
        actionKind: "vary",
        instruction: "Resolva o novo item com a fonte fechada.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: "sem_execucao",
      }).status,
      "accepted",
    );
    assertPhase(h, "Vary");
    assert.equal(h.awaitingAttempt(), true);

    h.submitAttempt(WRONG);
    assert.equal(
      h.acceptTurn({
        phase: "Diagnose",
        actionKind: "select_model",
        instruction: "Decida qual método se aplica e justifique antes de resolver.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: "sem_selecao",
      }).status,
      "accepted",
    );
    assertPhase(h, "ModelSelect");
    assert.equal(h.awaitingAttempt(), true);
  });
});
