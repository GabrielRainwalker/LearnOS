/**
 * S-123 — bank management in the evidence store.
 *
 * `removeBank` deletes a bank's questions, keys and only its rubrics;
 * `replaceBank` validates before touching anything and rewrites the bank in one
 * transaction, so question ids may be reused; `bankStats` counts by kind and by
 * skill without ever reading a key.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Rubric } from "../../src/core/rubric.ts";
import { EvidenceError, type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

const SENTINEL_ANSWER = "GABARITO-SENTINELA-8271";
const REPLACED_ANSWER = "GABARITO-CORRIGIDO-4502";
const AI_ANSWER = "RESPOSTA-GERADA-9931";

const enadeRubric: Rubric = {
  rubricId: "rub-enade",
  official: true,
  criteria: [
    {
      id: "argumento",
      title: "Argumento",
      levels: [
        { score: 0, descriptor: "ausente" },
        { score: 2, descriptor: "completo" },
      ],
    },
  ],
};

const trainingRubric: Rubric = {
  rubricId: "rub-treino",
  official: false,
  criteria: [
    {
      id: "clareza",
      title: "Clareza",
      levels: [
        { score: 0, descriptor: "confusa" },
        { score: 1, descriptor: "clara" },
      ],
    },
  ],
};

function officialBank(overrides: Partial<QuestionBankInput> = {}): QuestionBankInput {
  return {
    bankId: "enade-2023",
    origin: "official",
    board: "INEP",
    year: 2023,
    notice: { title: "Edital ENADE 2023", sourceId: "edital-enade-2023", rubricIds: ["rub-enade"] },
    questions: [
      {
        questionId: "q-mc",
        statement: "Qual é o espaçamento interplanar de (111) para a = 0,3615 nm?",
        kind: "multiple_choice",
        options: ["0,2087 nm", "0,1808 nm", "0,2500 nm"],
        key: "B",
        skills: ["dhkl-cubic"],
      },
      {
        questionId: "q-short",
        statement: "Calcule 2θ para Cu Kα e (111).",
        kind: "short_answer",
        key: SENTINEL_ANSWER,
        skills: ["bragg-law", "dhkl-cubic"],
      },
      {
        questionId: "q-disc",
        statement: "Discuta o efeito do tamanho de cristalito no alargamento do pico.",
        kind: "discursive",
        rubricId: "rub-enade",
        skills: ["bragg-law"],
      },
    ],
    rubrics: [enadeRubric],
    ...overrides,
  };
}

function trainingBank(overrides: Partial<QuestionBankInput> = {}): QuestionBankInput {
  return {
    bankId: "treino-ia",
    origin: "ai_generated",
    questions: [
      {
        questionId: "q-ai",
        statement: "Questão de treino gerada a partir do erro anterior.",
        kind: "short_answer",
        key: AI_ANSWER,
        skills: ["bragg-law"],
        origin: "ai_generated",
      },
      {
        questionId: "q-ai-disc",
        statement: "Explique em poucas linhas por que o pico alarga.",
        kind: "discursive",
        rubricId: "rub-treino",
        skills: ["bragg-law"],
        origin: "ai_generated",
      },
    ],
    rubrics: [trainingRubric],
    ...overrides,
  };
}

function isEvidenceError(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof EvidenceError && error.code === code;
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s123-store-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-123 — bank management", () => {
  it("removeBank deletes the bank's questions, keys and rubrics and nothing else", () => {
    withTempDir((dir) => {
      const path = join(dir, "evidence.sqlite");
      const store = new SqliteEvidenceStore(path);
      try {
        store.addBank(officialBank());
        store.addBank(trainingBank());

        assert.deepEqual(store.removeBank("enade-2023"), { questions: 3 });

        assert.deepEqual(
          store.listBanks().map((bank) => bank.bankId),
          ["treino-ia"],
          "only the requested bank is gone",
        );
        assert.deepEqual(store.listQuestions("enade-2023"), []);
        assert.equal(store.getQuestion("q-mc"), null);
        assert.equal(store.getQuestion("q-short"), null);
        assert.equal(store.getQuestion("q-disc"), null);
        assert.equal(store.getRubric("rub-enade"), null, "the removed bank's rubric is gone");
        assert.notEqual(store.getRubric("rub-treino"), null, "another bank's rubric stays");

        assert.notEqual(store.getQuestion("q-ai"), null);
        assert.notEqual(store.getQuestion("q-ai-disc"), null);
        assert.deepEqual(store.verifyAnswer("q-ai", AI_ANSWER), { ok: true }, "the other bank still verifies");
        assert.deepEqual(store.verifyAnswer("q-short", SENTINEL_ANSWER), { ok: false });

        assert.throws(() => store.removeBank("enade-2023"), isEvidenceError("unknown_bank"));
      } finally {
        store.close();
      }

      const raw = new DatabaseSync(path);
      try {
        const keyed = raw
          .prepare(
            "SELECT COUNT(*) AS total FROM question_keys WHERE question_id LIKE 'q-%' AND question_id NOT LIKE 'q-ai%'",
          )
          .get();
        assert.equal(Number(keyed?.total), 0, "the removed questions' keys are gone");
        const questions = raw.prepare("SELECT COUNT(*) AS total FROM questions WHERE bank_id = ?").get("enade-2023");
        assert.equal(Number(questions?.total), 0);
        const rubrics = raw
          .prepare("SELECT rubric_id FROM rubrics ORDER BY rubric_id")
          .all()
          .map((row) => String(row.rubric_id));
        assert.deepEqual(rubrics, ["rub-treino"], "only the other bank's rubric remains");
      } finally {
        raw.close();
      }
    });
  });

  it("replaceBank with an invalid file leaves the old bank intact", () => {
    withTempDir((dir) => {
      const store = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
      try {
        store.addBank(officialBank());
        const before = store.getBank("enade-2023");
        const beforeQuestions = store.listQuestions("enade-2023");

        const shortQuestion = officialBank().questions[1];
        assert.ok(shortQuestion);
        const withoutAnswer = { ...shortQuestion, questionId: "q-short" } as Record<string, unknown>;
        delete withoutAnswer.key;

        assert.throws(
          () =>
            store.replaceBank(
              officialBank({
                questions: [withoutAnswer as unknown as QuestionBankInput["questions"][number]],
              }),
            ),
          isEvidenceError("invalid_bank"),
        );

        assert.deepEqual(store.getBank("enade-2023"), before, "the bank metadata is unchanged");
        assert.deepEqual(store.listQuestions("enade-2023"), beforeQuestions, "the questions are unchanged");
        assert.deepEqual(store.verifyAnswer("q-short", SENTINEL_ANSWER), { ok: true }, "the old key still works");
        assert.notEqual(store.getRubric("rub-enade"), null, "the old rubric is unchanged");
      } finally {
        store.close();
      }
    });
  });

  it("replaceBank may reuse the same question ids", () => {
    withTempDir((dir) => {
      const store = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
      try {
        store.addBank(officialBank());
        const summary = store.replaceBank(
          officialBank({
            board: "INEP",
            year: 2023,
            questions: [
              {
                questionId: "q-mc",
                statement: "Questão corrigida: qual é o espaçamento interplanar de (200)?",
                kind: "multiple_choice",
                options: ["0,1808 nm", "0,2087 nm"],
                key: "A",
                skills: ["dhkl-cubic"],
              },
              {
                questionId: "q-short",
                statement: "Calcule 2θ corrigido para Cu Kα e (111).",
                kind: "short_answer",
                key: REPLACED_ANSWER,
                skills: ["bragg-law"],
              },
            ],
          }),
        );

        assert.equal(summary.bankId, "enade-2023");
        assert.equal(summary.questionCount, 2);
        assert.deepEqual(
          store.listQuestions("enade-2023").map((question) => question.questionId),
          ["q-mc", "q-short"],
          "the reused ids belong to the new version",
        );
        assert.match(store.getQuestion("q-mc")?.statement ?? "", /corrigida/);
        assert.equal(store.getQuestion("q-disc"), null, "the question absent from the new version is gone");
        assert.deepEqual(store.verifyAnswer("q-short", REPLACED_ANSWER), { ok: true });
        assert.deepEqual(store.verifyAnswer("q-short", SENTINEL_ANSWER), { ok: false }, "the old key is gone");
        assert.notEqual(store.getRubric("rub-enade"), null, "the reused rubric is still readable");
        assert.deepEqual(store.listBanks().length, 1, "replace never creates a second bank");
      } finally {
        store.close();
      }
    });
  });

  it("bankStats counts by kind and by skill", () => {
    withTempDir((dir) => {
      const store = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
      try {
        store.addBank(officialBank());
        assert.deepEqual(store.bankStats("enade-2023"), {
          total: 3,
          byKind: { multiple_choice: 1, short_answer: 1, discursive: 1 },
          bySkill: { "dhkl-cubic": 2, "bragg-law": 2 },
          withoutKey: 0,
          withFigures: 0,
        });
        assert.deepEqual(store.bankStats("banco-ausente"), {
          total: 0,
          byKind: {},
          bySkill: {},
          withoutKey: 0,
          withFigures: 0,
        });
      } finally {
        store.close();
      }
    });
  });
});
