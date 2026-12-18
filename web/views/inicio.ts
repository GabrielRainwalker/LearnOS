/**
 * S-147 — the `inicio` view: today's plan, the active concurso, where the
 * learner stopped and the week strip.
 *
 * Read-only, like every view: the caller owns the read-only databases and this
 * builder opens no handle. The plan itself is the pure `planToday`; the minutes
 * available are the sum of today's S-94 routine slots. The greeting and the
 * week are display text — no pedagogical state changes here.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { type ExamProfile, readExamParameters } from "../../src/core/exam.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import { type Routine, type RoutineException, type Slot, slotsOn, type Weekday } from "../../src/core/routine.ts";
import {
  continueTarget,
  DUE_RETRIEVAL_MINUTES,
  knowledgeProgress,
  planToday,
  slotsMinutes,
  type TodayBlock,
  type TodayDueInput,
  type WeekDay,
} from "../../src/core/today.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";
import { dayKey } from "../../src/core/usage.ts";
import { popplerStatus } from "../../src/ingestion/poppler.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { readClock } from "../../src/state/change-clock.ts";
import { resolveDataDir } from "../../src/state/data-dir.ts";
import { activeProfile } from "../../src/state/profiles.ts";
import { decideImport, newestBundle, type SyncManifest } from "../../src/state/sync.ts";
import { authFilePath, providerEnv, readSyncSettings, readSyncStateIfPresent, settingsFilePath } from "../config.ts";
import { materialTitle } from "./biblioteca.ts";
import { estudarCapitulos } from "./estudar.ts";
import type { ViewAction } from "./index.ts";
import { isDemoTarget, learnerTargets } from "./learner-filter.ts";
import type { ViewBuilder } from "./registry.ts";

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
  /** S-224 — the edital object's skill, for the diagnostic training command. */
  skill?: string | null;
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
  /** S-224 — attempts made on the local day, from the learner store. */
  attempts?: number;
  /** S-224 — true when at least one retrieval was done on the local day. */
  reviewsDone?: boolean;
  /** S-224 — the local "today" cell is outlined. */
  isToday?: boolean;
}

/** S-224 — the most recently studied material that still has work left. */
export interface InicioLastMaterialLine {
  sourceId: string;
  title: string;
  chapter: { ord: number; title: string } | null;
  progress: { met: number; total: number };
  sessionId: string | null;
  reviewsToday: number;
  lastStudiedAt: string;
}

/** S-149 — the four steps of the guided first use, in design order. */
export type InicioOnboardingStepId = "model" | "routine" | "source" | "chapter";

export interface InicioOnboardingStep {
  id: InicioOnboardingStepId;
  /** Derived from the existing config and stores; never stored here. */
  done: boolean;
}

export interface InicioOnboarding {
  steps: InicioOnboardingStep[];
  /**
   * Display preference only: the page reads it from `localStorage`. The view
   * builder always answers `false` because no server state backs it.
   */
  dismissed: boolean;
}

/**
 * S-165 — "Há progresso mais novo do <aparelho>". The start check never
 * imports; the page only sends the learner's explicit choice.
 */
export interface InicioSyncNotice {
  kind: "import" | "conflict";
  deviceName: string;
  exportedAt: string;
  message: string;
  actions: ViewAction[];
}

/** S-179 — the PDF reader is a host prerequisite; Início explains how to install it. */
export interface InicioPopplerNotice {
  missing: string[];
  message: string;
}

/** S-224 — a legacy plan row, marked when it came from a demo fixture. */
export interface InicioPlanBlock extends TodayBlock {
  demo?: boolean;
}

