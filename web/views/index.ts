/**
 * S-112 — read-only views behind the web menu.
 *
 * The browser never reaches SQLite: `loadView` opens the active profile's two
 * databases with `new DatabaseSync(path, { readOnly: true })`, reads rows and
 * hands plain JSON to `GET /api/view/<area>`. A write attempt on those handles
 * throws, so the web cannot change pedagogical state (invariant 6).
 *
 * The stores in `src/state` are not used here on purpose: their constructors
 * run `openDatabase`, which creates tables and applies migrations. The SELECTs
 * below mirror the read shapes of `listSources`, `usageTotals` and friends and
 * reuse the pure core helpers (`objectiveMet`, `recurring`, `openGaps`, …).
 *
 * Biblioteca fails closed: `.web-state.json` is the harness state S-113 writes
 * on every state change. A missing, malformed or stale file counts as hidden,
 * and while hidden the view lists ids and counts only — no synthesis text, no
 * figure and no video link.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import {
  drawQuestions,
  type ExamParameters,
  type ExamProfile,
  type ExamResult,
  type ExamResultSummary,
  readExamParameters,
} from "../../src/core/exam.ts";
import { blockingGaps, type Gap, type GapEvent, openGaps } from "../../src/core/gaps.ts";
import type { MapMark } from "../../src/core/map.ts";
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
import {
  type BankPerformance,
  formatProgress,
  type SkillPerformance,
  summarizeProgress,
} from "../../src/core/progress.ts";
import { type Recurrence, type RecurrenceAttempt, recurring } from "../../src/core/recurrence.ts";
import { nextSlot, type Routine, type RoutineException, type Slot } from "../../src/core/routine.ts";
import type { Attempt, Diagnosis, ExerciseState, HintLevel, Phase, SlotKind, Target } from "../../src/core/types.ts";
import { dayKey, learnerTimeZone, monthKey, type UsageTotals } from "../../src/core/usage.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import type { BankStats, QuestionBankOrigin, QuestionKind, QuestionMeta } from "../../src/state/evidence-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

import { bibliotecaLista, type LibraryView } from "./biblioteca.ts";
import {
  type ConfigBackupsView,
  type ConfigBudgetView,
  type ConfigProfilesView,
  type ConfigRoutineView,
  configBackupsView,
  configBudgetView,
  configProfilesView,
  configRoutineView,
} from "./config.ts";
import { type InicioView, inicioView } from "./inicio.ts";
import {
  type ProgressoBook,
  type ProgressoConcept,
  type ProgressoConcurso,
  type ProgressoProvas,
  progressoConcepts,
  progressoConcursos,
  progressoEstudo,
} from "./progresso.ts";

export type {
  FigureLine,
  LibraryChapterLine,
  LibrarySourceLine,
  LibraryView,
  SynthesisLine,
  VideoLine,
} from "./biblioteca.ts";
export type {
  ConfigBackupsView,
  ConfigBudgetView,
  ConfigProfileLine,
  ConfigProfilesView,
  ConfigRoutineDayLine,
  ConfigRoutineExceptionLine,
  ConfigRoutineView,
  ConfigSubView,
} from "./config.ts";
export type {
  InicioConcursoLine,
  InicioResumeLine,
  InicioRoutineLine,
  InicioView,
  InicioWeakestLine,
  InicioWeekLine,
} from "./inicio.ts";
export type {
  CategoryProgress,
  ProgressoBook,
  ProgressoChapter,
  ProgressoConcept,
  ProgressoConcurso,
  ProgressoConcursoObject,
  ProgressoProvas,
  ReadingCategory,
} from "./progresso.ts";

type Row = Record<string, SQLOutputValue>;

/** The four original menu areas. The string is also the URL suffix. */
export const VIEW_AREAS = ["disciplines", "library", "progress", "reviews"] as const;

/**
 * S-133 — the "Provas e concursos" sub-views. They share one area in the menu
 * and are read from `/api/view/provas.<tab>`; `provas.banco` and
 * `provas.simulado` take the id as a query parameter.
 */
export const PROVAS_VIEWS = [
  "provas.perfis",
  "provas.bancos",
  "provas.banco",
  "provas.simulados",
  "provas.simulado",
  "provas.desempenho",
] as const;

export type ProvasView = (typeof PROVAS_VIEWS)[number];

export function isProvasView(value: string): value is ProvasView {
  return (PROVAS_VIEWS as readonly string[]).includes(value);
}

/** S-134 — the simulation view the conversation card reads while an exam runs. */
export const EXAM_VIEWS = ["exam.current"] as const;

export type ExamView = (typeof EXAM_VIEWS)[number];

export function isExamView(value: string): value is ExamView {
  return (EXAM_VIEWS as readonly string[]).includes(value);
}

/** S-140 — the read-only state of the study flow: chapter, phase, item and slots. */
export const STUDY_VIEWS = ["study.current"] as const;

export type StudyView = (typeof STUDY_VIEWS)[number];

export function isStudyView(value: string): value is StudyView {
  return (STUDY_VIEWS as readonly string[]).includes(value);
}

/** S-146 — the Biblioteca list: chapters, items per chapter and library gaps. */
export const BIBLIOTECA_VIEWS = ["biblioteca.lista"] as const;

export type BibliotecaView = (typeof BIBLIOTECA_VIEWS)[number];

export function isBibliotecaView(value: string): value is BibliotecaView {
  return (BIBLIOTECA_VIEWS as readonly string[]).includes(value);
}

/** S-147 — the Início home: today's plan, the concurso and the week. */
export const INICIO_VIEWS = ["inicio"] as const;

export type InicioViewArea = (typeof INICIO_VIEWS)[number];

export function isInicioView(value: string): value is InicioViewArea {
  return (INICIO_VIEWS as readonly string[]).includes(value);
}

/**
 * S-148 — the Configurações sub-views. The page sends every edit as an existing
 * command; these payloads are read-only.
 */
export const CONFIG_VIEWS = ["config.rotina", "config.backups", "config.perfis", "config.orcamento"] as const;

export type ConfigViewArea = (typeof CONFIG_VIEWS)[number];

