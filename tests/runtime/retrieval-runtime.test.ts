/**
 * S-21/S-51 runtime — `/retrieve` shows the question without starting a model
 * run, and verifies the item its question asks.
 *
 * The SQLite store, the extension, `Harness.resume` and the input hook are all
 * real; only the model is scripted. The exercise is seeded in-process with the
 * core: the Vary attempt left the isomorph current, exactly the state that made
 * an answer to the displayed statement fail verification (audit B-01, P6).
 *
 * S-51: `/retrieve` gets no `runAndSettle`, because it starts no agent run. A
 * real model answering that run used to emit a `tutor_turn`, and the only
 * action authorized in `ClosedAttempt` is `stop`, so the sitting ended in
 * `Gate` before the learner answered.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { createStubModel, loadPiRuntime, openLearningOsSession, runAndSettle } from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 10, 14, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; θ = ${expected.theta_deg.toFixed(2)}°; 2θ = ${expected.two_theta_deg.toFixed(2)}°`;
}

const readTurn = () => ({
  phase: "Input" as const,
  actionKind: "read" as const,
  instruction: "Leia o bloco sobre a relação cúbica.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const attemptTurn = () => ({
  phase: "ClosedAttempt" as const,
  actionKind: "attempt" as const,
  instruction: "Apresente a conta com a fonte fechada.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const varyTurn = () => ({
  phase: "Vary" as const,
  actionKind: "vary" as const,
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

/**
 * Seeds the same state the product reaches after closed_production and a Vary
 * attempt, then moves `dueAt` into the past so `/retrieve` has no real wait.
 * `currentItem` stays the varied isomorph: the bug was here.
 */
function seedDueRetrieval(path: string): ExerciseState {
  const store = new SqliteLearnerStore(path);
  try {
    const harness = Harness.begin(crystallographyPack, store, "s-runtime", target, clock);
    assert.equal(harness.acceptTurn(readTurn()).status, "accepted");
    assert.equal(harness.acceptTurn(attemptTurn()).status, "accepted");
    const original = harness.submitAttempt(answerFor(target.publicParameters));
    assert.equal(original.slotFilled, "closed_production");

    assert.equal(harness.acceptTurn(varyTurn()).status, "accepted");
    const varied = harness.snapshot().currentItem;
    assert.equal(varied.kind, "isomorph");
    const newItem = harness.submitAttempt(answerFor(varied.publicParameters));
    assert.equal(newItem.slotFilled, "new_item_execution");

    const entry = harness.scheduleIfFluent();
    assert.ok(entry);
    const seeded = harness.snapshot();
    seeded.schedule = { ...entry, dueAt: new Date(Date.now() - 60_000).toISOString() };
    store.save(seeded);
    return seeded;
  } finally {
    store.close();
  }
}

function readState(dataDir: string): ExerciseState {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1, "the extension persisted exactly one session");
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId, "the persisted session has an id");
    const state = store.load(sessionId);
    assert.ok(state, "the persisted session loads");
    return state;
  } finally {
    store.close();
  }
}

/** Every text block the session carries, user, assistant or custom. */
function messageTexts(session: { messages: readonly unknown[] }): string[] {
  const texts: string[] = [];
  for (const message of session.messages as Array<{ content?: unknown }>) {
    if (typeof message.content === "string") texts.push(message.content);
    else if (Array.isArray(message.content)) {
      for (const block of message.content as Array<{ type?: string; text?: string }>) {
        if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
      }
    }
  }
  return texts;
}

describe("S-21 runtime — /retrieve verifies the shown question", () => {
  it("/retrieve makes no model request and leaves the harness in ClosedAttempt with the retrieval sitting open", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s51-no-run-"));
    const seeded = seedDueRetrieval(join(dataDir, "learner.sqlite"));
    assert.equal(seeded.currentItem.kind, "isomorph");

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await session.prompt("/retrieve");

      assert.equal(stub.calls, 0, "/retrieve asked the model nothing");
      assert.ok(
        messageTexts(session).some((text) => text.includes(target.statement)),
        "the learner sees the question",
      );

      const state = readState(dataDir);
      assert.equal(state.phase, "ClosedAttempt");
      assert.ok(state.retrievalSessionId, "the retrieval sitting is open");
      assert.equal(state.sourceVisibility, "hidden");
      assert.equal(state.attempts.length, seeded.attempts.length, "the sitting recorded no attempt yet");
      assert.equal(state.schedule?.retrievals, 0);
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("/retrieve then the answer to the shown question fills later_retrieval and counts one retrieval", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s21-retrieve-"));
    const seeded = seedDueRetrieval(join(dataDir, "learner.sqlite"));
    assert.equal(seeded.currentItem.kind, "isomorph");

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        // `/retrieve` starts no run; the single script answers the learner's attempt.
        responses: [{ kind: "text", text: "Tentativa recebida." }],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await session.prompt("/retrieve");
      await runAndSettle(session, () => session.prompt(answerFor(target.publicParameters)));

      const state = readState(dataDir);
      assert.equal(state.currentItem.kind, "original");
      assert.equal(state.currentItem.itemId, target.targetId);
      assert.equal(
        state.slots.some((slot) => slot.slot === "later_retrieval"),
        true,
        "the answer to the displayed statement filled later_retrieval",
      );
      assert.equal(state.schedule?.retrievals, 1);
      assert.equal(state.schedule?.archived, false);
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("the question text never reaches submitAttempt", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s51-question-"));
    const seeded = seedDueRetrieval(join(dataDir, "learner.sqlite"));

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await session.prompt("/retrieve");

      assert.equal(
        messageTexts(session).some((text) => text.includes("not recorded as an attempt")),
        false,
        "no format_error",
      );

      const state = readState(dataDir);
      assert.equal(state.attempts.length, seeded.attempts.length, "the question is not an attempt");
      assert.equal(
        state.attempts.some((attempt) => attempt.production.includes("Recuperação")),
        false,
        "no attempt carries the question text",
      );
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
