/**
 * S-151 — the Progresso sub-tabs that need per-chapter and per-concurso data.
 *
 * `progresso.estudo` groups each book's chapters by the three reading
 * categories (S-138); `progresso.concursos` groups the stored simulations and
 * the concurso targets (S-156) under their edital object. Both are read-only,
 * exactly like every view: the caller owns the read-only databases and this
 * module opens no handle. The model is never called.
 */
import { readFileSync } from "node:fs";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { isFrontOrBackMatter } from "../../src/core/chapters.ts";
import type { ExamProfile, ExamResult, ExamResultSummary } from "../../src/core/exam.ts";
import { blockingGaps, type Gap, type GapEvent, openGaps } from "../../src/core/gaps.ts";
import type { ConceptRelationKind, MapMark } from "../../src/core/map.ts";
import { isUnaided, objectiveMet, taintedAtProduction } from "../../src/core/policy.ts";
import {
  type HabitCount,
  habitCounts,
  hiddenCountIds,
  type PortfolioContest,
  type PortfolioEntry,
  type PortfolioInvestigation,
  type PortfolioReviewContest,
  portfolioCountIdFromContest,
} from "../../src/core/portfolio.ts";
import { formatProgress, summarizeProgress } from "../../src/core/progress.ts";
import { type Recurrence, type RecurrenceAttempt, recurring } from "../../src/core/recurrence.ts";
import type {
  Attempt,
  Course,
  Diagnosis,
  ExerciseState,
  HintLevel,
  Phase,
  SlotKind,
  Target,
} from "../../src/core/types.ts";
import { dayKey, monthKey, type UsageTotals } from "../../src/core/usage.ts";
import { type CoverageReport, coverage } from "../../src/ingestion/coverage.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import { lastStudiedBySource, materialChapterTitle, materialTitle } from "./biblioteca.ts";
import type { GapLine, PortfolioView, ProgressView, RecurrenceLine, UsageView } from "./index.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

export const READING_CATEGORIES = ["reconhecer", "aplicar", "relacionar"] as const;

export type ReadingCategory = (typeof READING_CATEGORIES)[number];

/** One category of a chapter: objectives met / objectives generated. */
export interface CategoryProgress {
  met: number;
  total: number;
}

export type ChapterStage = "sem_perguntas" | "nao_iniciado" | "em_andamento" | "reconhecer" | "aplicar" | "relacionar";

export interface ProgressoChapter {
  ord: number;
  number: number;
  title: string;
  byCategory: Record<ReadingCategory, CategoryProgress>;
  dueCount: number;
  stage: ChapterStage;
}

export interface ProgressoBook {
  sourceId: string;
  title: string;
  lastStudiedAt: string | null;
  dueCount: number;
  chapters: ProgressoChapter[];
}

/** S-258 — the stage of a chapter from its three reading categories. */
export function chapterStage(byCategory: Readonly<Record<ReadingCategory, CategoryProgress>>): ChapterStage {
  const progress = READING_CATEGORIES.map((category) => byCategory[category] ?? { met: 0, total: 0 });
  if (progress.every((entry) => entry.total === 0)) return "sem_perguntas";
  if (progress.every((entry) => entry.met === 0)) return "nao_iniciado";
  const complete = (entry: CategoryProgress): boolean => entry.total > 0 && entry.met >= entry.total;
  if (progress.every(complete)) return "relacionar";
  if (complete(progress[0] as CategoryProgress) && complete(progress[1] as CategoryProgress)) return "aplicar";
  if (complete(progress[0] as CategoryProgress)) return "reconhecer";
  return "em_andamento";
}

export interface ProgressoConcursoObject {
  label: string;
  met: number;
  total: number;
}

export interface ProgressoConcurso {
  profileId: string;
  name: string;
  simulations: ExamResultSummary[];
  objects: ProgressoConcursoObject[];
}

/** One concept as the Mapa panel shows it (S-151, "state and gaps"). */
export interface ProgressoConcept {
  targetId: string;
  statement: string;
  mark: MapMark;
  gaps: { skill: string; diagnosis: Gap["diagnosis"] }[];
  /** The prerequisite to study first: a blocked dependency, else the first one. */
  prerequisite: string | null;
}

/**
 * S-169 — one relation line for the Mapa tab. Proposed rows are drawn dashed
 * with Aceitar/Recusar; approved prerequisites are drawn solid. Rejected rows
 * are not shown at all: the learner already said no.
 */
export interface ProgressoRelation {
  relationId: string;
  from: string;
  to: string;
  kind: ConceptRelationKind;
  justification: string;
  quote?: string;
  locator?: unknown;
  sourceId?: string;
  status: "proposed" | "approved";
}

/** One coverage report as the section shows it: ids only, never source text. */
export interface ProgressoCoverageReport {
  targetsWithoutSources: string[];
  missingSources: { targetId: string; sourceId: string }[];
  uncoveredSkills: string[];
  unusedSources: string[];
}

/** Overall coverage plus one report per course, so the selector needs no call. */
export interface ProgressoCoverageLine {
  courseId: string | null;
  label: string;
  report: ProgressoCoverageReport;
}

