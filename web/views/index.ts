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
  type DiagnosticFigureQuestion,
  type DiagnosticPhase,
  drawQuestions,
  type ExamParameters,
  readExamParameters,
  selectDiagnosticQuestions,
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
import { formatProgress, summarizeProgress } from "../../src/core/progress.ts";
import { type Recurrence, type RecurrenceAttempt, recurring } from "../../src/core/recurrence.ts";
import { nextSlot, type Routine, type RoutineException, type Slot } from "../../src/core/routine.ts";
import { PHASES, parseRouting, type ThinkingLevel } from "../../src/core/routing.ts";
import type { Attempt, Diagnosis, ExerciseState, HintLevel, Phase, SlotKind, Target } from "../../src/core/types.ts";
import { dayKey, learnerTimeZone, monthKey, type UsageTotals } from "../../src/core/usage.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

import {
  type AprofundarCandidateLine,
  type AprofundarLocator,
  type AprofundarSection,
  type AprofundarSourceLine,
  type AprofundarStatement,
  type AprofundarSubject,
  type AprofundarSynthesis,
  type AprofundarView,
  aprofundar,
} from "./aprofundar.ts";
import { bibliotecaLista, type LibraryView, type MaterialsView, materialsView } from "./biblioteca.ts";
import { type CadernoView, caderno } from "./caderno.ts";
import {
  type ConcursosEditalDraftView,
  type ConcursosEstudarView,
  type ConcursosProgressoView,
  type ConcursosViewArea,
  type ConcursosVisaoView,
  concursosEditalDraft,
  concursosEstudar,
  concursosProgresso,
  concursosVisao,
  isConcursosView,
  isProvasView,
  PROVAS_VIEWS,
  type ProvasBancosView,
  type ProvasBancoView,
  type ProvasDesempenhoView,
  type ProvasPerfisView,
  type ProvasSimuladosView,
  type ProvasSimuladoView,
  type ProvasView,
  pinnedQuestionLine,
  provasBancosView,
  provasBancoView,
  provasDesempenhoView,
  provasPerfisView,
  provasSimuladosView,
  provasSimuladoView,
  readExamResults,
  readProfiles,
  readQuestionById,
  readQuestionCropAssetIds,
  readQuestionFigures,
  readQuestions,
  skillLabel,
} from "./concursos.ts";
import {
  type ConfigBackupsView,
  type ConfigBudgetView,
  type ConfigProfilesView,
  type ConfigRoutineView,
  type ConfigSyncView,
  configBackupsView,
  configBudgetView,
  configProfilesView,
  configRoutineView,
  configSyncView,
} from "./config.ts";
import {
  type EstudarCapitulosView,
  type EstudarFimView,
  type EstudarInvestigarView,
  type EstudarViewArea,
  estudarCapitulos,
  estudarFim,
  estudarInvestigar,
  isEstudarView,
} from "./estudar.ts";
import {
  type IdiomasEscutaView,
  type IdiomasPortuguesView,
  type IdiomasSessionView,
  type IdiomasView,
  idiomasEscuta,
  idiomasPortugues,
  idiomasSessao,
  idiomasView,
} from "./idiomas.ts";
import { type InicioView, inicioView } from "./inicio.ts";
import { type MaterialHistoryView, materialHistoryView, withMaterialPatterns } from "./material-history.ts";
import {
  type ProgressoBook,
  type ProgressoConcept,
  type ProgressoConcurso,
  type ProgressoCoverage,
  type ProgressoPattern,
  type ProgressoProvas,
  type ProgressoRelation,
  type ProgressoRubricLine,
  progressoConcepts,
  progressoConcursos,
  progressoCoverage,
  progressoEstudo,
  progressoPatterns,
  progressoRelations,
  progressoRubricas,
} from "./progresso.ts";