export interface InicioView {
  area: "inicio";
  date: string;
  dateLabel: string;
  greeting: string;
  routine: InicioRoutineLine | null;
  plan: InicioPlanBlock[];
  plannedMinutes: number;
  minutesAvailable: number;
  concurso: InicioConcursoLine | null;
  resume: InicioResumeLine | null;
  week: InicioWeekLine[];
  /** S-224 — a diagnostic training or simulation is still open. */
  trainingInProgress?: boolean;
  /** S-224 — due retrievals that are not demo fixtures. */
  dueCount?: number;
  /** S-224 — the last studied material with work left, or null. */
  lastMaterial?: InicioLastMaterialLine | null;
  /**
   * S-149 — the guide payload, present while the profile is still in first use
   * (before any saved exercise). Once the learner has studied, Início keeps the
   * plan and this stays absent; optional so pre-S-149 fixtures still type-check.
   */
  onboarding?: InicioOnboarding;
  /** S-165 — present only when the other computer has a newer bundle. */
  sync?: InicioSyncNotice;
  /** S-179 — present only when pdftotext or pdftoppm is missing. */
  poppler?: InicioPopplerNotice;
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
  env: NodeJS.ProcessEnv = process.env,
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
  const recent = recentTargetIds(learner);
  // S-243 — targets and material metadata for today's block labels/routes.
  const targetsById = readTargets(learner, catalog.targets);
  const materialMetadata = readMaterialMetadata(evidence);
  // S-224 — every learner list on Início drops the demo fixtures (S-221).
  const resumeTarget = continueTarget(learnerTargets(catalog.targets), filled, recent);
  const legacyResumeTarget = continueTarget(catalog.targets, filled, recent);
  const weakest = progress?.weakest ?? null;
  const rawWeakestTargetId = weakest?.targetId ?? null;
  const weakestTargetId = rawWeakestTargetId !== null && !isDemoTarget(rawWeakestTargetId) ? rawWeakestTargetId : null;
  const weakestSkill =
    profile === null || weakest === null
      ? null
      : (profile.knowledge.find((object) => object.label === weakest.label)?.skill ?? null);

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
            label: weakest?.label ?? profile.title,
            targetId: weakestTargetId,
            percent: weakest?.accuracy ?? 0,
            skill: weakestSkill,
          },
          actions: concursoActions(profile.profileId, weakestTargetId, weakestSkill),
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

  const weakestTarget = weakestTargetId === null ? undefined : targetsById.get(weakestTargetId);
  const weakestDone =
    weakestTarget !== undefined &&
    objectiveMet(
      weakestTarget,
      (filled.get(weakestTarget.targetId) ?? []).map((slot) => ({ slot })),
    );
  const duePlan = dueRetrievals(learner, now, targetsById, materialMetadata);
  const legacyPlan = planToday({
    date,
    minutesAvailable,
    due: duePlan,
    concurso:
      profile === null
        ? null
        : {
            profileId: profile.profileId,
            weakest: {
              label: weakest?.label ?? profile.title,
              targetId: weakestTargetId,
              sourceIds: weakestTarget === undefined ? [] : targetSourceIds(weakestTarget),
              ...(weakestDone ? { done: true } : {}),
            },
          },
    resume:
      legacyResumeTarget === null
        ? null
        : {
            targetId: legacyResumeTarget.targetId,
            label: legacyResumeTarget.statement,
            sourceIds: targetSourceIds(legacyResumeTarget),
          },
  });
  const plan = legacyPlan.map((block): InicioPlanBlock => {
    if (block.kind === "continue" && legacyResumeTarget !== null) {
      const demo = learnerTargets([legacyResumeTarget]).length === 0;
      return {
        ...block,
        label: demo ? "Continuar" : `Continuar · ${legacyResumeTarget.statement}`,
        ...(demo ? { demo: true } : {}),
      };
    }
    return block;
  });

  const due = duePlan.filter((entry) => !isDemoTarget(entry.targetId));
  const activityByDay = readDayActivity(learner, zone);
  const week = currentWeek(date).map((day): InicioWeekLine => {
    const exception = exceptions.some((entry) => entry.date === day.date);
    const activity = activityByDay.get(day.date) ?? { minutes: 0, attempts: 0, reviewsDone: false };
    return {
      date: day.date,
      weekday: day.weekday,
      minutes: activity.minutes,
      exception,
      label: WEEK_SHORT[day.weekday],
      note: exception ? (activity.minutes === 0 ? "sem estudo" : "exceção") : null,
      attempts: activity.attempts,
      reviewsDone: activity.reviewsDone,
      isToday: day.date === date,
    };
  });
  const lastMaterial = lastMaterialWithWork(evidence, learner, catalog, now, zone);

  const sources = sourceState(evidence);
  // S-179: the same resolver `importPdf` uses, checked without running a tool.
  const poppler = popplerStatus(env);
  // S-165: the notice is derived from the saved folder and the newest manifest;
  // the page never sees a bundle that the start check did not also see.
  const sync = syncNoticeFor(learner, evidence, env);
  // A learner who already studied is past first use: the guide would only get
  // in the way of the plan they already know how to use.
  const firstUse = !hasExercises(learner);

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
    trainingInProgress: activeTrainingInProgress(learner),
    dueCount: due.length,
    lastMaterial,
    ...(firstUse
      ? {
          onboarding: {
            steps: [
              { id: "model", done: activeModelConfigured(env) },
              { id: "routine", done: routineHasSlots(routine) },
              { id: "source", done: sources.source },
              { id: "chapter", done: sources.chapter },
            ],
            dismissed: false,
          } satisfies InicioOnboarding,
        }
      : {}),
    ...(sync === null ? {} : { sync }),
    ...(poppler.available ? {} : { poppler: { missing: poppler.missing, message: poppler.message } }),
    actions: [
      { label: "revisões", command: "/progress" },
      { label: "rotina", command: "/routine" },
    ],
  };
}