export interface ProgressoCoverage {
  courses: { courseId: string; title: string; discipline: string }[];
  lines: ProgressoCoverageLine[];
}

/** One rubric the learner can apply to the last written answer. */
export interface ProgressoRubricLine {
  rubricId: string;
  official: boolean;
  criteria: string[];
}

/** The S-120 summary, unchanged, for the Provas tab. */
export interface ProgressoProvas {
  skills: { skill: string; correct: number; answered: number; accuracy: number; lastThree: number[] }[];
  banks: {
    bankId: string;
    exams: number;
    last: { correct: number; total: number; at: string };
    best: { correct: number; total: number };
  }[];
  examCount: number;
  text: string;
}

/** The four diagnoses in the learner's own words (S-186, invariant 7). */
export const DIAGNOSIS_LABELS: Record<Diagnosis, string> = {
  sem_modelo: "não sabia o conceito",
  sem_acesso: "não lembrei na hora",
  sem_execucao: "sabia, errei a execução",
  sem_selecao: "não reconheci o que a questão pedia",
};

/** One material a recurrence appeared in, linked to its own page. */
export interface ProgressoPatternMaterial {
  sourceId: string;
  title: string;
  href: string;
}

/**
 * S-212 — a recurrence from `recurring()` (S-70) as the learner reads it: the
 * transversal skill (S-69), the diagnosis in pt-BR and every material where the
 * qualifying attempts happened. It is always a hypothesis ("parece que…"),
 * never a label, and it carries counts rather than attempt or session ids.
 */
export interface ProgressoPattern {
  skill: string;
  skillLabel: string;
  diagnosis: Diagnosis;
  diagnosisLabel: string;
  attempts: number;
  sessions: number;
  lastAt: string;
  materials: ProgressoPatternMaterial[];
  /** "parece que …": the only cross-material wording. */
  hypothesis: string;
}

/**
 * S-212 — the patterns that cross materials. Membership is derived from the
 * target of each supporting attempt (ADR-020 §1): `sourceIds`, the legacy
 * `publicParameters.sourceId`, and the lineage parent of a derived target.
 * The source title comes from the evidence store, never from source text.
 */
export function progressoPatterns(
  evidence: DatabaseSync | null,
  recurrences: readonly Recurrence[],
  targetsByAttempt: ReadonlyMap<string, Target>,
  targets: readonly Target[],
): ProgressoPattern[] {
  const titles = sourceTitles(evidence);
  const byId = new Map(targets.map((target) => [target.targetId, target]));

  return recurrences.map((recurrence): ProgressoPattern => {
    const sourceIds = new Set<string>();
    for (const detail of recurrence.attemptDetails) {
      const target = targetsByAttempt.get(detail.attemptId);
      if (target === undefined) continue;
      for (const sourceId of sourceIdsOfTarget(target, byId)) sourceIds.add(sourceId);
    }

    const materials = [...sourceIds]
      .map(
        (sourceId): ProgressoPatternMaterial => ({
          sourceId,
          title: titles.get(sourceId) ?? sourceId,
          href: `#/biblioteca/${encodeURIComponent(sourceId)}`,
        }),
      )
      .sort((left, right) => left.title.localeCompare(right.title, "pt-BR"));
    const skillLabel = patternSkillLabel(recurrence.skill);
    const diagnosisLabel = DIAGNOSIS_LABELS[recurrence.diagnosis];

    return {
      skill: recurrence.skill,
      skillLabel,
      diagnosis: recurrence.diagnosis,
      diagnosisLabel,
      attempts: recurrence.attempts.length,
      sessions: recurrence.sessions,
      lastAt: recurrence.lastAt,
      materials,
      hypothesis: `parece que ${diagnosisLabel} em ${skillLabel}`,
    };
  });
}

/** pt-BR words for the common skill tokens; unknown tokens stay readable. */
const SKILL_WORD_LABELS: Record<string, string> = {
  adicao: "adição",
  analise: "análise",
  assintotica: "assintótica",
  execucao: "execução",
  graficos: "gráficos",
  leitura: "leitura",
  reagrupamento: "reagrupamento",
  selecao: "seleção",
};

/** `adicao-com-reagrupamento` → "Adição com reagrupamento"; never an engine token. */
export function patternSkillLabel(skill: string): string {
  const words = skill
    .replaceAll("_", "-")
    .split("-")
    .filter((word) => word.length > 0)
    .map((word) => SKILL_WORD_LABELS[word] ?? word);
  if (words.length === 0) return skill;
  const [first, ...rest] = words;
  return [first === undefined ? "" : first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(" ");
}

function sourceTitles(evidence: DatabaseSync | null): Map<string, string> {
  const titles = new Map<string, string>();
  if (evidence === null) return titles;

  const rows = evidence.prepare("SELECT source_id, title FROM sources ORDER BY source_id").all() as Row[];
  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    const title = typeof row["title"] === "string" ? row["title"].trim() : "";
    titles.set(sourceId, title.length > 0 && title.toLowerCase() !== "fonte" ? title : sourceId);
  }
  return titles;
}

