/**
 * Gap synchronisation (S-72).
 *
 * The pure rule lives in `src/core/gaps.ts`. This module is the only writer of
 * `gap_events`: after every recorded attempt and at extension start it
 * recomputes the open gaps and appends an `opened`/`confirmed` event for each
 * one that is newly open. It never appends `closed`: closing belongs to the
 * retest (S-73) and to the upheld contest (S-74).
 *
 * Append is idempotent: once the last event of a skill+diagnosis is `opened`,
 * a recomputation adds nothing.
 */
import { type Gap, type GapEvent, gapsClosedByContest, openGaps } from "../../src/core/gaps.ts";
import { recurring } from "../../src/core/recurrence.ts";
import { retestPassed } from "../../src/core/remediation.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** A gap the upheld contest re-evaluated, with the qualifying attempts left. */
export interface ContestGapReview {
  gap: Gap;
  remaining: number;
}

/** The effect of an upheld contest on the open gaps (S-74). */
export interface ContestGapEffect {
  /** Gaps the contest closed: the count fell below D1. */
  closed: ContestGapReview[];
  /** Gaps that keep the upheld attempt's skill open: the count still meets D1. */
  stillOpen: ContestGapReview[];
}

/** A remediation retest that just closed its gap. */
export interface ClosedRetest {
  remediationId: string;
  skill: string;
  /** The unaided attempt behind the derived target's `closed_production` slot. */
  attemptId: string;
}

/**
 * Recomputes the open gaps, logs the ones opened since the last event, and
 * returns every open gap. Safe to call on every UI refresh: repeated calls do
 * not duplicate events.
 */
export function syncGaps(rt: LearningOsRuntime, now: Date = new Date()): Gap[] {
  // A passed retest closes its gap before the open set is recomputed, so the
  // same refresh already lifts the block (S-73).
  closePassedRemediations(rt, now);

  const events = rt.store.listGapEvents();
  const gaps = openGaps(recurring(rt.store.closedAttemptsForRecurrence()), events);
  const at = now.toISOString();

  for (const gap of gaps) {
    if (lastEventKind(events, gap.skill, gap.diagnosis) === "opened") continue;
    rt.store.appendGapEvent({
      at,
      kind: "opened",
      skill: gap.skill,
      diagnosis: gap.diagnosis,
      reason: "confirmed",
      attemptIds: [...gap.attempts],
    });
  }

  return gaps;
}

/**
 * Re-evaluates the gaps after an upheld contest (S-74). `before` is the open
 * set taken just before the decision. The contested attempt already left the
 * count — `recurring` excludes a contest-upheld attempt, and a diagnosis
 * contest cleared its diagnosis — so the `openGaps` recomputed here is the
 * "after" set. Every gap that lost a supporting attempt and fell below D1 gets
 * one `closed`/`contest_upheld` event; nothing is removed or rewritten.
 */
export function syncGapsAfterContest(
  rt: LearningOsRuntime,
  before: readonly Gap[],
  upheldAttemptId: string,
  now: Date = new Date(),
): ContestGapEffect {
  const recurrences = recurring(rt.store.closedAttemptsForRecurrence());
  const events = rt.store.listGapEvents();
  const after = openGaps(recurrences, events);
  const closed = gapsClosedByContest(before, after, upheldAttemptId);
  const afterByKey = new Map(after.map((gap) => [gapKey(gap), gap]));
  const remainingByKey = new Map(
    recurrences.map((recurrence) => [keyOf(recurrence.skill, recurrence.diagnosis), recurrence.attempts.length]),
  );

  const at = now.toISOString();
  for (const gap of closed) {
    rt.store.appendGapEvent({
      at,
      kind: "closed",
      skill: gap.skill,
      diagnosis: gap.diagnosis,
      reason: "contest_upheld",
      attemptIds: [upheldAttemptId],
    });
  }

  const closedKeys = new Set(closed.map(gapKey));
  const effect: ContestGapEffect = { closed: [], stillOpen: [] };
  for (const gap of before) {
    if (!gap.attempts.includes(upheldAttemptId)) continue;
    const key = gapKey(gap);
    if (closedKeys.has(key)) {
      effect.closed.push({ gap, remaining: remainingByKey.get(key) ?? 0 });
      continue;
    }
    const stillOpen = afterByKey.get(key);
    if (stillOpen) effect.stillOpen.push({ gap, remaining: stillOpen.attempts.length });
  }
  return effect;
}

/** Gap identity: one open gap per skill and diagnosis. */
function gapKey(gap: Gap): string {
  return keyOf(gap.skill, gap.diagnosis);
}

function keyOf(skill: string, diagnosis: Gap["diagnosis"]): string {
  return `${skill}\u0000${diagnosis}`;
}

/**
 * Closes every open remediation whose derived session filled
 * `closed_production` (S-73): the remediation becomes `passed`, a
 * `closed`/`retest_passed` event records the retest attempt, and the learner
 * sees one line. Attempts and earlier gap events are never removed. Idempotent:
 * a remediation is closed once, and repeated syncs append nothing.
 */
export function closePassedRemediations(rt: LearningOsRuntime, now: Date = new Date()): ClosedRetest[] {
  const closed: ClosedRetest[] = [];
  const at = now.toISOString();

  for (const remediation of rt.store.listRemediations()) {
    if (remediation.status !== "open") continue;
    const state = rt.store.load(remediation.sessionId);
    if (!state) continue;
    const filled = state.slots.map((slot) => slot.slot);
    if (!retestPassed(filled)) continue;
    const retest = state.slots.find((slot) => slot.slot === "closed_production");
    if (!retest) continue;

    rt.store.markRemediationPassed(remediation.remediationId, at);
    rt.store.appendGapEvent({
      at,
      kind: "closed",
      skill: remediation.skill,
      diagnosis: remediation.diagnosis,
      reason: "retest_passed",
      attemptIds: [retest.attemptId],
    });
    closed.push({
      remediationId: remediation.remediationId,
      skill: remediation.skill,
      attemptId: retest.attemptId,
    });
  }

  for (const entry of closed) {
    // The widget's persistent line comes from the open-gap list; this message
    // makes the closing visible in the same refresh.
    rt.pi.sendMessage(
      {
        customType: "learning-os-remediation",
        content: `lacuna em ${entry.skill} fechada pelo reteste`,
        display: true,
      },
      { triggerTurn: false },
    );
  }

  return closed;
}

/**
 * pt-BR reason shared by `/study` and `/next`. It names the skill, the
 * diagnosis, the evidence and the targets that carry the skill.
 */
export function blockedReason(gap: Gap, catalog: CatalogSet): string {
  const carriers = catalog.targets
    .filter((target) => target.skills?.includes(gap.skill) ?? false)
    .map((target) => target.targetId);
  const where = carriers.length > 0 ? carriers.join(", ") : "um alvo que exercita a habilidade";
  return (
    `falta consolidar ${gap.skill} (${gap.diagnosis}, ` +
    `${gap.attempts.length} tentativas em ${gap.sessions} sessões). Estude ${where}`
  );
}

function lastEventKind(
  events: readonly GapEvent[],
  skill: string,
  diagnosis: GapEvent["diagnosis"],
): GapEvent["kind"] | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event && event.skill === skill && event.diagnosis === diagnosis) return event.kind;
  }
  return null;
}