export function isConfigView(value: string): value is ConfigViewArea {
  return (CONFIG_VIEWS as readonly string[]).includes(value);
}

/** S-151 — the Progresso sub-tabs with their own payload. */
export const PROGRESSO_VIEWS = ["progresso.estudo", "progresso.concursos"] as const;

export type ProgressoView = (typeof PROGRESSO_VIEWS)[number];

export function isProgressoView(value: string): value is ProgressoView {
  return (PROGRESSO_VIEWS as readonly string[]).includes(value);
}

export type ViewArea =
  | (typeof VIEW_AREAS)[number]
  | ProvasView
  | ExamView
  | StudyView
  | BibliotecaView
  | InicioViewArea
  | ConfigViewArea
  | ProgressoView;

export function isViewArea(value: string): value is ViewArea {
  return (
    (VIEW_AREAS as readonly string[]).includes(value) ||
    isProvasView(value) ||
    isExamView(value) ||
    isStudyView(value) ||
    isBibliotecaView(value) ||
    isInicioView(value) ||
    isConfigView(value) ||
    isProgressoView(value)
  );
}

/** One button; the browser sends `command` through `POST /api/input`. */
export interface ViewAction {
  label: string;
  command: string;
}

export type ViewMark = MapMark;

export interface TargetLine {
  targetId: string;
  statement: string;
  discipline: string | null;
  retention: Target["retention"];
  mark: ViewMark;
  glyph: string;
  actions: ViewAction[];
}

export interface DisciplineGroup {
  name: string;
  targets: TargetLine[];
}

export interface CourseLine {
  courseId: string;
  title: string;
  discipline: string;
  targets: TargetLine[];
  actions: ViewAction[];
}

export interface DisciplinesView {
  area: "disciplines";
  disciplines: DisciplineGroup[];
  courses: CourseLine[];
  actions: ViewAction[];
}

export interface RecurrenceLine {
  skill: string;
  diagnosis: Diagnosis;
  attempts: number;
  sessions: number;
  lastAt: string;
}

export interface GapLine {
  skill: string;
  diagnosis: Diagnosis;
  attempts: number;
  sessions: number;
  openedAt: string;
}

export interface ClosedInvestigationLine {
  investigationId: string;
  question: string;
  outcome: string | null;
  closedAt: string;
}

export interface PortfolioView {
  closed: ClosedInvestigationLine[];
  counts: HabitCount[];
}

export interface UsageView {
  timeZone: string;
  sessionId: string | null;
  session: UsageTotals;
  day: UsageTotals;
  month: UsageTotals;
}

export interface ProgressView {
  area: "progress";
  recurrences: RecurrenceLine[];
  gaps: GapLine[];
  portfolio: PortfolioView;
  usage: UsageView;
  /** S-151 — the Estudo sub-tab: books, chapters and category progress. */
  estudo: ProgressoBook[];
  /** S-151 — the Concursos sub-tab: simulations and per-object progress. */
  concursos: ProgressoConcurso[];
  /** S-151 — the Provas sub-tab, computed exactly as `/progress` (S-120). */
  provas: ProgressoProvas;
  /** S-151 — Mapa details: mark, gaps and the prerequisite to study first. */
  concepts: ProgressoConcept[];
  /** S-151 — the courses the Mapa can draw with `/api/view/map`. */
  mapCourses: { courseId: string; title: string; discipline: string }[];
  actions: ViewAction[];
}

export interface RoutineView {
  week: Routine["week"];
  timeZone: string;
  next: { date: string; slot: Slot } | null;
}

export interface DueLine {
  targetId: string;
  question: string;
  dueAt: string;
  retrievals: number;
  /** S-151 — the shared discipline filter. */
  discipline: string | null;
  /** S-151 — set when the target carries `publicParameters.profileId` (S-156). */
  concurso: { profileId: string; name: string } | null;
  actions: ViewAction[];
}

export interface ReviewsView {
  area: "reviews";
  due: DueLine[];
  routine: RoutineView | null;
  /** S-151 — the disciplines the filter offers. */
  disciplines: string[];
  actions: ViewAction[];
}

/** A bank as the perfil card shows it: metadata and the shared count. */
export interface ProfileBankLine {
  bankId: string;
  origin: QuestionBankOrigin;
  board?: string;
  year?: number;
  questionCount: number;
}

/** One edital with its sections, knowledge objects and linked banks (S-125). */
export interface ExamProfileLine {
  profileId: string;
  title: string;
  board: string;
  year: number;
  examDate?: string;
  durationMinutes: number;
  optionsPerQuestion: 4 | 5;
  sections: ExamProfile["sections"];
  knowledge: ExamProfile["knowledge"];
  scoringNotes?: string;
  banks: ProfileBankLine[];
  actions: ViewAction[];
}

export interface ProvasPerfisView {
  area: "provas.perfis";
  profiles: ExamProfileLine[];
  actions: ViewAction[];
}

/** One bank with its S-103 counts; never a key. */
export interface BankLine {
  bankId: string;
  origin: QuestionBankOrigin;
  board?: string;
  year?: number;
  profileId?: string;
  questionCount: number;
  stats: BankStats;
}

export interface ProvasBancosView {
  area: "provas.bancos";
  banks: BankLine[];
  actions: ViewAction[];
}

/** A figure as the browser inlines it; the bytes come from `/api/figure/<id>`. */
export interface QuestionFigureLine {
  assetId: string;
  caption: string | null;
  ord: number;
}

/** One question as the browser shows it: statement, options, figure ids. No key. */
export interface BrowserQuestion {
  questionId: string;
  kind: QuestionKind;
  statement: string;
  options?: string[];
  skills?: string[];
  figures: QuestionFigureLine[];
}

export interface ProvasBancoView {
  area: "provas.banco";
  bank: BankLine | null;
  /** True while a simulation runs: no statement may be read ahead. */
  blocked: boolean;
  message: string | null;
  questions: BrowserQuestion[];
  actions: ViewAction[];
}

/** One stored simulation (S-119); the report opens through `provas.simulado`. */
export interface ExamResultLine extends ExamResultSummary {
  actions: ViewAction[];
}

export interface ProvasSimuladosView {
  area: "provas.simulados";
  results: ExamResultLine[];
  actions: ViewAction[];
}