function sourceIdsOfTarget(target: Target, byId: ReadonlyMap<string, Target>): string[] {
  const ids = new Set<string>();
  collectSourceIds(target, ids);

  const parentId = target.lineage?.from;
  const parent = parentId === undefined ? undefined : byId.get(parentId);
  if (parent !== undefined) collectSourceIds(parent, ids);
  return [...ids];
}

function collectSourceIds(target: Target, ids: Set<string>): void {
  const publicSource = target.publicParameters?.["sourceId"];
  if (typeof publicSource === "string" && publicSource.length > 0) ids.add(publicSource);
  for (const sourceId of target.sourceIds ?? []) if (sourceId.length > 0) ids.add(sourceId);
}

/**
 * Each source with its main chapters and, per chapter, how many targets of each
 * reading category are already met. S-258: front and back matter is dropped,
 * the title matches Biblioteca, main chapters are numbered and due reviews are
 * counted per material and per chapter.
 */
export function progressoEstudo(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
  now: Date = new Date(),
): ProgressoBook[] {
  if (evidence === null) return [];

  const sourceRows = evidence.prepare("SELECT source_id, title, origin FROM sources ORDER BY source_id").all() as Row[];
  const chapterRows = evidence
    .prepare("SELECT source_id, ord, title FROM source_chapters ORDER BY source_id, ord")
    .all() as Row[];

  const chaptersBySource = new Map<string, { ord: number; title: string }[]>();
  for (const row of chapterRows) {
    const sourceId = String(row["source_id"]);
    const chapters = chaptersBySource.get(sourceId) ?? [];
    chapters.push({ ord: Number(row["ord"]), title: String(row["title"]) });
    chaptersBySource.set(sourceId, chapters);
  }

  const filled = filledSlotsByTarget(learner);
  const progress = categoryProgress(targets, filled);
  const lastStudied = lastStudiedBySource(learner);
  const due = dueTargetsBySource(learner, targets, now);

  return sourceRows.map((row): ProgressoBook => {
    const sourceId = String(row["source_id"]);
    const title = materialTitle(
      typeof row["title"] === "string" ? row["title"] : undefined,
      typeof row["origin"] === "string" ? row["origin"] : undefined,
      sourceId,
    );
    let position = 0;
    const chapters: ProgressoChapter[] = [];
    for (const chapter of chaptersBySource.get(sourceId) ?? []) {
      if (isFrontOrBackMatter(chapter.title)) continue;
      position += 1;
      const byCategory = {} as Record<ReadingCategory, CategoryProgress>;
      for (const category of READING_CATEGORIES) {
        byCategory[category] = progress.get(`${sourceId}\u0000${chapter.ord}\u0000${category}`) ?? {
          met: 0,
          total: 0,
        };
      }
      chapters.push({
        ord: chapter.ord,
        number: position,
        title: materialChapterTitle(chapter.title),
        byCategory,
        dueCount: due.chapter.get(`${sourceId}\u0000${chapter.ord}`) ?? 0,
        stage: chapterStage(byCategory),
      });
    }
    return {
      sourceId,
      title,
      lastStudiedAt: lastStudied.get(sourceId) ?? null,
      dueCount: due.source.get(sourceId) ?? 0,
      chapters,
    };
  });
}

interface DueTargets {
  source: Map<string, number>;
  chapter: Map<string, number>;
}

/** Schedule entries due by `now`, grouped by the source and chapter of their target. */
function dueTargetsBySource(learner: DatabaseSync | null, targets: readonly Target[], now: Date): DueTargets {
  const due: DueTargets = { source: new Map(), chapter: new Map() };
  if (learner === null || !hasTable(learner, "schedule")) return due;

  const rows = learner.prepare("SELECT target_id, due_at FROM schedule WHERE archived = 0").all() as Row[];
  const nowMs = now.getTime();
  const dueRows = rows.filter((row) => {
    const at = Date.parse(String(row["due_at"]));
    return Number.isFinite(at) && at <= nowMs;
  });
  if (dueRows.length === 0) return due;

  const byId = new Map(targets.map((target) => [target.targetId, target]));
  const exerciseRows = learner.prepare("SELECT DISTINCT target_json FROM exercises").all() as Row[];
  for (const row of exerciseRows) {
    let target: Target;
    try {
      target = JSON.parse(String(row["target_json"])) as Target;
    } catch {
      continue;
    }
    if (target !== null && typeof target === "object" && !byId.has(target.targetId)) {
      byId.set(target.targetId, target);
    }
  }

  for (const row of dueRows) {
    const target = byId.get(String(row["target_id"]));
    if (target === undefined) continue;
    const ord = target.publicParameters?.["chapterOrd"];
    for (const sourceId of directSourceIdsOfTarget(target)) {
      due.source.set(sourceId, (due.source.get(sourceId) ?? 0) + 1);
      if (isPositiveInteger(ord)) {
        const key = `${sourceId}\u0000${ord}`;
        due.chapter.set(key, (due.chapter.get(key) ?? 0) + 1);
      }
    }
  }
  return due;
}

