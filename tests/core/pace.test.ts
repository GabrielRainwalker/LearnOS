/**
 * S-168 — pace in a simulation, pure side.
 *
 * `paceNow` is the live line and the warning decision; `paceReport` folds the
 * stored per-item seconds into the post-submission report. The fixtures build
 * the durable result through `buildExamResult`, exactly as `/exam submit` does,
 * so the tests never hand-write a shape the harness cannot produce.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildExamResult, type ExamItemInput, type ExamResult } from "../../src/core/exam.ts";
import { paceNow, paceReport, paceWarningDue, paceWarningKey } from "../../src/core/pace.ts";

const STARTED_AT = "2026-12-03T10:00:00.000Z";

function resultWith(questions: readonly ExamItemInput[], minutes = 30): ExamResult {
  return buildExamResult({
    examId: "exam-pace",
    bankId: "concurso-2026",
    profileId: "perfil-pace",
    startedAt: STARTED_AT,
    submittedAt: "2026-12-03T10:30:00.000Z",
    minutes,
    skills: null,
    reportText: "",
    questions,
  });
}

/** A multiple-choice item answered `seconds` after the previous one. */
function item(
  questionId: string,
  seconds: number,
  options: { offsetSeconds: number; ok?: boolean; section?: string; skills?: string[] },
): ExamItemInput {
  return {
    questionId,
    kind: "multiple_choice",
    skills: options.skills ?? ["dhkl-cubic"],
    answer: "A",
    ok: options.ok ?? true,
    answeredAt: new Date(Date.parse(STARTED_AT) + options.offsetSeconds * 1000).toISOString(),
    section: options.section ?? null,
  };
}

