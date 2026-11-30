/**
 * S-119 — exam results are durable in the LearnerStore (invariant 6).
 *
 * A submitted simulation is one row keyed by its exam session id. Recording it
 * twice keeps the first row, so submit, deadline and a repeated report cannot
 * duplicate history.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { buildExamResult, type ExamResult, type ExamResultInput } from "../../src/core/exam.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

function withTempDir(prefix: string, run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function result(overrides: Partial<ExamResultInput> & Pick<ExamResultInput, "examId">): ExamResult {
  return buildExamResult({
    bankId: "concurso-2024",
    profileId: null,
    startedAt: "2026-11-24T10:00:00.000Z",
    submittedAt: "2026-11-24T10:10:00.000Z",
    minutes: 10,
    skills: null,
    reportText: `relatório ${overrides.examId}`,
    questions: [
      {
        questionId: "q-1",
        kind: "multiple_choice",
        skills: ["dhkl-cubic"],
        answer: "A",
        ok: true,
        answeredAt: "2026-11-24T10:01:00.000Z",
      },
    ],
    ...overrides,
  });
}

describe("S-119 — exam results in the learner store", () => {
  it("recordExamResult survives reopening the learner database", () => {
    withTempDir("learnos-exam-results-", (dir) => {
      const path = join(dir, "learner.sqlite");
      const stored = result({ examId: "exam-durable", reportText: "Learning_OS: resultado durável" });

      const first = new SqliteLearnerStore(path);
      try {
        first.recordExamResult(stored);
      } finally {
        first.close();
      }

      const second = new SqliteLearnerStore(path);
      try {
        assert.deepEqual(second.getExamResult("exam-durable"), stored);
        const listed = second.listExamResults();
        assert.equal(listed.length, 1);
        assert.equal(listed[0]?.examId, "exam-durable");
        assert.equal(listed[0]?.correct, 1);
        assert.equal(listed[0]?.total, 1);
        assert.equal(listed[0]?.pending, 0);
      } finally {
        second.close();
      }
    });
  });

  it("recording the same examId twice keeps one row", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const first = result({ examId: "exam-once", reportText: "primeiro relatório" });
      const second = result({
        examId: "exam-once",
        reportText: "segundo relatório",
        questions: [
          {
            questionId: "q-1",
            kind: "multiple_choice",
            answer: "B",
            ok: false,
            answeredAt: "2026-11-24T10:02:00.000Z",
          },
        ],
      });

      store.recordExamResult(first);
      store.recordExamResult(second);

      const listed = store.listExamResults();
      assert.equal(listed.length, 1, "the examId is the primary key");
      assert.equal(listed[0]?.correct, 1, "the first row wins");
      const stored = store.getExamResult("exam-once");
      assert.equal(stored?.reportText, "primeiro relatório");
    } finally {
      store.close();
    }
  });

  it("listExamResults returns the newest first and filters by bank", () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      store.recordExamResult(
        result({
          examId: "exam-old",
          bankId: "concurso-a",
          startedAt: "2026-11-24T08:00:00.000Z",
          submittedAt: "2026-11-24T08:30:00.000Z",
        }),
      );
      store.recordExamResult(
        result({
          examId: "exam-new",
          bankId: "concurso-a",
          startedAt: "2026-11-24T10:00:00.000Z",
          submittedAt: "2026-11-24T10:30:00.000Z",
        }),
      );
      store.recordExamResult(
        result({
          examId: "exam-other-bank",
          bankId: "concurso-b",
          startedAt: "2026-11-24T12:00:00.000Z",
          submittedAt: "2026-11-24T12:30:00.000Z",
        }),
      );

      assert.deepEqual(
        store.listExamResults().map((entry) => entry.examId),
        ["exam-other-bank", "exam-new", "exam-old"],
      );
      assert.deepEqual(
        store.listExamResults({ bankId: "concurso-a" }).map((entry) => entry.examId),
        ["exam-new", "exam-old"],
      );
      assert.deepEqual(
        store.listExamResults({ limit: 2 }).map((entry) => entry.examId),
        ["exam-other-bank", "exam-new"],
      );
    } finally {
      store.close();
    }
  });
});
