/**
 * Later retrievals for fluent targets (docs/architecture/learner-state.md, "Schedule").
 *
 * Intervals are heuristics, not an SRS algorithm: roughly one day, one week and
 * one month (Compasso: "a curva é achatada perto do ótimo"). Three correct
 * retrievals in distinct sessions archive the entry; there is no 1-7-30 formula.
 *
 * Pure functions over `ScheduleEntry`. The harness owns distinct-session policy;
 * this module owns the count, the next due date and archiving.
 */
import type { ScheduleEntry } from "./types.ts";

/** Correct retrievals in distinct sessions needed before the entry is archived. */
export const RETRIEVALS_TO_ARCHIVE = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Heuristic interval before the next retrieval, indexed by retrievals already done. */
const INTERVALS_DAYS: readonly number[] = [1, 7, 30];

/** When the next retrieval is due after `retrievals` correct ones, counted from `now`. */
export function nextDueAt(retrievals: number, now: Date): Date {
  const index = Math.min(Math.max(Math.trunc(retrievals), 0), INTERVALS_DAYS.length - 1);
  const days = INTERVALS_DAYS[index] ?? INTERVALS_DAYS[INTERVALS_DAYS.length - 1]!;
  return new Date(now.getTime() + days * DAY_MS);
}

export interface RetrievalOutcome {
  entry: ScheduleEntry;
  /** True when this retrieval was correct and advanced the count. */
  counted: boolean;
  /** Sitting that produced the record; the harness refuses same-session retrievals first. */
  sessionId: string;
}

/**
 * Apply one retrieval sitting to a schedule entry.
 *
 * - correct: increments `retrievals`; the third distinct one archives the entry.
 * - wrong: keeps the count (a failure never rewinds fluency evidence) and only
 *   postpones the next due date.
 * - archived: no-op.
 *
 * `sessionId` is required so the caller states which sitting produced the record;
 * refusing a retrieval from the session that filled `closed_production` is the
 * controller's responsibility (`Harness.startRetrievalSession`).
 */
export function recordRetrieval(
  entry: ScheduleEntry,
  ok: boolean,
  sessionId: string,
  now: Date = new Date(),
): RetrievalOutcome {
  if (entry.archived) return { entry: { ...entry }, counted: false, sessionId };

  if (!ok) {
    return {
      entry: { ...entry, dueAt: nextDueAt(entry.retrievals, now).toISOString() },
      counted: false,
      sessionId,
    };
  }

  const retrievals = entry.retrievals + 1;
  return {
    entry: {
      ...entry,
      retrievals,
      dueAt: nextDueAt(retrievals, now).toISOString(),
      archived: retrievals >= RETRIEVALS_TO_ARCHIVE,
    },
    counted: true,
    sessionId,
  };
}
