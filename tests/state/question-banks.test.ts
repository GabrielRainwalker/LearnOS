/**
 * S-103 — question banks in the evidence store.
 *
 * The answer key lives in `question_keys` and only `verifyAnswer` reads it;
 * `getQuestion`, `listQuestions`, `getBank` and `listBanks` never return it.
 * AI-generated questions live in a bank labelled `ai_generated`, and an
 * official bank refuses a question carrying that marker.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { loadMigrations } from "../../src/state/db.ts";
import { EvidenceError, type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

const SENTINEL_ANSWER = "GABARITO-SENTINELA-4271";
const AI_ANSWER = "RESPOSTA-GERADA-9931";

function officialBank(overrides: Partial<QuestionBankInput> = {}): QuestionBankInput {
  return {
    bankId: "concurso-2024",
    origin: "official",
    board: "CEBRASPE",
    year: 2024,
    notice: { title: "Edital 1/2024", sourceId: "edital-2024", rubricIds: ["rub-discursiva"] },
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
        skills: ["bragg-law"],
      },
      {
        questionId: "q-disc",
        statement: "Discuta o efeito do tamanho de cristalito no alargamento do pico.",
        kind: "discursive",
        rubricId: "rub-discursiva",
      },
    ],
    ...overrides,
  };
}

function aiBank(overrides: Partial<QuestionBankInput> = {}): QuestionBankInput {
  return {
    bankId: "treino-ia",
    origin: "ai_generated",
    questions: [
      {
        questionId: "ai-q",
        statement: "Questão de treino gerada a partir do erro anterior.",
        kind: "short_answer",
        key: AI_ANSWER,
        skills: ["bragg-law"],
        origin: "ai_generated",
      },
    ],
    ...overrides,
  };
}

function isEvidenceError(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof EvidenceError && error.code === code;
}

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function questionInput(index: number): QuestionBankInput["questions"][number] {
  const question = officialBank().questions[index];
  assert.ok(question, `officialBank has a question at ${index}`);
  return question;
}

describe("S-103 — question banks", () => {
  it("getQuestion never exposes the key; verifyAnswer checks it", () => {
    withTempDir("learnos-s103-keys-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      const store = new SqliteEvidenceStore(path);
      try {
        const summary = store.addBank(officialBank());
        assert.equal(summary.bankId, "concurso-2024");
        assert.equal(summary.questionCount, 3);

        const question = store.getQuestion("q-short");
        assert.ok(question, "the imported question is readable");
        assert.equal(question.kind, "short_answer");
        assert.equal(Object.hasOwn(question, "key"), false, "getQuestion has no key field");
        assert.equal(JSON.stringify(question).includes(SENTINEL_ANSWER), false);
        assert.equal(JSON.stringify(store.listQuestions("concurso-2024")).includes(SENTINEL_ANSWER), false);
        assert.equal(JSON.stringify(store.getBank("concurso-2024")).includes(SENTINEL_ANSWER), false);
        assert.equal(JSON.stringify(store.listBanks()).includes(SENTINEL_ANSWER), false);

        assert.deepEqual(store.verifyAnswer("q-short", `  ${SENTINEL_ANSWER}  `), { ok: true });
        assert.deepEqual(store.verifyAnswer("q-short", "43,358°"), { ok: false });
        assert.deepEqual(store.verifyAnswer("q-mc", "B"), { ok: true });
        assert.deepEqual(store.verifyAnswer("q-mc", "b"), { ok: true });
        assert.deepEqual(store.verifyAnswer("q-mc", "0,1808 nm"), { ok: true });
        assert.deepEqual(store.verifyAnswer("q-mc", "C"), { ok: false });
        assert.deepEqual(store.verifyAnswer("q-disc", "qualquer resposta"), { ok: false }, "a rubric has no key");
        assert.deepEqual(store.verifyAnswer("missing", SENTINEL_ANSWER), { ok: false });

        const { key: _key, ...shortQuestion } = questionInput(1);
        const { rubricId: _rubricId, ...discursiveQuestion } = questionInput(2);

        assert.throws(
          () =>
            store.addBank(
              officialBank({ bankId: "sem-gabarito", questions: [{ ...shortQuestion, questionId: "q-no-key" }] }),
            ),
          isEvidenceError("invalid_bank"),
        );
        assert.throws(
          () =>
            store.addBank(
              officialBank({
                bankId: "outra",
                questions: [{ ...discursiveQuestion, questionId: "q-no-rubric" }],
              }),
            ),
          isEvidenceError("invalid_bank"),
        );
        assert.throws(() => store.addBank(officialBank()), isEvidenceError("bank_exists"));
      } finally {
        store.close();
      }

      const raw = new DatabaseSync(path);
      try {
        const stored = raw.prepare("SELECT key FROM question_keys WHERE question_id = ?").get("q-short");
        assert.equal(String(stored?.["key"]), SENTINEL_ANSWER, "the key is stored in its own table");
        const columns = raw
          .prepare("PRAGMA table_info(questions)")
          .all()
          .map((row) => String(row["name"]));
        assert.equal(columns.includes("key"), false, "questions has no key column");
        assert.equal(columns.includes("gabarito"), false);
      } finally {
        raw.close();
      }
    });
  });

  it("AI-generated questions live in their own bank and are labelled", () => {
    const store = new SqliteEvidenceStore(":memory:");
    try {
      store.addBank(officialBank());
      store.addBank(aiBank());

      const banks = store.listBanks();
      assert.deepEqual(
        banks.map((bank) => [bank.bankId, bank.origin, bank.questionCount]),
        [
          ["concurso-2024", "official", 3],
          ["treino-ia", "ai_generated", 1],
        ],
      );
      assert.equal(store.getBank("treino-ia")?.origin, "ai_generated");

      const generated = store.getQuestion("ai-q");
      assert.ok(generated, "the generated question is readable");
      assert.equal(generated.bankId, "treino-ia");
      assert.equal(generated.origin, "ai_generated", "the question is labelled by its own bank");
      assert.deepEqual(store.verifyAnswer("ai-q", AI_ANSWER), { ok: true });

      // An official bank cannot smuggle a generated question into itself.
      assert.throws(
        () =>
          store.addBank(
            officialBank({
              bankId: "oficial-com-ia",
              questions: [{ ...questionInput(1), questionId: "ai-q", origin: "ai_generated" }],
            }),
          ),
        isEvidenceError("invalid_bank"),
      );

      // A question belongs to exactly one bank, so an official import cannot
      // reuse the id of a generated question.
      assert.throws(
        () =>
          store.addBank(
            officialBank({
              bankId: "outra-oficial",
              questions: [{ ...questionInput(1), questionId: "ai-q" }],
            }),
          ),
        isEvidenceError("question_exists"),
      );
      assert.equal(store.getBank("oficial-com-ia"), null, "the refused bank was not stored");
      assert.equal(store.getBank("outra-oficial"), null);
    } finally {
      store.close();
    }
  });

  it("an evidence database at version 6 migrates to 7", () => {
    withTempDir("learnos-s103-migrate-", (dir) => {
      const path = join(dir, "evidence.sqlite");
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec("CREATE TABLE evidence_migrations (version INTEGER PRIMARY KEY)");
        for (const migration of loadMigrations("evidence").slice(0, 6)) {
          legacy.exec(migration.sql);
          legacy.prepare("INSERT INTO evidence_migrations (version) VALUES (?)").run(migration.version);
        }
        legacy
          .prepare(
            `INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run("source-old", "sha256:old", "primary", 1, "independent", null);
        legacy
          .prepare(
            `INSERT INTO video_segments
               (segment_id, url, start_sec, end_sec, title, provenance, target_ids_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "video-old",
            "https://example.org/bragg",
            60,
            150,
            "Lei de Bragg",
            "Canal de cristalografia",
            JSON.stringify(["ponder-bragg-2theta"]),
            "2026-11-20T12:00:00.000Z",
          );
      } finally {
        legacy.close();
      }

      const store = new SqliteEvidenceStore(path);
      try {
        const video = store.getVideoSegment("video-old");
        assert.equal(video?.title, "Lei de Bragg", "the migration keeps the existing evidence");
        assert.deepEqual(store.listBanks(), [], "the new tables start empty");

        store.addBank(officialBank());
        assert.equal(store.getQuestion("q-short")?.kind, "short_answer");
        assert.deepEqual(store.verifyAnswer("q-short", SENTINEL_ANSWER), { ok: true });
      } finally {
        store.close();
      }

      const check = new DatabaseSync(path);
      try {
        assert.deepEqual(
          check
            .prepare("SELECT version FROM evidence_migrations ORDER BY version")
            .all()
            .map((row) => Number(row["version"])),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        );
        const tables = check
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => String(row["name"]));
        for (const table of ["question_banks", "question_keys", "questions"]) {
          assert.ok(tables.includes(table), `migration 7 adds ${table}`);
        }
        assert.ok(tables.includes("video_segments"), "the version 6 table stays");
      } finally {
        check.close();
      }
    });
  });
});
