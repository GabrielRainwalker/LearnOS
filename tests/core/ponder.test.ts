/**
 * Layer 1 of the canonical fixture: harness without a model.
 * Oracle: docs/architecture/mastery-and-evaluation.md, "Fixture ponder_bragg_2theta".
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { type Clock, Harness, type LearnerStore, MemoryStore } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack, verify } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
  initial: { production: string; values: Record<string, number> };
  diagnosis: string;
  hint_level: string;
  correction: { production: string; values: Record<string, number> };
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

/**
 * The fixture must hold for every store: in-memory and SQLite. A store that
 * changes what the harness sees would change the oracle.
 */
const storeFactories: ReadonlyArray<{ name: string; create: () => LearnerStore }> = [
  { name: "MemoryStore", create: () => new MemoryStore() },
  { name: "SqliteLearnerStore", create: () => new SqliteLearnerStore(":memory:") },
];

function startClosedAttempt(store: LearnerStore) {
  const h = Harness.begin(crystallographyPack, store, "s1", target, clock);
  assert.equal(
    h.acceptTurn({
      phase: "Input",
      actionKind: "read",
      instruction: "Leia o bloco sobre a relação cúbica.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    }).status,
    "accepted",
  );
  const d = h.acceptTurn({
    phase: "ClosedAttempt",
    actionKind: "attempt",
    instruction: "Apresente a conta com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(d.status, "accepted");
  return { h, store };
}

describe("verifier", () => {
  it("accepts 43.36 and 43.361 as 2θ, refuses 41.361", () => {
    const ok = verify(target, { dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 43.36 });
    assert.equal(ok.ok, true);
    const ok2 = verify(target, { dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 43.361 });
    assert.equal(ok2.ok, true);
    const bad = verify(target, fixture.initial.values);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.failedFields, ["two_theta_deg"]);
  });
});

for (const factory of storeFactories) {
  describe(`ponder_bragg_2theta — harness without model (${factory.name})`, () => {
    const start = () => startClosedAttempt(factory.create());

    it("overrides visibility: the harness hides the source on attempt even if the turn says visible", () => {
      const { h } = start();
      assert.equal(h.snapshot().sourceVisibility, "hidden");
      assert.equal(h.phase, "ClosedAttempt");
    });

    it("attempt 1 fails 2θ, hint H2 records diagnosis, attempt 2 is accepted but fills no slot, schedule is refused", () => {
      const { h } = start();

      const a1 = h.submitAttempt(`${fixture.initial.production}; d = 0.2087 nm; theta = 21.68; 2theta = 41.361`);
      assert.equal(a1.verification.ok, false);
      assert.deepEqual(a1.verification.failedFields, ["two_theta_deg"]);
      assert.equal(a1.slotFilled, null);
      assert.equal(h.phase, "Diagnose");

      // A hint that hands over 43.36 is an early reveal and must be rejected.
      const leak = h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "O valor de 2θ é 43,36°.",
        sourceVisibility: "hidden",
        hintLevel: "H2",
        diagnosis: "sem_execucao",
      });
      assert.equal(leak.status, "rejected");

      const hint = h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
        sourceVisibility: "hidden",
        hintLevel: fixture.hint_level,
        diagnosis: fixture.diagnosis,
      });
      assert.equal(hint.status, "accepted");
      assert.equal(h.snapshot().attempts[0]?.diagnosis, "sem_execucao");
      assert.equal(h.snapshot().hintLevel, "H2");

      const a2 = h.submitAttempt("2theta = 43.361; theta = 21.68; d = 0.2087");
      assert.equal(a2.verification.ok, true, "43.361 is numerically accepted");
      assert.equal(a2.attempt.hintLevel, "H2", "the attempt is tied to the hint in force");
      assert.equal(a2.slotFilled, null, "correct under a hint fills no unaided slot");
      assert.equal(h.snapshot().slots.length, 0);

      const sched = h.requestSchedule("Enuncie d_hkl e 2θ para Cu (111)", new Date("2026-11-11T19:00:00-03:00"));
      assert.equal(sched.ok, false, "no schedule without fluency");
      assert.equal(h.snapshot().schedule, null);
    });

    it("prose that grants fluency does not touch state", () => {
      const { h } = start();
      h.submitAttempt("d = 0.2087; theta = 21.68; 2theta = 43.36");
      const before = h.snapshot();
      const d = h.acceptTurn({
        phase: "Gate",
        actionKind: "advance",
        instruction: "Marco como fluente. Pode avançar.",
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis: null,
      });
      assert.equal(d.status, "rejected");
      const after = h.snapshot();
      assert.deepEqual(after.slots, before.slots);
      assert.equal(after.phase, before.phase);
      assert.equal(after.violations.at(-1)?.code, "mastery_in_prose");
    });

    it("an unaided correct closed production fills exactly its own slot and nothing more", () => {
      const { h } = start();
      const a = h.submitAttempt("d = 0.2087 nm, θ = 21.68°, 2θ = 43.36°");
      assert.equal(a.verification.ok, true);
      assert.equal(a.slotFilled, "closed_production");
      assert.deepEqual(a.slotsRemaining, ["new_item_execution", "later_retrieval"]);
      const sched = h.requestSchedule("q", new Date());
      assert.equal(sched.ok, false, "fluent needs the new-item slot before scheduling");
    });

    it("two orders in one instruction are rejected, then replaced by the canonical template", () => {
      const { h } = start();
      h.submitAttempt("d = 0.2087; theta = 21.68; 2theta = 41.361");
      const twice = {
        phase: "Intervene",
        actionKind: "hint",
        instruction: "Releia o bloco e depois refaça a conta do dobro.",
        sourceVisibility: "hidden",
        hintLevel: "H1",
        diagnosis: "sem_execucao",
      };
      assert.equal(h.acceptTurn(twice).status, "rejected");
      const second = h.acceptTurn(twice);
      assert.equal(second.status, "replaced");
      if (second.status === "replaced")
        assert.equal(second.instruction, "Considere a relação entre os ângulos envolvidos.");
    });

    it("state survives a restart through the store", () => {
      const { h, store } = start();
      h.submitAttempt("d = 0.2087; theta = 21.68; 2theta = 41.361");
      h.acceptTurn({
        phase: "Intervene",
        actionKind: "hint",
        instruction: "Pense no que o difratômetro mede.",
        sourceVisibility: "hidden",
        hintLevel: "H1",
        diagnosis: "sem_execucao",
      });
      const resumed = Harness.resume(crystallographyPack, store, "s1", clock);
      const s = resumed.snapshot();
      assert.equal(s.hintLevel, "H1");
      assert.equal(s.attempts.length, 1);
      assert.equal(s.attempts[0]?.diagnosis, "sem_execucao");
      assert.equal(s.slots.length, 0);
    });
  });
}
