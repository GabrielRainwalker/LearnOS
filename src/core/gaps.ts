/**
 * Confirmed gaps (S-72, decision D1).
 *
 * A recurrence (S-70) only becomes a gap for the two diagnoses that a prior
 * model or a missing access explains: `sem_modelo` and `sem_acesso`. The count
 * is already unaided, closed and uncontested; here it additionally needs two
 * attempts from two distinct study sessions. A closed gap reopens only on
 * evidence made after the closing (S-77, decision E1): one slip after
 * remediation is not enough.
 *
 * The block is likewise a relation over `deps` (S-62): the target where the
 * gap was found stays free, and so does every target that does not depend on
 * the targets carrying the skill.
 *
 * Pure: no Pi, no SQLite, no I/O.
 */
import type { Recurrence } from "./recurrence.ts";
import type { Diagnosis, Target } from "./types.ts";

/** Only these two diagnoses confirm a gap; the other two stay hypotheses (D1). */
export const GAP_DIAGNOSES: readonly Diagnosis[] = ["sem_modelo", "sem_acesso"];

export interface Gap {
  skill: string;
  diagnosis: Diagnosis;
  /** Qualifying attempt ids, oldest first. */
  attempts: string[];
  /** Distinct sessions among `attempts`. */
  sessions: number;
  /** Moment the latest qualifying attempt confirmed the gap. */
  openedAt: string;
}

/** Append-only record of every opening and closing of a gap (learner 0006). */
export interface GapEvent {
  at: string;
  kind: "opened" | "closed";
  skill: string;
  diagnosis: Diagnosis;
  reason: "confirmed" | "retest_passed" | "contest_upheld" | "exam_diagnostic";
  attemptIds: string[];
}

/**
 * Structural subset of the catalog set (`src/packs/catalog.ts`). `src/core`
 * imports nothing outside itself, so the catalog is accepted by shape.
 */
export interface CatalogSet {
  readonly targets: readonly Target[];
}

/**
 * D1: from `recurring()`: GAP_DIAGNOSES only and at least two qualifying
 * attempts in at least two distinct sessions. Once a `closed` event exists for
 * the same skill and diagnosis, only the qualifying attempts strictly after it
 * are counted (E1): the evidence that opened the gap cannot reopen it, and one
 * fresh slip does not either.
 *
 * The openedAt is the time of the latest counted attempt: that is the evidence
 * which confirms the gap (an `opened` event records when it was seen). Without
 * a `closed` event every qualifying attempt counts, as before.
 */
export function openGaps(recurrences: readonly Recurrence[], events: readonly GapEvent[]): Gap[] {
  const gaps: Gap[] = [];

  for (const recurrence of recurrences) {
    if (!GAP_DIAGNOSES.includes(recurrence.diagnosis)) continue;

    const closedAt = latestClosedAt(events, recurrence.skill, recurrence.diagnosis);
    const fresh = closedAt === null ? null : recurrence.attemptDetails.filter((detail) => detail.at > closedAt);
    // Strictly after: an event at the same instant is not "after" it.
    const attempts = fresh === null ? [...recurrence.attempts] : fresh.map((detail) => detail.attemptId);
    const sessions = fresh === null ? recurrence.sessions : new Set(fresh.map((detail) => detail.sessionId)).size;
    const openedAt = fresh === null ? recurrence.lastAt : fresh[fresh.length - 1]?.at;

    if (attempts.length < 2) continue;
    if (sessions < 2) continue;
    if (openedAt === undefined) continue;

    gaps.push({
      skill: recurrence.skill,
      diagnosis: recurrence.diagnosis,
      attempts,
      sessions,
      openedAt,
    });
  }

  // S-186 — a diagnosis confirmed or contested in the diagnostic training is a
  // gap of its own: one deliberate decision by the learner, whatever its
  // diagnosis, is enough to open the remediation. It is still one gap per
  // skill+diagnosis, and a later closing event closes it like any other.
  const seen = new Set(gaps.map(gapKey));
  for (const event of events) {
    if (event.reason !== "exam_diagnostic" || event.kind !== "opened") continue;
    if (event.skill.trim() === "") continue;
    const key = `${event.skill}\u0000${event.diagnosis}`;
    if (seen.has(key)) continue;
    const closedAt = latestClosedAt(events, event.skill, event.diagnosis);
    if (closedAt !== null && closedAt >= event.at) continue;
    seen.add(key);
    gaps.push({
      skill: event.skill,
      diagnosis: event.diagnosis,
      attempts: [...event.attemptIds],
      sessions: Math.max(1, new Set(event.attemptIds).size),
      openedAt: event.at,
    });
  }

  return gaps;
}

/**
 * Open gaps (before) that are no longer open when recomputed (after) because a
 * supporting attempt is now contest-upheld (S-74, decision D1). A gap of the
 * same skill and diagnosis that is still open is never reported; neither is a
 * gap the upheld attempt did not support.
 */
export function gapsClosedByContest(before: readonly Gap[], after: readonly Gap[], upheldAttemptId: string): Gap[] {
  const openAfter = new Set(after.map(gapKey));
  return before.filter((gap) => gap.attempts.includes(upheldAttemptId) && !openAfter.has(gapKey(gap)));
}

/** Gap identity: one open gap per skill and diagnosis. */
function gapKey(gap: Gap): string {
  return `${gap.skill}\u0000${gap.diagnosis}`;
}

/**
 * A target is blocked when a target in its `deps` closure (not the target
 * itself) has a skill with an open gap. Returns the gaps that block it, in
 * `gaps` order and without repeats; an empty array means it is free.
 */
export function blockingGaps(target: Target, catalog: CatalogSet, gaps: readonly Gap[]): Gap[] {
  if (gaps.length === 0) return [];

  const byId = new Map(catalog.targets.map((candidate) => [candidate.targetId, candidate]));
  const blocking: Gap[] = [];
  const seen = new Set<string>();

  for (const dependency of dependencyClosure(target, byId)) {
    const skills = new Set(dependency.skills ?? []);
    for (const gap of gaps) {
      if (!skills.has(gap.skill)) continue;
      const key = `${gap.skill}\u0000${gap.diagnosis}`;
      if (seen.has(key)) continue;
      seen.add(key);
      blocking.push(gap);
    }
  }

  return blocking;
}

/** Every transitive dependency, target excluded, cycles tolerated. */
function dependencyClosure(target: Target, byId: ReadonlyMap<string, Target>): Target[] {
  const visited = new Set<string>([target.targetId]);
  const queue = [...(target.deps ?? [])];
  const closure: Target[] = [];

  while (queue.length > 0) {
    const targetId = queue.shift();
    if (targetId === undefined || visited.has(targetId)) continue;
    visited.add(targetId);
    const dependency = byId.get(targetId);
    if (!dependency) continue;
    closure.push(dependency);
    queue.push(...(dependency.deps ?? []));
  }

  return closure;
}

/** Latest `closed` event for the same skill and diagnosis, or null. */
function latestClosedAt(events: readonly GapEvent[], skill: string, diagnosis: Diagnosis): string | null {
  let latest: string | null = null;
  for (const event of events) {
    if (event.kind !== "closed") continue;
    if (event.skill !== skill || event.diagnosis !== diagnosis) continue;
    if (latest === null || event.at > latest) latest = event.at;
  }
  return latest;
}
