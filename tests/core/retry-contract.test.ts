/**
 * S-50 — a `retry` or `hint` instruction cannot state another item than the one
 * the learner will answer.
 *
 * Live evidence (L1b run 1, step 3): the learner answered Cu (111) correctly and
 * unaided, `advance` was refused (S-41), and the tutor then emitted a `retry`
 * describing Ag (222). A `retry` keeps the current item, so the harness went back
 * to Cu (111) while the learner was told to solve Ag. This is the S-44 defect
 * reached through `retry`; S-44 guards only `vary`/`select_model`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import type { ExerciseState, Target, TutorTurn } from "../../src/core/types.ts";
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
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 14, 12, 0, tick++)), id: () => `id-${tick++}` };

/** d and θ are right; only 2θ is wrong, so only that field is a leak target. */
const WRONG_BRAGG = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

function turn(overrides: Partial<TutorTurn> & Pick<TutorTurn, "phase" | "actionKind" | "instruction">): TutorTurn {
  return {
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: null,
    ...overrides,
  };
}

/** Opens the crystallography item with the source closed and one wrong attempt. */
function diagnosed(): Harness {
  const h = Harness.begin(crystallographyPack, new MemoryStore(), `c-${tick}`, target, clock);
  assert.equal(
    h.acceptTurn(turn({ phase: "Input", actionKind: "read", instruction: "Leia o bloco sobre a relação cúbica." }))
      .status,
    "accepted",
  );
  assert.equal(
    h.acceptTurn(
      turn({ phase: "ClosedAttempt", actionKind: "attempt", instruction: "Apresente a conta com a fonte fechada." }),
    ).status,
    "accepted",
  );
  assert.equal(h.submitAttempt(WRONG_BRAGG).verification.ok, false);
  assert.equal(h.snapshot().phase, "Diagnose");
  return h;
}

function retry(instruction: string): TutorTurn {
  return turn({ phase: "Diagnose", actionKind: "retry", instruction });
}

function hint(instruction: string): TutorTurn {
  return turn({
    phase: "Diagnose",
    actionKind: "hint",
    instruction,
    hintLevel: "H1",
    diagnosis: "sem_execucao",
  });
}

/** A rejected turn may log the violation; nothing else may move. */
function assertUntouched(before: ExerciseState, after: ExerciseState): void {
  assert.equal(after.phase, before.phase);
  assert.deepEqual(after.currentItem, before.currentItem);
  assert.equal(after.sourceVisibility, before.sourceVisibility);
  assert.equal(after.hintLevel, before.hintLevel);
  assert.equal(after.itemTainted, before.itemTainted);
  assert.deepEqual(after.slots, before.slots);
  assert.deepEqual(after.attempts, before.attempts);
  assert.deepEqual(after.schedule, before.schedule);
}

describe("S-50 — a retry or hint instruction cannot state another item", () => {
  it("a retry whose instruction states another lattice parameter, plane or wavelength is rejected and changes no state", () => {
    const h = diagnosed();
    const before = h.snapshot();

    const instructions = [
      // The live run's text, word for word (L1b run 1, turn 2).
      "Próximo passo: execute o mesmo roteiro para um item novo — Ag (CFC, a = 0,4086 nm), plano (222), λ = 0,179 nm…",
      "Refaça a conta com a = 0,4086 nm.",
      "Resolva o mesmo roteiro para o plano (222).",
      "Refaça a conta com λ = 0,179 nm.",
    ];

    for (const instruction of instructions) {
      const decision = h.acceptTurn(retry(instruction));
      assert.equal(decision.status, "rejected", instruction);
      if (decision.status !== "rejected") return;
      assert.equal(decision.violation.code, "invalid_turn_object", instruction);
      assert.ok(
        decision.errors.some((error) =>
          error.includes("the instruction states parameters that are not the current item's:"),
        ),
        "the rejection names the contract",
      );
      assert.ok(
        decision.errors.some((error) => error.includes("to give a new item use vary (next_item_if_vary)")),
        "the rejection points the tutor at vary (next_item_if_vary)",
      );
      assertUntouched(before, h.snapshot());
    }

    assert.equal(h.snapshot().violations.length, before.violations.length + instructions.length);
  });

  it("a hint whose instruction states another item's plane is rejected", () => {
    const h = diagnosed();
    const before = h.snapshot();

    const decision = h.acceptTurn(hint("Confira o plano (200) antes de refazer a conta."));

    assert.equal(decision.status, "rejected");
    if (decision.status !== "rejected") return;
    assert.equal(decision.violation.code, "invalid_turn_object");
    assert.ok(decision.errors.some((error) => error.includes("plane (200)")));
    assert.ok(decision.errors.some((error) => error.includes("to give a new item use vary (next_item_if_vary)")));
    assertUntouched(before, h.snapshot());
  });

  it("a retry or hint that restates the current item's parameters, or none, is accepted", () => {
    const restates = "Refaça o cálculo de d_111 com a = 0,3615 nm e λ = 0,1542 nm.";

    const retried = diagnosed();
    const itemBefore = retried.snapshot().currentItem;
    const retryDecision = retried.acceptTurn(retry(restates));
    assert.equal(retryDecision.status, "accepted");
    assert.equal(retried.snapshot().phase, "ClosedAttempt");
    assert.deepEqual(retried.snapshot().currentItem, itemBefore);

    const hinted = diagnosed();
    const hintDecision = hinted.acceptTurn(hint(restates));
    assert.equal(hintDecision.status, "accepted");
    assert.equal(hinted.snapshot().phase, "Intervene");

    // An instruction may state no parameter at all: it still talks about the
    // item the harness keeps.
    const silentRetry = diagnosed();
    assert.equal(silentRetry.acceptTurn(retry("Apresente sua nova conta.")).status, "accepted");
    assert.equal(silentRetry.snapshot().phase, "ClosedAttempt");

    const silentHint = diagnosed();
    assert.equal(silentHint.acceptTurn(hint("Pense de novo.")).status, "accepted");
    assert.equal(silentHint.snapshot().phase, "Intervene");
  });

  it("a hint that restates a correct field's degrees value is accepted", () => {
    const h = diagnosed();

    // θ = 21,68° is the learner's already-correct field, not a failed one: the
    // leak check skips it and the contradiction check reads degrees as angles.
    const decision = h.acceptTurn(hint("Confira o passo final: 2θ é o dobro de θ. Com θ = 21,68°, recalcule 2θ."));

    assert.equal(decision.status, "accepted");
    assert.equal(h.snapshot().phase, "Intervene");
    assert.equal(h.snapshot().hintLevel, "H1");
  });
});
