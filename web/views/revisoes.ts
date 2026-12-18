/**
 * S-112/S-151/S-225 — Revisões: due retrievals, the routine and the discipline
 * filter, read-only.
 *
 * S-225 — a due review carries what the learner reads: the material title and
 * chapter from the evidence store, the target statement, a relative date and
 * whether an unfinished exercise exists for that target.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { nextSlot, type Routine, type RoutineException } from "../../src/core/routine.ts";
import type { Phase, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";

import { readProfiles } from "./concursos.ts";
import type { DueLine, ReviewsView, RoutineView } from "./index.ts";
import { type DisciplineSource, disciplineLabel, isDemoTarget } from "./learner-filter.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

/** S-225 — one due review with the material metadata the browser shows. */
export interface ReviewsDueLine extends DueLine {
  statement: string;
  materialId: string | null;
  materialTitle: string;
  chapter: string | null;
  chapterOrd: number | null;
  chapterTitle: string | null;
  disciplineText: string | null;
  /** Newest unfinished stored exercise for this target, or null. */
  resumeSessionId: string | null;
  dueLabel: string;
  demo: boolean;
}

/** S-225 — the review payload with the clock the relative dates were read against. */
export interface ReviewsViewV37 extends ReviewsView {
  due: ReviewsDueLine[];
  now: string;
  timeZone: string;
  nextDueAt: string | null;
}

interface StoredExercise {
  sessionId: string;
  target: Target;
  phase: Phase;
  updatedAt: string;
}

interface ReviewMetadata {
  sources: DisciplineSource[];
  sourceTitles: Map<string, string>;
  chapterTitles: Map<string, string>;
  profiles: Map<string, string>;
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

function hasTable(db: DatabaseSync, name: string): boolean {
  try {
    return db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
  } catch {
    return false;
  }
}

export function reviewsView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: { targets: readonly Target[] },
  now: Date,
  timeZone = "UTC",
): ReviewsViewV37 {
  const metadata = readMetadata(evidence);
  const due = learner === null ? [] : readDue(learner, metadata, now, timeZone);
  const routine = readRoutine(learner, now);
  const nextDueAt = learner === null ? null : readNextDueAt(learner, now);

  const demoDisciplines = new Set(
    catalog.targets
      .filter((target) => isDemoTarget(target.targetId))
      .map((target) => target.discipline)
      .filter(isString),
  );
  const rawDisciplines = [
    ...catalog.targets.filter((target) => !isDemoTarget(target.targetId)).map((target) => target.discipline),
    ...due.map((entry) => entry.discipline),
  ].filter(isString);
  const disciplines: string[] = [];
  for (const raw of rawDisciplines) {
    if (demoDisciplines.has(raw)) continue;
    const label = disciplineLabel(raw, metadata.sources);
    if (!disciplines.includes(label)) disciplines.push(label);
  }

  return {
    area: "reviews",
    due,
    routine,
    disciplines,
    now: now.toISOString(),
    timeZone,
    nextDueAt,
    actions: [
      { label: "recuperar", command: "/retrieve" },
      { label: "rotina", command: "/routine" },
      { label: "próximo", command: "/next" },
    ],
  };
}

function readMetadata(evidence: DatabaseSync | null): ReviewMetadata {
  const sources: DisciplineSource[] = [];
  const sourceTitles = new Map<string, string>();
  const chapterTitles = new Map<string, string>();
  const profiles = new Map<string, string>();

  if (evidence !== null) {
    try {
      const rows = evidence.prepare("SELECT source_id, title FROM sources ORDER BY source_id").all() as Row[];
      for (const row of rows) {
        const sourceId = String(row["source_id"]);
        const title = row["title"] === null || row["title"] === undefined ? "" : String(row["title"]).trim();
        sources.push({ sourceId, title });
        if (title.length > 0 && title.toLowerCase() !== "fonte") sourceTitles.set(sourceId, title);
      }
    } catch {
      // A profile without the sources table simply has no material titles yet.
    }
    if (hasTable(evidence, "source_chapters")) {
      try {
        const rows = evidence
          .prepare("SELECT source_id, ord, title FROM source_chapters ORDER BY source_id, ord")
          .all() as Row[];
        for (const row of rows) {
          const sourceId = String(row["source_id"]);
          const ord = Number(row["ord"]);
          const title = row["title"] === null || row["title"] === undefined ? "" : String(row["title"]).trim();
          if (title.length > 0) chapterTitles.set(`${sourceId}\u0000${ord}`, title);
        }
      } catch {
        // Chapter titles are optional metadata.
      }
    }
    try {
      for (const profile of readProfiles(evidence)) profiles.set(profile.profileId, profile.title);
    } catch {
      // A missing exam profile table leaves only the material metadata.
    }
  }

  return { sources, sourceTitles, chapterTitles, profiles };
}

