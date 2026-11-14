/**
 * S-15 — invariant 4 hardened (audit 2026-11-11, finding A-06).
 *
 * No turn may state the expected value of a failed field or a hidden cue,
 * whatever the action, and the model only ever sees which fields failed. The
 * canonical fixture stays the oracle; this file adds the leak-specific rules.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore, type TurnDecision } from "../../src/core/controller.ts";
import { numbersIn, publicVerification, revealsExpectedValue } from "../../src/core/leaks.ts";
import type { Target } from "../../src/core/types.ts";
import { arithmeticPack } from "../../src/packs/arithmetic/index.ts";
import { crystallographyPack, verify } from "../../src/packs/crystallography/index.ts";
import type { DomainPack } from "../../src/packs/pack.ts";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
  initial: { production: string; values: Record<string, number> };
};

const braggTarget: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: fixture.public_parameters,
};

const arithmeticTarget: Target = {
  targetId: "adicao-tres-grupos",
  statement: "Determine o total de fósforos e registre a soma dos três grupos.",
  domainId: arithmeticPack.id,
  domainVersion: arithmeticPack.version,
  retention: "consultar",
  requiredSlots: arithmeticPack.defaultSlots("consultar"),
  hiddenCues: [],
  publicParameters: { addends: [5, 7, 2] },
};

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 11, 12, 0, tick++)), id: () => `id-${tick++}` };

/** begin → read → attempt: the source is closed and the target item is bound. */
function startClosedAttempt(pack: DomainPack, target: Target): Harness {
  const h = Harness.begin(pack, new MemoryStore(), `s-${tick}`, target, clock);
  assert.equal(
    h.acceptTurn({
      phase: "Input",
      actionKind: "read",
      instruction: "Leia o bloco indicado.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  assert.equal(
    h.acceptTurn({
      phase: "ClosedAttempt",
      actionKind: "attempt",
      instruction: "Apresente sua tentativa com a fonte fechada.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  return h;
}

function rejectedViolation(decision: TurnDecision) {
  if (decision.status !== "rejected") assert.fail(`expected a rejection, got ${decision.status}`);
  return decision.violation;
}

function accepted(decision: TurnDecision): void {
  assert.equal(decision.status, "accepted");
}

const wrongBragg = "d = 0.2087; theta = 21.68; 2theta = 41.361";

describe("S-15 — leaks of expected values and hidden cues", () => {
  it("numbersIn reads integers, dot decimals and comma decimals", () => {
    assert.deepEqual(numbersIn("14"), [14]);
    assert.deepEqual(numbersIn("43.361"), [43.361]);
    assert.deepEqual(numbersIn("43,36"), [43.36]);
    assert.deepEqual(numbersIn("-2"), [-2]);
    assert.deepEqual(numbersIn("0,2087"), [0.2087]);
    assert.deepEqual(numbersIn("2θ = 43,36°; d = 0.2087"), [2, 43.36, 0.2087]);
    assert.deepEqual(numbersIn("sem números aqui"), []);
  });

  it("a hint stating an integer expected value is rejected", () => {
    const h = startClosedAttempt(arithmeticPack, arithmeticTarget);
    const failed = h.submitAttempt("5 + 7 + 2 = 13");
    assert.equal(failed.verification.ok, false);
    assert.deepEqual(failed.verification.failedFields, ["sum"]);
    assert.equal(revealsExpectedValue("O total é 14.", failed.verification), "sum");
    assert.equal(revealsExpectedValue("O total é 15.", failed.verification), null);

    const violation = rejectedViolation(
      h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "O total é 14.",
        sourceVisibility: "hidden",
        hintLevel: "H1",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(violation.code, "early_reveal");
    assert.match(violation.detail, /sum/);
  });

  it("a retry instruction stating the expected 2θ with a comma decimal is rejected", () => {
    const h = startClosedAttempt(crystallographyPack, braggTarget);
    const failed = h.submitAttempt(wrongBragg);
    assert.deepEqual(failed.verification.failedFields, ["two_theta_deg"]);
    assert.equal(revealsExpectedValue("Refaça: o certo é 2θ = 43,36°.", failed.verification), "two_theta_deg");

    const violation = rejectedViolation(
      h.acceptTurn({
        phase: "Diagnose",
        actionKind: "retry",
        instruction: "Refaça: o certo é 2θ = 43,36°.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: null,
      }),
    );
    assert.equal(violation.code, "early_reveal");
    assert.match(violation.detail, /two_theta_deg/);
  });

  it("numbers outside the failed field's tolerance are allowed", () => {
    const h = startClosedAttempt(crystallographyPack, braggTarget);
    h.submitAttempt(wrongBragg);

    accepted(
      h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "Considere a reflexão (111).",
        sourceVisibility: "hidden",
        hintLevel: "H1",
        diagnosis: "sem_execucao",
      }),
    );
    accepted(
      h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "Lembre do fator 2 da lei de Bragg.",
        sourceVisibility: "hidden",
        hintLevel: "H2",
        diagnosis: "sem_execucao",
      }),
    );
  });

  it("a reveal hint after two attempts may state the value", () => {
    const h = startClosedAttempt(crystallographyPack, braggTarget);
    h.submitAttempt(wrongBragg);
    accepted(
      h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
        sourceVisibility: "hidden",
        hintLevel: "H2",
        diagnosis: "sem_execucao",
      }),
    );
    h.submitAttempt(wrongBragg);
    assert.equal(h.snapshot().attempts.length, 2);

    accepted(
      h.acceptTurn({
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "Solução: 2θ = 43,36°.",
        sourceVisibility: "hidden",
        hintLevel: "reveal",
        diagnosis: "sem_execucao",
      }),
    );

    // The hint in force is already `reveal`: later turns may state the value.
    accepted(
      h.acceptTurn({
        phase: "Intervene",
        actionKind: "retry",
        instruction: "Refaça com 2θ = 43,36°.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: null,
      }),
    );
  });

  it("a hidden cue is rejected in a retry instruction, not only in hints and select_model", () => {
    const cued: Target = { ...braggTarget, targetId: "ponder-bragg-cued", hiddenCues: ["Bragg"] };
    const h = startClosedAttempt(crystallographyPack, cued);
    h.submitAttempt(wrongBragg);

    const violation = rejectedViolation(
      h.acceptTurn({
        phase: "Diagnose",
        actionKind: "retry",
        instruction: "Refaça usando a lei de Bragg.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: null,
      }),
    );
    assert.equal(violation.code, "hidden_cue_leaked");
  });

  it("publicVerification exposes field names and ok flags but never expected or observed values", () => {
    const verification = verify(braggTarget, fixture.initial.values);
    const view = publicVerification(verification);

    assert.equal(view.ok, false);
    assert.deepEqual(view.failedFields, ["two_theta_deg"]);
    assert.deepEqual(
      view.fields.map((field) => field.field),
      verification.fields.map((field) => field.field),
    );
    assert.deepEqual(
      view.fields.map((field) => field.ok),
      verification.fields.map((field) => field.ok),
    );
    for (const field of view.fields) assert.deepEqual(Object.keys(field).sort(), ["field", "ok"]);

    const json = JSON.stringify(view);
    for (const field of verification.fields) {
      for (const value of [field.expected, field.observed]) {
        if (value === undefined) continue;
        for (const formatted of [
          String(value),
          value.toFixed(1),
          value.toFixed(2),
          value.toFixed(3),
          value.toFixed(4),
          value.toFixed(1).replace(".", ","),
          value.toFixed(2).replace(".", ","),
        ]) {
          assert.equal(json.includes(formatted), false, `the model view leaks '${formatted}'`);
        }
      }
    }
    assert.equal(json.includes("expected"), false);
    assert.equal(json.includes("observed"), false);
  });
});
