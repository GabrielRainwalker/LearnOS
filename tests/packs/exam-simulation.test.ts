/**
 * S-121 — the exam pack lives in the registry (not only inside the command).
 *
 * Being registered is what lets `Harness.resume` and `/study-resume` rebuild an
 * interrupted simulation from `target.domainId`. The pack itself stays pure: it
 * accepts any production verbatim and never judges it (the report scores it
 * later, with the bank key).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { examSimulationPack } from "../../src/packs/exam-simulation.ts";
import { getPack } from "../../src/packs/registry.ts";

const TARGET: Target = {
  targetId: "exam:concurso-2024:1",
  statement: "Simulado — 2 questões · 30 min",
  domainId: "exam.simulation",
  domainVersion: "1.0.0",
  retention: "descartar",
  requiredSlots: [],
  hiddenCues: [],
  publicParameters: {
    bankId: "concurso-2024",
    seed: 1,
    n: 2,
    allowGenerated: false,
    startedAt: "2026-11-30T10:00:00.000Z",
  },
};

describe("S-121 — exam.simulation pack", () => {
  it("the exam pack is in the registry and records the raw answer", () => {
    const registered = getPack("exam.simulation", "1.0.0");
    assert.equal(registered, examSimulationPack);
    assert.equal(getPack("exam.simulation"), examSimulationPack, "the id alone resolves the pack");
    assert.equal(examSimulationPack.id, "exam.simulation");
    assert.equal(examSimulationPack.version, "1.0.0");

    // The raw production, whitespace included, is what the attempt records: the
    // report later scores exactly what the learner typed.
    const raw = "  B) 2θ = 41,36°  ";
    const parsed = examSimulationPack.parseSubmission(raw);
    assert.equal(parsed.production, raw);
    assert.deepEqual(parsed.values, { answer: raw });
    assert.equal(parsed.formatError, null);

    const harness = Harness.begin(examSimulationPack, new MemoryStore(), "exam-session", TARGET);
    harness.closeSource();
    const outcome = harness.submitAttempt(raw);
    assert.equal(outcome.attempt.production, raw);
    assert.equal(outcome.verification.ok, false, "the exam pack never judges correctness");
    assert.deepEqual(outcome.slotsRemaining, [], "a simulation fills no mastery slot");
    assert.equal(harness.snapshot().mode, "study", "the mode belongs to the host, not the pack");
  });
});