/**
 * S-151/S-225 — due retrievals carry the target's discipline, material,
 * chapter, relative date and whether an unfinished exercise exists for that
 * target. The schedule itself is untouched: the browser only filters what it
 * shows.
 */
function readDue(learner: DatabaseSync, metadata: ReviewMetadata, now: Date, timeZone: string): ReviewsDueLine[] {
  const rows = learner
    .prepare(
      "SELECT target_id, question, due_at, retrievals FROM schedule WHERE archived = 0 AND due_at <= ? ORDER BY due_at, target_id",
    )
    .all(now.toISOString()) as Row[];

  const exercises = readStoredExercises(learner);
  const targets = new Map<string, Target>();
  for (const exercise of exercises) {
    if (!targets.has(exercise.target.targetId)) targets.set(exercise.target.targetId, exercise.target);
  }
  const resumes = unfinishedSessions(exercises);

  return rows.map((row) => {
    const targetId = String(row["target_id"]);
    const target = targets.get(targetId);
    const question = String(row["question"]);
    const statement = target?.statement ?? question;
    const parameters = target?.publicParameters ?? {};
    const profileId = parameters["profileId"];
    const concurso =
      typeof profileId === "string" ? { profileId, name: metadata.profiles.get(profileId) ?? profileId } : null;
    const discipline = target?.discipline ?? null;

    const parameterSource = parameters["sourceId"];
    const firstTargetSource = target?.sourceIds?.find((id) => typeof id === "string" && id.length > 0);
    const sourceId =
      typeof parameterSource === "string" && parameterSource.length > 0
        ? parameterSource
        : typeof firstTargetSource === "string" && firstTargetSource.length > 0
          ? firstTargetSource
          : null;
    const chapterOrdValue = parameters["chapterOrd"];
    const chapterOrdNumber =
      typeof chapterOrdValue === "number"
        ? chapterOrdValue
        : typeof chapterOrdValue === "string" && /^\d+$/u.test(chapterOrdValue)
          ? Number(chapterOrdValue)
          : null;
    const chapterOrd =
      chapterOrdNumber !== null && Number.isSafeInteger(chapterOrdNumber) && chapterOrdNumber >= 1
        ? chapterOrdNumber
        : null;
    const parameterChapter = parameters["chapterTitle"];
    const chapterTitle =
      (sourceId !== null && chapterOrd !== null
        ? metadata.chapterTitles.get(`${sourceId}\u0000${chapterOrd}`)
        : undefined) ??
      (typeof parameterChapter === "string" && parameterChapter.trim().length > 0 ? parameterChapter.trim() : null);
    const chapter =
      chapterOrd !== null ? `Cap. ${chapterOrd}${chapterTitle === null ? "" : ` · ${chapterTitle}`}` : chapterTitle;

    const sourceTitle = sourceId === null ? undefined : metadata.sourceTitles.get(sourceId);
    const materialTitle =
      sourceTitle ??
      (concurso === null ? (sourceId === null ? "Outros assuntos" : "Material") : `Concursos · ${concurso.name}`);

    const dueAt = String(row["due_at"]);
    return {
      targetId,
      question,
      statement,
      dueAt,
      retrievals: Number(row["retrievals"]),
      discipline,
      disciplineText: discipline === null ? null : disciplineLabel(discipline, metadata.sources),
      concurso,
      actions: [
        { label: "retomar", command: `/study ${targetId}` },
        { label: "recuperar", command: "/retrieve" },
      ],
      materialId: sourceId,
      materialTitle,
      chapter,
      chapterOrd,
      chapterTitle,
      resumeSessionId: resumes.get(targetId) ?? null,
      dueLabel: relativeDueLabel(dueAt, now, timeZone),
      demo: isDemoTarget(targetId),
    };
  });
}

