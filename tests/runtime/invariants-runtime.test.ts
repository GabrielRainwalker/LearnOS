/**
 * S-20 — runtime evidence for invariants 3 and 6 and for attempt capture.
 *
 * The extension, the tool gate, the context filter, the SQLite store and
 * `Harness.resume` are all real; only the model is scripted. Each test runs in
 * its own learner data directory, so state cannot leak between them.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, HintLevel, Phase } from "../../src/core/types.ts";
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

/** A sentence that exists only in the source corpus, never in the prompt. */
const SENTINEL = "SENTINELA-ORACULAR-4f8a2b: o espaçamento d(111) é a/√3 para a rede cúbica.";
const SOURCE_ID = "runtime-sentinel-source";
const BLOCK_ID = "sentinel-block";

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

/** Ponder's first attempt: 2θ is wrong, so the harness moves to Diagnose. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

const HINT_H2: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Intervene",
    actionKind: "hint",
    instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
    sourceVisibility: "hidden",
    hintLevel: "H2",
    diagnosis: "sem_execucao",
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
  slotsFilled: string[];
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

function writeSentinelCorpus(dataDir: string): void {
  const dir = join(dataDir, "sources", SOURCE_ID);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "blocks.json"),
    JSON.stringify(
      {
        source: {
          sourceId: SOURCE_ID,
          hash: "sha256:runtime-sentinel",
          role: "notes",
          authority: 1,
          lineage: "independent",
        },
        blocks: [
          {
            blockId: BLOCK_ID,
            locator: "p. 1, §1",
            verbatim: SENTINEL,
            extractionConfidence: "high",
          },
        ],
      },
      null,
      2,
    ),
  );
}

describe("S-20 runtime invariants — source hides, tools veto, attempts capture, /resume", () => {
  it("after source_read and /close the next model request does not contain the verbatim block", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s20-context-"));
    writeSentinelCorpus(dataDir);
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          { kind: "toolCall", name: "source_read", arguments: { sourceId: SOURCE_ID, blockId: BLOCK_ID } },
          { kind: "text", text: "Bloco lido; agora feche a fonte e tente a conta." },
          { kind: "text", text: "Tentativa recebida." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status", "source_read"],
    });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));

      assert.ok(
        stub.requests.some((request) => JSON.stringify(request).includes(SENTINEL)),
        "the sentinel reaches the model while the source is visible",
      );

      const requestsBeforeClose = stub.requests.length;
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt("d = 0.2087 nm, θ = 21.68°, 2θ = 43.36°"));

      const requestsAfterClose = stub.requests.slice(requestsBeforeClose);
      assert.ok(requestsAfterClose.length > 0, "the runtime made a model request after /close");
      for (const request of requestsAfterClose) {
        assert.ok(
          !JSON.stringify(request).includes(SENTINEL),
          "no request after /close contains the verbatim source block",
        );
      }
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("read, bash and source_read are vetoed while the source is closed", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s20-veto-"));
    writeSentinelCorpus(dataDir);
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          ORIENT,
          { kind: "toolCall", name: "read", arguments: { path: "README.md" } },
          { kind: "toolCall", name: "bash", arguments: { command: "cat README.md" } },
          {
            kind: "toolCall",
            name: "source_read",
            arguments: { sourceId: SOURCE_ID, blockId: BLOCK_ID },
          },
          { kind: "text", text: "Fim." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status", "source_read", "read", "bash"],
    });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      const before = readState(dataDir).state;
      assert.equal(before.phase, "ClosedAttempt");
      assert.equal(before.sourceVisibility, "hidden");

      // Not an attempt (no numeric values): the run only triggers the scripted
      // tool calls, which the extension must veto.
      await runAndSettle(session, () => session.prompt("sem números"));

      for (const name of ["read", "bash", "source_read"]) {
        const results = toolResults(session, name);
        assert.equal(results.length, 1, `${name} was called once`);
        const result = results[0];
        assert.ok(result, `${name} produced a tool result`);
        assert.equal(result.isError, true, `${name} was refused, not executed`);
        assert.match(textOf(result), /source is closed|BLOCKED/i, `${name} reports the veto`);
      }

      const after = readState(dataDir).state;
      assert.equal(after.phase, before.phase, "vetoed tools do not change the phase");
      assert.deepEqual(after.attempts, before.attempts, "vetoed tools record no attempt");
      assert.deepEqual(after.slots, before.slots, "vetoed tools fill no slot");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("a learner message becomes an attempt in ClosedAttempt and not in Diagnose", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s20-attempt-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [ORIENT, { kind: "text", text: "Vamos diagnosticar o erro." }, { kind: "text", text: "Claro." }],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      const hintInForce = readState(dataDir).state.hintLevel;
      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));

      const afterAttempt = readState(dataDir).state;
      assert.equal(afterAttempt.phase, "Diagnose");
      assert.equal(afterAttempt.attempts.length, 1, "the closed message became one attempt");
      assert.equal(afterAttempt.attempts[0]?.hintLevel, hintInForce, "stored under the hint in force");
      assert.equal(afterAttempt.attempts[0]?.sourceVisibility, "hidden");
      assert.equal(afterAttempt.attempts[0]?.verification?.ok, false, "the wrong 2θ was verified as wrong");
      assert.deepEqual(afterAttempt.slots, [], "a failed attempt fills no slot");

      await runAndSettle(session, () => session.prompt("pode explicar de novo?"));

      const afterExplain = readState(dataDir).state;
      assert.equal(afterExplain.phase, "Diagnose");
      assert.equal(afterExplain.attempts.length, 1, "a message in Diagnose adds no attempt");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("after a Pi restart /resume reattaches the exercise with its phase, hint and slots", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s20-resume-"));
    const { pi, ai } = await loadPiRuntime();
    const first = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [ORIENT, HINT_H2],
      },
    );
    const firstSession = await openLearningOsSession(pi, first, { dataDir });
    let before: ExerciseState | undefined;
    try {
      assert.deepEqual(firstSession.errors, []);
      await runAndSettle(firstSession.session, () => firstSession.session.prompt("/study ponder-bragg-2theta"));
      await firstSession.session.prompt("/close");
      await runAndSettle(firstSession.session, () => firstSession.session.prompt(WRONG_ANSWER));

      before = readState(dataDir).state;
      assert.equal(before.phase, "Intervene");
      assert.equal(before.hintLevel, "H2");
      assert.equal(before.attempts.length, 1);
      assert.deepEqual(before.slots, []);
    } finally {
      firstSession.session.dispose();
      first.dispose();
    }
    assert.ok(before, "the first run recorded its exercise");
    const restored = before;

    // A fresh runtime and session, as after a Pi restart: only SQLite survived.
    const second = await createStubModel({ pi, ai }, { dataDir });
    const secondSession = await openLearningOsSession(pi, second, { dataDir });
    try {
      assert.deepEqual(secondSession.errors, []);
      await secondSession.session.prompt("/study-resume");

      const tool = (
        secondSession.session as unknown as {
          getToolDefinition(name: string): StudyStatusTool | undefined;
        }
      ).getToolDefinition("study_status");
      assert.ok(tool, "study_status is registered after the restart");
      const result = await tool.execute("call-status", {}, undefined, undefined, uiCtx);
      const view = result.details;
      assert.ok(view, "study_status returns the structured state");

      assert.equal(view.phase, restored.phase, "/study-resume restores the phase");
      assert.equal(view.hintLevel, "H2", "/study-resume restores the hint in force");
      assert.deepEqual(
        view.slotsFilled,
        restored.slots.map((slot) => slot.slot),
        "/study-resume restores the filled slots",
      );
      assert.equal(view.sourceVisibility, restored.sourceVisibility);
    } finally {
      secondSession.session.dispose();
      second.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
