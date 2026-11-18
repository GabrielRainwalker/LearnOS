/**
 * S-22 — runtime evidence that an accepted strong hint taints the item at once.
 *
 * Audit 2026-11-14, finding B-02 (probe P1b). The extension, the tool gate, the
 * SQLite store and `Harness.resume` are real; only the model is scripted. The
 * script drives `hint H3` → `hint H0` → `retry` → correct answer through the
 * real `tutor_turn` tool, and the final state is read from SQLite.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState } from "../../src/core/types.ts";
import { expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { createStubModel, loadPiRuntime, openLearningOsSession, runAndSettle, type StubStep } from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
};

const expected = expectedValues(readParameters(fixture.public_parameters));
const CORRECT_ANSWER = `d = ${expected.dhkl_nm.toFixed(4)} nm, θ = ${expected.theta_deg.toFixed(3)}°, 2θ = ${expected.two_theta_deg.toFixed(3)}°`;
/** 2θ is wrong, so the harness moves to Diagnose. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

/** H3 exposes the structural step; the item is tainted the moment it is accepted. */
const HINT_H3: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "hint",
    instruction: "O ângulo que o difratômetro reporta é o dobro do ângulo de incidência.",
    sourceVisibility: "hidden",
    hintLevel: "H3",
    diagnosis: "sem_execucao",
  },
};

/** Lowering to H0 must not launder the exposure. */
const HINT_H0: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Intervene",
    actionKind: "hint",
    instruction: "Releia a relação entre os ângulos envolvidos.",
    sourceVisibility: "hidden",
    hintLevel: "H0",
    diagnosis: "sem_execucao",
  },
};

const RETRY: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "ClosedAttempt",
    actionKind: "retry",
    instruction: "Refaça a conta com a fonte fechada.",
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: null,
  },
};

function readState(dataDir: string): { sessionId: string; state: ExerciseState } {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1, "the extension persisted exactly one session");
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId, "the persisted session has an id");
    const state = store.load(sessionId);
    assert.ok(state, "the persisted session loads");
    return { sessionId, state };
  } finally {
    store.close();
  }
}

describe("S-22 runtime hint exposure", () => {
  it("in Pi, hint H3 then hint H0 then a correct answer records the attempt but fills no closed_production", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s22-exposure-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        // Each tool call ends its agent run with a quiet text step, so every
        // learner message below triggers exactly one scripted tutor turn.
        responses: [
          ORIENT,
          HINT_H3,
          { kind: "text", text: "Aguardando a nova tentativa." },
          HINT_H0,
          { kind: "text", text: "Aguardando a nova tentativa." },
          RETRY,
          { kind: "text", text: "Aguardando a conta." },
          { kind: "text", text: "Tentativa recebida." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      // Wrong answer → Diagnose → H3 accepted by the real tool.
      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));
      let state = readState(dataDir).state;
      assert.equal(state.phase, "Intervene");
      assert.equal(state.hintLevel, "H3");
      assert.equal(state.itemTainted, true, "the accepted H3 tainted the item before any further attempt");

      // A message that is not a production triggers the scripted H0 turn.
      await runAndSettle(session, () => session.prompt("ok"));
      state = readState(dataDir).state;
      assert.equal(state.hintLevel, "H0");
      assert.equal(state.itemTainted, true, "lowering the hint to H0 did not clear the exposure");

      // The retry opens the closed production; the next message is the attempt.
      await runAndSettle(session, () => session.prompt("ok"));
      assert.equal(readState(dataDir).state.phase, "ClosedAttempt");

      await runAndSettle(session, () => session.prompt(CORRECT_ANSWER));

      const final = readState(dataDir).state;
      assert.ok(final.attempts.length >= 2, "the attempts were recorded");
      assert.equal(final.attempts.at(-1)?.verification?.ok, true, "the final attempt is verified ok");
      // `retry` does not clear the hint in force: H0 stays recorded, and H0 is
      // still unaided (src/core/policy.ts `isUnaided`). It was the H3 exposure
      // that tainted the item, not this attempt.
      assert.equal(final.attempts.at(-1)?.hintLevel, "H0", "the final attempt was unaided");
      assert.deepEqual(final.slots, [], "no slot was filled");
      assert.equal(final.itemTainted, true, "the exposure taint is persisted in SQLite");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