export interface ProvasSimuladoView {
  area: "provas.simulado";
  examId: string | null;
  result: ExamResult | null;
  actions: ViewAction[];
}

/** The S-120 summary, unchanged; the page draws bars from these numbers. */
export interface ProvasDesempenhoView {
  area: "provas.desempenho";
  skills: SkillPerformance[];
  banks: BankPerformance[];
  examCount: number;
  /** The exact `/progress` text, so the tab cannot disagree with the TUI. */
  text: string;
  actions: ViewAction[];
}

/**
 * S-134 — the question in front of the learner during a simulation. It carries
 * only the item being answered: no key, no rubric and nothing about the
 * correctness of earlier answers (the exam is scored after submission).
 */
export interface ExamCurrentView {
  area: "exam.current";
  /** Null only when the state names no known session yet (nothing to show). */
  examId: string | null;
  /** 1-based position of the current question; 0 when there is no known session. */
  index: number;
  total: number;
  /** Null only when every question was answered and the learner is about to submit. */
  kind: "multiple_choice" | "discursive" | "short_answer" | null;
  statement: string | null;
  options: string[];
  /** Figure ids of the current question only; the client asks `/api/figure/<id>`. */
  figureIds: string[];
  deadlineAt: string | null;
}

/**
 * S-140 — what the web study flow needs, and nothing more. `item` appears only
 * while the source is closed; the key and the earlier attempt verdicts never
 * leave the store. `chapter` is the target's page range (metadata already shown
 * by the chapter list), never the chapter text.
 */
export interface StudyCurrentView {
  area: "study.current";
  target: { targetId: string; statement: string; category: string | null };
  source: { sourceId: string; title: string } | null;
  chapter: { ord: number; title: string; startPage: number; endPage: number } | null;
  phase: Phase;
  sourceVisible: boolean;
  item: { prompt: string; options?: string[] } | null;
  slots: { slot: string; filled: boolean }[];
}

/** Raised by `loadView("study.current")` when the harness names no session. */
export class StudyNotActiveError extends Error {
  readonly status = 409;

  constructor(message = "nenhuma sessão de estudo ativa") {
    super(message);
    this.name = "StudyNotActiveError";
  }
}

/** Raised by `loadView("exam.current")` when no simulation is running. */
export class ExamNotActiveError extends Error {
  readonly status = 409;

  constructor(message = "nenhum simulado em andamento") {
    super(message);
    this.name = "ExamNotActiveError";
  }
}

export type View =
  | DisciplinesView
  | LibraryView
  | ProgressView
  | ReviewsView
  | ProvasPerfisView
  | ProvasBancosView
  | ProvasBancoView
  | ProvasSimuladosView
  | ProvasSimuladoView
  | ProvasDesempenhoView
  | ExamCurrentView
  | StudyCurrentView
  | InicioView
  | ConfigRoutineView
  | ConfigBackupsView
  | ConfigProfilesView
  | ConfigBudgetView
  | ProgressoBook[]
  | ProgressoConcurso[];

export interface HarnessState {
  phase: string | null;
  sourceVisibility: "visible" | "hidden";
  sessionId: string | null;
  targetId: string | null;
  updatedAt: string | null;
}

export interface ReadOnlyDatabases {
  learner: DatabaseSync | null;
  evidence: DatabaseSync | null;
  close(): void;
}

export interface LoadViewOptions {
  now?: Date | undefined;
  timeZone?: string | undefined;
  catalog?: CatalogSet | undefined;
  /** S-133: the bank (`provas.banco`) or exam (`provas.simulado`) to open. */
  id?: string | undefined;
}

const WEB_STATE_FILE = ".web-state.json";
const STALE_MS = 10 * 60 * 1000;

const MARK_GLYPH: Record<ViewMark, string> = {
  met: "✓",
  open: "·",
  gap: "⚠",
};

/**
 * Opens whichever profile databases exist with SQLite `readOnly`. A missing
 * file yields `null` (a fresh profile simply has no learner data yet); the
 * handle is never writable.
 */
export function openReadOnlyDatabases(paths: Pick<ProfilePaths, "learnerDb" | "evidenceDb">): ReadOnlyDatabases {
  let learner: DatabaseSync | null = null;
  let evidence: DatabaseSync | null = null;
  try {
    if (existsSync(paths.learnerDb)) learner = new DatabaseSync(paths.learnerDb, { readOnly: true });
    if (existsSync(paths.evidenceDb)) evidence = new DatabaseSync(paths.evidenceDb, { readOnly: true });
  } catch (error) {
    learner?.close();
    evidence?.close();
    throw error;
  }

  return {
    learner,
    evidence,
    close(): void {
      learner?.close();
      evidence?.close();
      learner = null;
      evidence = null;
    },
  };
}

/** Reads `.web-state.json`; missing, malformed or stale means hidden (fail closed). */
export function readHarnessState(profileDir: string, now: Date = new Date()): HarnessState {
  const hidden: HarnessState = {
    phase: null,
    sourceVisibility: "hidden",
    sessionId: null,
    targetId: null,
    updatedAt: null,
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(profileDir, WEB_STATE_FILE), "utf8")) as unknown;
  } catch {
    return hidden;
  }
  if (!isRecord(parsed)) return hidden;

  const updatedAt = typeof parsed["updatedAt"] === "string" ? parsed["updatedAt"] : null;
  const visible = parsed["sourceVisibility"] === "visible" && isFresh(updatedAt, now);

  return {
    phase: typeof parsed["phase"] === "string" ? parsed["phase"] : null,
    sourceVisibility: visible ? "visible" : "hidden",
    sessionId: typeof parsed["sessionId"] === "string" ? parsed["sessionId"] : null,
    targetId: typeof parsed["targetId"] === "string" ? parsed["targetId"] : null,
    updatedAt,
  };
}

/**
 * S-142 — one dispatcher per area, keyed by the area name. Later screen specs
 * add their case here and their builder in a sibling file; the read-only
 * database lifetime stays in `buildView`, so a builder never opens a handle.
 *
 * `area` comes first because it is the only required choice; the profile and
 * the options are the same for every area.
 */
