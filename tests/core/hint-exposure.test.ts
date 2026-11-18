/**
 * S-22 — an accepted strong hint taints the item at once.
 *
 * Audit 2026-11-14, finding B-02 (probe P1b). `itemTainted` used to be set only
 * when an attempt was produced under a hint above H0, so `hint H3` → `hint H0`
 * → `retry` → correct answer left the item clean and filled `closed_production`.
 * Exposure is the right moment: the learner has already seen the structural
 * step, so lowering the hint cannot launder it (AGENTS.md invariant 1).
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import type { HintLevel, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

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
  now: () => new Date(Date.UTC(2026, 10, 14, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

const WRONG = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

/** A submission the pack verifies as correct for the given public parameters. */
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

const varyTurn = (): TutorTurn => ({
  phase: "Vary",
  actionKind: "vary",
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: "sem_execucao",
});

const selectModelTurn = (): TutorTurn => ({
  phase: "ModelSelect",
  actionKind: "select_model",
  instruction: "Decida qual método se aplica e justifique antes de resolver.",
  sourceVisibility: "hidden",
  hintLevel: "none",
  diagnosis: "sem_selecao",
});

/** begin → read → attempt: the source is closed and the original item is bound. */
function startClosedAttempt(
  store: LearnerStore = new MemoryStore(),
  sessionId = "s-hint-exposure",
  bound: Target = target,
): Harness {
  const h = Harness.begin(crystallographyPack, store, sessionId, bound, clock);
  assert.equal(h.acceptTurn(readTurn()).status, "accepted");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  return h;
}

function accept(h: Harness, turn: TutorTurn): void {
  assert.equal(h.acceptTurn(turn).status, "accepted");
}

/** The H3 → H0 → retry path: a correct answer follows and must fill nothing. */
function driveH3ThenH0(h: Harness): void {
  const failed = h.submitAttempt(WRONG);
  assert.equal(failed.verification.ok, false);
  accept(h, hintTurn("H3"));
  accept(h, hintTurn("H0", "Releia a relação entre os ângulos."));
  accept(h, retryTurn());
}