function directSourceIdsOfTarget(target: Target): string[] {
  const ids = new Set<string>();
  const publicSource = target.publicParameters?.["sourceId"];
  if (typeof publicSource === "string" && publicSource.length > 0) ids.add(publicSource);
  for (const sourceId of target.sourceIds ?? []) if (sourceId.length > 0) ids.add(sourceId);
  return [...ids];
}

/**
 * Each edital with its stored simulations and its progress per knowledge
 * object. A concurso target is any target whose
 * `publicParameters.profileId` names the edital (S-156).
 */
export function progressoConcursos(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
): ProgressoConcurso[] {
  if (evidence === null) return [];

  const filled = filledSlotsByTarget(learner);
  return readProfiles(evidence).map((profile): ProgressoConcurso => {
    const concursoTargets = targets.filter((target) => target.publicParameters["profileId"] === profile.profileId);
    return {
      profileId: profile.profileId,
      name: profile.title,
      simulations: readExamSummaries(learner, profile.profileId),
      objects: profile.knowledge.map((knowledge): ProgressoConcursoObject => {
        const matching = concursoTargets.filter((target) => namesSkill(target, knowledge.skill));
        return {
          label: knowledge.label,
          met: matching.filter((target) =>
            objectiveMet(
              target,
              (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
            ),
          ).length,
          total: matching.length,
        };
      }),
    };
  });
}

/**
 * S-169 — the Mapa relations from the evidence database. A profile opened
 * before the S-169 migration has no table yet, so a missing table means "no
 * relations", never a failed view. Proposed and approved rows are returned;
 * a rejected row stays stored but is never shown again.
 */
export function progressoRelations(evidence: DatabaseSync | null): ProgressoRelation[] {
  if (evidence === null || !hasTable(evidence, "concept_relations")) return [];

  const rows = evidence
    .prepare(
      `SELECT relation_id, from_target, to_target, kind, justification, quote, locator_json, source_id, status
         FROM concept_relations
        WHERE status IN ('proposed', 'approved')
        ORDER BY created_at, relation_id`,
    )
    .all() as Row[];

  return rows.map((row): ProgressoRelation => {
    const quote = row["quote"];
    const locator = row["locator_json"];
    const sourceId = row["source_id"];
    return {
      relationId: String(row["relation_id"]),
      from: String(row["from_target"]),
      to: String(row["to_target"]),
      kind: String(row["kind"]) as ConceptRelationKind,
      justification: String(row["justification"]),
      ...(quote === null || quote === undefined ? {} : { quote: String(quote) }),
      ...(locator === null || locator === undefined ? {} : { locator: JSON.parse(String(locator)) as unknown }),
      ...(sourceId === null || sourceId === undefined ? {} : { sourceId: String(sourceId) }),
      status: String(row["status"]) as "proposed" | "approved",
    };
  });
}

/**
 * S-200 — the coverage the `/coverage` command prints, computed here for the
 * Progresso section. Overall first, then one line per course; the course
 * selector picks a precomputed report, so opening the tab never calls Pi. Only
 * ids are returned, exactly like the command.
 */
export function progressoCoverage(
  evidence: DatabaseSync | null,
  catalog: { targets: readonly Target[]; courses: readonly Course[] },
): ProgressoCoverage {
  const courses = catalog.courses.map((course) => ({
    courseId: course.courseId,
    title: course.title,
    discipline: course.discipline,
  }));
  if (evidence === null) return { courses, lines: [] };

  const sourceRows = evidence
    .prepare(
      `SELECT sources.source_id AS source_id, COUNT(blocks.block_id) AS blocks
         FROM sources
         LEFT JOIN evidence AS blocks ON blocks.source_id = sources.source_id
        GROUP BY sources.source_id
        ORDER BY sources.source_id`,
    )
    .all() as Row[];
  const sources = sourceRows.map((row) => ({ sourceId: String(row["source_id"]), blocks: Number(row["blocks"]) }));
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));

  const lines: ProgressoCoverageLine[] = [
    { courseId: null, label: "todo o catálogo", report: copyCoverage(coverage({ targets: catalog.targets }, sources)) },
  ];
  for (const course of catalog.courses) {
    const targets = course.targets
      .map((targetId) => byId.get(targetId))
      .filter((target): target is Target => target !== undefined);
    lines.push({
      courseId: course.courseId,
      label: `percurso '${course.courseId}'`,
      report: copyCoverage(coverage({ targets }, sources)),
    });
  }

  return { courses, lines };
}

function copyCoverage(report: CoverageReport): ProgressoCoverageReport {
  return {
    targetsWithoutSources: [...report.targetsWithoutSources],
    missingSources: report.missingSources.map((pair) => ({ targetId: pair.targetId, sourceId: pair.sourceId })),
    uncoveredSkills: [...report.uncoveredSkills],
    unusedSources: [...report.unusedSources],
  };
}

/**
 * S-200 — the rubrics `/rubric <id>` accepts: the ones a bank imported into the
 * evidence store. The shipped writing rubric is always available, so the
 * section never starts empty.
 */