/**
 * S-165 — reads the saved folder and compares the newest manifest with this
 * side. The view never imports: `decideImport` only classifies the bundle.
 */
function syncNoticeFor(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  env: NodeJS.ProcessEnv,
): InicioSyncNotice | null {
  if (learner === null) return null;
  const settings = readSyncSettings(learner);
  const folder = settings.folder === "" ? (env["LEARNING_OS_SYNC_DIR"]?.trim() ?? "") : settings.folder;
  if (folder === "") return null;

  let manifest: SyncManifest;
  try {
    const bundle = newestBundle(folder);
    if (bundle === null) return null;
    manifest = bundle.manifest;
  } catch {
    return null;
  }

  const dataDir = resolveDataDir(env);
  let base: SyncManifest["base"] = null;
  try {
    base = readSyncStateIfPresent(dataDir)?.base ?? null;
  } catch {
    base = null;
  }

  const pinned = env["LEARNING_OS_PROFILE_DIR"]?.trim();
  const profile = pinned === undefined || pinned === "" ? activeProfile(dataDir) : basename(pinned);
  const decision = decideImport(
    {
      clock: { learner: readClock(learner), evidence: evidence === null ? 0 : readClock(evidence) },
      base,
      profile,
    },
    manifest,
  );

  if (decision.kind === "import") {
    return {
      kind: "import",
      deviceName: manifest.deviceName,
      exportedAt: manifest.exportedAt,
      message: `Há progresso mais novo do ${manifest.deviceName} (${dateOfManifest(manifest.exportedAt)}). Trazer agora?`,
      actions: [{ label: "Trazer", command: "/sync import" }],
    };
  }

  if (decision.kind === "conflict") {
    return {
      kind: "conflict",
      deviceName: manifest.deviceName,
      exportedAt: manifest.exportedAt,
      message: `Conflito: este computador e o ${manifest.deviceName} mudaram desde o último sync.`,
      actions: [
        { label: "Manter este computador", command: "/sync import --keep local" },
        { label: "Trazer o outro computador", command: "/sync import --keep remote" },
      ],
    };
  }

  return null;
}

function dateOfManifest(value: string): string {
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return value;
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(at);
}

/** S-149: first use is the profile before any exercise was saved. */
function hasExercises(learner: DatabaseSync | null): boolean {
  if (learner === null) return false;
  try {
    return learner.prepare("SELECT 1 AS one FROM exercises LIMIT 1").get() !== undefined;
  } catch {
    return false;
  }
}

/** S-149: "routine" means at least one weekday slot, exceptions do not count. */
function routineHasSlots(routine: Routine | null): boolean {
  if (routine === null) return false;
  const week = routine.week;
  if (week === null || typeof week !== "object") return false;
  return Object.values(week).some((slots) => Array.isArray(slots) && slots.length > 0);
}

/** S-149: at least one imported source, and at least one source split into chapters. */
function sourceState(evidence: DatabaseSync | null): { source: boolean; chapter: boolean } {
  if (evidence === null) return { source: false, chapter: false };
  try {
    const sourceRow = evidence.prepare("SELECT COUNT(*) AS n FROM sources").get() as Row | undefined;
    const source = Number(sourceRow?.["n"] ?? 0) > 0;
    if (!source) return { source: false, chapter: false };
    const chapterRow = evidence.prepare("SELECT COUNT(DISTINCT source_id) AS n FROM source_chapters").get() as
      | Row
      | undefined;
    return { source: true, chapter: Number(chapterRow?.["n"] ?? 0) > 0 };
  } catch {
    return { source: false, chapter: false };
  }
}