function readStoredExercises(learner: DatabaseSync): StoredExercise[] {
  const rows = learner
    .prepare("SELECT session_id, target_json, phase, updated_at FROM exercises ORDER BY updated_at DESC, session_id")
    .all() as Row[];
  const exercises: StoredExercise[] = [];
  for (const row of rows) {
    try {
      const target = JSON.parse(String(row["target_json"])) as Target;
      if (typeof target?.targetId !== "string") continue;
      exercises.push({
        sessionId: String(row["session_id"]),
        target,
        phase: String(row["phase"]) as Phase,
        updatedAt: String(row["updated_at"]),
      });
    } catch {
      // A corrupt row never hides the rest of the schedule.
    }
  }
  return exercises;
}

/** S-225 — the newest stored exercise per target that has not reached a completed phase. */
function unfinishedSessions(exercises: readonly StoredExercise[]): Map<string, string> {
  const sessions = new Map<string, string>();
  for (const exercise of exercises) {
    if (isCompletedPhase(exercise.phase)) continue;
    if (sessions.has(exercise.target.targetId)) continue;
    sessions.set(exercise.target.targetId, exercise.sessionId);
  }
  return sessions;
}

function isCompletedPhase(phase: Phase): boolean {
  return phase === "Gate" || phase === "Schedule" || phase === "Advance";
}

function readNextDueAt(learner: DatabaseSync, now: Date): string | null {
  const row = learner
    .prepare("SELECT MIN(due_at) AS next_due FROM schedule WHERE archived = 0 AND due_at > ?")
    .get(now.toISOString()) as Row | undefined;
  const value = row?.["next_due"];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function dateParts(date: Date, timeZone: string): { day: number; month: number; dayNumber: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const year = value("year");
  const month = value("month");
  const day = value("day");
  return { day, month, dayNumber: Math.floor(Date.UTC(year, month - 1, day) / 86_400_000) };
}

/** S-225 — "vence hoje", "atrasada 3 dias" or "vence qui 18/12". */
export function relativeDueLabel(iso: string, now: Date, timeZone = "UTC"): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "sem data";
  const due = dateParts(at, timeZone);
  const today = dateParts(now, timeZone);
  const difference = today.dayNumber - due.dayNumber;
  if (difference === 0) return "vence hoje";
  if (difference === 1) return "atrasada 1 dia";
  if (difference > 1) return `atrasada ${difference} dias`;
  const weekday = new Intl.DateTimeFormat("pt-BR", { timeZone, weekday: "short" })
    .format(at)
    .replace(/\.$/u, "")
    .toLowerCase();
  const day = String(due.day).padStart(2, "0");
  const month = String(due.month).padStart(2, "0");
  return `vence ${weekday} ${day}/${month}`;
}

function readRoutine(learner: DatabaseSync | null, now: Date): RoutineView | null {
  if (learner === null) return null;

  let routine: Routine;
  try {
    const row = learner.prepare("SELECT json FROM routine WHERE id = 1").get() as Row | undefined;
    if (row === undefined) return null;
    routine = JSON.parse(String(row["json"])) as Routine;
  } catch {
    return null;
  }

  const exceptions = (learner.prepare("SELECT date, json FROM routine_exceptions ORDER BY date").all() as Row[]).map(
    (row): RoutineException => {
      const stored = JSON.parse(String(row["json"])) as RoutineException;
      return { date: String(row["date"]), slots: stored.slots };
    },
  );

  let next: RoutineView["next"] = null;
  try {
    next = nextSlot(routine, exceptions, now);
  } catch {
    next = null;
  }

  return { week: routine.week, timeZone: routine.timeZone, next };
}

export const views: Record<string, ViewBuilder> = {
  reviews: ({ databases, options, now, timeZone, paths }) =>
    reviewsView(
      databases.learner,
      databases.evidence,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      now,
      timeZone,
    ),
};