export function progressoRubricas(evidence: DatabaseSync | null): ProgressoRubricLine[] {
  const lines: ProgressoRubricLine[] = [shippedWritingRubric()];
  if (evidence === null || !hasTable(evidence, "rubrics")) return lines;

  const rows = evidence
    .prepare("SELECT rubric_id, official, payload_json FROM rubrics ORDER BY rubric_id")
    .all() as Row[];
  for (const row of rows) {
    const rubricId = String(row["rubric_id"]);
    if (lines.some((line) => line.rubricId === rubricId)) continue;
    lines.push({
      rubricId,
      official: Number(row["official"]) === 1,
      criteria: rubricCriteria(row["payload_json"] ?? null),
    });
  }
  return lines;
}

/** The rubric the English pack always ships, so the section never starts empty. */
function shippedWritingRubric(): ProgressoRubricLine {
  const fallback: ProgressoRubricLine = {
    rubricId: "writing-basic",
    official: false,
    criteria: ["Tarefa", "Organização", "Língua"],
  };
  try {
    const payload = readFileSync(
      new URL("../../src/packs/language-en/rubrics/writing-basic.json", import.meta.url),
      "utf8",
    );
    const parsed = JSON.parse(payload) as { rubricId?: unknown; official?: unknown; criteria?: unknown };
    if (typeof parsed.rubricId !== "string" || !Array.isArray(parsed.criteria)) return fallback;
    return {
      rubricId: parsed.rubricId,
      official: parsed.official === true,
      criteria: parsed.criteria.flatMap((criterion) => {
        if (criterion === null || typeof criterion !== "object") return [];
        const title = (criterion as { title?: unknown }).title;
        return typeof title === "string" && title.trim().length > 0 ? [title] : [];
      }),
    };
  } catch {
    return fallback;
  }
}