export function buildView(area: ViewArea, paths: ProfilePaths, options: LoadViewOptions = {}): View {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? learnerTimeZone();
  const harness = readHarnessState(paths.dir, now);
  const databases = openReadOnlyDatabases(paths);

  try {
    switch (area) {
      case "disciplines":
        return disciplinesView(options.catalog ?? loadCatalogSet(paths.catalogDir), databases.learner);
      case "library":
      case "biblioteca.lista":
        return bibliotecaLista(
          databases.evidence,
          databases.learner,
          harness,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          readProfiles(databases.evidence),
        );
      case "progress":
        return progressView(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          timeZone,
          now,
        );
      case "reviews":
        return reviewsView(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          now,
        );
      case "progresso.estudo":
        return progressoEstudo(
          databases.evidence,
          databases.learner,
          (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
        );
      case "progresso.concursos":
        return progressoConcursos(
          databases.evidence,
          databases.learner,
          (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
        );
      case "provas.perfis":
        return provasPerfisView(databases.evidence);
      case "provas.bancos":
        return provasBancosView(databases.evidence);
      case "provas.banco":
        return provasBancoView(databases.learner, databases.evidence, harness.sessionId, options.id);
      case "provas.simulados":
        return provasSimuladosView(databases.learner);
      case "provas.simulado":
        return provasSimuladoView(databases.learner, options.id);
      case "provas.desempenho":
        return provasDesempenhoView(databases.learner);
      case "exam.current":
        return examCurrentView(databases.learner, databases.evidence, harness.sessionId);
      case "study.current":
        return studyCurrentView(
          databases.learner,
          databases.evidence,
          harness,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
        );
      case "inicio":
        return inicioView(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          now,
          timeZone,
        );
      case "config.rotina":
        return configRoutineView(databases.learner, now, timeZone);
      case "config.backups":
        return configBackupsView(paths);
      case "config.perfis":
        return configProfilesView(paths);
      case "config.orcamento":
        return configBudgetView(databases.learner);
    }
  } finally {
    databases.close();
  }
}

/**
 * The historical signature `(paths, area, options)`, kept because the server
 * and the tests call it; it is exactly `buildView` with the area second.
 */
export function loadView(paths: ProfilePaths, area: ViewArea, options: LoadViewOptions = {}): View {
  return buildView(area, paths, options);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0;
}

/** S-133 — the actions the whole area offers; each one is an existing command. */
function provasActions(): ViewAction[] {
  return [
    { label: "criar banco", command: "/bank build" },
    { label: "gerar questões", command: "/bank generate" },
    { label: "adicionar concurso", command: "/concurso add" },
    { label: "corrigir simulado", command: "/exam regrade" },
    { label: "histórico", command: "/exam history" },
  ];
}

function examActions(profileId?: string, bankId?: string): ViewAction[] {
  if (profileId !== undefined) {
    return [{ label: "simulado do perfil", command: `/exam --profile ${profileId}` }];
  }
  if (bankId !== undefined) {
    return [{ label: "simulado do banco", command: `/exam ${bankId}` }];
  }
  return [];
}

function provasPerfisView(evidence: DatabaseSync | null): ProvasPerfisView {
  const banks = readBanks(evidence);
  const profiles = readProfiles(evidence).map((profile): ExamProfileLine => {
    const linked = banks.filter((bank) => bank.profileId === profile.profileId);
    return {
      profileId: profile.profileId,
      title: profile.title,
      board: profile.board,
      year: profile.year,
      ...(profile.examDate === undefined ? {} : { examDate: profile.examDate }),
      durationMinutes: profile.durationMinutes,
      optionsPerQuestion: profile.optionsPerQuestion,
      sections: profile.sections,
      knowledge: profile.knowledge,
      ...(profile.scoringNotes === undefined ? {} : { scoringNotes: profile.scoringNotes }),
      banks: linked.map((bank) => ({
        bankId: bank.bankId,
        origin: bank.origin,
        ...(bank.board === undefined ? {} : { board: bank.board }),
        ...(bank.year === undefined ? {} : { year: bank.year }),
        questionCount: bank.questionCount,
      })),
      actions: [...examActions(profile.profileId), { label: "edital", command: `/concurso show ${profile.profileId}` }],
    };
  });

  return { area: "provas.perfis", profiles, actions: provasActions() };
}

function provasBancosView(evidence: DatabaseSync | null): ProvasBancosView {
  return { area: "provas.bancos", banks: readBanks(evidence), actions: provasActions() };
}

function provasBancoView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
  bankId: string | undefined,
): ProvasBancoView {
  const banks = readBanks(evidence);
  const bank = bankId === undefined ? null : (banks.find((entry) => entry.bankId === bankId) ?? null);
  const simulation = simulationState(learner, evidence, sessionId);

  if (simulation.active) {
    // The browser must not become a way to read the next question ahead.
    return {
      area: "provas.banco",
      bank,
      blocked: true,
      message: "simulado em andamento",
      questions: [],
      actions: provasActions(),
    };
  }

  const questions =
    bank === null || evidence === null
      ? []
      : readQuestions(evidence, bank.bankId).map(
          (question): BrowserQuestion => ({
            questionId: question.questionId,
            kind: question.kind,
            statement: question.statement,
            ...(question.options === undefined ? {} : { options: question.options }),
            ...(question.skills === undefined ? {} : { skills: question.skills }),
            figures: readQuestionFigures(evidence, question.questionId),
          }),
        );

  return {
    area: "provas.banco",
    bank,
    blocked: false,
    message: null,
    questions,
    actions: bank === null ? provasActions() : [...examActions(undefined, bank.bankId), ...provasActions()],
  };
}

function provasSimuladosView(learner: DatabaseSync | null): ProvasSimuladosView {
  const results = readExamSummaries(learner).map(
    (summary): ExamResultLine => ({
      ...summary,
      actions: [
        { label: "relatório", command: `/exam report ${summary.examId}` },
        ...(summary.pending > 0 ? [{ label: "corrigir pendentes", command: `/exam regrade ${summary.examId}` }] : []),
      ],
    }),
  );
  return { area: "provas.simulados", results, actions: provasActions() };
}

function provasSimuladoView(learner: DatabaseSync | null, examId: string | undefined): ProvasSimuladoView {
  const result = examId === undefined ? null : readExamResult(learner, examId);
  return {
    area: "provas.simulado",
    examId: examId ?? null,
    result,
    actions:
      result === null
        ? provasActions()
        : [
            { label: "repetir relatório", command: `/exam report ${result.examId}` },
            ...(result.pending > 0 ? [{ label: "corrigir pendentes", command: `/exam regrade ${result.examId}` }] : []),
            { label: "voltar", command: "/exam history" },
          ],
  };
}

function provasDesempenhoView(learner: DatabaseSync | null): ProvasDesempenhoView {
  const summary = summarizeProgress(readExamResults(learner), recurrences(learner));
  return {
    area: "provas.desempenho",
    skills: summary.skills,
    banks: summary.banks,
    examCount: summary.examCount,
    text: formatProgress(summary),
    actions: [...examActions(), { label: "progresso", command: "/progress" }],
  };
}

function readProfiles(evidence: DatabaseSync | null): ExamProfile[] {
  if (evidence === null) return [];
  const rows = evidence.prepare("SELECT payload_json FROM exam_profiles ORDER BY profile_id").all() as Row[];
  return rows.map((row) => JSON.parse(String(row["payload_json"])) as ExamProfile);
}

/** Mirrors `listBanks` plus `bankStats`; never a key value. */
function readBanks(evidence: DatabaseSync | null): BankLine[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare(
      `SELECT b.bank_id, b.origin, b.board, b.year, b.profile_id, COUNT(q.question_id) AS question_count
         FROM question_banks b LEFT JOIN questions q ON q.bank_id = b.bank_id
        GROUP BY b.bank_id ORDER BY b.bank_id`,
    )
    .all() as Row[];

  return rows.map((row): BankLine => {
    const bankId = String(row["bank_id"]);
    const board = row["board"];
    const year = row["year"];
    const profileId = row["profile_id"];
    return {
      bankId,
      origin: String(row["origin"]) as QuestionBankOrigin,
      ...(board === null || board === undefined ? {} : { board: String(board) }),
      ...(year === null || year === undefined ? {} : { year: Number(year) }),
      ...(profileId === null || profileId === undefined ? {} : { profileId: String(profileId) }),
      questionCount: Number(row["question_count"]),
      stats: readBankStats(evidence, bankId),
    };
  });
}

/** Mirrors `bankStats`: counts by kind and skill and the questions with figures. */
function readBankStats(evidence: DatabaseSync, bankId: string): BankStats {
  const questions = readQuestions(evidence, bankId);
  const byKind: Record<string, number> = {};
  const bySkill: Record<string, number> = {};
  for (const question of questions) {
    byKind[question.kind] = (byKind[question.kind] ?? 0) + 1;
    for (const skill of question.skills ?? []) bySkill[skill] = (bySkill[skill] ?? 0) + 1;
  }

  const missingKey = evidence
    .prepare(
      `SELECT COUNT(*) AS missing FROM questions q
        LEFT JOIN question_keys k ON k.question_id = q.question_id
        WHERE q.bank_id = ? AND q.kind IN ('multiple_choice', 'short_answer') AND k.question_id IS NULL`,
    )
    .get(bankId) as Row | undefined;
  const withFigures = hasTable(evidence, "question_figures")
    ? (evidence
        .prepare(
          `SELECT COUNT(DISTINCT q.question_id) AS n FROM questions q
            JOIN question_figures f ON f.question_id = q.question_id
            WHERE q.bank_id = ?`,
        )
        .get(bankId) as Row | undefined)
    : undefined;

  return {
    total: questions.length,
    byKind,
    bySkill,
    withoutKey: Number(missingKey?.["missing"] ?? 0),
    withFigures: Number(withFigures?.["n"] ?? 0),
  };
}

/**
 * The questions of one bank in import order. Deliberately does not select
 * `rubric_id`: the browser never reads a rubric descriptor.
 */
function readQuestions(evidence: DatabaseSync, bankId: string): QuestionMeta[] {
  const rows = evidence
    .prepare(
      `SELECT q.question_id, q.bank_id, b.origin, q.kind, q.statement, q.options_json, q.skills_json
         FROM questions q JOIN question_banks b ON b.bank_id = q.bank_id
        WHERE q.bank_id = ? ORDER BY q.rowid`,
    )
    .all(bankId) as Row[];

  return rows.map((row): QuestionMeta => {
    const options = row["options_json"];
    const skills = row["skills_json"];
    return {
      questionId: String(row["question_id"]),
      bankId: String(row["bank_id"]),
      origin: String(row["origin"]) as QuestionBankOrigin,
      kind: String(row["kind"]) as QuestionKind,
      statement: String(row["statement"]),
      ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
      ...(skills === null || skills === undefined ? {} : { skills: JSON.parse(String(skills)) as string[] }),
    };
  });
}

/**
 * S-134 — one question by id, with the same safe columns as the bank browser:
 * never `question_keys` and never `rubric_id`.
 */
function readQuestionById(evidence: DatabaseSync, questionId: string): QuestionMeta | null {
  const row = evidence
    .prepare(
      `SELECT q.question_id, q.bank_id, b.origin, q.kind, q.statement, q.options_json, q.skills_json
         FROM questions q JOIN question_banks b ON b.bank_id = q.bank_id
        WHERE q.question_id = ?`,
    )
    .get(questionId) as Row | undefined;
  if (row === undefined) return null;

  const options = row["options_json"];
  const skills = row["skills_json"];
  return {
    questionId: String(row["question_id"]),
    bankId: String(row["bank_id"]),
    origin: String(row["origin"]) as QuestionBankOrigin,
    kind: String(row["kind"]) as QuestionKind,
    statement: String(row["statement"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
    ...(skills === null || skills === undefined ? {} : { skills: JSON.parse(String(skills)) as string[] }),
  };
}

function readQuestionFigures(evidence: DatabaseSync, questionId: string): QuestionFigureLine[] {
  if (!hasTable(evidence, "question_figures")) return [];
  const rows = evidence
    .prepare("SELECT asset_id, caption, ord FROM question_figures WHERE question_id = ? ORDER BY ord, rowid")
    .all(questionId) as Row[];
  return rows.map((row) => {
    const caption = row["caption"];
    return {
      assetId: String(row["asset_id"]),
      caption: caption === null || caption === undefined ? null : String(caption),
      ord: Number(row["ord"]),
    };
  });
}

const EXAM_SUMMARY_COLUMNS =
  "exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, correct, total, pending";
const EXAM_RESULT_COLUMNS =
  "exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, skills_filter_json, correct, total, pending, items_json, report_text";

/** Mirrors `listExamResults`: newest first, summary columns only. */
function readExamSummaries(learner: DatabaseSync | null): ExamResultSummary[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(`SELECT ${EXAM_SUMMARY_COLUMNS} FROM exam_results ORDER BY submitted_at DESC, rowid DESC`)
    .all() as Row[];
  return rows.map((row) => ({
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
  }));
}

/** Mirrors `getExamResult`: the stored row with its items and report. */
function readExamResult(learner: DatabaseSync | null, examId: string): ExamResult | null {
  if (learner === null) return null;
  const row = learner.prepare(`SELECT ${EXAM_RESULT_COLUMNS} FROM exam_results WHERE exam_id = ?`).get(examId) as
    | Row
    | undefined;
  return row === undefined ? null : hydrateExamResult(row);
}

/** Mirrors `listExamResults` without a limit, for `summarizeProgress`. */
function readExamResults(learner: DatabaseSync | null): ExamResult[] {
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

/** What the figure route and the bank browser need to know about a simulation. */
export interface SimulationViewState {
  /** True while `mode = exam_simulation` and the exam is not submitted. */
  active: boolean;
  phase: Phase;
  currentQuestionId: string | null;
  questionFigureIds: string[];
}

/** Reads the simulation state from the profile's own databases, read-only. */
export function readSimulation(
  paths: Pick<ProfilePaths, "learnerDb" | "evidenceDb">,
  lookup: { sessionId: string | null },
): SimulationViewState {
  const databases = openReadOnlyDatabases(paths);
  try {
    return simulationState(databases.learner, databases.evidence, lookup.sessionId);
  } finally {
    databases.close();
  }
}

/**
 * The simulation is the session `.web-state.json` names. Its row must still be
 * an unsubmitted `exam_simulation`; after `/exam submit` the browser reopens.
 */
function simulationState(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
): SimulationViewState {
  const snapshot = examSnapshot(learner, evidence, sessionId);
  return {
    active: snapshot.active,
    phase: snapshot.phase,
    currentQuestionId: snapshot.currentQuestionId,
    questionFigureIds: snapshot.questionFigureIds,
  };
}

interface ExamSnapshot {
  active: boolean;
  /** True when `.web-state.json` names a session row that exists in the store. */
  sessionKnown: boolean;
  phase: Phase;
  examId: string | null;
  index: number;
  total: number;
  deadlineAt: string | null;
  currentQuestionId: string | null;
  questionFigureIds: string[];
}

/**
 * S-134 — reads the live exam row without touching keys, attempts' verdicts or
 * rubrics. `index` is the question being answered (1-based); when every item was
 * answered it stays at `total` and `currentQuestionId` is null so the card can
 * offer submission.
 */
function examSnapshot(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
): ExamSnapshot {
  const idle: ExamSnapshot = {
    active: false,
    sessionKnown: false,
    phase: "Gate",
    examId: null,
    index: 0,
    total: 0,
    deadlineAt: null,
    currentQuestionId: null,
    questionFigureIds: [],
  };
  if (learner === null || sessionId === null) return idle;

  const row = learner
    .prepare("SELECT phase, target_json, mode, deadline_at, submitted_at FROM exercises WHERE session_id = ?")
    .get(sessionId) as Row | undefined;
  if (row === undefined) return idle;

  const phase = String(row["phase"] ?? "Gate") as Phase;
  const deadlineAt =
    row["deadline_at"] === null || row["deadline_at"] === undefined ? null : String(row["deadline_at"]);
  if (String(row["mode"] ?? "study") !== "exam_simulation" || row["submitted_at"] !== null) {
    return { ...idle, sessionKnown: true, phase, deadlineAt };
  }

  const target = JSON.parse(String(row["target_json"])) as Target;
  const parameters = readExamParameters(target.publicParameters);
  const answeredRow = learner.prepare("SELECT COUNT(*) AS n FROM attempts WHERE session_id = ?").get(sessionId) as
    | Row
    | undefined;
  const answered = Number(answeredRow?.["n"] ?? 0);
  if (parameters === null) {
    return {
      active: true,
      sessionKnown: true,
      phase,
      examId: sessionId,
      index: Math.max(1, answered + 1),
      total: Math.max(1, answered + 1),
      deadlineAt,
      currentQuestionId: null,
      questionFigureIds: [],
    };
  }

  const drawn =
    parameters.questionIds === undefined ? drawExamQuestionIds(parameters, evidence) : parameters.questionIds;
  const existing = evidence === null ? drawn : existingQuestionIds(evidence, drawn);
  const total = existing.length > 0 ? existing.length : parameters.n;
  const currentQuestionId = existing[answered] ?? null;
  const questionFigureIds =
    currentQuestionId === null || evidence === null
      ? []
      : readQuestionFigures(evidence, currentQuestionId).map((figure) => figure.assetId);

  return {
    active: true,
    sessionKnown: true,
    phase,
    examId: sessionId,
    index: Math.max(1, Math.min(answered + 1, total)),
    total,
    deadlineAt,
    currentQuestionId,
    questionFigureIds,
  };
}

/** S-134 — the current question alone, as the web card renders it. */
function examCurrentView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
): ExamCurrentView {
  const snapshot = examSnapshot(learner, evidence, sessionId);
  const empty: ExamCurrentView = {
    area: "exam.current",
    examId: null,
    index: 0,
    total: 0,
    kind: null,
    statement: null,
    options: [],
    figureIds: [],
    deadlineAt: null,
  };
  // A state file that names no stored session yet has nothing to inspect; the
  // server answers 200 with this empty payload so a fresh page opens quietly.
  if (!snapshot.sessionKnown) return empty;
  if (!snapshot.active || snapshot.examId === null) throw new ExamNotActiveError();

  const question =
    snapshot.currentQuestionId === null || evidence === null
      ? null
      : readQuestionById(evidence, snapshot.currentQuestionId);

  return {
    area: "exam.current",
    examId: snapshot.examId,
    index: snapshot.index,
    total: snapshot.total,
    kind: question?.kind ?? null,
    statement: question?.statement ?? null,
    options: question?.options === undefined ? [] : [...question.options],
    figureIds: [...snapshot.questionFigureIds],
    deadlineAt: snapshot.deadlineAt,
  };
}

/**
 * S-140 — the study flow's current state. The harness state file is the
 * authoritative phase/visibility snapshot (the same one the source routes use);
 * the exercise row only adds what the target is and which item is bound.
 *
 * A state file that names a session with no stored row is still shown with the
 * catalog target, so a fresh page opens quietly; only a file with no session at
 * all (or no file) is `StudyNotActiveError`.
 */
function studyCurrentView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  harness: HarnessState,
  catalog: CatalogSet,
): StudyCurrentView {
  if (harness.sessionId === null) throw new StudyNotActiveError();

  const row =
    learner === null
      ? undefined
      : (learner
          .prepare("SELECT phase, target_json, current_item_json FROM exercises WHERE session_id = ?")
          .get(harness.sessionId) as Row | undefined);

  const storedTarget = row === undefined ? null : (JSON.parse(String(row["target_json"])) as Target);
  const target = storedTarget ?? catalog.targets.find((candidate) => candidate.targetId === harness.targetId) ?? null;
  const targetId = target?.targetId ?? harness.targetId ?? "";
  const phase = (harness.phase ?? (row === undefined ? "Gate" : String(row["phase"]))) as Phase;
  const sourceVisible = harness.sourceVisibility === "visible";

  const sourceId =
    typeof target?.publicParameters["sourceId"] === "string" ? target.publicParameters["sourceId"] : null;
  const source = sourceId === null ? null : readSourceRef(evidence, sourceId);
  const chapterOrd = positiveChapterOrd(target?.publicParameters["chapterOrd"]);
  const chapter = sourceId === null || chapterOrd === null ? null : readChapterRef(evidence, sourceId, chapterOrd);
  const filled = filledSlots(learner).get(targetId) ?? [];

  return {
    area: "study.current",
    target: {
      targetId,
      statement: target?.statement ?? targetId,
      category: typeof target?.publicParameters["category"] === "string" ? target.publicParameters["category"] : null,
    },
    source,
    chapter,
    phase,
    sourceVisible,
    item: sourceVisible ? null : readCurrentItem(evidence, row, target),
    slots: (target?.requiredSlots ?? []).map((slot) => ({ slot, filled: filled.includes(slot) })),
  };
}

function readSourceRef(evidence: DatabaseSync | null, sourceId: string): { sourceId: string; title: string } {
  const row =
    evidence === null
      ? undefined
      : (evidence.prepare("SELECT title FROM sources WHERE source_id = ?").get(sourceId) as Row | undefined);
  const title = row?.["title"];
  return { sourceId, title: typeof title === "string" ? title : sourceId };
}

function readChapterRef(
  evidence: DatabaseSync | null,
  sourceId: string,
  ord: number,
): { ord: number; title: string; startPage: number; endPage: number } | null {
  if (evidence === null) return null;
  const row = evidence
    .prepare("SELECT title, start_page, end_page FROM source_chapters WHERE source_id = ? AND ord = ?")
    .get(sourceId, ord) as Row | undefined;
  if (row === undefined) return null;
  return {
    ord,
    title: String(row["title"]),
    startPage: Number(row["start_page"]),
    endPage: Number(row["end_page"]),
  };
}

/**
 * The item in front of the learner while the attempt is closed. Only the
 * prompt and the options are read from `reading_items` — never `key_json`.
 */
function readCurrentItem(
  evidence: DatabaseSync | null,
  row: Row | undefined,
  target: Target | null,
): { prompt: string; options?: string[] } | null {
  if (evidence === null) return null;
  const itemId = currentItemId(row, target);
  if (itemId === null) return null;

  const stored = evidence
    .prepare("SELECT prompt, options_json FROM reading_items WHERE item_id = ? AND status = 'active'")
    .get(itemId) as Row | undefined;
  if (stored === undefined) return null;

  const options = stored["options_json"];
  return {
    prompt: String(stored["prompt"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
  };
}

/** The bound item id: the exercise's current item, else the target's original. */
function currentItemId(row: Row | undefined, target: Target | null): string | null {
  if (row !== undefined) {
    const raw = row["current_item_json"];
    if (raw !== null && raw !== undefined) {
      const item = JSON.parse(String(raw)) as { publicParameters?: Record<string, unknown> };
      const itemId = item.publicParameters?.["itemId"];
      if (typeof itemId === "string" && itemId.length > 0) return itemId;
    }
  }
  const itemId = target?.publicParameters["itemId"];
  return typeof itemId === "string" && itemId.length > 0 ? itemId : null;
}

function positiveChapterOrd(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

/** Same draw as `/exam`; a bank exam stores no explicit id list (S-118/S-125). */
function drawExamQuestionIds(parameters: ExamParameters, evidence: DatabaseSync | null): string[] {
  if (evidence === null) return [];
  return drawQuestions(readQuestions(evidence, parameters.bankId), parameters.n, parameters.seed, {
    allowGenerated: parameters.allowGenerated,
    ...(parameters.skills === undefined ? {} : { skills: parameters.skills }),
    ...(parameters.kind === undefined ? {} : { kind: parameters.kind }),
  });
}

function existingQuestionIds(evidence: DatabaseSync, questionIds: readonly string[]): string[] {
  const statement = evidence.prepare("SELECT 1 AS found FROM questions WHERE question_id = ?");
  return questionIds.filter((questionId) => statement.get(questionId) !== undefined);
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function isFresh(updatedAt: string | null, now: Date): boolean {
  if (updatedAt === null) return false;
  const at = Date.parse(updatedAt);
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at <= STALE_MS;
}

function disciplinesView(catalog: CatalogSet, learner: DatabaseSync | null): DisciplinesView {
  const filled = filledSlots(learner);
  const gaps = openGaps(recurrences(learner), gapEvents(learner));
  const marks = marksByTarget(catalog.targets, filled, gaps);
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));

  const grouped = new Map<string, TargetLine[]>();
  for (const target of catalog.targets) {
    const name = target.discipline ?? "—";
    const lines = grouped.get(name) ?? [];
    lines.push(targetLine(target, marks.get(target.targetId) ?? "open"));
    grouped.set(name, lines);
  }

  return {
    area: "disciplines",
    disciplines: [...grouped].map(([name, targets]) => ({ name, targets })),
    courses: catalog.courses.map((course) => ({
      courseId: course.courseId,
      title: course.title,
      discipline: course.discipline,
      targets: course.targets
        .map((targetId) => byId.get(targetId))
        .filter((target): target is Target => target !== undefined)
        .map((target) => targetLine(target, marks.get(target.targetId) ?? "open")),
      actions: [{ label: "mapa", command: `/map --course ${course.courseId}` }],
    })),
    actions: [{ label: "próximo", command: "/next" }],
  };
}

function targetLine(target: Target, mark: ViewMark): TargetLine {
  return {
    targetId: target.targetId,
    statement: target.statement,
    discipline: target.discipline ?? null,
    retention: target.retention,
    mark,
    glyph: MARK_GLYPH[mark],
    actions: [{ label: "estudar", command: `/study ${target.targetId}` }],
  };
}

function marksByTarget(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
): Map<string, ViewMark> {
  const catalog = { targets };
  const marks = new Map<string, ViewMark>();
  for (const target of targets) {
    const own = gaps.some((gap) => target.skills?.includes(gap.skill) ?? false);
    const dependant = blockingGaps(target, catalog, gaps).length > 0;
    if (own || dependant) {
      marks.set(target.targetId, "gap");
      continue;
    }
    const slots = filled.get(target.targetId) ?? [];
    const met = objectiveMet(
      target,
      slots.map((slot) => ({ slot })),
    );
    marks.set(target.targetId, met ? "met" : "open");
  }
  return marks;
}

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

function recurrences(learner: DatabaseSync | null): Recurrence[] {
  if (learner === null) return [];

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
  for (const [sessionId, bucket] of buckets) {
    bucket.attempts.forEach((attempt, index) => {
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
  return recurring(closed);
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

function gapEvents(learner: DatabaseSync | null): GapEvent[] {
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

function progressView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  timeZone: string,
  now: Date,
): ProgressView {
  const recurrenceList = recurrences(learner);
  const gapList = openGaps(recurrenceList, gapEvents(learner));
  const summary = summarizeProgress(readExamResults(learner), recurrenceList);

  return {
    area: "progress",
    recurrences: recurrenceList.map((entry) => ({
      skill: entry.skill,
      diagnosis: entry.diagnosis,
      attempts: entry.attempts.length,
      sessions: entry.sessions,
      lastAt: entry.lastAt,
    })),
    gaps: gapList.map((entry) => ({
      skill: entry.skill,
      diagnosis: entry.diagnosis,
      attempts: entry.attempts.length,
      sessions: entry.sessions,
      openedAt: entry.openedAt,
    })),
    portfolio: portfolioView(learner),
    usage: usageView(learner, timeZone, now),
    estudo: progressoEstudo(evidence, learner, catalog.targets),
    concursos: progressoConcursos(evidence, learner, catalog.targets),
    provas: {
      skills: summary.skills,
      banks: summary.banks,
      examCount: summary.examCount,
      text: formatProgress(summary),
    },
    concepts: progressoConcepts(catalog.targets, filledSlots(learner), gapList),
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
    counts: counts.filter((count) => !hidden.has(count.countId)),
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

function reviewsView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  now: Date,
): ReviewsView {
  const due = learner === null ? [] : readDue(learner, evidence, now);
  const routine = readRoutine(learner, now);
  const disciplines = [
    ...new Set([
      ...catalog.targets.map((target) => target.discipline).filter(isString),
      ...due.map((entry) => entry.discipline).filter(isString),
    ]),
  ];

  return {
    area: "reviews",
    due,
    routine,
    disciplines,
    actions: [
      { label: "recuperar", command: "/retrieve" },
      { label: "rotina", command: "/routine" },
      { label: "próximo", command: "/next" },
    ],
  };
}

/**
 * S-151 — due retrievals carry the target's discipline and, when the target
 * names `publicParameters.profileId`, the edital it belongs to. The schedule
 * itself is untouched: the browser only filters what it shows.
 */
function readDue(learner: DatabaseSync, evidence: DatabaseSync | null, now: Date): DueLine[] {
  const rows = learner
    .prepare(
      "SELECT target_id, question, due_at, retrievals FROM schedule WHERE archived = 0 AND due_at <= ? ORDER BY due_at, target_id",
    )
    .all(now.toISOString()) as Row[];

  const targets = exerciseTargets(learner);
  const profiles = new Map(readProfiles(evidence).map((profile) => [profile.profileId, profile.title]));

  return rows.map((row) => {
    const targetId = String(row["target_id"]);
    const target = targets.get(targetId);
    const profileId = target?.publicParameters["profileId"];
    return {
      targetId,
      question: String(row["question"]),
      dueAt: String(row["due_at"]),
      retrievals: Number(row["retrievals"]),
      discipline: target?.discipline ?? null,
      concurso: typeof profileId === "string" ? { profileId, name: profiles.get(profileId) ?? profileId } : null,
      actions: [
        { label: "retomar", command: `/study ${targetId}` },
        { label: "recuperar", command: "/retrieve" },
      ],
    };
  });
}

/** The first stored row per target, enough to read discipline and public parameters. */
function exerciseTargets(learner: DatabaseSync): Map<string, Target> {
  const targets = new Map<string, Target>();
  const rows = learner.prepare("SELECT target_json FROM exercises ORDER BY rowid").all() as Row[];
  for (const row of rows) {
    const target = JSON.parse(String(row["target_json"])) as Target;
    if (!targets.has(target.targetId)) targets.set(target.targetId, target);
  }
  return targets;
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
