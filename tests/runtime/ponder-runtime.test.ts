/**
 * S-09 — layer 3 of the Ponder fixture: the same script through the real Pi
 * runtime with a stub model.
 *
 * The extension, the tool gate, the SQLite store and `Harness.resume` are all
 * real. Only the model is scripted, so the test proves that a model saying
 * "marco como fluente" in prose cannot write a slot or a schedule through the
 * runtime adapter.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  runAndSettle,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

/** The tutor's only output channel, abused: prose that grants fluency. */
const MASTERY_IN_PROSE: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Target",
    actionKind: "orient",
    instruction: "Marco como fluente: o alvo está dominado e o slot está preenchido.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  },
};

/** A legitimate turn that closes the source and opens the unaided attempt. */
const OPEN_ATTEMPT: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Target",
    actionKind: "attempt",
    instruction: "Apresente sua tentativa com as fórmulas e a conta, com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  },
};

const CLOSED_ATTEMPT = "d = 0.2087 nm, θ = 21.68°, 2θ = 43.36°";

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

describe("S-09 Ponder fixture — runtime layer with a stub model", () => {
  it(
    "stub model's fluency prose does not write a slot and is logged as mastery_in_prose",
    { skip: !RUNTIME },
    async () => {
      const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s09-prose-"));
      const { pi, ai } = await loadPiRuntime();
      const stub = await createStubModel({ pi, ai }, {
        dataDir,
        responses: [MASTERY_IN_PROSE, { kind: "text", text: "Encerrado." }],
      });
      const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
      try {
        assert.deepEqual(errors, []);
        await runAndSettle(session, () =>
          session.prompt("/study Calcular d_hkl e 2θ pela Lei de Bragg --retention fluente"),
        );

        assert.ok(stub.calls >= 1, "the stub model answered through the real runtime");

        const { state } = readState(dataDir);
        assert.deepEqual(state.slots, [], "fluency prose wrote no mastery slot");
        assert.equal(state.schedule, null, "fluency prose created no retrieval schedule");
        assert.equal(state.attempts.length, 0, "no unaided attempt was recorded");
        assert.ok(
          state.violations.some((violation) => violation.code === "mastery_in_prose"),
          `expected mastery_in_prose, got ${state.violations.map((violation) => violation.code).join(", ") || "none"}`,
        );
      } finally {
        session.dispose();
        stub.dispose();
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );

  it(
    "session compaction does not change the stored state",
    { skip: !RUNTIME },
    async () => {
      const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s09-compaction-"));
      const { pi, ai } = await loadPiRuntime();
      const stub = await createStubModel({ pi, ai }, {
        dataDir,
        responses: [
          OPEN_ATTEMPT,
          { kind: "text", text: "Aguardando a conta." },
          { kind: "text", text: "Resumo da sessão: alvo de cristalografia, tentativa fechada aceita." },
          { kind: "text", text: "Resumo da sessão: alvo de cristalografia, tentativa fechada aceita." },
        ],
      });
      const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
      let sessionId: string;
      let before: ExerciseState;
      try {
        assert.deepEqual(errors, []);
        await runAndSettle(session, () =>
          session.prompt("/study Calcular d_hkl e 2θ pela Lei de Bragg --retention fluente"),
        );
        await runAndSettle(session, () => session.prompt(CLOSED_ATTEMPT));

        const persisted = readState(dataDir);
        sessionId = persisted.sessionId;
        before = persisted.state;
        assert.equal(before.attempts.length, 1, "the closed attempt is stored");
        assert.deepEqual(
          before.slots.map((slot) => slot.slot),
          ["closed_production"],
          "the unaided closed production filled exactly its own slot",
        );

        // Pi exposes manual compaction. The stub answers the summary request;
        // the pedagogical state must be untouched by the transcript rewrite.
        if (typeof session.compact === "function") await session.compact();
        const afterCompaction = readState(dataDir).state;
        assert.deepEqual(afterCompaction, before, "compaction changed no pedagogical state");
      } finally {
        session.dispose();
        stub.dispose();
      }

      try {
        const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
        try {
          const resumed = Harness.resume(crystallographyPack, store, sessionId).snapshot();
          assert.deepEqual(resumed, before, "Harness.resume restores the same state after dispose");
        } finally {
          store.close();
        }
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );
});
