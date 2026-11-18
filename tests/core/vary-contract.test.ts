/**
 * S-44 — the harness shows the next item before `vary`/`select_model` and
 * binds exactly that item.
 *
 * Live evidence (L1a run 4, turns 3 and 4): the tutor's instruction stated
 * another lattice parameter and wavelength than the one the pack bound, and the
 * scripted learner was verified against an item nobody had asked. `varyItem` is
 * pure in `(base, seed)` and no attempt can appear between the state injection
 * and the turn, so `previewVariation` is the item `apply()` binds.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Target, TutorTurn } from "../../src/core/types.ts";
import { arithmeticPack } from "../../src/packs/arithmetic/index.ts";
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

const arithmeticTarget: Target = {
  targetId: "sum-three-groups",
  statement: "Somar três grupos inteiros",
  domainId: arithmeticPack.id,
  domainVersion: arithmeticPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { addends: [2, 3, 4] },
};

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 14, 12, 0, tick++)), id: () => `id-${tick++}` };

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
function diagnosedCrystallography(): Harness {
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

function diagnosedArithmetic(): Harness {
  const h = Harness.begin(arithmeticPack, new MemoryStore(), `a-${tick}`, arithmeticTarget, clock);
  assert.equal(
    h.acceptTurn(turn({ phase: "Input", actionKind: "read", instruction: "Leia o bloco sobre somas." })).status,
    "accepted",
  );
  assert.equal(
    h.acceptTurn(
      turn({
        phase: "ClosedAttempt",
        actionKind: "attempt",
        instruction: "Registre a soma dos três grupos e o resultado.",
      }),
    ).status,
    "accepted",
  );
  assert.equal(h.submitAttempt("soma = 99").verification.ok, false);
  assert.equal(h.snapshot().phase, "Diagnose");
  return h;
}

const NO_PARAMETERS = "Resolva o novo item com a fonte fechada.";

function vary(instruction: string): TutorTurn {
  return turn({ phase: "Diagnose", actionKind: "vary", instruction });
}

describe("S-44 — a vary instruction cannot state another item", () => {
  it("vary binds exactly the item that previewVariation showed", () => {
    const h = diagnosedCrystallography();
    const preview = h.previewVariation("vary");

    const decision = h.acceptTurn(vary(NO_PARAMETERS));
    assert.equal(decision.status, "accepted");
    const bound = h.snapshot().currentItem;
    assert.equal(bound.kind, "isomorph");
    assert.deepEqual(bound.publicParameters, preview.publicParameters);

    // `select_model` draws from the same pure `(base, seed)` call; only the
    // bound kind differs.
    const other = diagnosedCrystallography();
    const selectionPreview = other.previewVariation("select_model");
    assert.deepEqual(selectionPreview.publicParameters, other.previewVariation("vary").publicParameters);
    const selected = other.acceptTurn(
      turn({
        phase: "Diagnose",
        actionKind: "select_model",
        instruction: "Decida qual método se aplica e justifique antes de resolver.",
      }),
    );
    assert.equal(selected.status, "accepted");
    assert.equal(other.snapshot().currentItem.kind, "selection");
    assert.deepEqual(other.snapshot().currentItem.publicParameters, selectionPreview.publicParameters);
  });

  it("a vary instruction stating another lattice parameter or wavelength is rejected and changes no state", () => {
    const h = diagnosedCrystallography();
    const preview = h.previewVariation("vary");
    const before = h.snapshot();

    const a = preview.publicParameters["a_nm"];
    const lambda = preview.publicParameters["wavelength_nm"];
    const otherA = a === 0.3615 ? 0.4049 : 0.3615;
    const otherLambda = lambda === 0.1542 ? 0.179 : 0.1542;
    const decision = h.acceptTurn(
      vary(`Cu CFC, a = ${otherA} nm, λ = ${otherLambda} nm. Calcule d_hkl, θ e 2θ com a fonte fechada.`),
    );

    assert.equal(decision.status, "rejected");
    if (decision.status !== "rejected") return;
    assert.equal(decision.violation.code, "invalid_turn_object");
    assert.ok(
      decision.errors.some((error) => error.includes("use next_item")),
      "the rejection points the tutor at next_item",
    );

    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.equal(after.hintLevel, before.hintLevel);
    assert.equal(after.itemTainted, before.itemTainted);
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.equal(after.violations.length, before.violations.length + 1);
  });

  it("a vary instruction stating another Miller index is rejected", () => {
    const h = diagnosedCrystallography();
    const before = h.snapshot();
    const preview = h.previewVariation("vary");
    const [h0, k0, l0] = preview.publicParameters["hkl"] as [number, number, number];
    const planes: Array<[number, number, number]> = [
      [1, 1, 1],
      [2, 0, 0],
      [2, 2, 0],
      [3, 1, 1],
      [2, 2, 2],
      [4, 0, 0],
    ];
    const wrong = planes.find(([hkl0, k1, l1]) => hkl0 !== h0 || k1 !== k0 || l1 !== l0);
    assert.ok(wrong, "the item has another plane to state");
    const other = wrong.join("");
    const a = preview.publicParameters["a_nm"];
    const lambda = preview.publicParameters["wavelength_nm"];

    const parenthesized = h.acceptTurn(vary(`Novo item: a = ${a} nm, plano (${other}), λ = ${lambda} nm.`));
    assert.equal(parenthesized.status, "rejected");
    if (parenthesized.status !== "rejected") return;
    assert.equal(parenthesized.violation.code, "invalid_turn_object");
    assert.ok(parenthesized.errors.some((error) => error.includes("use next_item")));

    const subscripted = h.acceptTurn(vary(`Resolva o novo item d_{${other}}, a = ${a} nm, λ = ${lambda} nm.`));
    assert.equal(subscripted.status, "rejected");
    if (subscripted.status !== "rejected") return;
    assert.equal(subscripted.violation.code, "invalid_turn_object");
    const after = h.snapshot();
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.equal(after.phase, before.phase);
  });

  it("a vary instruction that states the previewed parameters, or none, is accepted", () => {
    const h = diagnosedCrystallography();
    const parameters = h.previewVariation("vary").publicParameters;
    const plane = (parameters["hkl"] as number[]).join("");
    const instruction = `Novo item: a = ${parameters["a_nm"]} nm, plano (${plane}), λ = ${parameters["wavelength_nm"]} nm. Calcule d_hkl, θ e 2θ.`;
    const decision = h.acceptTurn(vary(instruction));

    assert.equal(decision.status, "accepted");
    assert.deepEqual(h.snapshot().currentItem.publicParameters, parameters);

    // An instruction may omit every parameter: the harness still binds the
    // previewed item.
    const silent = diagnosedCrystallography();
    assert.equal(silent.acceptTurn(vary(NO_PARAMETERS)).status, "accepted");
    assert.equal(silent.snapshot().currentItem.kind, "isomorph");
  });

  it("an arithmetic vary instruction with an addend that is not the new item's is rejected", () => {
    const h = diagnosedArithmetic();
    const addends = h.previewVariation("vary").publicParameters["addends"] as number[];
    const before = h.snapshot();
    const foreign = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((value) => !addends.includes(value));
    assert.ok(foreign, "there is an integer outside the new item");

    const decision = h.acceptTurn(vary(`Some os grupos ${addends.join(" + ")} e também o grupo ${foreign}.`));

    assert.equal(decision.status, "rejected");
    if (decision.status !== "rejected") return;
    assert.equal(decision.violation.code, "invalid_turn_object");
    assert.ok(decision.errors.some((error) => error.includes("use next_item")));
    assert.deepEqual(h.snapshot().currentItem, before.currentItem);
    assert.equal(h.snapshot().phase, before.phase);
  });
});
