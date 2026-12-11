/**
 * S-152 — exam rules, pure side.
 *
 * The rules are confirmed data; `rulesFrom` keeps today's behaviour for every
 * rule a profile did not confirm and `scoreWithRules` applies only what it has.
 * The score is deterministic and always formative, never an official grade.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type ExamAnswer, normalizeChoice, rulesFrom, scoreExam, scoreWithRules } from "../../src/core/exam.ts";

const ANSWERS: readonly ExamAnswer[] = [
  { questionId: "q-1", ok: true },
  { questionId: "q-2", ok: false },
  { questionId: "q-3", ok: null },
  { questionId: "q-4", ok: true },
];

describe("S-152 — exam rules", () => {
  it("without confirmed rules the score equals scoreExam", () => {
    const plain = scoreExam(ANSWERS);
    const scored = scoreWithRules(ANSWERS, {}, rulesFrom([]));

    assert.equal(scored.raw, plain.correct, "the raw count is scoreExam's correct count");
    assert.equal(scored.max, plain.total, "the maximum is scoreExam's total");
    assert.equal(scored.weighted, plain.correct, "without rules the weighted score is the raw count");
    assert.deepEqual(scored.eliminated, [], "no rule means no eliminatory minimum");
    assert.equal(scored.formative, true);

    const defaults = rulesFrom([]);
    assert.equal(defaults.wrongPenalty, 0, "today has no wrong-answer penalty");
    assert.equal(defaults.blankScoresZero, true);
    assert.deepEqual(defaults.sectionWeights, {}, "today every section weighs 1");
    assert.deepEqual(defaults.minimums, [], "today has no eliminatory minimum");
    assert.equal(defaults.optionsPerQuestion, 4);
    assert.equal(defaults.allowNegative, false);
  });

  it("a penalty of 1 makes one wrong answer cancel one right answer", () => {
    const rules = rulesFrom([{ key: "wrongPenalty", value: 1 }]);
    const scored = scoreWithRules(
      [
        { questionId: "q-1", ok: true },
        { questionId: "q-2", ok: true },
        { questionId: "q-3", ok: false },
      ],
      {},
      rules,
    );

    assert.equal(scored.raw, 2, "the raw count ignores the penalty");
    assert.equal(scored.weighted, 1, "one wrong cancels one right");
    assert.equal(scored.max, 3);
  });

  it("section weights change the weighted score but not the raw count", () => {
    const rules = rulesFrom([{ key: "sectionWeights", value: { objetivas: 2, discursivas: 3 } }]);
    const sectionOf = {
      "q-obj-1": "objetivas",
      "q-obj-2": "objetivas",
      "q-disc-1": "discursivas",
      "q-disc-2": "discursivas",
    };
    const answers: readonly ExamAnswer[] = [
      { questionId: "q-obj-1", ok: true },
      { questionId: "q-obj-2", ok: true },
      { questionId: "q-disc-1", ok: true },
      { questionId: "q-disc-2", ok: false },
    ];

    const scored = scoreWithRules(answers, sectionOf, rules);
    assert.equal(scored.raw, 3, "three correct answers, whatever the weights");
    assert.equal(scored.weighted, 2 * 2 + 3 * 1, "section weights multiply the section's balance");
    assert.equal(scored.max, 2 * 2 + 3 * 2);
    assert.deepEqual(scored.eliminated, []);
  });

  it("an eliminatory minimum is reported when not reached", () => {
    const rules = rulesFrom([
      {
        key: "minimums",
        value: [
          { sectionId: "objetivas", minFraction: 0.6 },
          { sectionId: "discursivas", minFraction: 0.5 },
          { sectionId: "total", minFraction: 0.75 },
        ],
      },
    ]);
    const sectionOf = {
      "q-obj-1": "objetivas",
      "q-obj-2": "objetivas",
      "q-disc-1": "discursivas",
      "q-disc-2": "discursivas",
    };
    const answers: readonly ExamAnswer[] = [
      { questionId: "q-obj-1", ok: true },
      { questionId: "q-obj-2", ok: false },
      { questionId: "q-disc-1", ok: true },
      { questionId: "q-disc-2", ok: false },
    ];

    const scored = scoreWithRules(answers, sectionOf, rules);
    assert.deepEqual(
      scored.eliminated,
      [
        { sectionId: "objetivas", got: 0.5, min: 0.6 },
        { sectionId: "total", got: 0.5, min: 0.75 },
      ],
      "only the minimums that were not reached are reported; 0.5 of 0.5 is reached",
    );
  });

  it("true_false answers normalize C and E", () => {
    assert.equal(normalizeChoice("C", 2, "true_false"), "C");
    assert.equal(normalizeChoice("e", 2, "true_false"), "E");
    assert.equal(normalizeChoice("(C)", 2, "true_false"), "C");
    assert.equal(normalizeChoice("certo", 2, "true_false"), "C");
    assert.equal(normalizeChoice("Errado", 2, "true_false"), "E");
    assert.equal(normalizeChoice("A", 2, "true_false"), null, "A is not an answer to certo/errado");
    assert.equal(normalizeChoice("C", 2), null, "a two-option multiple choice still ends at B");
  });

  it("a negative section score clamps to zero unless allowNegative is confirmed", () => {
    const sectionOf = { "q-1": "unica", "q-2": "unica", "q-3": "unica" };
    const answers: readonly ExamAnswer[] = [
      { questionId: "q-1", ok: true },
      { questionId: "q-2", ok: false },
      { questionId: "q-3", ok: false },
    ];

    const clamped = scoreWithRules(answers, sectionOf, rulesFrom([{ key: "wrongPenalty", value: 1 }]));
    assert.equal(clamped.raw, 1);
    assert.equal(clamped.weighted, 0, "1 right − 2 wrong would be −1, so the section clamps to 0");

    const allowed = scoreWithRules(
      answers,
      sectionOf,
      rulesFrom([
        { key: "wrongPenalty", value: 1 },
        { key: "allowNegative", value: true },
      ]),
    );
    assert.equal(allowed.raw, 1);
    assert.equal(allowed.weighted, -1, "a confirmed allowNegative rule keeps the negative balance");
  });
});
