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

import { blockingGaps, type Gap, type GapEvent, openGaps } from "../src/core/gaps.ts";
import type { MapMark } from "../src/core/map.ts";
import { isUnaided, objectiveMet, taintedAtProduction } from "../src/core/policy.ts";
import {
  type HabitCount,
  habitCounts,
  hiddenCountIds,
  type PortfolioContest,
  type PortfolioEntry,
  type PortfolioInvestigation,
  type PortfolioReviewContest,
  portfolioCountIdFromContest,
} from "../src/core/portfolio.ts";
import { type Recurrence, type RecurrenceAttempt, recurring } from "../src/core/recurrence.ts";
import { nextSlot, type Routine, type RoutineException, type Slot } from "../src/core/routine.ts";
import type { Attempt, Diagnosis, ExerciseState, HintLevel, Phase, SlotKind, Target } from "../src/core/types.ts";
import { dayKey, learnerTimeZone, monthKey, type UsageTotals } from "../src/core/usage.ts";
import { type CatalogSet, loadCatalogSet } from "../src/packs/catalog.ts";
import type { FigureClass, SynthesisStatus } from "../src/state/evidence-store.ts";
import type { ProfilePaths } from "../src/state/profiles.ts";

type Row = Record<string, SQLOutputValue>;

/** The four menu areas. The string is also the URL suffix. */
export const VIEW_AREAS = ["disciplines", "library", "progress", "reviews"] as const;

export type ViewArea = (typeof VIEW_AREAS)[number];

