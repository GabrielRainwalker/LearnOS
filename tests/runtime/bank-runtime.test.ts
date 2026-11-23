/**
 * S-103 runtime — the answer key never leaves `question_keys`.
 *
 * `/bank import` stores an official bank; `study_status`, every tool result and
 * every context the model receives are then checked for the sentinel key. The
 * extension, SQLite, the harness and the real Pi session are used; only the
 * model is scripted.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const SENTINEL_ANSWER = "GABARITO-SENTINELA-4271";

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

const BANK_FILE = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  notice: { title: "Edital 1/2024", sourceId: "edital-2024", rubricIds: ["rub-discursiva"] },
  questions: [
    {
      questionId: "q-short",
      statement: "Calcule 2θ para Cu Kα e (111).",
      kind: "short_answer",
      key: SENTINEL_ANSWER,
      skills: ["bragg-law"],
    },
    {
      questionId: "q-mc",
      statement: "Qual é o espaçamento interplanar de (111) para a = 0,3615 nm?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm"],
      key: "B",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-disc",
      statement: "Discuta o alargamento do pico pelo tamanho de cristalito.",
      kind: "discursive",
      rubricId: "rub-discursiva",
    },
  ],
};

interface ToolResultLike {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
}

function toolResults(session: RuntimeSession): ToolResultLike[] {
  return (session.messages as ToolResultLike[]).filter((message) => message.role === "toolResult");
}

describe("S-103 runtime — the answer key never reaches the tutor", () => {
  it("no answer key appears in study_status, tool results or the model context", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s103-key-"));
    const bankPath = join(dataDir, "banco-oficial.json");
    writeFileSync(bankPath, JSON.stringify(BANK_FILE), "utf8");

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      {
        dataDir,
        responses: [
          ORIENT,
          { kind: "toolCall", name: "study_status", arguments: {} },
          { kind: "text", text: "Estado lido." },
        ],
      },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, {
      dataDir,
      tools: ["tutor_turn", "study_status"],
    });
    try {
      assert.deepEqual(errors, []);

      await session.prompt(`/bank import "${bankPath}"`);
      assert.equal(stub.calls, 0, "/bank import asked the model nothing");

      // The key is stored and verification works; only the view is hidden.
      const evidence = new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
      try {
        assert.equal(evidence.listBanks()[0]?.bankId, "concurso-2024");
        assert.deepEqual(evidence.verifyAnswer("q-short", SENTINEL_ANSWER), { ok: true });
        assert.equal(JSON.stringify(evidence.getQuestion("q-short")).includes(SENTINEL_ANSWER), false);
      } finally {
        evidence.close();
      }

      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await runAndSettle(session, () => session.prompt("mostre o estado estruturado"));

      const statuses = toolResults(session).filter((result) => result.toolName === "study_status");
      assert.ok(statuses.length > 0, "study_status ran");
      for (const result of statuses) {
        assert.equal(JSON.stringify(result).includes(SENTINEL_ANSWER), false, "study_status carries no key");
      }

      for (const result of toolResults(session)) {
        assert.equal(
          JSON.stringify(result).includes(SENTINEL_ANSWER),
          false,
          `tool result '${result.toolName ?? "?"}' carries no key`,
        );
      }

      assert.ok(stub.requests.length > 0, "the model received at least one context");
      for (const request of stub.requests) {
        assert.equal(JSON.stringify(request).includes(SENTINEL_ANSWER), false, "the model context carries no key");
      }
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
