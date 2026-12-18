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
import { DatabaseSync } from "node:sqlite";

import type { DiagnosticPhase } from "../../src/core/exam.ts";
import type { MapMark } from "../../src/core/map.ts";
import type { HabitCount } from "../../src/core/portfolio.ts";
import type { Routine, Slot } from "../../src/core/routine.ts";
import type { ThinkingLevel } from "../../src/core/routing.ts";
import type { Diagnosis, Phase, Target } from "../../src/core/types.ts";
import { learnerTimeZone, type UsageTotals } from "../../src/core/usage.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

import type { AprofundarView } from "./aprofundar.ts";
import type { LibraryView, MaterialsView } from "./biblioteca.ts";
import type { CadernoView } from "./caderno.ts";
import {
  type ConcursosEditalDraftView,
  type ConcursosEstudarView,
  type ConcursosProgressoView,
  type ConcursosViewArea,
  type ConcursosVisaoView,
  isConcursosView,
  isProvasView,
  type ProvasBancosView,
  type ProvasBancoView,
  type ProvasDesempenhoView,
  type ProvasPerfisView,
  type ProvasSimuladosView,
  type ProvasSimuladoView,
  type ProvasView,
  simulationState,
} from "./concursos.ts";
import type {
  ConfigBackupsView,
  ConfigBudgetView,
  ConfigProfilesView,
  ConfigRoutineView,
  ConfigSyncView,
} from "./config.ts";
import {
  type EstudarCapitulosView,
  type EstudarFimView,
  type EstudarInvestigarView,
  type EstudarViewArea,
  isEstudarView,
} from "./estudar.ts";
import type { IdiomasEscutaView, IdiomasPortuguesView, IdiomasSessionView, IdiomasView } from "./idiomas.ts";
import type { InicioView } from "./inicio.ts";
import type { MaterialHistoryView } from "./material-history.ts";
import type {
  ProgressoBook,
  ProgressoConcept,
  ProgressoConcurso,
  ProgressoCoverage,
  ProgressoPattern,
  ProgressoProvas,
  ProgressoRelation,
  ProgressoRubricLine,
} from "./progresso.ts";
import { VIEWS } from "./registry.ts";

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

export interface StudyBlockView {
  /** 0-based index of the block in the chapter plan. */
  index: number;
  /** Number of ordinary blocks in the plan. */
  count: number;
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
  closing: boolean;
}

export interface StudyBlockLine {
  index: number;
  startPage: number;
  endPage: number;
  title: string | null;
  questions: number;
  answered: number;
  correct: number;
  state: "done" | "current" | "next";
}

export interface StudyPlanInfo {
  origin: "auto" | "tutor";
  reason: string | null;
}

/**
 * S-140 — what the web study flow needs, and nothing more. `item` appears only
 * while the source is closed; the key and the earlier attempt verdicts never
 * leave the store. `chapter` is the target's page range (metadata already shown
 * by the chapter list), never the chapter text. S-244 adds the bound reading
 * block, the chapter's blocks and the plan origin: outline data only.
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
  /** S-244 — the bound block, or null for a target outside the reading loop. */
  block: StudyBlockView | null;
  /** S-244 — the chapter's plan blocks with derived progress. */
  blocks: StudyBlockLine[];
  /** S-244 — where the active plan came from, with the tutor's reason. */
  plan: StudyPlanInfo | null;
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

export { ExamNotActiveError } from "./concursos.ts";
export { StudyNotActiveError } from "./estudar.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFresh(updatedAt: string | null, now: Date): boolean {
  if (updatedAt === null) return false;
  const at = Date.parse(updatedAt);
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at <= STALE_MS;
}

/**
 * S-142/S-221 — the builder comes from the view registry; an unknown id is a
 * 404. The read-only database lifetime stays here, so a builder never opens a
 * handle.
 */
export function buildView(area: ViewArea, paths: ProfilePaths, options: LoadViewOptions = {}): View {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? learnerTimeZone();
  const harness = readHarnessState(paths.dir, now);
  const databases = openReadOnlyDatabases(paths);

  try {
    const builder = VIEWS[area];
    if (builder === undefined) {
      const error = new Error(`unknown view '${area}'`) as Error & { status: number };
      error.status = 404;
      throw error;
    }
    return builder({ paths, options, now, timeZone, harness, databases });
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