export type {
  AprofundarCandidateLine,
  AprofundarDraft,
  AprofundarInvestigation,
  AprofundarLocator,
  AprofundarSection,
  AprofundarSourceLine,
  AprofundarStatement,
  AprofundarSubject,
  AprofundarSynthesis,
  AprofundarView,
  CompareSectionKind,
} from "./aprofundar.ts";
export { COMPARE_SECTION_LABELS } from "./aprofundar.ts";
export type {
  FigureLine,
  LibraryChapterLine,
  LibrarySourceLine,
  LibraryView,
  MaterialChapterLine,
  MaterialKind,
  MaterialSourceLine,
  MaterialsView,
  SynthesisLine,
  VideoLine,
} from "./biblioteca.ts";
export { MATERIAL_KINDS, materialKind, materialTitle } from "./biblioteca.ts";
export type {
  CadernoNoteLine,
  CadernoTargetInfo,
  CadernoTargetLine,
  CadernoView,
} from "./caderno.ts";
export { CadernoClosedError } from "./caderno.ts";
export type {
  BankLine,
  BrowserQuestion,
  ConcursoObjectProgress,
  ConcursoRuleLine,
  ConcursoSelectorLine,
  ConcursosEstudarView,
  ConcursosProgressoView,
  ConcursosVisaoView,
  ExamProfileLine,
  ExamResultLine,
  ProfileBankLine,
  ProvasBancosView,
  ProvasBancoView,
  ProvasDesempenhoView,
  ProvasPerfisView,
  ProvasSimuladosView,
  ProvasSimuladoView,
  QuestionFigureLine,
} from "./concursos.ts";
export { isConcursosView, isProvasView, PROVAS_VIEWS, resolveShippedProfilePath } from "./concursos.ts";
export type {
  ConfigBackupsView,
  ConfigBudgetView,
  ConfigProfileLine,
  ConfigProfilesView,
  ConfigRoutineDayLine,
  ConfigRoutineExceptionLine,
  ConfigRoutineView,
  ConfigSubView,
  ConfigSyncStatus,
  ConfigSyncView,
} from "./config.ts";
export type {
  EstudarCapitulosView,
  EstudarChapterLine,
  EstudarFimView,
  EstudarInvestigarView,
  EstudarInvestigationLine,
  EstudarSourceLine,
  EstudarStageLine,
  EstudarViewArea,
} from "./estudar.ts";
export type {
  EscutaItemLine,
  EscutaSegmentLine,
  EscutaTranscriptBlock,
  IdiomasEscutaView,
  IdiomasLanguage,
  IdiomasListeningLine,
  IdiomasListeningSegmentLine,
  IdiomasPortuguesView,
  IdiomasReadingLine,
  IdiomasSessionBlock,
  IdiomasSessionView,
  IdiomasVideoLine,
  IdiomasView,
  IdiomasVocabularyWord,
} from "./idiomas.ts";
export { EscutaUnavailableError } from "./idiomas.ts";
export type {
  InicioConcursoLine,
  InicioPopplerNotice,
  InicioResumeLine,
  InicioRoutineLine,
  InicioView,
  InicioWeakestLine,
  InicioWeekLine,
} from "./inicio.ts";
export type {
  AttemptResult,
  MaterialHistoryAttemptLine,
  MaterialHistoryChapterLine,
  MaterialHistoryEndState,
  MaterialHistoryGapLine,
  MaterialHistoryReviewLine,
  MaterialHistorySessionLine,
  MaterialHistorySummary,
  MaterialHistoryView,
  MaterialPatternSourceLine,
  MaterialsWithPatterns,
} from "./material-history.ts";
export { DIAGNOSIS_LABELS, MATERIAL_HISTORY_DEFAULT_LIMIT } from "./material-history.ts";
export type {
  CategoryProgress,
  ProgressoBook,
  ProgressoChapter,
  ProgressoConcept,
  ProgressoConcurso,
  ProgressoConcursoObject,
  ProgressoCoverage,
  ProgressoCoverageLine,
  ProgressoCoverageReport,
  ProgressoPattern,
  ProgressoPatternMaterial,
  ProgressoProvas,
  ProgressoRelation,
  ProgressoRubricLine,
  ReadingCategory,
} from "./progresso.ts";