function rubricCriteria(payload: SQLOutputValue): string[] {
  try {
    const parsed = JSON.parse(String(payload)) as { criteria?: unknown };
    if (!Array.isArray(parsed.criteria)) return [];
    return parsed.criteria.flatMap((criterion) => {
      if (criterion === null || typeof criterion !== "object") return [];
      const title = (criterion as { title?: unknown }).title;
      return typeof title === "string" && title.trim().length > 0 ? [title] : [];
    });
  } catch {
    return [];
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/**
 * One line per catalog target for the Mapa panel: its mark, the open gaps that
 * touch it (own skill or a blocked prerequisite) and the prerequisite that
 * should be studied first.
 */
export function progressoConcepts(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
): ProgressoConcept[] {
  const marks = new Map<string, MapMark>();
  const ownGaps = new Map<string, Gap[]>();

  for (const target of targets) {
    const own = gaps.filter((gap) => target.skills?.includes(gap.skill) ?? false);
    const blocking = blockingGaps(target, { targets }, gaps);
    const unique = new Map<string, Gap>();
    for (const gap of [...own, ...blocking]) unique.set(`${gap.skill}\u0000${gap.diagnosis}`, gap);
    ownGaps.set(target.targetId, [...unique.values()]);

    if (unique.size > 0) {
      marks.set(target.targetId, "gap");
      continue;
    }
    const met = objectiveMet(
      target,
      (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
    );
    marks.set(target.targetId, met ? "met" : "open");
  }

  return targets.map((target): ProgressoConcept => {
    const deps = target.deps ?? [];
    const prerequisite = deps.find((dep) => marks.get(dep) === "gap") ?? deps[0] ?? null;
    return {
      targetId: target.targetId,
      statement: target.statement,
      mark: marks.get(target.targetId) ?? "open",
      gaps: (ownGaps.get(target.targetId) ?? []).map((gap) => ({ skill: gap.skill, diagnosis: gap.diagnosis })),
      prerequisite,
    };
  });
}

function categoryProgress(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
): Map<string, CategoryProgress> {
  const progress = new Map<string, CategoryProgress>();
  for (const target of targets) {
    const sourceId = target.publicParameters["sourceId"];
    const ord = target.publicParameters["chapterOrd"];
    const category = target.publicParameters["category"];
    if (typeof sourceId !== "string" || !isPositiveInteger(ord) || !isReadingCategory(category)) continue;

    const key = `${sourceId}\u0000${ord}\u0000${category}`;
    const counts = progress.get(key) ?? { met: 0, total: 0 };
    counts.total += 1;
    if (
      objectiveMet(
        target,
        (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
      )
    ) {
      counts.met += 1;
    }
    progress.set(key, counts);
  }
  return progress;
}

/** A concurso target names its skill in public parameters (S-156), with a catalog fallback. */
function namesSkill(target: Target, skill: string): boolean {
  const named = target.publicParameters["skill"];
  if (typeof named === "string") return named === skill;
  return target.skills?.includes(skill) ?? false;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isReadingCategory(value: unknown): value is ReadingCategory {
  return typeof value === "string" && (READING_CATEGORIES as readonly string[]).includes(value);
}

function filledSlotsByTarget(learner: DatabaseSync | null): Map<string, SlotKind[]> {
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

/** Mirrors `listExamResults` restricted to one edital; diagnostic trainings stay out. */
function readExamSummaries(learner: DatabaseSync | null, profileId: string): ExamResultSummary[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(
      `SELECT exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, correct, total, pending, mode
         FROM exam_results
        WHERE profile_id = ?
        ORDER BY submitted_at DESC, rowid DESC`,
    )
    .all(profileId) as Row[];

  return rows
    .filter((row) => String(row["mode"] ?? "simulation") !== "diagnostic")
    .map((row) => {
      const mode = row["mode"] === "diagnostic" ? "diagnostic" : "simulation";
      return {
        examId: String(row["exam_id"]),
        bankId: String(row["bank_id"]),
        profileId: row["profile_id"] === null ? null : String(row["profile_id"]),
        startedAt: String(row["started_at"]),
        submittedAt: String(row["submitted_at"]),
        minutes: Number(row["minutes"]),
        n: Number(row["n"]),
        correct: Number(row["correct"]),
        total: Number(row["total"]),
        pending: Number(row["pending"]),
        mode,
      };
    });
}

const EXAM_RESULT_COLUMNS =
  "exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, skills_filter_json, correct, total, pending, items_json, report_text";

/** Mirrors `getExamResult`: the stored row with its items and report. */
export function readExamResult(learner: DatabaseSync | null, examId: string): ExamResult | null {
  if (learner === null) return null;
  const row = learner.prepare(`SELECT ${EXAM_RESULT_COLUMNS} FROM exam_results WHERE exam_id = ?`).get(examId) as
    | Row
    | undefined;
  return row === undefined ? null : hydrateExamResult(row);
}

/** Mirrors `listExamResults` without a limit, for `summarizeProgress`. */
export function readExamResults(learner: DatabaseSync | null): ExamResult[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(`SELECT ${EXAM_RESULT_COLUMNS} FROM exam_results ORDER BY submitted_at DESC, rowid DESC`)
    .all() as Row[];
  return rows.map(hydrateExamResult);
}

function hydrateExamResult(row: Row): ExamResult {
  const skillsFilter = row["skills_filter_json"];
  return {
    examId: String(row["exam_id"]),
    bankId: String(row["bank_id"]),
    profileId: row["profile_id"] === null ? null : String(row["profile_id"]),
    startedAt: String(row["started_at"]),
    submittedAt: String(row["submitted_at"]),
    minutes: Number(row["minutes"]),
    n: Number(row["n"]),
    skillsFilter: skillsFilter === null ? null : (JSON.parse(String(skillsFilter)) as string[]),
    correct: Number(row["correct"]),
    total: Number(row["total"]),
    pending: Number(row["pending"]),
    items: JSON.parse(String(row["items_json"])) as ExamResult["items"],
    reportText: String(row["report_text"]),
  };
}

interface RecurrenceScan {
  closed: RecurrenceAttempt[];
  /** The target stored with each attempt, so a pattern can name its materials. */
  targetsByAttempt: Map<string, Target>;
}

export function filledSlots(learner: DatabaseSync | null): Map<string, SlotKind[]> {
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

function scanRecurrences(learner: DatabaseSync | null): RecurrenceScan {
  if (learner === null) return { closed: [], targetsByAttempt: new Map() };

  const rows = learner
    .prepare(
      `SELECT attempts.attempt_id, attempts.session_id, attempts.phase, attempts.item_id,
              attempts.production, attempts.values_json, attempts.source_visibility,
              attempts.hint_level, attempts.diagnosis, attempts.item_tainted_at_production,
              attempts.created_at, exercises.target_json
         FROM attempts
         JOIN exercises ON exercises.session_id = attempts.session_id
        ORDER BY attempts.session_id, attempts.rowid`,
    )
    .all() as Row[];

  const upheld = new Set(
    (learner.prepare("SELECT attempt_id FROM contests WHERE outcome = 'upheld'").all() as Row[]).map((row) =>
      String(row["attempt_id"]),
    ),
  );

  const buckets = new Map<string, { target: Target; attempts: Attempt[] }>();
  for (const row of rows) {
    const sessionId = String(row["session_id"]);
    const target = JSON.parse(String(row["target_json"])) as Target;
    const bucket = buckets.get(sessionId) ?? { target, attempts: [] };
    bucket.attempts.push(hydrateAttempt(row, sessionId, target));
    buckets.set(sessionId, bucket);
  }

  const closed: RecurrenceAttempt[] = [];
  const targetsByAttempt = new Map<string, Target>();
  for (const [sessionId, bucket] of buckets) {
    bucket.attempts.forEach((attempt, index) => {
      targetsByAttempt.set(attempt.attemptId, bucket.target);
      if (attempt.phase !== "ClosedAttempt" && attempt.phase !== "Vary") return;
      closed.push({
        attemptId: attempt.attemptId,
        sessionId,
        targetId: bucket.target.targetId,
        skills: bucket.target.skills ?? [],
        diagnosis: attempt.diagnosis ?? null,
        unaided: isUnaided(attempt.hintLevel) && !taintedAtProduction(bucket.attempts, index),
        contestedUpheld: upheld.has(attempt.attemptId),
        at: attempt.createdAt,
      });
    });
  }
  return { closed, targetsByAttempt };
}

export function recurrences(learner: DatabaseSync | null): Recurrence[] {
  return recurring(scanRecurrences(learner).closed);
}

/** S-212 — the cross-material patterns built from one scan of the store. */
export function patternsOf(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
): ProgressoPattern[] {
  const scan = scanRecurrences(learner);
  return progressoPatterns(evidence, recurring(scan.closed), scan.targetsByAttempt, catalog.targets);
}

/** Restores the fields `taintedAtProduction` and the recurrence view read. */
function hydrateAttempt(row: Row, sessionId: string, target: Target): Attempt {
  const tainted = row["item_tainted_at_production"];
  const diagnosis = row["diagnosis"] === null ? undefined : (String(row["diagnosis"]) as Diagnosis);
  return {
    attemptId: String(row["attempt_id"]),
    targetId: target.targetId,
    sessionId,
    phase: row["phase"] === null ? "ClosedAttempt" : (String(row["phase"]) as Phase),
    itemId: row["item_id"] === null ? target.targetId : String(row["item_id"]),
    production: String(row["production"]),
    values: JSON.parse(String(row["values_json"])) as Readonly<Record<string, unknown>>,
    sourceVisibility: String(row["source_visibility"]) as ExerciseState["sourceVisibility"],
    hintLevel: String(row["hint_level"]) as HintLevel,
    ...(diagnosis === undefined ? {} : { diagnosis }),
    ...(tainted === null || tainted === undefined ? {} : { itemTaintedAtProduction: Number(tainted) !== 0 }),
    createdAt: String(row["created_at"]),
  };
}

export function gapEvents(learner: DatabaseSync | null): GapEvent[] {
  if (learner === null) return [];
  const rows = learner
    .prepare("SELECT at, kind, skill, diagnosis, reason, attempt_ids_json FROM gap_events ORDER BY id")
    .all() as Row[];
  return rows.map(
    (row): GapEvent => ({
      at: String(row["at"]),
      kind: String(row["kind"]) as GapEvent["kind"],
      skill: String(row["skill"]),
      diagnosis: String(row["diagnosis"]) as GapEvent["diagnosis"],
      reason: String(row["reason"]) as GapEvent["reason"],
      attemptIds: JSON.parse(String(row["attempt_ids_json"])) as string[],
    }),
  );
}

export function progressView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  timeZone: string,
  now: Date,
): ProgressView {
  const scan = scanRecurrences(learner);
  const recurrenceList = recurring(scan.closed);
  const gapList = openGaps(recurrenceList, gapEvents(learner));
  const summary = summarizeProgress(readExamResults(learner), recurrenceList);

  return {
    area: "progress",
    recurrences: recurrenceList.map(
      (entry): RecurrenceLine => ({
        skill: entry.skill,
        diagnosis: entry.diagnosis,
        attempts: entry.attempts.length,
        sessions: entry.sessions,
        lastAt: entry.lastAt,
      }),
    ),
    patterns: progressoPatterns(evidence, recurrenceList, scan.targetsByAttempt, catalog.targets),
    gaps: gapList.map(
      (entry): GapLine => ({
        skill: entry.skill,
        diagnosis: entry.diagnosis,
        attempts: entry.attempts.length,
        sessions: entry.sessions,
        openedAt: entry.openedAt,
      }),
    ),
    portfolio: portfolioView(learner),
    usage: usageView(learner, timeZone, now),
    estudo: progressoEstudo(evidence, learner, catalog.targets, now),
    concursos: progressoConcursos(evidence, learner, catalog.targets),
    provas: {
      skills: summary.skills,
      banks: summary.banks,
      examCount: summary.examCount,
      text: formatProgress(summary),
    },
    concepts: progressoConcepts(catalog.targets, filledSlots(learner), gapList),
    relations: progressoRelations(evidence),
    coverage: progressoCoverage(evidence, catalog),
    rubrics: progressoRubricas(evidence),
    mapCourses: catalog.courses.map((course) => ({
      courseId: course.courseId,
      title: course.title,
      discipline: course.discipline,
    })),
    actions: [
      { label: "progresso", command: "/progress" },
      { label: "portfólio", command: "/portfolio" },
      { label: "uso", command: "/usage" },
    ],
  };
}

function portfolioView(learner: DatabaseSync | null): PortfolioView {
  if (learner === null) return { closed: [], counts: [] };

  const investigationRows = learner
    .prepare("SELECT id, question, outcome, created_at, closed_at FROM investigations ORDER BY created_at, id")
    .all() as Row[];
  const entryRows = learner
    .prepare(
      "SELECT investigation_id, kind, author, text, at FROM investigation_entries ORDER BY investigation_id, position",
    )
    .all() as Row[];

  const entriesByInvestigation = new Map<string, { kind: string; author: string; text: string; at: string }[]>();
  for (const row of entryRows) {
    const investigationId = String(row["investigation_id"]);
    const list = entriesByInvestigation.get(investigationId) ?? [];
    list.push({
      kind: String(row["kind"]),
      author: String(row["author"]),
      text: String(row["text"]),
      at: String(row["at"]),
    });
    entriesByInvestigation.set(investigationId, list);
  }

  const investigations: PortfolioInvestigation[] = investigationRows.map((row) => {
    const investigationId = String(row["id"]);
    return {
      investigationId,
      question: String(row["question"]),
      outcome: row["outcome"] === null ? null : (String(row["outcome"]) as PortfolioInvestigation["outcome"]),
      createdAt: String(row["created_at"]),
      closedAt: row["closed_at"] === null ? null : String(row["closed_at"]),
      entries: (entriesByInvestigation.get(investigationId) ?? []).map(
        (entry): PortfolioEntry => ({
          kind: entry.kind as PortfolioEntry["kind"],
          author: entry.author as PortfolioEntry["author"],
          text: entry.text,
          at: entry.at,
        }),
      ),
    };
  });

  const attempts = (
    learner
      .prepare("SELECT attempt_id, diagnosis FROM attempts WHERE diagnosis IS NOT NULL ORDER BY rowid")
      .all() as Row[]
  ).map((row) => ({
    attemptId: String(row["attempt_id"]),
    diagnosis: String(row["diagnosis"]) as Diagnosis,
  }));

  const sessionContests = (
    learner
      .prepare("SELECT contest_id, outcome FROM contests WHERE attempt_id NOT LIKE 'portfolio:%' ORDER BY rowid")
      .all() as Row[]
  ).flatMap((row): PortfolioReviewContest[] => {
    const outcome = contestOutcome(row["outcome"]);
    return outcome === null ? [] : [{ contestId: String(row["contest_id"]), outcome }];
  });

  const countContests = (
    learner
      .prepare(
        "SELECT contest_id, attempt_id, outcome FROM contests WHERE attempt_id LIKE 'portfolio:%' ORDER BY rowid",
      )
      .all() as Row[]
  ).flatMap((row): PortfolioContest[] => {
    const countId = portfolioCountIdFromContest({ attemptId: String(row["attempt_id"]) });
    const outcome = contestOutcome(row["outcome"]);
    return countId === null || outcome === null ? [] : [{ contestId: String(row["contest_id"]), countId, outcome }];
  });

  const counts = habitCounts({ investigations, attempts, contests: sessionContests });
  const hidden = hiddenCountIds(countContests);

  return {
    closed: investigations
      .filter((investigation) => investigation.closedAt !== null)
      .map((investigation) => ({
        investigationId: investigation.investigationId,
        question: investigation.question,
        outcome: investigation.outcome,
        closedAt: investigation.closedAt ?? "",
      })),
    counts: counts.filter((count: HabitCount) => !hidden.has(count.countId)),
  };
}

function contestOutcome(value: SQLOutputValue | undefined): PortfolioContest["outcome"] | null {
  return value === "pending" || value === "upheld" || value === "rejected" ? value : null;
}

function usageView(learner: DatabaseSync | null, timeZone: string, now: Date): UsageView {
  const rows = learner === null ? [] : (learner.prepare("SELECT * FROM model_usage ORDER BY id").all() as Row[]);
  const latest = learner
    ?.prepare("SELECT session_id FROM exercises ORDER BY updated_at DESC, session_id LIMIT 1")
    .get() as Row | undefined;
  const sessionId = latest === undefined || latest["session_id"] === null ? null : String(latest["session_id"]);

  return {
    timeZone,
    sessionId,
    session: totalsOf(rows, sessionId === null ? {} : { sessionId }, timeZone),
    day: totalsOf(rows, { day: dayKey(now.toISOString(), timeZone) }, timeZone),
    month: totalsOf(rows, { month: monthKey(now.toISOString(), timeZone) }, timeZone),
  };
}

function totalsOf(
  rows: readonly Row[],
  query: { sessionId?: string; day?: string; month?: string },
  timeZone: string,
): UsageTotals {
  const totals: UsageTotals = { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 };
  for (const row of rows) {
    const at = String(row["at"]);
    const rowSessionId = row["session_id"] === null ? null : String(row["session_id"]);
    if (query.sessionId !== undefined && rowSessionId !== query.sessionId) continue;
    if (query.day !== undefined && dayKey(at, timeZone) !== query.day) continue;
    if (query.month !== undefined && monthKey(at, timeZone) !== query.month) continue;

    totals.requests += 1;
    totals.inputTokens += Number(row["input_tokens"]);
    totals.outputTokens += Number(row["output_tokens"]);
    if (row["cost_usd"] === null || row["cost_usd"] === undefined) totals.unpricedRequests += 1;
    else totals.costUsd += Number(row["cost_usd"]);
  }
  totals.costUsd = Math.round(totals.costUsd * 1e12) / 1e12;
  return totals;
}

export const views: Record<string, ViewBuilder> = {
  progress: ({ databases, options, timeZone, now, paths }) =>
    progressView(
      databases.learner,
      databases.evidence,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      timeZone,
      now,
    ),
  "progresso.estudo": ({ databases, options, now, paths }) =>
    progressoEstudo(
      databases.evidence,
      databases.learner,
      (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
      now,
    ),
  "progresso.concursos": ({ databases, options, paths }) =>
    progressoConcursos(
      databases.evidence,
      databases.learner,
      (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
    ),
};
