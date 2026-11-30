/**
 * S-123 — bank management in the evidence store.
 *
 * `removeBank` deletes a bank's questions, keys and rubrics in one transaction
 * and touches nothing else. `replaceBank` removes and re-adds in the same
 * transaction, so a validation error leaves the old bank intact and the same
 * question ids may come back. `bankStats` counts without ever reading a key.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Rubric } from "../../src/core/rubric.ts";
import { EvidenceError, type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

const SENTINEL_KEY = "GABARITO-SENTINELA-8271";

function rubric(rubricId: string): Rubric {
  return {
    rubricId,
    official: false,
    criteria: [
      {
        id: "c1",
        title: "Critério",
        levels: [
          { score: 0, descriptor: "Não atende" },
          { score: 1, descriptor: "Atende" },
        ],
      },
    ],
  };
}

function bankA(overrides: Partial<QuestionBankInput> = {}): QuestionBankInput {
  return {
    bankId: "enade-2023",
    origin: "official",
    board: "INEP",
    year: 2023,
    notice: { title: "Edital ENADE 2023" },
    questions: [
      {
        questionId: "enade-q1",
        statement: "Qual é o espaçamento interplanar de (111) para a = 0,3615 nm?",
        kind: "multiple_choice",
        options: ["0,2087 nm", "0,1808 nm"],
        key: "B",
        skills: ["dhkl-cubic"],
      },
      {
        questionId: "enade-q2",
        statement: "Calcule 2θ para Cu Kα e (111).",
        kind: "short_answer",
        key: SENTINEL_KEY,
        skills: ["bragg-law"],
      },
      {
        questionId: "enade-q3",
        statement: "Discuta o alargamento do pico pelo tamanho de cristalito.",
        kind: "discursive",
        rubricId: "rub-enade-2023",
        skills: ["bragg-law"],
      },
    ],
    rubrics: [rubric("rub-enade-2023")],
    ...overrides,
  };
}

function bankB(): QuestionBankInput {
  return {
    bankId: "enade-2024",
    origin: "official",
    board: "INEP",
    year: 2024,
    notice: { title: "Edital ENADE 2024" },
    questions: [
      {
        questionId: "enade-2024-q1",
        statement: "Determine o índice de Miller da família (200).",
        kind: "short_answer",
        key: "200",
        skills: ["indexing"],
      },
      {
        questionId: "enade-2024-q2",
        statement: "Explique a lei de Bragg.",
        kind: "discursive",
        rubricId: "rub-enade-2024",
      },
    ],
    rubrics: [rubric("rub-enade-2024")],
  };
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-123 — bank management", () => {
  it("removeBank deletes the bank's questions, keys and rubrics and nothing else", () => {
    withTempDir("learnos-s123-remove-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      const store = new SqliteEvidenceStore(path);
      try {
        store.addSource({
          sourceId: "edital-2023",
          hash: "sha256:edital-2023",
          role: "primary",
          authority: 1,
          lineage: "independent",
        });
        store.addBank(bankA());
        store.addBank(bankB());
        store.addRubric(rubric("rub-independente"));

        assert.deepEqual(store.removeBank("enade-2023"), { questions: 3 });

        assert.equal(store.getBank("enade-2023"), null);
        assert.deepEqual(store.listQuestions("enade-2023"), []);
        assert.deepEqual(store.verifyAnswer("enade-q2", SENTINEL_KEY), { ok: false });
        assert.equal(store.getRubric("rub-enade-2023"), null);

        // The other bank, its rubric and an unrelated rubric stay intact.
        assert.equal(store.getBank("enade-2024")?.questionCount, 2);
        assert.deepEqual(store.verifyAnswer("enade-2024-q1", "200"), { ok: true });
        assert.notEqual(store.getRubric("rub-enade-2024"), null);
        assert.notEqual(store.getRubric("rub-independente"), null);
        assert.deepEqual(
          store.listBanks().map((bank) => bank.bankId),
          ["enade-2024"],
        );
        assert.equal(store.listSources().length, 1, "sources are not part of a bank");
        assert.deepEqual(store.removeBank("nao-existe"), { questions: 0 });
      } finally {
        store.close();
      }

      const raw = new DatabaseSync(path);
      try {
        const keys = raw
          .prepare("SELECT COUNT(*) AS n FROM question_keys WHERE question_id IN (?, ?, ?)")
          .get("enade-q1", "enade-q2", "enade-q3") as Record<string, unknown>;
        assert.equal(Number(keys["n"]), 0, "the removed bank's keys are gone");
        const questions = raw
          .prepare("SELECT COUNT(*) AS n FROM questions WHERE bank_id = ?")
          .get("enade-2023") as Record<string, unknown>;
        assert.equal(Number(questions["n"]), 0);
        const rubrics = raw
          .prepare("SELECT COUNT(*) AS n FROM rubrics WHERE rubric_id = ?")
          .get("rub-enade-2023") as Record<string, unknown>;
        assert.equal(Number(rubrics["n"]), 0);
      } finally {
        raw.close();
      }
    });
  });

  it("replaceBank with an invalid file leaves the old bank intact", () => {
    const store = new SqliteEvidenceStore(":memory:");
    try {
      store.addBank(bankA());

      const invalid = bankA({
        questions: [
          {
            questionId: "enade-q1",
            statement: "Enunciado alterado que não deve ser gravado.",
            kind: "short_answer",
          },
        ],
      });
      assert.throws(
        () => store.replaceBank(invalid),
        (error) => error instanceof EvidenceError && error.code === "invalid_bank",
      );

      const bank = store.getBank("enade-2023");
      assert.ok(bank, "the old bank is still there");
      assert.equal(bank.questionCount, 3);
      assert.equal(bank.year, 2023, "the old header is unchanged");
      assert.equal(store.getQuestion("enade-q1")?.statement, bankA().questions[0]?.statement);
      assert.equal(store.getQuestion("enade-q1")?.kind, "multiple_choice");
      assert.deepEqual(store.verifyAnswer("enade-q2", SENTINEL_KEY), { ok: true });
      assert.notEqual(store.getRubric("rub-enade-2023"), null);
    } finally {
      store.close();
    }
  });

  it("replaceBank may reuse the same question ids", () => {
    const store = new SqliteEvidenceStore(":memory:");
    try {
      store.addBank(bankA());

      const summary = store.replaceBank({
        bankId: "enade-2023",
        origin: "official",
        board: "INEP",
        year: 2024,
        notice: { title: "Edital ENADE 2023 — retificado" },
        questions: [
          {
            questionId: "enade-q1",
            statement: "Enunciado corrigido da questão 1.",
            kind: "short_answer",
            key: "NOVA-CHAVE",
            skills: ["bragg-law"],
          },
        ],
      });

      assert.equal(summary.bankId, "enade-2023");
      assert.equal(summary.questionCount, 1);
      assert.equal(summary.year, 2024);
      assert.equal(summary.notice?.title, "Edital ENADE 2023 — retificado");
      assert.equal(store.listBanks().length, 1, "the replacement does not create a second bank");

      const question = store.getQuestion("enade-q1");
      assert.equal(question?.statement, "Enunciado corrigido da questão 1.");
      assert.equal(question?.kind, "short_answer");
      assert.deepEqual(store.verifyAnswer("enade-q1", "NOVA-CHAVE"), { ok: true });
      assert.deepEqual(store.verifyAnswer("enade-q1", "B"), { ok: false });
      assert.equal(store.getQuestion("enade-q2"), null);
      assert.equal(store.getQuestion("enade-q3"), null);
      assert.equal(store.getRubric("rub-enade-2023"), null, "the old rubric went with the old bank");
    } finally {
      store.close();
    }
  });

  it("bankStats counts by kind and by skill", () => {
    const store = new SqliteEvidenceStore(":memory:");
    try {
      store.addBank({
        bankId: "estatisticas",
        origin: "official",
        questions: [
          {
            questionId: "s-q1",
            statement: "Questão 1",
            kind: "multiple_choice",
            options: ["A", "B"],
            key: "A",
            skills: ["dhkl-cubic", "bragg-law"],
          },
          {
            questionId: "s-q2",
            statement: "Questão 2",
            kind: "multiple_choice",
            options: ["A", "B"],
            key: "B",
            skills: ["dhkl-cubic", "indexing"],
          },
          {
            questionId: "s-q3",
            statement: "Questão 3",
            kind: "short_answer",
            key: "42",
            skills: ["bragg-law"],
          },
          {
            questionId: "s-q4",
            statement: "Questão 4",
            kind: "discursive",
            rubricId: "rub-stats",
          },
        ],
        rubrics: [rubric("rub-stats")],
      });

      const stats = store.bankStats("estatisticas");
      assert.equal(stats.total, 4);
      assert.deepEqual(stats.byKind, { multiple_choice: 2, short_answer: 1, discursive: 1 });
      assert.deepEqual(stats.bySkill, { "dhkl-cubic": 2, "bragg-law": 2, indexing: 1 });
      assert.equal(stats.withoutKey, 1, "the discursive question has a rubric, never a key");
      assert.equal(stats.withFigures, 0);

      assert.deepEqual(store.bankStats("nao-existe"), {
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
