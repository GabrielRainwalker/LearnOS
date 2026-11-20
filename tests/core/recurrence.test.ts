/**
 * S-70 — recurring diagnoses per skill are a count over closed, unaided
 * attempts, presented as revisable hypotheses. The count is pure: the store
 * supplies the attempts and a later contest can remove one from the count.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type RecurrenceAttempt, recurring } from "../../src/core/recurrence.ts";
import type { Diagnosis } from "../../src/core/types.ts";

function attempt(
  attemptId: string,
  options: {
    sessionId?: string;
    skills?: readonly string[];
    diagnosis?: Diagnosis | null;
    unaided?: boolean;
    contestedUpheld?: boolean;
    at?: string;
  } = {},
): RecurrenceAttempt {
  return {
    attemptId,
    sessionId: options.sessionId ?? "s-1",
    targetId: "ponder-bragg-2theta",
    skills: options.skills ?? ["dhkl-cubic"],
    diagnosis: options.diagnosis === undefined ? "sem_modelo" : options.diagnosis,
    unaided: options.unaided ?? true,
    contestedUpheld: options.contestedUpheld ?? false,
    at: options.at ?? "2026-11-19T12:00:00.000Z",
  };
}

describe("S-70 recurrence", () => {
  it("counts a diagnosis once per qualifying attempt for every skill of the target", () => {
    const recurrences = recurring([
      attempt("a-1", {
        skills: ["dhkl-cubic", "bragg-law"],
        diagnosis: "sem_modelo",
        at: "2026-11-19T12:00:00.000Z",
      }),
      attempt("a-2", {
        skills: ["dhkl-cubic", "bragg-law"],
        diagnosis: "sem_modelo",
        at: "2026-11-19T13:00:00.000Z",
      }),
    ]);

    assert.equal(recurrences.length, 2, "one recurrence per skill, not per attempt");
    for (const recurrence of recurrences) {
      assert.equal(recurrence.diagnosis, "sem_modelo");
      assert.deepEqual(recurrence.attempts, ["a-1", "a-2"], "every qualifying attempt counts for the skill");
    }
    assert.deepEqual(recurrences.map((entry) => entry.skill).sort(), ["bragg-law", "dhkl-cubic"]);

    // A repeated skill inside one target is still one count for that skill.
    const repeated = recurring([attempt("a-3", { skills: ["two-theta", "two-theta"] })]);
    assert.equal(repeated.length, 1);
    assert.deepEqual(repeated[0]?.attempts, ["a-3"]);
  });

  it("aided, tainted and contest-upheld attempts never count", () => {
    const recurrences = recurring([
      attempt("aided", { unaided: false }),
      attempt("tainted", { unaided: false }),
      attempt("contested", { contestedUpheld: true }),
      attempt("no-diagnosis", { diagnosis: null }),
      attempt("control", { at: "2026-11-19T14:00:00.000Z" }),
    ]);

    assert.equal(recurrences.length, 1, "only the unaided, closed, uncontested attempt counts");
    assert.deepEqual(recurrences[0]?.attempts, ["control"]);
  });

  it("sessions counts distinct study sessions, not attempts", () => {
    const recurrences = recurring([
      attempt("a-1", { sessionId: "s-1", at: "2026-11-19T10:00:00.000Z" }),
      attempt("a-2", { sessionId: "s-1", at: "2026-11-19T11:00:00.000Z" }),
      attempt("a-3", { sessionId: "s-2", at: "2026-11-19T12:00:00.000Z" }),
      attempt("b-1", {
        sessionId: "s-3",
        skills: ["bragg-law"],
        diagnosis: "sem_execucao",
        at: "2026-11-19T13:00:00.000Z",
      }),
      attempt("b-2", {
        sessionId: "s-4",
        skills: ["bragg-law"],
        diagnosis: "sem_execucao",
        at: "2026-11-19T14:00:00.000Z",
      }),
    ]);

    const first = recurrences[0];
    assert.ok(first);
    assert.equal(first.skill, "dhkl-cubic");
    assert.equal(first.attempts.length, 3, "every qualifying attempt is evidence");
    assert.equal(first.sessions, 2, "two distinct sessions, not three attempts");
    assert.deepEqual(first.attempts, ["a-1", "a-2", "a-3"], "attempts are listed oldest first");
    assert.equal(first.lastAt, "2026-11-19T12:00:00.000Z");
    assert.deepEqual(
      recurrences.map((entry) => entry.skill),
      ["dhkl-cubic", "bragg-law"],
      "more attempts first, then the most recent",
    );
  });
});
