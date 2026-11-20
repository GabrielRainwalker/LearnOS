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
import { type Gap, type GapEvent, openGaps } from "../../src/core/gaps.ts";
import { recurring } from "../../src/core/recurrence.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/**
 * Recomputes the open gaps, logs the ones opened since the last event, and
 * returns every open gap. Safe to call on every UI refresh: repeated calls do
 * not duplicate events.
 */
export function syncGaps(rt: LearningOsRuntime, now: Date = new Date()): Gap[] {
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
 * pt-BR reason shared by `/study` and `/next`. It names the skill, the
 * diagnosis, the evidence and the targets that carry the skill; S-73 appends
 * the `/remediate` clause.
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
