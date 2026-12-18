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

/** S-243 — where a block's Abrir action navigates. */
export type TodayRoute = "estudar" | "revisoes" | "concursos";

/** S-243 — the material reference a plan input may carry for its target. */
export interface TodayMaterialRef {
  sourceId?: string | null | undefined;
  sourceIds?: readonly string[] | undefined;
  target?: TodayTargetRef | undefined;
}

export interface TodayTargetRef {
  sourceIds?: readonly string[] | undefined;
  publicParameters?: Readonly<Record<string, unknown>> | undefined;
}

export interface TodayDueInput extends TodayMaterialRef {
  targetId: string;
  estMin: number;
  /** S-243 — material title + chapter, already resolved by the view. */
  label?: string | undefined;
  title?: string | null | undefined;
  materialTitle?: string | null | undefined;
  chapter?: string | { ord?: number | null; title?: string | null } | null | undefined;
  chapterTitle?: string | null | undefined;
  chapterOrd?: number | null | undefined;
  done?: boolean | undefined;
}

export interface TodayConcursoWeakest extends TodayMaterialRef {
  label: string;
  targetId: string | null;
  done?: boolean | undefined;
}

export interface TodayResumeInput extends TodayMaterialRef {
  targetId: string;
  label: string;
  done?: boolean | undefined;
}

export interface TodayTargetSource {
  targetId: string;
  sourceIds?: readonly string[] | undefined;
  publicParameters?: Readonly<Record<string, unknown>> | undefined;
}

export interface TodayInput {
  date: string;
  minutesAvailable: number;
  due: TodayDueInput[];
  concurso: { profileId: string; weakest: TodayConcursoWeakest } | null;
  resume: TodayResumeInput | null;
  /** Optional lookup so an input may name only the target. */
  targets?: readonly TodayTargetSource[] | undefined;
}

export interface TodayBlock {
  kind: "review" | "concurso" | "continue";
  label: string;
  minutes: number;
  command: string;
  /** S-243 — first `sourceIds` entry of the target, or null. */
  sourceId: string | null;
  /** S-243 — where Abrir navigates for this block. */
  route: TodayRoute;
  done?: boolean | undefined;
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
      label: reviewLabel(item, input.targets),
      minutes,
      command: "/retrieve",
      sourceId: sourceIdOf(item, item.targetId, input.targets),
      route: "revisoes",
      ...(item.done === true ? { done: true } : {}),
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
        sourceId: weakest.targetId === null ? null : sourceIdOf(weakest, weakest.targetId, input.targets),
        route: weakest.targetId === null ? "concursos" : "estudar",
        ...(weakest.done === true ? { done: true } : {}),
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
      sourceId: sourceIdOf(input.resume, input.resume.targetId, input.targets),
      route: "estudar",
      ...(input.resume.done === true ? { done: true } : {}),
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

/** The first non-empty `sourceIds` entry of a plan target, if any. */
function sourceIdOf(
  ref: TodayMaterialRef,
  targetId: string,
  targets: readonly TodayTargetSource[] | undefined,
): string | null {
  const lookup = targets?.find((target) => target.targetId === targetId);
  const lists = [ref.sourceIds, ref.target?.sourceIds, lookup?.sourceIds];
  for (const list of lists) {
    const first = list?.find((id) => typeof id === "string" && id.trim().length > 0);
    if (first !== undefined) return first.trim();
  }
  for (const direct of [ref.sourceId]) {
    if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  }
  for (const parameters of [ref.target?.publicParameters, lookup?.publicParameters]) {
    const sourceId = parameters?.["sourceId"];
    if (typeof sourceId === "string" && sourceId.trim().length > 0) return sourceId.trim();
  }
  return null;
}

function reviewLabel(item: TodayDueInput, targets: readonly TodayTargetSource[] | undefined): string {
  const explicit = nonEmptyText(item.label);
  if (explicit === "Revisão") return explicit;
  const detail = explicit ?? reviewDetail(item, targets);
  return detail === null ? `Revisão · ${item.targetId}` : `Revisão · ${detail}`;
}

function reviewDetail(item: TodayDueInput, targets: readonly TodayTargetSource[] | undefined): string | null {
  const parts: string[] = [];
  const title = nonEmptyText(item.materialTitle) ?? nonEmptyText(item.title);
  if (title !== null) parts.push(title);
  const chapter = chapterText(item);
  if (chapter !== null) parts.push(chapter);
  // A material title may still be known through a target lookup.
  if (parts.length === 0 && targets !== undefined) {
    for (const target of targets) {
      if (target.targetId !== item.targetId) continue;
      const params = target.publicParameters ?? {};
      const fallbackTitle = nonEmptyText(params["title"]);
      if (fallbackTitle !== null) parts.push(fallbackTitle);
      break;
    }
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

function chapterText(item: TodayDueInput): string | null {
  if (typeof item.chapter === "string") {
    const direct = nonEmptyText(item.chapter);
    if (direct !== null) return direct;
  } else if (item.chapter !== null && item.chapter !== undefined && typeof item.chapter === "object") {
    const ord = positiveInteger(item.chapter.ord);
    const title = nonEmptyText(item.chapter.title);
    if (ord !== null) return `Cap. ${ord}${title === null ? "" : ` · ${title}`}`;
    if (title !== null) return title;
  }
  const ord = positiveInteger(item.chapterOrd);
  const title = nonEmptyText(item.chapterTitle);
  if (ord !== null) return `Cap. ${ord}${title === null ? "" : ` · ${title}`}`;
  return title;
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function positiveInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(number) && number >= 1 ? number : null;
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