type Row = Record<string, SQLOutputValue>;

/** The four original menu areas. The string is also the URL suffix. */
export const VIEW_AREAS = ["disciplines", "library", "progress", "reviews"] as const;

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

/**
 * S-144 — the Estudar sub-tabs. `estudar.revisar` reuses the reviews payload;
 * the two builders in `views/estudar.ts` serve the other two tabs.
 */
export { ESTUDAR_VIEWS, isEstudarView } from "./estudar.ts";

/**
 * S-146 — the Biblioteca list: chapters, items per chapter and library gaps.
 * S-209 adds the `materials` bookshelf the page opens by default; S-210 adds
 * the material page's history tab.
 */
export const BIBLIOTECA_VIEWS = ["biblioteca.lista", "materials", "material.history"] as const;

export type BibliotecaView = (typeof BIBLIOTECA_VIEWS)[number];

export function isBibliotecaView(value: string): value is BibliotecaView {
  return (BIBLIOTECA_VIEWS as readonly string[]).includes(value);
}

/** S-150 — Caderno: the learner's notebook, closed with the source. */
export const CADERNO_VIEWS = ["caderno"] as const;

export type CadernoViewArea = (typeof CADERNO_VIEWS)[number];

export function isCadernoView(value: string): value is CadernoViewArea {
  return (CADERNO_VIEWS as readonly string[]).includes(value);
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
export const CONFIG_VIEWS = [
  "config.rotina",
  "config.backups",
  "config.perfis",
  "config.orcamento",
  "config.sync",
] as const;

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

/** S-158 — Idiomas: the area, today's session, Escuta and the Portuguese text. */
export const IDIOMAS_VIEWS = ["idiomas", "idiomas.sessao", "idiomas.escuta", "idiomas.portugues"] as const;

export type IdiomasViewArea = (typeof IDIOMAS_VIEWS)[number];

export function isIdiomasView(value: string): value is IdiomasViewArea {
  return (IDIOMAS_VIEWS as readonly string[]).includes(value);
}

/** S-160 — Aprofundar: unlocked subjects and comparative syntheses. */
export const APROFUNDAR_VIEWS = ["aprofundar"] as const;

export type AprofundarViewArea = (typeof APROFUNDAR_VIEWS)[number];

export function isAprofundarView(value: string): value is AprofundarViewArea {
  return (APROFUNDAR_VIEWS as readonly string[]).includes(value);
}

/**
 * S-208 — Concursos → Estudar. S-156 wrote `concursosEstudar` but no dispatch
 * case ever existed, so the sub-tab answered `vista 404`; the view is part of
 * the area's own list here because `concursos.ts` names only the S-153 tabs.
 */
export const CONCURSOS_ESTUDAR_VIEWS = ["concursos.estudar"] as const;

export type ConcursosEstudarViewArea = (typeof CONCURSOS_ESTUDAR_VIEWS)[number];

export function isConcursosEstudarView(value: string): value is ConcursosEstudarViewArea {
  return (CONCURSOS_ESTUDAR_VIEWS as readonly string[]).includes(value);
}

export type ViewArea =
  | (typeof VIEW_AREAS)[number]
  | ProvasView
  | ConcursosViewArea
  | ConcursosEstudarViewArea
  | ExamView
  | StudyView
  | BibliotecaView
  | CadernoViewArea
  | InicioViewArea
  | ConfigViewArea
  | ProgressoView
  | IdiomasViewArea
  | AprofundarViewArea
  | EstudarViewArea;

export function isViewArea(value: string): value is ViewArea {
  return (
    (VIEW_AREAS as readonly string[]).includes(value) ||
    isProvasView(value) ||
    isConcursosView(value) ||
    isConcursosEstudarView(value) ||
    isExamView(value) ||
    isStudyView(value) ||
    isBibliotecaView(value) ||
    isCadernoView(value) ||
    isInicioView(value) ||
    isConfigView(value) ||
    isProgressoView(value) ||
    isIdiomasView(value) ||
    isAprofundarView(value) ||
    isEstudarView(value)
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

/** S-200 — one phase route, read-only. Setting it stays terminal-only (S-197). */
export interface CourseRouteLine {
  phase: string;
  model: string;
  thinking: ThinkingLevel | null;
}

export interface DisciplinesView {
  area: "disciplines";
  disciplines: DisciplineGroup[];
  courses: CourseLine[];
  /** S-200 — the stored per-phase routes, shown read-only in Percursos. */
  routes: CourseRouteLine[];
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
  /** S-212 — the only section that crosses materials, with their titles. */
  patterns: ProgressoPattern[];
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
  /** S-169 — proposed and approved relations drawn on the Mapa tab. */
  relations: ProgressoRelation[];
  /** S-200 — the course coverage the `/coverage` section renders in place. */
  coverage: ProgressoCoverage;
  /** S-200 — the rubrics `/rubric` accepts, shown in the Rubricas section. */
  rubrics: ProgressoRubricLine[];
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

/**
 * S-134 — the question in front of the learner during a simulation. It carries
 * only the item being answered: no key, no rubric and nothing about the
 * correctness of earlier answers (the exam is scored after submission).
 */
export interface ExamCurrentView {
  area: "exam.current";
  /** `simulation` for a timed exam, `diagnostic` for the S-154 training. */
  mode: "simulation" | "diagnostic";
  /** The diagnostic training's step; null for a simulation. */
  step: DiagnosticPhase | null;
  /** The diagnosis the tutor proposed during `diagnose`; null otherwise. */
  diagnosis: Diagnosis | null;
  /** The skill under remediation, when the training is on a gap. */
  skill: string | null;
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
  /** S-194 — page of the bank's source PDF the legacy marker names; null when none. */
  page: number | null;
  /** S-194 — the bank's known source PDF, so the client can render `page`. */
  sourceId: string | null;
  /** S-194 — the skill's S-192 label; the raw id never reaches the screen. */
  skillLabel: string | null;
  /** S-194 — labels of the current question's skills, in order. */
  skillLabels: string[];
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
  /** S-184 — the S-145 end screen, only once the phase is Gate. */
  fim: EstudarFimView | null;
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
  | MaterialsView
  | MaterialHistoryView
  | ProgressView
  | ReviewsView
  | ProvasPerfisView
  | ProvasBancosView
  | ProvasBancoView
  | ProvasSimuladosView
  | ProvasSimuladoView
  | ProvasDesempenhoView
  | ConcursosVisaoView
  | ConcursosProgressoView
  | ConcursosEditalDraftView
  | ConcursosEstudarView
  | ExamCurrentView
  | StudyCurrentView
  | CadernoView
  | EstudarCapitulosView
  | EstudarInvestigarView
  | InicioView
  | ConfigRoutineView
  | ConfigBackupsView
  | ConfigProfilesView
  | ConfigBudgetView
  | ConfigSyncView
  | ProgressoBook[]
  | ProgressoConcurso[]
  | IdiomasView
  | IdiomasSessionView
  | IdiomasEscutaView
  | IdiomasPortuguesView
  | AprofundarView;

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
  /** S-150: the Caderno search (`q`) and target filter (`target`). */
  query?: string | undefined;
  targetId?: string | undefined;
  /** S-210: the material whose history is read, its chapter filter and cursor. */
  sourceId?: string | undefined;
  chapter?: number | undefined;
  before?: string | undefined;
  limit?: number | undefined;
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
    if (existsSync(paths.learnerDb)) learner = readOnlyConnection(paths.learnerDb);
    if (existsSync(paths.evidenceDb)) evidence = readOnlyConnection(paths.evidenceDb);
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

/**
 * S-184 — a read-only handle that waits out a short write lock instead of
 * failing. The caller closes it after one view (`buildView` does so in a
 * `finally`), so the page never keeps a connection open between requests.
 */
function readOnlyConnection(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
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
      case "materials": {
        const catalog = options.catalog ?? loadCatalogSet(paths.catalogDir);
        const shelf = materialsView(
          databases.evidence,
          databases.learner,
          harness,
          catalog,
          readProfiles(databases.evidence),
        );
        // S-212 — each material page carries only the patterns that touch it.
        const patterns = patternsOf(databases.learner, databases.evidence, catalog);
        return withMaterialPatterns(shelf, patterns);
      }
      case "material.history":
        // S-210 — the tab's cursor arrives through `query` (the generic view
        // route already forwards `q`); explicit options win over the cursor.
        return materialHistoryView(
          databases.evidence,
          databases.learner,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          harness,
          {
            ...(options.sourceId === undefined ? {} : { sourceId: options.sourceId }),
            ...(options.chapter === undefined ? {} : { chapter: options.chapter }),
            ...(options.before === undefined ? {} : { before: options.before }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
            ...(options.query === undefined ? {} : { query: options.query }),
          },
        );
      case "caderno":
        return caderno(
          paths.notesDir,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          harness,
          simulationState(databases.learner, databases.evidence, harness.sessionId).active,
          {
            ...(options.query === undefined ? {} : { query: options.query }),
            ...(options.targetId === undefined ? {} : { targetId: options.targetId }),
          },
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
        return provasPerfisView(databases.evidence, { paths, learner: databases.learner });
      case "provas.bancos":
        return provasBancosView(databases.evidence, { paths, learner: databases.learner });
      case "provas.banco":
        return provasBancoView(
          databases.evidence,
          options.id,
          simulationState(databases.learner, databases.evidence, harness.sessionId).active,
          { paths, learner: databases.learner },
        );
      case "provas.simulados":
        return provasSimuladosView(databases.learner, databases.evidence);
      case "provas.simulado":
        return provasSimuladoView(databases.learner, databases.evidence, options.id);
      case "provas.desempenho":
        return provasDesempenhoView(
          summarizeProgress(readExamResults(databases.learner), recurrences(databases.learner)),
          databases.evidence,
        );
      case "concursos.visao":
        return concursosVisao(databases.evidence, options.id);
      case "concursos.progresso":
        return concursosProgresso(
          databases.evidence,
          databases.learner,
          (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
          options.id,
        );
      case "concursos.edital-draft":
        return concursosEditalDraft(databases.evidence, paths.dir, options.id);
      case "concursos.estudar":
        // S-208 — the server owns no model entry, so it passes no search
        // availability and the view says search is unavailable, as designed.
        return concursosEstudar(
          databases.evidence,
          databases.learner,
          (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
          options.id,
        );
      case "exam.current":
        return examCurrentView(databases.learner, databases.evidence, harness.sessionId);
      case "study.current":
        return studyCurrentView(
          databases.learner,
          databases.evidence,
          harness,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
        );
      case "estudar.capitulos":
        return estudarCapitulos(
          databases.evidence,
          databases.learner,
          (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
        );
      case "estudar.revisar":
        return reviewsView(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          now,
        );
      case "estudar.investigar":
        return estudarInvestigar(databases.learner, harness);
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
      case "config.sync":
        return configSyncView(databases.learner, paths);
      case "idiomas":
        return idiomasView(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          now,
        );
      case "idiomas.sessao":
        return idiomasSessao(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          now,
        );
      case "idiomas.escuta":
        return idiomasEscuta(databases.learner, databases.evidence, harness, options.id);
      case "idiomas.portugues":
        return idiomasPortugues(
          databases.learner,
          databases.evidence,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          harness,
          options.id,
        );
      case "aprofundar":
        return aprofundar(
          databases.evidence,
          databases.learner,
          options.catalog ?? loadCatalogSet(paths.catalogDir),
          harness,
          options.id,
        );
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
  mode: "simulation" | "diagnostic";
  step: DiagnosticPhase | null;
  diagnosis: Diagnosis | null;
  skill: string | null;
  phase: Phase;
  examId: string | null;
  index: number;
  total: number;
  deadlineAt: string | null;
  currentQuestionId: string | null;
  questionFigureIds: string[];
  /** S-194 — the profile whose knowledge labels the skills, when the exam has one. */
  profileId: string | null;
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
    mode: "simulation",
    step: null,
    diagnosis: null,
    skill: null,
    phase: "Gate",
    examId: null,
    index: 0,
    total: 0,
    deadlineAt: null,
    currentQuestionId: null,
    questionFigureIds: [],
    profileId: null,
  };
  if (learner === null || sessionId === null) return idle;

  const row = learner
    .prepare("SELECT phase, target_json, mode, deadline_at, submitted_at FROM exercises WHERE session_id = ?")
    .get(sessionId) as Row | undefined;
  if (row === undefined) return idle;

  const phase = String(row["phase"] ?? "Gate") as Phase;
  const deadlineAt =
    row["deadline_at"] === null || row["deadline_at"] === undefined ? null : String(row["deadline_at"]);
  const mode = String(row["mode"] ?? "study");
  const target = JSON.parse(String(row["target_json"])) as Target;
  // S-186 — a diagnostic training is visible as a session of its own, with its
  // step and the question in front of the learner.
  if (mode === "diagnostic_training") {
    return diagnosticSnapshot(evidence, sessionId, phase, target);
  }
  if (mode !== "exam_simulation" || row["submitted_at"] !== null) {
    return { ...idle, sessionKnown: true, phase, deadlineAt };
  }

  const parameters = readExamParameters(target.publicParameters);
  const answeredRow = learner.prepare("SELECT COUNT(*) AS n FROM attempts WHERE session_id = ?").get(sessionId) as
    | Row
    | undefined;
  const answered = Number(answeredRow?.["n"] ?? 0);
  if (parameters === null) {
    return {
      active: true,
      sessionKnown: true,
      mode: "simulation",
      step: null,
      diagnosis: null,
      skill: null,
      phase,
      examId: sessionId,
      index: Math.max(1, answered + 1),
      total: Math.max(1, answered + 1),
      deadlineAt,
      currentQuestionId: null,
      questionFigureIds: [],
      profileId: null,
    };
  }

  const drawn =
    parameters.questionIds === undefined ? drawExamQuestionIds(parameters, evidence) : parameters.questionIds;
  const existing = evidence === null ? drawn : existingQuestionIds(evidence, drawn);
  const total = existing.length > 0 ? existing.length : parameters.n;
  const currentQuestionId = existing[answered] ?? null;
  const questionFigureIds =
    currentQuestionId === null || evidence === null ? [] : questionFigureIdsFor(evidence, currentQuestionId);

  return {
    active: true,
    sessionKnown: true,
    mode: "simulation",
    step: null,
    diagnosis: null,
    skill: null,
    phase,
    examId: sessionId,
    index: Math.max(1, Math.min(answered + 1, total)),
    total,
    deadlineAt,
    currentQuestionId,
    questionFigureIds,
    profileId: parameters.profileId ?? null,
  };
}

/**
 * S-196 — the figures the current question may show: its linked figures plus the
 * page crops of its own region. A crop of another question never enters the
 * list, so the figure route keeps refusing it (ADR-014 §2).
 */
function questionFigureIdsFor(evidence: DatabaseSync, questionId: string): string[] {
  const figures = readQuestionFigures(evidence, questionId).map((figure) => figure.assetId);
  const question = readQuestionById(evidence, questionId);
  const crops = question === null ? [] : readQuestionCropAssetIds(evidence, question.bankId, questionId);
  return [...new Set([...figures, ...crops])];
}

/**
 * S-186 — the diagnostic training as a web session. `index` counts questions
 * set out or answered: during `remediate` there is no current item, only the
 * gap's skill. The proposal is exposed only while the harness waits for the
 * learner's confirm/contest.
 */
function diagnosticSnapshot(
  evidence: DatabaseSync | null,
  sessionId: string,
  phase: Phase,
  target: Target,
): ExamSnapshot {
  const parameters = readExamParameters(target.publicParameters);
  const diagnostic = parameters?.diagnostic;
  if (parameters === null || diagnostic === undefined) {
    return {
      active: false,
      sessionKnown: true,
      mode: "diagnostic",
      step: null,
      diagnosis: null,
      skill: null,
      phase,
      examId: sessionId,
      index: 0,
      total: 0,
      deadlineAt: null,
      currentQuestionId: null,
      questionFigureIds: [],
      profileId: parameters?.profileId ?? null,
    };
  }

  const currentQuestionId = diagnostic.phase === "remediate" ? null : diagnostic.current;
  const question =
    currentQuestionId === null || evidence === null ? null : readQuestionById(evidence, currentQuestionId);
  const gap = diagnostic.gaps.find((candidate) => candidate.questionId === diagnostic.current);
  const step = diagnostic.phase;
  const asked = diagnostic.asked.length;
  const total = Math.max(parameters.n, asked + (currentQuestionId === null ? 0 : 1), 1);
  const questionFigureIds =
    currentQuestionId === null || evidence === null ? [] : questionFigureIdsFor(evidence, currentQuestionId);

  return {
    active: diagnostic.done !== true,
    sessionKnown: true,
    mode: "diagnostic",
    step,
    diagnosis: step === "diagnose" ? (diagnostic.proposed ?? null) : null,
    skill: gap?.skill ?? question?.skills?.[0] ?? null,
    phase,
    examId: sessionId,
    index: Math.max(1, Math.min(asked + 1, total)),
    total,
    deadlineAt: null,
    currentQuestionId,
    questionFigureIds,
    profileId: parameters.profileId ?? null,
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
    mode: "simulation",
    step: null,
    diagnosis: null,
    skill: null,
    examId: null,
    index: 0,
    total: 0,
    kind: null,
    statement: null,
    options: [],
    figureIds: [],
    page: null,
    sourceId: null,
    skillLabel: null,
    skillLabels: [],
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
  const figures = question === null || evidence === null ? [] : readQuestionFigures(evidence, question.questionId);
  const knowledge =
    snapshot.profileId === null || evidence === null || !hasTable(evidence, "exam_profiles")
      ? []
      : (readProfiles(evidence).find((profile) => profile.profileId === snapshot.profileId)?.knowledge ?? []);
  const sourceId = question === null || evidence === null ? null : bankSourceId(evidence, question.bankId);
  const pinned = question === null ? null : pinnedQuestionLine(question, figures, knowledge, sourceId !== null);

  return {
    area: "exam.current",
    mode: snapshot.mode,
    step: snapshot.step,
    diagnosis: snapshot.diagnosis,
    skill: snapshot.skill,
    examId: snapshot.examId,
    index: snapshot.index,
    total: snapshot.total,
    kind: question?.kind ?? null,
    statement: pinned?.statement ?? null,
    options: question?.options === undefined ? [] : [...question.options],
    figureIds: [...snapshot.questionFigureIds],
    page: pinned?.page ?? null,
    sourceId,
    skillLabel: snapshot.skill === null ? null : skillLabel(snapshot.skill, knowledge),
    skillLabels: pinned?.skillLabels ?? [],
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
    fim:
      phase === "Gate" && harness.sessionId !== null ? estudarFim(evidence, learner, catalog.targets, harness) : null,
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

/** True when the read-only database has the table; a legacy profile may not. */
function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** S-194 — the source PDF a bank's questions can render a page from, when known. */
function bankSourceId(evidence: DatabaseSync, bankId: string): string | null {
  if (!hasTable(evidence, "question_banks")) return null;
  const row = evidence.prepare("SELECT notice_json FROM question_banks WHERE bank_id = ?").get(bankId) as
    | Row
    | undefined;
  const raw = row?.["notice_json"];
  if (raw === null || raw === undefined) return null;
  let notice: { sourceId?: unknown };
  try {
    notice = JSON.parse(String(raw)) as { sourceId?: unknown };
  } catch {
    return null;
  }
  const sourceId = notice.sourceId;
  if (typeof sourceId !== "string" || sourceId.trim() === "") return null;
  return evidence.prepare("SELECT 1 AS found FROM sources WHERE source_id = ?").get(sourceId) === undefined
    ? null
    : sourceId;
}

/** Same draw as `/exam`; a bank exam stores no explicit id list (S-118/S-125). */
function drawExamQuestionIds(parameters: ExamParameters, evidence: DatabaseSync | null): string[] {
  if (evidence === null) return [];
  const questions = readQuestions(evidence, parameters.bankId);
  const drawn = drawQuestions(questions, parameters.n, parameters.seed, {
    allowGenerated: parameters.allowGenerated,
    ...(parameters.skills === undefined ? {} : { skills: parameters.skills }),
    ...(parameters.kind === undefined ? {} : { kind: parameters.kind }),
  });
  // S-194 — the diagnostic draw drops the questions whose figure the bank
  // cannot present, so a garbled legacy statement never reaches the card.
  if (parameters.mode !== "diagnostic") return drawn;
  const byId = new Map(questions.map((question) => [question.questionId, question]));
  const candidates = drawn.flatMap((questionId): DiagnosticFigureQuestion[] => {
    const question = byId.get(questionId);
    if (question === undefined) return [];
    return [
      {
        questionId,
        statement: question.statement,
        figureIds: readQuestionFigures(evidence, questionId).map((figure) => figure.assetId),
        sourceAvailable: bankSourceId(evidence, question.bankId) !== null,
      },
    ];
  });
  return selectDiagnosticQuestions(candidates).kept.map((question) => question.questionId);
}

function existingQuestionIds(evidence: DatabaseSync, questionIds: readonly string[]): string[] {
  const statement = evidence.prepare("SELECT 1 AS found FROM questions WHERE question_id = ?");
  return questionIds.filter((questionId) => statement.get(questionId) !== undefined);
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
    routes: routingLines(learner),
    actions: [{ label: "próximo", command: "/next" }],
  };
}

/**
 * S-200 — the stored phase routes, read-only. `/route set|clear` stays in the
 * terminal (S-197); the area only shows what is already configured.
 */
function routingLines(learner: DatabaseSync | null): CourseRouteLine[] {
  if (learner === null || !hasTable(learner, "settings")) return [];
  const row = learner.prepare("SELECT value FROM settings WHERE key = 'routing'").get() as Row | undefined;
  const value = row?.["value"];
  if (typeof value !== "string" || value.trim() === "") return [];

  let routing: ReturnType<typeof parseRouting>;
  try {
    routing = parseRouting(value);
  } catch {
    return [];
  }
  return PHASES.flatMap((phase) => {
    const route = routing[phase];
    return route === undefined ? [] : [{ phase, model: route.model, thinking: route.thinking ?? null }];
  });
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

interface RecurrenceScan {
  closed: RecurrenceAttempt[];
  /** The target stored with each attempt, so a pattern can name its materials. */
  targetsByAttempt: Map<string, Target>;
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

function recurrences(learner: DatabaseSync | null): Recurrence[] {
  return recurring(scanRecurrences(learner).closed);
}

/** S-212 — the cross-material patterns built from one scan of the store. */
function patternsOf(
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
  const scan = scanRecurrences(learner);
  const recurrenceList = recurring(scan.closed);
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
    patterns: progressoPatterns(evidence, recurrenceList, scan.targetsByAttempt, catalog.targets),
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