/**
 * S-149: "an authenticated model is active". The chosen tutor model is the Pi
 * default (`settings.json`); it counts only when its provider has a stored
 * credential (`auth.json`) or the provider's environment variable is set. The
 * key itself is never read into the view.
 */
function activeModelConfigured(env: NodeJS.ProcessEnv): boolean {
  const settings = readJsonRecord(settingsFilePath(env));
  if (settings === null) return false;
  const provider = nonEmptyString(settings["defaultProvider"]);
  const modelId = nonEmptyString(settings["defaultModel"]);
  if (provider === null || modelId === null) return false;
  return providerAuthenticated(provider, env);
}

function providerAuthenticated(provider: string, env: NodeJS.ProcessEnv): boolean {
  const stored = readJsonRecord(authFilePath(env));
  const credential = stored === null ? undefined : stored[provider];
  if (isRecord(credential)) {
    const type = credential["type"];
    if (type === "api_key") {
      const value = credential["key"];
      if (typeof value === "string" && value.trim().length > 0) return true;
    } else if (typeof type === "string" && type.trim().length > 0) {
      return true;
    }
  }
  const variable = providerEnv(provider);
  return variable !== null && typeof env[variable] === "string" && (env[variable] as string).trim().length > 0;
}

function readJsonRecord(path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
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

interface MaterialMetadata {
  titles: Map<string, string>;
  chapters: Map<string, string>;
}

/** S-243 — catalog plus stored exercise targets, by id. */
function readTargets(learner: DatabaseSync | null, catalogTargets: readonly Target[]): Map<string, Target> {
  const byId = new Map<string, Target>();
  if (learner !== null) {
    try {
      const rows = learner
        .prepare("SELECT target_json FROM exercises ORDER BY updated_at DESC, session_id")
        .all() as Row[];
      for (const row of rows) {
        try {
          const target = JSON.parse(String(row["target_json"])) as Target;
          if (typeof target?.targetId === "string" && !byId.has(target.targetId)) byId.set(target.targetId, target);
        } catch {
          // A corrupt row never hides the rest of the targets.
        }
      }
    } catch {
      // A profile before exercises has only the catalog.
    }
  }
  for (const target of catalogTargets) {
    if (!byId.has(target.targetId)) byId.set(target.targetId, target);
  }
  return byId;
}

/** S-243 — material titles and chapter titles read through the S-221 helpers. */
function readMaterialMetadata(evidence: DatabaseSync | null): MaterialMetadata {
  const metadata: MaterialMetadata = { titles: new Map(), chapters: new Map() };
  if (evidence === null) return metadata;
  try {
    const rows = evidence.prepare("SELECT source_id, title, origin FROM sources ORDER BY source_id").all() as Row[];
    for (const row of rows) {
      const sourceId = String(row["source_id"]);
      const rawTitle = typeof row["title"] === "string" ? row["title"] : undefined;
      const origin = typeof row["origin"] === "string" ? row["origin"] : undefined;
      const title = materialTitle(rawTitle, origin, sourceId);
      if (title.length > 0 && title !== sourceId) metadata.titles.set(sourceId, title);
    }
  } catch {
    // A profile without sources has no material titles yet.
  }
  try {
    const rows = evidence
      .prepare("SELECT source_id, ord, title FROM source_chapters ORDER BY source_id, ord")
      .all() as Row[];
    for (const row of rows) {
      const sourceId = String(row["source_id"]);
      const ord = Number(row["ord"]);
      const title = typeof row["title"] === "string" ? row["title"].trim() : "";
      if (Number.isInteger(ord) && ord >= 1 && title.length > 0) {
        metadata.chapters.set(`${sourceId}\u0000${ord}`, title);
      }
    }
  } catch {
    // Chapter titles are optional metadata.
  }
  return metadata;
}

/** S-243 — the target's first sourceIds entry; the view params are a fallback. */
function targetSourceIds(target: Target | undefined): string[] {
  if (target === undefined) return [];
  const ids = (target.sourceIds ?? []).filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  if (ids.length > 0) return ids.map((id) => id.trim());
  const parameter = target.publicParameters?.["sourceId"];
  return typeof parameter === "string" && parameter.trim().length > 0 ? [parameter.trim()] : [];
}

function chapterDetail(target: Target | undefined, sourceId: string | null, metadata: MaterialMetadata): string | null {
  if (target === undefined) return null;
  const parameters = target.publicParameters ?? {};
  const rawOrd = parameters["chapterOrd"];
  const ord =
    typeof rawOrd === "number" ? rawOrd : typeof rawOrd === "string" && /^\d+$/u.test(rawOrd) ? Number(rawOrd) : null;
  const chapterOrd = ord !== null && Number.isInteger(ord) && ord >= 1 ? ord : null;
  const parameterTitle =
    typeof parameters["chapterTitle"] === "string" && parameters["chapterTitle"].trim().length > 0
      ? parameters["chapterTitle"].trim()
      : null;
  const title =
    (sourceId !== null && chapterOrd !== null ? metadata.chapters.get(`${sourceId}\u0000${chapterOrd}`) : undefined) ??
    parameterTitle;
  if (chapterOrd !== null) return `Cap. ${chapterOrd}${title === null || title === undefined ? "" : ` · ${title}`}`;
  return title ?? null;
}

/** S-243 — due retrievals with their material title/chapter for the review label. */
function dueRetrievals(
  learner: DatabaseSync | null,
  now: Date,
  targets: ReadonlyMap<string, Target>,
  metadata: MaterialMetadata,
): TodayDueInput[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(
      `SELECT target_id FROM schedule
        WHERE archived = 0 AND due_at <= ?
        ORDER BY due_at, target_id`,
    )
    .all(now.toISOString()) as Row[];

  const seen = new Set<string>();
  const due: TodayDueInput[] = [];
  for (const row of rows) {
    const targetId = String(row["target_id"]);
    if (seen.has(targetId)) continue;
    seen.add(targetId);
    const target = targets.get(targetId);
    const sourceIds = targetSourceIds(target);
    const sourceId = sourceIds[0] ?? null;
    const title = sourceId === null ? null : (metadata.titles.get(sourceId) ?? null);
    const chapter = chapterDetail(target, sourceId, metadata);
    const parts = [title, chapter].filter((part): part is string => part !== null && part.length > 0);
    due.push({
      targetId,
      estMin: DUE_RETRIEVAL_MINUTES,
      sourceIds,
      label: parts.length === 0 ? "Revisão" : parts.join(" · "),
    });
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

export const views: Record<string, ViewBuilder> = {
  inicio: ({ databases, options, now, timeZone, paths }) =>
    inicioView(
      databases.learner,
      databases.evidence,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      now,
      timeZone,
    ),
};

/** S-224 — the concurso card keeps its study action plus the S-156 diagnostic. */
function concursoActions(profileId: string, targetId: string | null, skill: string | null): ViewAction[] {
  const actions: ViewAction[] = [];
  if (targetId !== null && !isDemoTarget(targetId)) {
    actions.push({ label: "estudar o mais fraco", command: `/study ${targetId}` });
  } else if (skill !== null) {
    actions.push({ label: "estudar o mais fraco", command: `/concurso study ${profileId} ${skill}` });
  }
  if (skill !== null) {
    actions.push({
      label: "treinar o mais fraco",
      command: `/exam --profile ${profileId} --skills ${skill} --n 10 --diagnostic`,
    });
  }
  actions.push({ label: "edital", command: `/concurso show ${profileId}` });
  return actions;
}

/** S-224 — the seven local days of the week containing `date`, Monday first. */
function currentWeek(date: string): { date: string; weekday: Weekday }[] {
  const [year, month, day] = date.split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return [];
  const base = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  if (!Number.isFinite(base.getTime())) return [];
  const weekday = base.getUTCDay() as Weekday;
  const offset = weekday === 0 ? -6 : 1 - weekday;
  return Array.from({ length: 7 }, (_, index) => {
    const shifted = new Date(base.getTime() + (offset + index) * 86_400_000);
    return { date: shifted.toISOString().slice(0, 10), weekday: shifted.getUTCDay() as Weekday };
  });
}

interface DayActivity {
  minutes: number;
  attempts: number;
  reviewsDone: boolean;
}

/**
 * S-224 — the learner store's per-day activity. Attempts count directly; the
 * minutes are the span between the first and last attempt of each sitting on
 * that local day (at least one minute), since the store keeps no clock of its
 * own. Retrieval attempts (or `later_retrieval` slots) mark reviews done.
 */
function readDayActivity(learner: DatabaseSync | null, timeZone: string): Map<string, DayActivity> {
  const result = new Map<string, DayActivity>();
  if (learner === null) return result;

  const spans = new Map<string, { day: string; first: number; last: number }>();
  try {
    const rows = learner
      .prepare(
        "SELECT session_id, retrieval_session_id, created_at FROM attempts ORDER BY session_id, created_at, rowid",
      )
      .all() as Row[];
    for (const row of rows) {
      const createdAt = String(row["created_at"]);
      const at = Date.parse(createdAt);
      if (!Number.isFinite(at)) continue;
      let day: string;
      try {
        day = dayKey(createdAt, timeZone);
      } catch {
        continue;
      }
      const entry = result.get(day) ?? { minutes: 0, attempts: 0, reviewsDone: false };
      entry.attempts += 1;
      if (row["retrieval_session_id"] !== null && row["retrieval_session_id"] !== undefined) {
        entry.reviewsDone = true;
      }
      result.set(day, entry);
      const sessionId = row["session_id"] === null ? "" : String(row["session_id"]);
      const key = `${sessionId}\u0000${day}`;
      const span = spans.get(key);
      if (span === undefined) spans.set(key, { day, first: at, last: at });
      else {
        span.first = Math.min(span.first, at);
        span.last = Math.max(span.last, at);
      }
    }
    const slotRows = learner.prepare("SELECT filled_at FROM slots WHERE slot = 'later_retrieval'").all() as Row[];
    for (const row of slotRows) {
      const filledAt = String(row["filled_at"]);
      const at = Date.parse(filledAt);
      if (!Number.isFinite(at)) continue;
      let day: string;
      try {
        day = dayKey(filledAt, timeZone);
      } catch {
        continue;
      }
      const entry = result.get(day) ?? { minutes: 0, attempts: 0, reviewsDone: false };
      entry.reviewsDone = true;
      result.set(day, entry);
    }
  } catch {
    return result;
  }

  for (const span of spans.values()) {
    const entry = result.get(span.day) ?? { minutes: 0, attempts: 0, reviewsDone: false };
    entry.minutes += Math.max(1, Math.ceil(Math.max(0, span.last - span.first) / 60_000));
    result.set(span.day, entry);
  }
  return result;
}

/** S-224 — a running diagnostic training or simulation, read from the store. */
function activeTrainingInProgress(learner: DatabaseSync | null): boolean {
  if (learner === null) return false;
  try {
    const rows = learner
      .prepare(
        "SELECT target_json, mode, submitted_at FROM exercises WHERE mode IN ('exam_simulation','diagnostic_training') ORDER BY updated_at DESC",
      )
      .all() as Row[];
    for (const row of rows) {
      const mode = String(row["mode"] ?? "");
      if (mode === "exam_simulation") {
        if (row["submitted_at"] === null || row["submitted_at"] === undefined) return true;
        continue;
      }
      if (mode !== "diagnostic_training") continue;
      try {
        const target = JSON.parse(String(row["target_json"])) as Target;
        const parameters = readExamParameters(target.publicParameters);
        if (parameters?.diagnostic !== undefined && parameters.diagnostic.done !== true) return true;
      } catch {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** S-224 — the newest material with unfinished work (S-211 cards). */
function lastMaterialWithWork(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  catalog: CatalogSet,
  now: Date,
  timeZone: string,
): InicioLastMaterialLine | null {
  try {
    const view = estudarCapitulos(evidence, learner, catalog.targets, { now, timeZone });
    const card =
      view.continueCards.find((entry) => entry.sessionId !== null || entry.progress.met < entry.progress.total) ?? null;
    if (card === null) return null;
    return {
      sourceId: card.sourceId,
      title: card.title,
      chapter: card.chapter,
      progress: card.progress,
      sessionId: card.sessionId,
      reviewsToday: card.reviewsToday,
      lastStudiedAt: card.lastStudiedAt,
    };
  } catch {
    return null;
  }
}

function formatSlots(slots: readonly Slot[]): string {
  if (slots.length === 0) return "—";
  return slots.map((slot) => `${slot.start}–${slot.end}`).join(" · ");
}
