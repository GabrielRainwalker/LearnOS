/**
 * S-32 — runtime evidence that the source veto is an allow-list, not a block list.
 *
 * The extension, the `tool_call` gate, the SQLite store and the real Pi tools
 * are all real; only the model is scripted. Each test runs in its own learner
 * data directory, so state cannot leak between them.
 *
 * Audit 2026-11-14, finding B-07: vetoing a fixed list of reading tools let any
 * other tool through. While the source is hidden, only `tutor_turn` and
 * `study_status` run; every other tool, known or not, is vetoed.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState } from "../../src/core/types.ts";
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

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

/** Ponder's first attempt: 2θ is wrong, so the harness moves to Diagnose. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

/** A `read` turn in Diagnose reopens the source (phase Input is visible). */
const READ_TURN: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "read",
    instruction: "Leia o bloco indicado até conseguir esboçar o alvo.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  },
};

/** ClosedAttempt only authorizes `stop`; the point is that the tool itself runs. */
const STOP_TURN: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "ClosedAttempt",
    actionKind: "stop",
    instruction: "Encerre esta tentativa.",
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

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

interface StudyStatusView {
  phase: string;
  hintLevel: string;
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

describe("S-32 runtime hidden tools — an allow-list, not a block list", () => {
  it("edit and write are vetoed while the source is closed, although they were never on a block list", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s32-tools-"));
    const filePath = join(dataDir, "learner-notes.txt");
    const original = "conteúdo original, intocado";
    writeFileSync(filePath, original);

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          ORIENT,
          {
            kind: "toolCall",
            name: "edit",
            arguments: { path: filePath, edits: [{ oldText: "original", newText: "alterado" }] },
          },
          {
            kind: "toolCall",
            name: "write",
            arguments: { path: filePath, content: "alterado" },
          },
          { kind: "text", text: "Fim." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status", "read", "edit", "write"],
    });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      const before = readState(dataDir).state;
      assert.equal(before.phase, "ClosedAttempt");
      assert.equal(before.sourceVisibility, "hidden");

      // Not an attempt (no numeric values): the run only triggers the scripted
      // edit and write, which the extension must veto.
      await runAndSettle(session, () => session.prompt("sem números"));

      for (const name of ["edit", "write"]) {
        const results = toolResults(session, name);
        assert.equal(results.length, 1, `${name} was called once`);
        const result = results[0];
        assert.ok(result, `${name} produced a tool result`);
        assert.equal(result.isError, true, `${name} was refused, not executed`);
        assert.match(textOf(result), /source is closed/i, `${name} reports the veto`);
        assert.match(textOf(result), new RegExp(`'${name}'`), `${name} is named in the reason`);
      }

      assert.equal(readFileSync(filePath, "utf8"), original, "the temp file is unchanged on disk");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("tutor_turn and study_status still run while the source is closed", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s32-allow-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          ORIENT,
          { kind: "toolCall", name: "study_status", arguments: {} },
          STOP_TURN,
          { kind: "text", text: "Fim." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status"],
    });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      assert.equal(readState(dataDir).state.sourceVisibility, "hidden");

      await runAndSettle(session, () => session.prompt("sem números"));

      const statusResults = toolResults(session, "study_status");
      assert.equal(statusResults.length, 1, "study_status was called once");
      const status = statusResults[0];
      assert.ok(status, "study_status produced a tool result");
      assert.notEqual(status.isError, true, "study_status is not vetoed while the source is closed");
      assert.match(textOf(status), /"phase": "ClosedAttempt"/);

      const turnResults = toolResults(session, "tutor_turn");
      assert.equal(turnResults.length, 1, "tutor_turn was called once");
      const turn = turnResults[0];
      assert.ok(turn, "tutor_turn produced a tool result");
      assert.notEqual(turn.isError, true, "tutor_turn is not vetoed while the source is closed");
      assert.match(textOf(turn), /ACCEPTED/, "tutor_turn reached the harness and was accepted");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("with the source visible again every tool runs", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s32-reopen-"));
    const filePath = join(dataDir, "visible-source.txt");
    const visible = "CONTEÚDO-VISÍVEL-3c1d: a fonte voltou a abrir.";
    writeFileSync(filePath, visible);

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          ORIENT,
          READ_TURN,
          { kind: "toolCall", name: "read", arguments: { path: filePath } },
          {
            kind: "text",
            text: "Fim.",
          },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status", "read", "edit", "write"],
    });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      // Wrong answer → Diagnose (hidden); the scripted `read` turn reopens the source.
      await runAndSettle(session, () => session.prompt(WRONG_ANSWER));

      const after = readState(dataDir).state;
      assert.equal(after.phase, "Input");
      assert.equal(after.sourceVisibility, "visible", "the accepted read turn reopened the source");

      const readResults = toolResults(session, "read");
      assert.equal(readResults.length, 1, "read was called once");
      const result = readResults[0];
      assert.ok(result, "read produced a tool result");
      assert.notEqual(result.isError, true, "read is not vetoed while the source is visible");
      assert.ok(textOf(result).includes(visible), "read returned the file contents");

      const view = await statusTool(session).execute("call-status", {}, undefined, undefined, uiCtx);
      assert.equal(view.details?.sourceVisibility, "visible");
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