describe("S-22 — an accepted strong hint taints the item at once", () => {
  it("a wrong answer, hint H3, hint H0, retry and a correct answer fills no closed_production slot", () => {
    const h = startClosedAttempt();
    driveH3ThenH0(h);

    const last = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(last.verification.ok, true, "the final attempt is verified ok");
    assert.equal(last.slotFilled, null, "no slot is filled");
    assert.equal(
      h.snapshot().slots.some((slot) => slot.slot === "closed_production"),
      false,
      "no closed_production slot exists",
    );
    assert.equal(h.snapshot().itemTainted, true, "the exposure tainted the item");
  });

  it("an accepted hint above H0 taints the item before any further attempt", () => {
    for (const level of ["H1", "H2", "H3", "H4"] as const) {
      const h = startClosedAttempt(new MemoryStore(), `s-taint-${level}`);
      h.submitAttempt(WRONG);
      assert.equal(h.snapshot().itemTainted, false, `${level}: a wrong answer alone does not taint`);

      accept(h, hintTurn(level));
      assert.equal(h.snapshot().itemTainted, true, `${level}: the hint taints before any attempt`);
      assert.equal(h.snapshot().attempts.length, 1, `${level}: no further attempt was needed`);
    }

    // `reveal` needs two real attempts on the current item first; once accepted,
    // it exposes as much as any other hint above H0.
    const revealed = startClosedAttempt(new MemoryStore(), "s-taint-reveal");
    revealed.submitAttempt(WRONG);
    accept(revealed, retryTurn());
    revealed.submitAttempt(WRONG);
    assert.equal(revealed.snapshot().itemTainted, false, "reveal: two failed attempts taint nothing");
    accept(revealed, hintTurn("reveal", "Solução: reveja o cálculo do ângulo duplicado."));
    assert.equal(revealed.snapshot().itemTainted, true, "reveal: the accepted exposure taints the item");
  });

  it("a hint at H0 or none does not taint a clean item and does not clear an existing taint", () => {
    const clean = startClosedAttempt(new MemoryStore(), "s-clean-h0");
    assert.equal(clean.snapshot().itemTainted, false, "an unaided attempt under 'none' leaves the item clean");
    clean.submitAttempt(WRONG);
    accept(clean, hintTurn("H0", "Releia a relação entre os ângulos."));
    assert.equal(clean.snapshot().itemTainted, false, "H0 does not taint a clean item");

    const tainted = startClosedAttempt(new MemoryStore(), "s-tainted-h0");
    tainted.submitAttempt(WRONG);
    accept(tainted, hintTurn("H3"));
    accept(tainted, hintTurn("H0", "Releia a relação entre os ângulos."));
    assert.equal(tainted.snapshot().itemTainted, true, "H0 does not clear an existing taint");

    accept(tainted, retryTurn());
    assert.equal(tainted.snapshot().itemTainted, true, "a turn at 'none' does not clear an existing taint");
  });

  it("a rejected hint turn (early reveal, leaked cue, wrong phase) does not taint", () => {
    // Early reveal: only one attempt on the current item.
    const early = startClosedAttempt(new MemoryStore(), "s-early-reveal");
    early.submitAttempt(WRONG);
    const reveal = early.acceptTurn(hintTurn("reveal", "Solução: reveja o cálculo do ângulo duplicado."));
    assert.equal(reveal.status, "rejected");
    if (reveal.status === "rejected") assert.equal(reveal.violation.code, "early_reveal");
    assert.equal(early.snapshot().itemTainted, false, "a rejected early reveal taints nothing");

    // Leaked cue: the instruction names a hidden cue.
    const cued: Target = { ...target, targetId: "ponder-with-cue", hiddenCues: ["relação cúbica"] };
    const leaked = startClosedAttempt(new MemoryStore(), "s-leaked-cue", cued);
    leaked.submitAttempt(WRONG);
    const cue = leaked.acceptTurn(hintTurn("H2", "Use a relação cúbica entre os parâmetros e o espaçamento."));
    assert.equal(cue.status, "rejected");
    if (cue.status === "rejected") assert.equal(cue.violation.code, "hidden_cue_leaked");
    assert.equal(leaked.snapshot().itemTainted, false, "a rejected cue leak taints nothing");

    // Wrong phase: hints are not authorized while the learner is producing.
    const wrongPhase = startClosedAttempt(new MemoryStore(), "s-wrong-phase");
    const unauthorized = wrongPhase.acceptTurn(hintTurn("H2"));
    assert.equal(unauthorized.status, "rejected");
    if (unauthorized.status === "rejected") assert.equal(unauthorized.violation.code, "phase_not_authorized");
    assert.equal(wrongPhase.snapshot().itemTainted, false, "a turn refused by phase taints nothing");
  });

  it("vary clears the taint and the varied item fills new_item_execution after the H3-to-H0 path", () => {
    const h = startClosedAttempt();
    driveH3ThenH0(h);
    const laundered = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(laundered.slotFilled, null);
    assert.equal(h.snapshot().itemTainted, true);

    accept(h, varyTurn());
    assert.equal(h.snapshot().itemTainted, false, "vary clears the taint");
    assert.equal(h.snapshot().currentItem.kind, "isomorph");

    const varied = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(varied.verification.ok, true);
    assert.equal(varied.slotFilled, "new_item_execution");
  });

  it("the exposure taint survives Harness.resume: restart between hint H3 and the final answer", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-hint-exposure-"));
    const path = join(dir, "learner.sqlite");
    const stores: SqliteLearnerStore[] = [];
    const open = (): SqliteLearnerStore => {
      const store = new SqliteLearnerStore(path);
      stores.push(store);
      return store;
    };
    try {
      const before = startClosedAttempt(open(), "s-exposure-restart");
      before.submitAttempt(WRONG);
      accept(before, hintTurn("H3"));
      assert.equal(before.snapshot().itemTainted, true);

      // A new process: only SQLite survives.
      const resumed = Harness.resume(crystallographyPack, open(), "s-exposure-restart", clock);
      assert.equal(resumed.snapshot().itemTainted, true, "the exposure taint survives Harness.resume");

      accept(resumed, hintTurn("H0", "Releia a relação entre os ângulos."));
      accept(resumed, retryTurn());
      const last = resumed.submitAttempt(answerFor(resumed.snapshot().currentItem.publicParameters));
      assert.equal(last.verification.ok, true);
      assert.equal(last.slotFilled, null, "the restored taint blocks the slot");
      assert.equal(
        resumed.snapshot().slots.some((slot) => slot.slot === "closed_production"),
        false,
      );
      assert.equal(resumed.snapshot().itemTainted, true);
    } finally {
      for (const store of stores) store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("select_model clears the taint like vary", () => {
    const h = startClosedAttempt();
    driveH3ThenH0(h);
    const laundered = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(laundered.slotFilled, null);
    assert.equal(h.snapshot().itemTainted, true);

    accept(h, selectModelTurn());
    assert.equal(h.snapshot().itemTainted, false, "select_model clears the taint");
    assert.equal(h.snapshot().hintLevel, "none");
    assert.equal(h.snapshot().currentItem.kind, "selection");
    assert.equal(
      h.snapshot().slots.some((slot) => slot.slot === "closed_production"),
      false,
      "the tainted item never filled closed_production",
    );
  });
});
