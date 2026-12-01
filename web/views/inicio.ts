/**
 * S-147 — the `inicio` view: today's plan, the active concurso, where the
 * learner stopped and the week strip.
 *
 * Read-only, like every view: the caller owns the read-only databases and this
 * builder opens no handle. The plan itself is the pure `planToday`; the minutes
 * available are the sum of today's S-94 routine slots. The greeting and the
 * week are display text — no pedagogical state changes here.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { ExamProfile } from "../../src/core/exam.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import { type Routine, type RoutineException, type Slot, slotsOn, type Weekday } from "../../src/core/routine.ts";
import {
  continueTarget,
  DUE_RETRIEVAL_MINUTES,
  knowledgeProgress,
  planToday,
  slotsMinutes,
  type TodayBlock,
  type WeekDay,
  weekStrip,
} from "../../src/core/today.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";
import { dayKey } from "../../src/core/usage.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";

import type { ViewAction } from "./index.ts";

type Row = Record<string, SQLOutputValue>;

export interface InicioRoutineLine {
  timeZone: string;
  minutes: number;
  slots: Slot[];
  exception: boolean;
  label: string;
}

export interface InicioWeakestLine {
  label: string;
  targetId: string | null;
  percent: number;
}

export interface InicioConcursoLine {
  profileId: string;
  title: string;
  studied: number;
  total: number;
  percent: number;
  weakest: InicioWeakestLine;
  actions: ViewAction[];
}

export interface InicioResumeLine {
  targetId: string;
  label: string;
  missing: string[];
  command: string;
}

export interface InicioWeekLine extends WeekDay {
  label: string;
  note: string | null;
}

export interface InicioView {
  area: "inicio";
  date: string;
  dateLabel: string;
  greeting: string;
  routine: InicioRoutineLine | null;
  plan: TodayBlock[];
  plannedMinutes: number;
  minutesAvailable: number;
  concurso: InicioConcursoLine | null;
  resume: InicioResumeLine | null;
  week: InicioWeekLine[];
  actions: ViewAction[];
}

const WEEK_SHORT: Readonly<Record<Weekday, string>> = {
  0: "dom",
  1: "seg",
  2: "ter",
  3: "qua",
  4: "qui",
  5: "sex",
  6: "sáb",
};

const SLOT_LABEL: Readonly<Record<SlotKind, string>> = {
  closed_production: "produção fechada",
  distinction: "distinção",
  new_item_execution: "execução em item novo",
  unlabelled_selection: "seleção sem rótulo",
  later_retrieval: "recuperação em outra sessão",
};

/** Builds `inicio` from the profile's read-only databases and the catalog. */
export function inicioView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  now: Date,
  timeZone: string,
): InicioView {
  const routine = readRoutine(learner);
  const exceptions = readExceptions(learner);
  const zone = routine?.timeZone ?? timeZone;
  const date = dayKey(now.toISOString(), zone);
  const emptyRoutine: Routine = { week: {}, timeZone: zone };
  const todaySlots = slotsOn(routine ?? emptyRoutine, exceptions, date);
  const minutesAvailable = slotsMinutes(todaySlots);

  const filled = filledSlots(learner);
  const knowledgeTargets = catalog.targets.map((target) => ({
    targetId: target.targetId,
    skills: target.skills ?? [],
    met: objectiveMet(
      target,
      (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
    ),
  }));

  const profile = evidence === null ? null : (readProfiles(evidence)[0] ?? null);
  const progress = profile === null ? null : knowledgeProgress(profile.knowledge, knowledgeTargets);
  const resumeTarget = continueTarget(catalog.targets, filled, recentTargetIds(learner));

  const concurso: InicioConcursoLine | null =
    profile === null
      ? null
      : {
          profileId: profile.profileId,
          title: profile.title,
          studied: progress?.studied ?? 0,
          total: progress?.total ?? profile.knowledge.length,
          percent: progress?.percent ?? 0,
          weakest: {
            label: progress?.weakest?.label ?? profile.title,
            targetId: progress?.weakest?.targetId ?? null,
            percent: progress?.weakest?.accuracy ?? 0,
          },
          actions: [
            ...(progress?.weakest?.targetId === null || progress?.weakest?.targetId === undefined
              ? []
              : [{ label: "estudar o mais fraco", command: `/study ${progress.weakest.targetId}` }]),
            { label: "edital", command: `/concurso show ${profile.profileId}` },
          ],
        };

  const resume: InicioResumeLine | null =
    resumeTarget === null
      ? null
      : {
          targetId: resumeTarget.targetId,
          label: resumeTarget.statement,
          missing: resumeTarget.requiredSlots
            .filter((slot) => !(filled.get(resumeTarget.targetId) ?? []).includes(slot))
            .map((slot) => SLOT_LABEL[slot]),
          command: `/study ${resumeTarget.targetId}`,
        };

  const plan = planToday({
    date,
    minutesAvailable,
    due: dueRetrievals(learner, now),
    concurso:
      profile === null
        ? null
        : {
            profileId: profile.profileId,
            weakest: {
              label: progress?.weakest?.label ?? profile.title,
              targetId: progress?.weakest?.targetId ?? null,
            },
          },
    resume: resumeTarget === null ? null : { targetId: resumeTarget.targetId, label: resumeTarget.statement },
  });

  const week = weekStrip(routine ?? emptyRoutine, exceptions, date, 7).map(
    (day): InicioWeekLine => ({
      ...day,
      label: WEEK_SHORT[day.weekday],
      note: day.exception ? (day.minutes === 0 ? "sem estudo" : "exceção") : null,
    }),
  );

  return {
    area: "inicio",
    date,
    dateLabel: dateLabel(now, zone),
    greeting: greeting(now, zone),
    routine:
      routine === null
        ? null
        : {
            timeZone: zone,
            minutes: minutesAvailable,
            slots: todaySlots,
            exception: exceptions.some((entry) => entry.date === date),
            label: formatSlots(todaySlots),
          },
    plan,
    plannedMinutes: plan.reduce((total, block) => total + block.minutes, 0),
    minutesAvailable,
    concurso,
    resume,
    week,
    actions: [
      { label: "revisões", command: "/progress" },
      { label: "rotina", command: "/routine" },
    ],
  };
}

/** Mirrors `getRoutine`: the single JSON row, or null when none was set. */
function readRoutine(learner: DatabaseSync | null): Routine | null {
  if (learner === null) return null;
  const row = learner.prepare("SELECT json FROM routine WHERE id = 1").get() as Row | undefined;
  return row === undefined ? null : (JSON.parse(String(row["json"])) as Routine);
}

/** Mirrors `routineExceptions`: every one-day exception, in date order. */
function readExceptions(learner: DatabaseSync | null): RoutineException[] {
  if (learner === null) return [];
  const rows = learner.prepare("SELECT date, json FROM routine_exceptions ORDER BY date").all() as Row[];
  return rows.map((row) => {
    const stored = JSON.parse(String(row["json"])) as RoutineException;
    return { date: String(row["date"]), slots: stored.slots };
  });
}

/** Mirrors `due`: schedule entries already due, one line per target. */
function dueRetrievals(learner: DatabaseSync | null, now: Date): { targetId: string; estMin: number }[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(
      `SELECT target_id FROM schedule
        WHERE archived = 0 AND due_at <= ?
        ORDER BY due_at, target_id`,
    )
    .all(now.toISOString()) as Row[];

  const seen = new Set<string>();
  const due: { targetId: string; estMin: number }[] = [];
  for (const row of rows) {
    const targetId = String(row["target_id"]);
    if (seen.has(targetId)) continue;
    seen.add(targetId);
    due.push({ targetId, estMin: DUE_RETRIEVAL_MINUTES });
  }
  return due;
}

/** Mirrors `listExercises(50)`: the targets of the most recently updated rows. */
function recentTargetIds(learner: DatabaseSync | null): string[] {
  if (learner === null) return [];
  const rows = learner
    .prepare("SELECT target_json FROM exercises ORDER BY updated_at DESC, session_id LIMIT 50")
    .all() as Row[];
  return rows.map((row) => (JSON.parse(String(row["target_json"])) as Target).targetId);
}

/** Mirrors the slots the store returns, without opening a second handle. */
function filledSlots(learner: DatabaseSync | null): Map<string, SlotKind[]> {
  const byTarget = new Map<string, SlotKind[]>();
  if (learner === null) return byTarget;

  const rows = learner
    .prepare(
      `SELECT exercises.target_json AS target_json, slots.slot AS slot
         FROM exercises
         JOIN slots ON slots.session_id = exercises.session_id
        ORDER BY exercises.rowid, slots.rowid`,
    )
    .all() as Row[];

  for (const row of rows) {
    const target = JSON.parse(String(row["target_json"])) as Target;
    const slots = byTarget.get(target.targetId) ?? [];
    const slot = String(row["slot"]) as SlotKind;
    if (!slots.includes(slot)) slots.push(slot);
    byTarget.set(target.targetId, slots);
  }
  return byTarget;
}

function readProfiles(evidence: DatabaseSync): ExamProfile[] {
  const rows = evidence.prepare("SELECT payload_json FROM exam_profiles ORDER BY profile_id").all() as Row[];
  return rows.map((row) => JSON.parse(String(row["payload_json"])) as ExamProfile);
}

function dateLabel(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  })
    .format(now)
    .replace("-feira", "");
}

function greeting(now: Date, timeZone: string): string {
  const hour =
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        hour: "2-digit",
      }).format(now),
    ) % 24;
  if (hour < 5) return "Boa madrugada";
  if (hour < 12) return "Bom dia";
  if (hour < 18) return "Boa tarde";
  return "Boa noite";
}

function formatSlots(slots: readonly Slot[]): string {
  if (slots.length === 0) return "—";
  return slots.map((slot) => `${slot.start}–${slot.end}`).join(" · ");
}
