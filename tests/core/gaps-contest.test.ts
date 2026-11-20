/**
 * S-74 — an upheld contest re-evaluates a gap (D1), pure.
 *
 * `recurring` already excludes an attempt whose contest was upheld (S-70).
 * These tests replay that exclusion and check which open gaps the recomputed
 * set no longer contains: the gap closes only when a supporting attempt leaves
 * and the remaining count falls below D1.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gapsClosedByContest, openGaps } from "../../src/core/gaps.ts";
import { type RecurrenceAttempt, recurring } from "../../src/core/recurrence.ts";

const SKILL = "dhkl-cubic";

function attempt(attemptId: string, sessionId: string, at: string): RecurrenceAttempt {
  return {
    attemptId,
    sessionId,
    targetId: "ponder-bragg-2theta",
    skills: [SKILL],
    diagnosis: "sem_modelo",
    unaided: true,
    contestedUpheld: false,
    at,
  };
}

/** The open set before the decision and after `upheldAttemptId` counted no more. */
function reEvaluate(
  attempts: readonly RecurrenceAttempt[],
  upheldAttemptId: string,
): { before: ReturnType<typeof openGaps>; after: ReturnType<typeof openGaps> } {
  const before = openGaps(recurring(attempts), []);
  const afterAttempts = attempts.map((candidate) =>
    candidate.attemptId === upheldAttemptId ? { ...candidate, contestedUpheld: true } : candidate,
  );
  return { before, after: openGaps(recurring(afterAttempts), []) };
}

describe("S-74 — gap re-evaluation after an upheld contest", () => {
  it("upholding one of two supporting attempts closes the gap", () => {
    const attempts = [
      attempt("a-1", "s-1", "2026-11-19T10:00:00.000Z"),
      attempt("a-2", "s-2", "2026-11-19T11:00:00.000Z"),
    ];
    const { before, after } = reEvaluate(attempts, "a-1");

    assert.equal(before.length, 1, "two attempts in two sessions open the gap");
    assert.deepEqual(before[0]?.attempts, ["a-1", "a-2"]);
    assert.deepEqual(after, [], "one attempt in one session is below D1");

    const closed = gapsClosedByContest(before, after, "a-1");
    assert.deepEqual(closed, before, "the gap that lost a supporting attempt is reported closed");
    assert.deepEqual(closed[0]?.attempts, ["a-1", "a-2"], "the closing keeps the evidence");

    assert.deepEqual(
      gapsClosedByContest(before, after, "other-attempt"),
      [],
      "an attempt that did not support the gap closes nothing",
    );
    assert.deepEqual(gapsClosedByContest(before, before, "a-1"), [], "a gap still open is not closed");
  });

  it("upholding one of three supporting attempts leaves the gap open", () => {
    const attempts = [
      attempt("a-1", "s-1", "2026-11-19T10:00:00.000Z"),
      attempt("a-2", "s-2", "2026-11-19T11:00:00.000Z"),
      attempt("a-3", "s-3", "2026-11-19T12:00:00.000Z"),
    ];
    const { before, after } = reEvaluate(attempts, "a-1");

    assert.equal(before.length, 1);
    assert.equal(after.length, 1, "two attempts in two sessions still meet D1");
    assert.deepEqual(after[0]?.attempts, ["a-2", "a-3"], "the upheld attempt leaves the count");

    assert.deepEqual(gapsClosedByContest(before, after, "a-1"), [], "the gap stays open");
  });
});
