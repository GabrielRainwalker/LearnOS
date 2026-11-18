/**
 * S-02 — `vary` items: the pack, not the model, produces the new item.
 *
 * Oracle: docs/architecture/harness-specification.md, "Gargalos e jogadas"
 * (sem_execucao → item isomorfo). The varied item must be a real item: its
 * expected values differ from the original and it can fill a new slot because
 * the harness — not the tutor — verified it against the pack's parameters.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import {
  crystallographyPack,
  expectedValues,
  readParameters,
  TOLERANCE_D_NM,
  TOLERANCE_DEG,
} from "../../src/packs/crystallography/index.ts";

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
const clock: Clock = { now: () => new Date(Date.UTC(2026, 10, 10, 12, 0, tick++)), id: () => `id-${tick++}` };

/** A submission the pack verifies as correct for the given public parameters. */
function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

function startClosedAttempt() {
  const store = new MemoryStore();
  const h = Harness.begin(crystallographyPack, store, "s1", target, clock);
  const read = h.acceptTurn({
    phase: "Input",
    actionKind: "read",
    instruction: "Leia o bloco sobre a relação cúbica.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(read.status, "accepted");
  const attempt = h.acceptTurn({
    phase: "ClosedAttempt",
    actionKind: "attempt",
    instruction: "Apresente a conta com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(attempt.status, "accepted");
  return { h, store };
}

function acceptVary(h: Harness, instruction = "Resolva o novo item com a fonte fechada.") {
  const decision = h.acceptTurn({
    phase: "Vary",
    actionKind: "vary",
    instruction,
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: "sem_execucao",
  });
  assert.equal(decision.status, "accepted");
}

describe("S-02 — vary items come from the pack", () => {
  it("vary produces a different item whose expected values differ from the original", () => {
    const varied = crystallographyPack.varyItem(fixture.public_parameters, 1);

    assert.notDeepEqual(varied.publicParameters, fixture.public_parameters);

    const original = expectedValues(readParameters(fixture.public_parameters));
    const next = expectedValues(readParameters(varied.publicParameters));
    const expectedDiffers =
      Math.abs(next.dhkl_nm - original.dhkl_nm) > TOLERANCE_D_NM ||
      Math.abs(next.theta_deg - original.theta_deg) > TOLERANCE_DEG ||
      Math.abs(next.two_theta_deg - original.two_theta_deg) > TOLERANCE_DEG;
    assert.ok(expectedDiffers, "the new item must require different expected values");

    const oldAnswer = {
      dhkl_nm: original.dhkl_nm,
      theta_deg: original.theta_deg,
      two_theta_deg: original.two_theta_deg,
    };
    const rechecked = crystallographyPack.verify({ ...target, publicParameters: varied.publicParameters }, oldAnswer);
    assert.equal(rechecked.ok, false, "the original answer must not verify on the varied item");

    assert.ok(varied.summary.length > 0, "the pack provides the learner-facing statement");
  });

  it("an unaided correct answer on the varied item fills new_item_execution", () => {
    const { h } = startClosedAttempt();

    const first = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(first.verification.ok, true);
    assert.equal(first.slotFilled, "closed_production");

    acceptVary(h);
    const item = h.snapshot().currentItem;
    assert.equal(item.kind, "isomorph");
    assert.notDeepEqual(item.publicParameters, fixture.public_parameters);

    const varied = h.submitAttempt(answerFor(item.publicParameters));
    assert.equal(varied.verification.ok, true);
    assert.equal(varied.slotFilled, "new_item_execution");
    assert.deepEqual(
      h.snapshot().slots.map((s) => s.slot),
      ["closed_production", "new_item_execution"],
    );
  });

  it("after a hinted correction, the same item cannot fill closed_production, but the varied item can fill new_item_execution", () => {
    const { h } = startClosedAttempt();

    const failed = h.submitAttempt("d = 0.2087 nm; theta = 21.68; 2theta = 41.361");
    assert.equal(failed.verification.ok, false);

    const hint = h.acceptTurn({
      phase: "Intervene",
      actionKind: "hint",
      instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
      sourceVisibility: "hidden",
      hintLevel: "H2",
      diagnosis: "sem_execucao",
    });
    assert.equal(hint.status, "accepted");

    // The correction on the same item is accepted numerically but fills nothing.
    const corrected = h.submitAttempt(answerFor(fixture.public_parameters));
    assert.equal(corrected.verification.ok, true);
    assert.equal(corrected.slotFilled, null);
    assert.equal(
      h.snapshot().slots.some((s) => s.slot === "closed_production"),
      false,
    );

    acceptVary(h);
    const varied = h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
    assert.equal(varied.verification.ok, true);
    assert.equal(varied.slotFilled, "new_item_execution");
  });

  it("varyItem is deterministic for the same seed", () => {
    const first = crystallographyPack.varyItem(fixture.public_parameters, 42);
    const second = crystallographyPack.varyItem(fixture.public_parameters, 42);
    assert.deepEqual(second, first);
  });
});