describe("S-168 — pace in the simulation", () => {
  it("warns once when the projection passes the remaining time by 10%", () => {
    const ahead = paceNow({ minutes: 30, elapsedMin: 5, answered: 2, total: 10 });
    assert.equal(ahead.perQuestionMin, 2.5, "the pace is elapsed time per answered question");
    assert.equal(ahead.idealMin, 3, "the ideal is total minutes over the question count");
    assert.equal(ahead.warn, false, "eight questions at 2.5 min still fit the 25 minutes left");
    assert.equal(ahead.projectedOverrunMin, 0);

    // One answer at five minutes projects 45 minutes for the nine questions
    // still ahead; with 25 minutes left the overrun is real.
    const behind = paceNow({ minutes: 30, elapsedMin: 5, answered: 1, total: 10 });
    assert.equal(behind.perQuestionMin, 5);
    assert.equal(behind.projectedOverrunMin, 20);
    assert.equal(behind.warn, true);

    // The line is exactly 10%: M = 50 minutes, 5 elapsed, one answered, eleven
    // questions → 50 projected against 45 left, which is 11.1% and warns.
    const justOver = paceNow({ minutes: 50, elapsedMin: 5, answered: 1, total: 11 });
    assert.equal(justOver.warn, true);
    const justUnder = paceNow({ minutes: 50.5, elapsedMin: 5, answered: 1, total: 11 });
    assert.equal(justUnder.warn, false, "a projection inside the 10% slack never warns");

    // The clock keeps the sections already warned; the pure predicate answers
    // once for that section and keeps answering false until the set changes.
    const shown = new Set<string>();
    assert.equal(paceWarningDue(shown, "objetiva", justOver.warn), true);
    shown.add(paceWarningKey("objetiva"));
    assert.equal(paceWarningDue(shown, "objetiva", justOver.warn), false, "the same section never warns twice");
    assert.equal(paceWarningDue(shown, "discursiva", justOver.warn), true, "another section warns on its own");
  });

  it("the ideal pace follows confirmed section weights", () => {
    const result = resultWith([
      item("q-obj-1", 30, { offsetSeconds: 30, section: "objetiva" }),
      item("q-obj-2", 30, { offsetSeconds: 60, section: "objetiva" }),
      item("q-disc-1", 60, { offsetSeconds: 120, section: "discursiva" }),
    ]);

    const weighted = paceReport(result, { objetiva: 1, discursiva: 3 });
    assert.deepEqual(
      weighted.bySection.map((section) => section.section),
      ["objetiva", "discursiva"],
      "the sections keep the order they first appear in",
    );
    assert.deepEqual(
      weighted.bySection.map((section) => section.seconds),
      [60, 60],
    );
    assert.deepEqual(
      weighted.bySection.map((section) => Math.round(section.share * 100)),
      [50, 50],
    );
    assert.deepEqual(
      weighted.bySection.map((section) => section.weightShare),
      [0.25, 0.75],
      "the ideal share is proportional to the confirmed weight, 1:3",
    );

    const unweighted = paceReport(result);
    assert.deepEqual(
      unweighted.bySection.map((section) => section.weightShare),
      [0.5, 0.5],
      "without a confirmed rule every section weighs the same",
    );

    // The live ideal itself stays the spec's simple budget.
    assert.equal(paceNow({ minutes: 30, elapsedMin: 10, answered: 3, total: 10 }).idealMin, 3);
  });

  it("slowest questions and buckets come from stored seconds", () => {
    const result = resultWith([
      item("q-1", 10, { offsetSeconds: 10, ok: true }),
      item("q-2", 20, { offsetSeconds: 30, ok: false }),
      item("q-3", 30, { offsetSeconds: 60, ok: true }),
      item("q-4", 40, { offsetSeconds: 100, ok: false }),
      item("q-5", 50, { offsetSeconds: 150, ok: true }),
      item("q-6", 60, { offsetSeconds: 210, ok: false }),
    ]);
    assert.deepEqual(
      result.items.map((stored) => stored.seconds),
      [10, 20, 30, 40, 50, 60],
      "the fixture's seconds are the ones S-119 stores",
    );

    const report = paceReport(result);
    assert.deepEqual(
      report.slowest.map((slow) => slow.questionId),
      ["q-6", "q-5", "q-4", "q-3", "q-2"],
      "five slowest, by stored seconds",
    );
    assert.deepEqual(
      report.slowest.map((slow) => slow.seconds),
      [60, 50, 40, 30, 20],
    );
    assert.equal(report.slowest[0]?.outcome, "wrong");
    assert.deepEqual(report.slowest[0]?.skills, ["dhkl-cubic"]);

    // Median of [10, 20, 30, 40, 50, 60] is 35.
    assert.deepEqual(
      report.buckets.map((bucket) => [bucket.kind, bucket.n]),
      [
        ["fast", 3],
        ["normal", 0],
        ["slow", 3],
      ],
    );
    assert.equal(report.buckets[0]?.accuracy, 2 / 3, "q-1 and q-3 were right in the fast bucket");
    assert.equal(report.buckets[1]?.accuracy, null, "an empty bucket has no accuracy");
    assert.equal(report.buckets[2]?.accuracy, 1 / 3, "only q-5 was right in the slow bucket");
  });

  it("costliest names the section whose time share most exceeds its weight share", () => {
    const result = resultWith([
      item("q-obj-1", 10, { offsetSeconds: 10, section: "objetiva" }),
      item("q-obj-2", 10, { offsetSeconds: 20, section: "objetiva" }),
      item("q-disc-1", 40, { offsetSeconds: 60, section: "discursiva" }),
      item("q-disc-2", 40, { offsetSeconds: 100, section: "discursiva" }),
    ]);

    const report = paceReport(result, { objetiva: 1, discursiva: 1 });
    assert.equal(report.costliest, "as discursivas levaram 80% do tempo e valem 50%");

    const weighted = paceReport(result, { objetiva: 4, discursiva: 1 });
    assert.equal(
      weighted.costliest,
      "as discursivas levaram 80% do tempo e valem 20%",
      "a heavier objective section leaves the discursive section further over its ideal",
    );

    const balanced = resultWith([
      item("q-obj", 30, { offsetSeconds: 30, section: "objetiva" }),
      item("q-disc", 30, { offsetSeconds: 60, section: "discursiva" }),
    ]);
    assert.equal(paceReport(balanced, { objetiva: 1, discursiva: 1 }).costliest, null, "no section exceeds its share");
  });
});
