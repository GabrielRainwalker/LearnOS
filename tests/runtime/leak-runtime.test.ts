/**
 * S-32 — runtime evidence for invariant 4 inside Pi: hints never state the
 * expected value of a failed field, nor any `hiddenCues` string.
 *
 * Audit 2026-11-14, §5/§6: the core enforced both rules, but no runtime test
 * proved them through Pi's real `tutor_turn` tool. The extension, the tool, the
 * SQLite store and the harness are real; only the model is scripted.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, HintLevel, Phase } from "../../src/core/types.ts";
import { expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
};

const expected = expectedValues(readParameters(fixture.public_parameters));
/** The oracle writes decimals with a comma: 43,358. */
const EXPECTED_2THETA = expected.two_theta_deg.toFixed(3).replace(".", ",");
/** 2θ is wrong, so the harness moves to Diagnose with a failed-field verification. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

/** A hint that states the expected 2θ of the failed field. */
const REVEALING_HINT: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "hint",
    instruction: `Reveja: 2θ = ${EXPECTED_2THETA}°.`,
    sourceVisibility: "hidden",
    hintLevel: "H1",
    diagnosis: "sem_execucao",
  },
};

/** A retry that names a catalog hidden cue ("Bragg", S-19). */
const CUE_LEAKING_RETRY: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "retry",
    instruction: "Aplique a Lei de Bragg de novo.",
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: null,
  },
};

interface ToolResultLike {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

interface StudyStatusView {
  phase: Phase;
  hintLevel: HintLevel;
  sourceVisibility: string;
}

interface StudyStatusTool {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<{ content: Array<{ type: string; text?: string }>; details?: StudyStatusView }>;
}

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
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

function toolResults(session: RuntimeSession, name: string): ToolResultLike[] {
  return (session.messages as ToolResultLike[]).filter(
    (message) => message.role === "toolResult" && message.toolName === name,
  );
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function statusTool(session: RuntimeSession): StudyStatusTool {
  const tool = (
    session as unknown as {
      getToolDefinition(name: string): StudyStatusTool | undefined;
    }
  ).getToolDefinition("study_status");
  assert.ok(tool, "study_status is registered");
  return tool;
}

describe("S-32 runtime leaks — invariant 4 is enforced inside Pi", () => {
  it("in Pi, a hint that states the expected 2θ is refused and leaves the hint level unchanged", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s32-leak-value-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [ORIENT, REVEALING_HINT, { kind: "text", text: "Aguardando nova orientação." }],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      const hintBefore = readState(dataDir).state.hintLevel;
      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));
      assert.equal(readState(dataDir).state.hintLevel, hintBefore, "a failed attempt changes no hint");

      const results = toolResults(session, "tutor_turn");
      assert.equal(results.length, 1, "the real tutor_turn tool was invoked once");
      const result = results[0];
      assert.ok(result, "tutor_turn produced a tool result");
      assert.match(textOf(result), /REJECTED/, "the turn was refused");
      assert.match(textOf(result), /expected value/i, "the refusal names the early reveal");

      const after = readState(dataDir).state;
      assert.equal(after.phase, "Diagnose", "the rejected turn changed no phase");
      assert.equal(after.hintLevel, hintBefore, "the rejected hint left the hint level unchanged");
      const violation = after.violations.at(-1);
      assert.equal(violation?.code, "early_reveal", "the stored violation is early_reveal");
      assert.match(violation?.detail ?? "", /two_theta_deg/, "the violation names the failed field");

      const view = await statusTool(session).execute("call-status", {}, undefined, undefined, uiCtx);
      assert.equal(view.details?.hintLevel, hintBefore, "study_status shows the hint level from before the turn");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("in Pi, a retry that names a hidden cue of the catalog target is refused", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s32-leak-cue-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [ORIENT, CUE_LEAKING_RETRY, { kind: "text", text: "Aguardando nova orientação." }],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      const before = readState(dataDir).state;
      assert.ok(
        before.target.hiddenCues.includes("Bragg"),
        "the catalog target carries 'Bragg' as a hidden cue (S-19)",
      );

      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));

      const results = toolResults(session, "tutor_turn");
      assert.equal(results.length, 1, "the real tutor_turn tool was invoked once");
      const result = results[0];
      assert.ok(result, "tutor_turn produced a tool result");
      assert.match(textOf(result), /REJECTED/, "the retry was refused");
      assert.match(textOf(result), /hidden cue/i, "the refusal names the leaked cue");

      const after = readState(dataDir).state;
      assert.equal(after.phase, "Diagnose", "the rejected retry changed no phase");
      const violation = after.violations.at(-1);
      assert.equal(violation?.code, "hidden_cue_leaked", "the stored violation is hidden_cue_leaked");
      assert.match(violation?.detail ?? "", /Bragg/, "the stored detail names the leaked cue");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
