/**
 * S-102 — `SessionMode`: study, diagnostic training and exam simulation.
 *
 * One field in the harness, not a second harness. `study` is unchanged (the
 * canonical oracle stays `tests/core/ponder.test.ts`), `diagnostic_training`
 * records every help, and `exam_simulation` refuses help until the learner
 * submits and never credits a review answer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { type Clock, Harness, HarnessError, MemoryStore } from "../../src/core/controller.ts";
import { allowedActions } from "../../src/core/policy.ts";
import type { SessionMode, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";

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

/** d and θ are right; only 2θ is wrong. */
const WRONG = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 23, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

function begin(mode: SessionMode = "study", deadlineAt: string | null = null, store = new MemoryStore()): Harness {
  return Harness.begin(crystallographyPack, store, `s-${mode}-${tick}`, target, clock, { mode, deadlineAt });
}

function turn(overrides: Partial<TutorTurn> & Pick<TutorTurn, "phase" | "actionKind" | "instruction">): TutorTurn {
  return { sourceVisibility: "hidden", hintLevel: "none", diagnosis: null, ...overrides };
}

function attemptTurn(): TutorTurn {
  return turn({ phase: "ClosedAttempt", actionKind: "attempt", instruction: "Apresente a conta com a fonte fechada." });
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

function submitCorrect(h: Harness) {
  return h.submitAttempt(answerFor(h.snapshot().currentItem.publicParameters));
}

/** Exam bound and opened, with one wrong answer behind it: phase `Diagnose`. */
function examDiagnosed(): Harness {
  const h = begin("exam_simulation");
  assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
  assert.equal(h.submitAttempt(WRONG).slotFilled, null);
  assert.equal(h.phase, "Diagnose");
  return h;
}

describe("S-102 — SessionMode", () => {
  it("exam_simulation refuses hint, reveal, diagnose and intervene before submission", () => {
    const h = examDiagnosed();
    const before = h.snapshot();

    const refused: ReadonlyArray<{ label: string; turn: TutorTurn }> = [
      {
        label: "hint",
        turn: turn({
          phase: "Diagnose",
          actionKind: "hint",
          instruction: "Pense no ângulo que o difratômetro reporta.",
          hintLevel: "H2",
          diagnosis: "sem_execucao",
        }),
      },
      {
        label: "reveal",
        turn: turn({
          phase: "Diagnose",
          actionKind: "hint",
          instruction: "Use o dobro de θ.",
          hintLevel: "reveal",
          diagnosis: "sem_selecao",
        }),
      },
      {
        label: "diagnosis",
        turn: turn({
          phase: "Diagnose",
          actionKind: "retry",
          instruction: "Refaça a conta.",
          diagnosis: "sem_modelo",
        }),
      },
      {
        label: "intervene",
        turn: turn({ phase: "Diagnose", actionKind: "vary", instruction: "Resolva o novo item com a fonte fechada." }),
      },
    ];

    for (const { label, turn: forbidden } of refused) {
      const decision = h.acceptTurn(forbidden);
      assert.equal(decision.status, "rejected", label);
      if (decision.status !== "rejected") return;
      assert.equal(decision.violation.code, "mode_forbids_action", label);
      assert.match(decision.errors.join(" "), new RegExp(label), label);
    }

    // Nothing pedagogical moved: no hint reached the learner, no item changed.
    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.equal(after.hintLevel, "none");
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.deepEqual(after.currentItem, before.currentItem);

    const examActions = allowedActions("Diagnose", { mode: "exam_simulation", submitted: false });
    for (const forbidden of ["hint", "retry", "vary", "select_model", "read"] as const) {
      assert.equal(examActions.includes(forbidden), false, `${forbidden} is not authorized in an exam`);
    }
    assert.deepEqual(examActions, ["stop"]);

    // Listening for answers and stopping still work.
    assert.equal(
      h.acceptTurn(
        turn({ phase: "Diagnose", actionKind: "stop", instruction: "Encerre a resposta e aguarde a entrega." }),
      ).status,
      "accepted",
    );
  });

  it("after the deadline new answers are refused and the session counts as submitted", () => {
    const h = begin("exam_simulation", "2026-11-23T11:00:00.000Z", new MemoryStore());
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(h.snapshot().submittedAt, null);

    assert.throws(
      () => submitCorrect(h),
      (error: unknown) => error instanceof HarnessError && error.code === "exam_time_over",
    );

    const after = h.snapshot();
    assert.ok(after.submittedAt, "the session counts as submitted once the deadline passes");
    assert.equal(after.mode, "exam_simulation");
    assert.deepEqual(after.attempts, [], "the late answer is not recorded as an attempt");
    assert.deepEqual(after.slots, []);

    // From here the usual review flow is open again.
    assert.deepEqual(allowedActions("Diagnose", { mode: "exam_simulation", submitted: after.submittedAt !== null }), [
      ...allowedActions("Diagnose"),
    ]);
  });

  it("answers given after submission in review never credit", () => {
    const h = begin("exam_simulation");
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(submitCorrect(h).slotFilled, "closed_production", "an unaided submitted answer credits as always");

    const submitted = h.submitExam();
    assert.ok(submitted.submittedAt);
    assert.equal(h.snapshot().submittedAt, submitted.submittedAt);

    // Review opens: a new item is bound, answered correctly and credits nothing.
    const vary = h.acceptTurn(
      turn({ phase: "Vary", actionKind: "vary", instruction: "Resolva o novo item com a fonte fechada." }),
    );
    assert.equal(vary.status, "accepted", "the review flow is allowed after submission");
    const reviewed = submitCorrect(h);
    assert.equal(reviewed.verification.ok, true);
    assert.equal(reviewed.slotFilled, null, "a review answer is tainted");
    assert.equal(reviewed.attempt.itemTaintedAtProduction, true);
    assert.deepEqual(
      h.snapshot().slots.map((slot) => slot.slot),
      ["closed_production"],
    );
  });

  it("diagnostic_training records every help and later attempts are aided", () => {
    const store = new MemoryStore();
    const h = begin("diagnostic_training", null, store);
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(h.submitAttempt(WRONG).slotFilled, null);

    const hinted = h.acceptTurn(
      turn({
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "Pense no ângulo que o difratômetro reporta.",
        hintLevel: "H2",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(hinted.status, "accepted");
    assert.equal(h.phase, "Intervene");

    const intervened = h.acceptTurn(turn({ phase: "Intervene", actionKind: "retry", instruction: "Refaça a conta." }));
    assert.equal(intervened.status, "accepted");
    assert.equal(h.phase, "ClosedAttempt");

    const answer = submitCorrect(h);
    assert.equal(answer.verification.ok, true);
    assert.equal(answer.attempt.hintLevel, "H2", "the attempt carries the help level in force");
    assert.equal(answer.slotFilled, null, "an attempt after any help never credits");

    const helps = store.listHelpEvents(h.snapshot().sessionId);
    assert.equal(helps.length, 2, "the hint and the intervention are both recorded");
    assert.deepEqual(
      helps.map((event) => event.kind),
      ["hint", "intervene"],
    );
    assert.deepEqual(
      helps.map((event) => event.hintLevel),
      ["H2", "H2"],
    );
    for (const event of helps) assert.ok(!Number.isNaN(Date.parse(event.at)), "every help carries its time");
  });

  it("study mode behaves exactly as before", () => {
    const h = begin();
    const opened = h.snapshot();
    assert.equal(opened.mode, "study");
    assert.equal(opened.deadlineAt, null);
    assert.equal(opened.submittedAt, null);

    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(submitCorrect(h).slotFilled, "closed_production");

    // Help stays available, as it always was.
    const hint = h.acceptTurn(
      turn({
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "Pense no ângulo que o difratômetro reporta.",
        hintLevel: "H1",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(hint.status, "accepted");
    assert.deepEqual(allowedActions("Diagnose"), ["hint", "retry", "vary", "select_model", "stop", "read"]);
    // The canonical oracle must keep passing unchanged: see tests/core/ponder.test.ts.
  });
});
