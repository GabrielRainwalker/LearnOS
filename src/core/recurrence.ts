/**
 * Recurring diagnoses per skill (S-70).
 *
 * A pattern is a count over stored attempts, never a label: the same attempt
 * counts for every skill of its target, so the result is evidence the learner
 * and the tutor can revise (a later contest removes the attempt from the
 * count). Pure in-memory logic; the store supplies the closed attempts.
 */
import type { Diagnosis } from "./types.ts";

/** One attempt the store judged closed, with the skills of its target. */
export interface RecurrenceAttempt {
  attemptId: string;
  sessionId: string;
  targetId: string;
  skills: readonly string[];
  diagnosis: Diagnosis | null;
  /** Hint level unaided, item untainted and phase closed (S-70; invariant 1). */
  unaided: boolean;
  /** A contest against this attempt was upheld (S-08, decision D1). */
  contestedUpheld: boolean;
  at: string;
}

/** Per-attempt time and session, so a closed gap can require fresh evidence (S-77). */
export interface RecurrenceAttemptDetail {
  attemptId: string;
  sessionId: string;
  at: string;
}

/** A hypothesis: the same diagnosis recurring on one skill. */
export interface Recurrence {
  skill: string;
  diagnosis: Diagnosis;
  /** Qualifying attempt ids, oldest first. */
  attempts: string[];
  /** Distinct sessionIds among `attempts`. */
  sessions: number;
  lastAt: string;
  /** The same attempts with their time and session, oldest first. */
  attemptDetails: RecurrenceAttemptDetail[];
}

interface Group {
  skill: string;
  diagnosis: Diagnosis;
  attempts: RecurrenceAttempt[];
}

/**
 * Qualifying = unaided, closed, diagnosis not null, not upheld by a contest.
 * One attempt counts for every skill of its target. Sorted by the number of
 * attempts (descending), then by the most recent attempt (descending).
 */
export function recurring(attempts: readonly RecurrenceAttempt[]): Recurrence[] {
  const groups = new Map<string, Group>();

  for (const attempt of attempts) {
    if (!attempt.unaided || attempt.diagnosis === null || attempt.contestedUpheld) continue;
    // A target may not repeat a skill, but the count must not double if it did.
    for (const skill of new Set(attempt.skills)) {
      const key = `${skill}\u0000${attempt.diagnosis}`;
      const group = groups.get(key);
      if (group) group.attempts.push(attempt);
      else groups.set(key, { skill, diagnosis: attempt.diagnosis, attempts: [attempt] });
    }
  }

  const recurrences: Recurrence[] = [];
  for (const group of groups.values()) {
    const ordered = [...group.attempts].sort((left, right) => compareIso(left.at, right.at));
    const last = ordered[ordered.length - 1];
    if (!last) continue;
    recurrences.push({
      skill: group.skill,
      diagnosis: group.diagnosis,
      attempts: ordered.map((attempt) => attempt.attemptId),
      sessions: new Set(ordered.map((attempt) => attempt.sessionId)).size,
      lastAt: last.at,
      attemptDetails: ordered.map((attempt) => ({
        attemptId: attempt.attemptId,
        sessionId: attempt.sessionId,
        at: attempt.at,
      })),
    });
  }

  return recurrences.sort(
    (left, right) => right.attempts.length - left.attempts.length || compareIso(right.lastAt, left.lastAt),
  );
}

/** ISO-8601 UTC strings order as text; no locale-dependent comparison. */
function compareIso(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
