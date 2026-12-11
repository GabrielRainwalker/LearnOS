/**
 * S-147 — today's plan, as a pure display heuristic.
 *
 * The Início area and `/hoje` show the same plan: due retrievals first, then
 * the active concurso's weakest object, then "continuar de onde parou". The
 * function only decides how the minutes the learner offered are spent; it
 * reads no store, writes nothing and never changes a schedule entry. The
 * 5-minute retrieval estimate is a display heuristic, not a schedule rule.
 */
import { objectiveMet } from "./policy.ts";
import { type Routine, type RoutineException, type Slot, slotsOn, type Weekday } from "./routine.ts";
import type { SlotKind, Target } from "./types.ts";

export interface TodayInput {
  date: string;
  minutesAvailable: number;
  due: { targetId: string; estMin: number }[];
  concurso: { profileId: string; weakest: { label: string; targetId: string | null } } | null;
  resume: { targetId: string; label: string } | null;
}

export interface TodayBlock {
  kind: "review" | "concurso" | "continue";
  label: string;
  minutes: number;
  command: string;
}

/** A due retrieval is estimated at 5 minutes; the schedule itself is untouched. */
export const DUE_RETRIEVAL_MINUTES = 5;

/** A single concurso block is capped when there is still something to continue. */
export const CONCURSO_BLOCK_MINUTES = 40;

/**
 * Fills `minutesAvailable` in order review → concurso → continue; never plans
 * more minutes than available; 0 minutes → [].
 *
 * The concurso block is capped at 40 minutes when a continuation exists, so a
 * long offer also reaches "continuar de onde parou"; without a continuation the
 * weakest object takes whatever remains.
 */
export function planToday(input: TodayInput): TodayBlock[] {
  let remaining = wholeMinutes(input.minutesAvailable);
  if (remaining <= 0) return [];

  const blocks: TodayBlock[] = [];

  for (const item of input.due) {
    if (remaining <= 0) break;
    const estimate = wholeMinutes(item.estMin);
    if (estimate <= 0) continue;
    const minutes = Math.min(estimate, remaining);
    blocks.push({
      kind: "review",
      label: `Revisão · ${item.targetId}`,
      minutes,
      command: "/retrieve",
    });
    remaining -= minutes;
  }

  if (remaining > 0 && input.concurso !== null) {
    const minutes =
      input.resume === null ? remaining : Math.min(remaining, Math.max(1, wholeMinutes(CONCURSO_BLOCK_MINUTES)));
    if (minutes > 0) {
      const weakest = input.concurso.weakest;
      blocks.push({
        kind: "concurso",
        label: `Concurso · ${weakest.label}`,
        minutes,
        command:
          weakest.targetId === null ? `/concurso show ${input.concurso.profileId}` : `/study ${weakest.targetId}`,
      });
      remaining -= minutes;
    }
  }

  if (remaining > 0 && input.resume !== null) {
    blocks.push({
      kind: "continue",
      label: `Continuar · ${input.resume.label}`,
      minutes: remaining,
      command: `/study ${input.resume.targetId}`,
    });
  }

  return blocks;
}

/** The minutes a set of routine slots offers; a break inside a slot is not study time. */
export function slotsMinutes(slots: readonly Slot[]): number {
  let total = 0;
  for (const slot of slots) {
    const start = clockMinutes(slot.start);
    const end = clockMinutes(slot.end);
    if (start === null || end === null || end <= start) continue;
    total += Math.max(0, end - start - (slot.breakMinutes ?? 0));
  }
  return total;
}

/** One day of the week strip: its slots in minutes and whether an exception applies. */
export interface WeekDay {
  date: string;
  weekday: Weekday;
  minutes: number;
  exception: boolean;
}

/** The next `days` local dates from `fromDate`, with their routine minutes. */
export function weekStrip(
  routine: Routine,
  exceptions: readonly RoutineException[],
  fromDate: string,
  days = 7,
): WeekDay[] {
  if (!Number.isInteger(days) || days <= 0) return [];
  const strip: WeekDay[] = [];
  let date = fromDate;
  for (let index = 0; index < days; index += 1) {
    const slots = slotsOn(routine, exceptions, date);
    strip.push({
      date,
      weekday: weekdayOf(date),
      minutes: slotsMinutes(slots),
      exception: exceptions.some((entry) => entry.date === date),
    });
    date = addDays(date, 1);
  }
  return strip;
}

/** One knowledge object of an edital, as the concurso card sees it. */
export interface KnowledgeObject {
  skill: string;
  label: string;
}

/** What the catalog knows about one target, reduced to "is this object met?". */
export interface KnowledgeTarget {
  targetId: string;
  skills: readonly string[];
  met: boolean;
}

export interface KnowledgeWeakness {
  label: string;
  targetId: string | null;
  accuracy: number;
}

export interface ConcursoProgress {
  studied: number;
  total: number;
  percent: number;
  weakest: KnowledgeWeakness | null;
}

/**
 * How much of an edital is studied, and which object is weakest. An object is
 * "studied" when every catalog target that names its skill is met; its accuracy
 * is the fraction of those targets met. Objects with no catalog target count as
 * the weakest evidence — the page never invents progress.
 */
export function knowledgeProgress(
  objects: readonly KnowledgeObject[],
  targets: readonly KnowledgeTarget[],
): ConcursoProgress {
  const scored = objects.map((object) => {
    const matching = targets.filter((target) => target.skills.includes(object.skill));
    const met = matching.filter((target) => target.met).length;
    return {
      label: object.label,
      targetId: matching.find((target) => !target.met)?.targetId ?? matching[0]?.targetId ?? null,
      accuracy: matching.length === 0 ? 0 : met / matching.length,
      studied: matching.length > 0 && met === matching.length,
    };
  });

  const total = scored.length;
  const studied = scored.filter((entry) => entry.studied).length;
  const weakest = [...scored].sort(
    (left, right) => left.accuracy - right.accuracy || compareText(left.label, right.label),
  )[0];

  return {
    studied,
    total,
    percent: total === 0 ? 0 : studied / total,
    weakest:
      weakest === undefined ? null : { label: weakest.label, targetId: weakest.targetId, accuracy: weakest.accuracy },
  };
}

/**
 * The first target the learner has not met yet, preferring the targets of the
 * most recently touched exercises. This is "continuar de onde parou": a close,
 * deterministic guess, never a mastery decision.
 */
export function continueTarget(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  recentTargetIds: readonly string[] = [],
): Target | null {
  const byId = new Map(targets.map((target) => [target.targetId, target]));
  const ordered: Target[] = [];
  const seen = new Set<string>();

  for (const targetId of recentTargetIds) {
    const target = byId.get(targetId);
    if (target !== undefined && !seen.has(targetId)) {
      ordered.push(target);
      seen.add(targetId);
    }
  }
  for (const target of targets) {
    if (!seen.has(target.targetId)) {
      ordered.push(target);
      seen.add(target.targetId);
    }
  }

  for (const target of ordered) {
    const slots = filled.get(target.targetId) ?? [];
    if (
      !objectiveMet(
        target,
        slots.map((slot) => ({ slot })),
      )
    )
      return target;
  }
  return null;
}

function wholeMinutes(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function clockMinutes(clock: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function weekdayOf(date: string): Weekday {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1)).getUTCDay() as Weekday;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) + days * 24 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