export function isViewArea(value: string): value is ViewArea {
  return (VIEW_AREAS as readonly string[]).includes(value);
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

export interface FigureLine {
  assetId: string;
  figureClass: FigureClass;
  file: string;
  locator: string | null;
}

export interface VideoLine {
  segmentId: string;
  url: string;
  startSec: number;
  endSec: number;
  title: string;
  provenance: string;
  targetIds: string[];
}

export interface SynthesisLine {
  synthesisId: string;
  targetId: string;
  version: number;
  status: SynthesisStatus;
  sourceIds: string[];
  statementCount: number;
  /** Visible only: the statements this version carries. */
  statementList?: { claimId: string; text: string }[];
}

export interface LibrarySourceLine {
  sourceId: string;
  /** Visible only: bibliographic metadata is source material too. */
  title?: string;
  edition?: string;
  pages?: number;
  blocks: number;
  figureCount: number;
  /** Visible only: the figure assets of this source. */
  figureList?: FigureLine[];
  actions: ViewAction[];
}

export interface LibraryView {
  area: "library";
  /** True while the harness hides source material. */
  closed: boolean;
  sources: LibrarySourceLine[];
  videoCount: number;
  /** Visible only. */
  videos?: VideoLine[];
  syntheses: SynthesisLine[];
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
  actions: ViewAction[];
}

export interface ReviewsView {
  area: "reviews";
  due: DueLine[];
  routine: RoutineView | null;
  actions: ViewAction[];
}

export type View = DisciplinesView | LibraryView | ProgressView | ReviewsView;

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

/** One read of one area; every database is closed before returning. */
export function loadView(paths: ProfilePaths, area: ViewArea, options: LoadViewOptions = {}): View {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? learnerTimeZone();
  const harness = readHarnessState(paths.dir, now);
  const databases = openReadOnlyDatabases(paths);

  try {
    switch (area) {
      case "disciplines":
        return disciplinesView(options.catalog ?? loadCatalogSet(paths.catalogDir), databases.learner);
      case "library":
        return libraryView(databases.evidence, harness);
      case "progress":
        return progressView(databases.learner, timeZone, now);
      case "reviews":
        return reviewsView(databases.learner, now);
    }
  } finally {
    databases.close();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function libraryView(evidence: DatabaseSync | null, harness: HarnessState): LibraryView {
  const closed = harness.sourceVisibility !== "visible";

  if (evidence === null) {
    return {
      area: "library",
      closed,
      sources: [],
      videoCount: 0,
      syntheses: [],
      actions: libraryActions(),
    };
  }

  const sourceRows = (
    closed
      ? evidence.prepare("SELECT source_id FROM sources ORDER BY source_id").all()
      : evidence.prepare("SELECT source_id, title, edition, pages FROM sources ORDER BY source_id").all()
  ) as Row[];

  const blockCounts = countBy(evidence, "SELECT source_id AS key, COUNT(*) AS n FROM evidence GROUP BY source_id");
  const figureCounts = countBy(evidence, "SELECT source_id AS key, COUNT(*) AS n FROM assets GROUP BY source_id");
  const figureRows = closed
    ? []
    : (evidence
        .prepare("SELECT asset_id, source_id, figure_class, file, locator FROM assets ORDER BY asset_id")
        .all() as Row[]);
  const figuresBySource = new Map<string, FigureLine[]>();
  for (const row of figureRows) {
    const sourceId = row["source_id"] === null ? null : String(row["source_id"]);
    if (sourceId === null) continue;
    const list = figuresBySource.get(sourceId) ?? [];
    list.push({
      assetId: String(row["asset_id"]),
      figureClass: String(row["figure_class"]) as FigureClass,
      file: String(row["file"]),
      locator: row["locator"] === null ? null : String(row["locator"]),
    });
    figuresBySource.set(sourceId, list);
  }

  const sources = sourceRows.map((row): LibrarySourceLine => {
    const sourceId = String(row["source_id"]);
    return {
      sourceId,
      ...(closed
        ? {}
        : {
            ...(row["title"] === null ? {} : { title: String(row["title"]) }),
            ...(row["edition"] === null ? {} : { edition: String(row["edition"]) }),
            ...(row["pages"] === null ? {} : { pages: Number(row["pages"]) }),
          }),
      blocks: blockCounts.get(sourceId) ?? 0,
      figureCount: figureCounts.get(sourceId) ?? 0,
      ...(closed ? {} : { figureList: figuresBySource.get(sourceId) ?? [] }),
      actions: [{ label: "revisar", command: `/library review ${sourceId}` }],
    };
  });

  const videoCountRow = evidence.prepare("SELECT COUNT(*) AS n FROM video_segments").get() as Row | undefined;
  const videoCount = Number(videoCountRow?.["n"] ?? 0);
  const videos = closed ? undefined : readVideos(evidence);

  return {
    area: "library",
    closed,
    sources,
    videoCount,
    ...(videos === undefined ? {} : { videos }),
    syntheses: readSyntheses(evidence, closed),
    actions: libraryActions(),
  };
}

function libraryActions(): ViewAction[] {
  return [
    { label: "biblioteca", command: "/library" },
    { label: "cobertura", command: "/coverage" },
  ];
}

function countBy(evidence: DatabaseSync, sql: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of evidence.prepare(sql).all() as Row[]) {
    if (row["key"] === null) continue;
    counts.set(String(row["key"]), Number(row["n"]));
  }
  return counts;
}

function readSyntheses(evidence: DatabaseSync, closed: boolean): SynthesisLine[] {
  const rows = evidence
    .prepare(
      `SELECT synthesis_id, target_id, version, status, source_ids_json
         FROM syntheses
        ORDER BY created_at, synthesis_id`,
    )
    .all() as Row[];

  const statementCounts = new Map<string, number>();
  for (const row of evidence
    .prepare("SELECT synthesis_id, COUNT(*) AS n FROM synthesis_statements GROUP BY synthesis_id")
    .all() as Row[]) {
    statementCounts.set(String(row["synthesis_id"]), Number(row["n"]));
  }

  const statements = new Map<string, { claimId: string; text: string }[]>();
  if (!closed) {
    for (const row of evidence
      .prepare("SELECT synthesis_id, claim_id, text FROM synthesis_statements ORDER BY synthesis_id, position")
      .all() as Row[]) {
      const synthesisId = String(row["synthesis_id"]);
      const list = statements.get(synthesisId) ?? [];
      list.push({ claimId: String(row["claim_id"]), text: String(row["text"]) });
      statements.set(synthesisId, list);
    }
  }

  return rows.map((row): SynthesisLine => {
    const synthesisId = String(row["synthesis_id"]);
    const statementList = statements.get(synthesisId);
    return {
      synthesisId,
      targetId: String(row["target_id"]),
      version: Number(row["version"]),
      status: String(row["status"]) as SynthesisStatus,
      sourceIds: JSON.parse(String(row["source_ids_json"])) as string[],
      statementCount: statementCounts.get(synthesisId) ?? 0,
      ...(statementList === undefined ? {} : { statementList }),
    };
  });
}

function readVideos(evidence: DatabaseSync): VideoLine[] {
  const rows = evidence
    .prepare(
      `SELECT segment_id, url, start_sec, end_sec, title, provenance, target_ids_json
         FROM video_segments
        ORDER BY created_at, rowid`,
    )
    .all() as Row[];
  return rows.map(
    (row): VideoLine => ({
      segmentId: String(row["segment_id"]),
      url: String(row["url"]),
      startSec: Number(row["start_sec"]),
      endSec: Number(row["end_sec"]),
      title: String(row["title"]),
      provenance: String(row["provenance"]),
      targetIds: JSON.parse(String(row["target_ids_json"])) as string[],
    }),
  );
}

function progressView(learner: DatabaseSync | null, timeZone: string, now: Date): ProgressView {
  const recurrenceList = recurrences(learner);
  const gapList = openGaps(recurrenceList, gapEvents(learner));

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

function reviewsView(learner: DatabaseSync | null, now: Date): ReviewsView {
  const due = learner === null ? [] : readDue(learner, now);
  const routine = readRoutine(learner, now);

  return {
    area: "reviews",
    due,
    routine,
    actions: [
      { label: "recuperar", command: "/retrieve" },
      { label: "rotina", command: "/routine" },
      { label: "próximo", command: "/next" },
    ],
  };
}

function readDue(learner: DatabaseSync, now: Date): DueLine[] {
  const rows = learner
    .prepare(
      "SELECT target_id, question, due_at, retrievals FROM schedule WHERE archived = 0 AND due_at <= ? ORDER BY due_at, target_id",
    )
    .all(now.toISOString()) as Row[];

  return rows.map((row) => {
    const targetId = String(row["target_id"]);
    return {
      targetId,
      question: String(row["question"]),
      dueAt: String(row["due_at"]),
      retrievals: Number(row["retrievals"]),
      actions: [
        { label: "retomar", command: `/study ${targetId}` },
        { label: "recuperar", command: "/retrieve" },
      ],
    };
  });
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
