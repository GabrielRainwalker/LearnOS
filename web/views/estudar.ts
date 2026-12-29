/**
 * S-144 — the Estudar area's read-only views.
 *
 * `estudar.capitulos` lists the books that already have chapters and, per
 * chapter, how many catalog targets it owns and how many are met.
 * `estudar.investigar` publishes the active investigation's question, stage and
 * the one of four assessment outcomes. `estudar.revisar` is an alias of the
 * Reviews view and has no builder here.
 *
 * Every builder is read-only: the caller owns the SQLite handles and this
 * module opens none. The investigation's expected solution lives only in the Pi
 * transcript, never in the LearnerStore, so no payload can carry it — and the
 * free-text entries are not exposed either, only their state.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { isFrontOrBackMatter } from "../../src/core/chapters.ts";
import {
  INVESTIGATION_OUTCOMES,
  type InvestigationOutcome,
  type InvestigationPhase,
} from "../../src/core/investigation.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import type { Phase, SlotKind, Target } from "../../src/core/types.ts";
import { dayKey, learnerTimeZone } from "../../src/core/usage.ts";
import {
  assignItems,
  autoPlan,
  type PlanItem,
  type PlannedBlock,
  type ReadingPlan,
} from "../../src/ingestion/reading-blocks.ts";
import { normalizeReadingKey } from "../../src/ingestion/reading-items.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";

import { materialTitle } from "./biblioteca.ts";
import type {
  HarnessState,
  StudyBlockLine,
  StudyBlockView,
  StudyCurrentView,
  StudyPlanInfo,
  ViewAction,
} from "./index.ts";
import type { ViewBuilder } from "./registry.ts";
import { reviewsView } from "./revisoes.ts";

type Row = Record<string, SQLOutputValue>;

/** The three sub-tabs of Estudar; `revisar` reuses the reviews payload. */
export const ESTUDAR_VIEWS = ["estudar.capitulos", "estudar.revisar", "estudar.investigar"] as const;

export type EstudarViewArea = (typeof ESTUDAR_VIEWS)[number];

/** S-145 — the end-of-activity screen; it is not one of the three sub-tabs. */
export const ESTUDAR_FIM_VIEW = "estudar.fim" as const;

export type EstudarFimArea = typeof ESTUDAR_FIM_VIEW;

/** S-157 — the optional video card; it is not one of the three sub-tabs either. */
export const ESTUDAR_VIDEO_VIEW = "estudar.video" as const;

export type EstudarVideoArea = typeof ESTUDAR_VIDEO_VIEW;

/**
 * The only origin the card may frame (ADR-017 §3, S-157). The server builds its
 * `Content-Security-Policy` from this same constant, so the embed and the
 * `frame-src` allowlist cannot disagree.
 */
export const VIDEO_EMBED_ORIGIN = "https://www.youtube-nocookie.com";

/** What this session gained, what is scheduled and what is worth revisiting. */
export interface EstudarFimView {
  area: EstudarFimArea;
  /** True only when the objective (or the session goal of S-147) is reached. */
  visible: boolean;
  targetId: string;
  chapter: { ord: number; title: string } | null;
  category: string | null;
  correctClosed: number;
  attemptsClosed: number;
  /** Only the slots whose fill event belongs to this session. */
  slotsFilledNow: string[];
  /** ISO, from the schedule; null for non-fluent targets and archived entries. */
  nextReview: string | null;
  /** Failed items of this session, with the page of their citation. */
  errors: { itemId: string; page: number | null }[];
  /** 1-based question number of the first failed item; null when none. */
  reviewQuestion: number | null;
  next: { targetId: string; label: string } | null;
  actions: ViewAction[];
}

export interface EstudarFimOptions {
  /** S-147 may close the session before the target's objective is met. */
  sessionGoalReached?: boolean;
}

/** One suggestion, already mapped to the card and to the embedded player. */
export interface EstudarVideoSuggestion {
  suggestionId: string;
  title: string;
  /** Whole seconds of the segment; the card shows it as minutes. */
  durationSec: number;
  /** The stored link, opened by `/video open` and never downloaded. */
  url: string;
  /** The official embed, limited to `start`/`end`. */
  embedUrl: string;
}

/**
 * S-157 — the optional card after a closed attempt. `visible` is false for a
 * feature that is off, an open attempt, a running simulation, a hidden source,
 * or a suggestion already watched/dismissed. `suggestion` is null whenever the
 * card is not visible, so a stale row never reaches the page.
 */
export interface EstudarVideoView {
  area: EstudarVideoArea;
  visible: boolean;
  suggestion: EstudarVideoSuggestion | null;
  actions: ViewAction[];
}

export interface EstudarVideoOptions {
  /** S-148's `feature.videoOnDemand`; off unless the caller says otherwise. */
  featureOn?: boolean;
  /** The attempt that just closed; the latest one when omitted. */
  attemptId?: string | null;
  /** The harness closed the attempt; a named attempt counts as closed. */
  attemptClosed?: boolean;
  /** A simulation is running, so no card may appear. */
  examActive?: boolean;
}

export function isEstudarView(value: string): value is EstudarViewArea {
  return (ESTUDAR_VIEWS as readonly string[]).includes(value);
}

/** One chapter of a book in progress, with its target count. */
export interface EstudarChapterLine {
  ord: number;
  title: string;
  startPage: number;
  endPage: number;
  /** Catalog targets bound to this source and chapter. */
  targets: number;
  /** The targets whose non-retrieval slots are all filled. */
  met: number;
}

/**
 * One material in progress. A source imported without chapters keeps an empty
 * list; it still appears so "Escolher outro material" lists the whole shelf.
 */
export interface EstudarSourceLine {
  sourceId: string;
  title: string;
  chapters: EstudarChapterLine[];
  /** S-270 — main chapters only; front and back matter does not count. */
  mainChapterCount: number;
  /**
   * S-211 — the newest stored session of this material when the exercise it
   * holds is unfinished. Opening the material resumes that session; `null`
   * means `Estudar` starts a fresh one.
   */
  resumeSessionId: string | null;
}

/**
 * S-211 — one "Continuar de onde parou" card. A material appears when it has
 * an unfinished exercise, a due review or a target already started but not
 * met; `lastStudiedAt` orders the cards newest first.
 */
export interface EstudarContinueCard {
  sourceId: string;
  title: string;
  /** Chapter of the newest session, when the material has one. */
  chapter: { ord: number; title: string } | null;
  /** Chapter targets met / generated, the same counts the shelf shows. */
  progress: { met: number; total: number };
  /** Non-archived reviews of this material due today (or overdue). */
  reviewsToday: number;
  /** The newest unfinished session, or null when only a review is due. */
  sessionId: string | null;
  /** Newest attempt or exercise write of this material, ISO-8601. */
  lastStudiedAt: string;
}

/** The Capítulos sub-tab: read-only, no source text. */
export interface EstudarCapitulosView {
  area: "estudar.capitulos";
  sources: EstudarSourceLine[];
  /** S-211 — one card per material with work in progress, newest first. */
  continueCards: EstudarContinueCard[];
  /** S-211 — Concursos with a stored profile get their own card. */
  concursosInProgress: number;
  actions: ViewAction[];
}

export interface EstudarCapitulosOptions {
  /** Fixed clock for "revisões hoje"; the page uses the default. */
  now?: Date | undefined;
  /** The learner's calendar; defaults to the same zone the reviews use. */
  timeZone?: string | undefined;
}

/** The active investigation, stripped to the state the tab may show. */
export interface EstudarInvestigationLine {
  investigationId: string;
  question: string;
  stage: InvestigationPhase;
  /** The four-state assessment, once the tutor has given it. */
  assessment: InvestigationOutcome | null;
}

/** One step of the investigate flow, marked from the active stage. */
export interface EstudarStageLine {
  phase: InvestigationPhase;
  done: boolean;
  current: boolean;
}

/**
 * The Investigar sub-tab. `unlocked` follows the existing `/investigate` rule:
 * an investigation may start only while no closed attempt is pending, so the
 * tab disappears while the harness hides the source of a live session.
 */
export interface EstudarInvestigarView {
  area: "estudar.investigar";
  unlocked: boolean;
  active: EstudarInvestigationLine | null;
  stages: EstudarStageLine[];
  outcomes: InvestigationOutcome[];
  actions: ViewAction[];
}

/** The five learner-visible steps; `closed` is history, not a tab stage. */
const INVESTIGATION_STAGES: readonly InvestigationPhase[] = [
  "formulate",
  "first_solution",
  "critique",
  "revision",
  "evaluation",
];

/**
 * Books in progress and their chapters. A target belongs to a chapter when its
 * public parameters name both `sourceId` and `chapterOrd` (S-139). A chapter
 * without targets reports `0 / 0`, never an invented denominator.
 *
 * S-211 adds the "Continuar de onde parou" cards and, per source, the stored
 * session an opening resumes. Membership is derived from the target (ADR-020
 * §1), so a derived practice counts for the material of its lineage.
 */
export function estudarCapitulos(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
  options: EstudarCapitulosOptions = {},
): EstudarCapitulosView {
  const actions: ViewAction[] = [{ label: "biblioteca", command: "/library" }];
  if (evidence === null) {
    return { area: "estudar.capitulos", sources: [], continueCards: [], concursosInProgress: 0, actions };
  }

  const rows = evidence
    .prepare(
      `SELECT sources.source_id AS source_id, sources.title AS title, sources.origin AS origin,
              source_chapters.ord AS ord, source_chapters.title AS chapter_title,
              source_chapters.start_page AS start_page, source_chapters.end_page AS end_page
         FROM sources
         JOIN source_chapters ON source_chapters.source_id = sources.source_id
        ORDER BY sources.source_id, source_chapters.ord`,
    )
    .all() as Row[];

  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? learnerTimeZone();
  const storedSessions = readStoredSessions(learner);
  const allTargets = mergeTargets(
    targets,
    storedSessions.map((session) => session.target),
  );
  const memberships = materialMemberships(allTargets);
  const sessionsBySource = sessionsByMaterial(storedSessions, memberships);
  const latestBySource = latestActivityByMaterial(learner, memberships);
  const reviewsBySource = dueReviewsByMaterial(learner, allTargets, memberships, now, timeZone);
  const filled = filledSlots(learner);
  const counts = chapterTargetCounts(targets, filled);
  const chapterTitles = new Map<string, string>();
  for (const row of rows) {
    chapterTitles.set(chapterKey(String(row["source_id"]), Number(row["ord"])), String(row["chapter_title"]));
  }

  // A material can have a stored session before any chapter exists (an
  // apostila imported without an outline); it still earns a continue card.
  const chapterlessRows = evidence
    .prepare(
      `SELECT source_id, title, origin
         FROM sources
        WHERE source_id NOT IN (SELECT source_id FROM source_chapters)
        ORDER BY source_id`,
    )
    .all() as Row[];

  const bySource = new Map<string, EstudarSourceLine>();
  const sources: EstudarSourceLine[] = [];

  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    let source = bySource.get(sourceId);
    if (source === undefined) {
      source = {
        sourceId,
        title: materialTitle(
          typeof row["title"] === "string" ? row["title"] : undefined,
          typeof row["origin"] === "string" ? row["origin"] : undefined,
          sourceId,
        ),
        chapters: [],
        mainChapterCount: 0,
        resumeSessionId: resumeSessionIdFor(sourceId, sessionsBySource),
      };
      bySource.set(sourceId, source);
      sources.push(source);
    }

    const ord = Number(row["ord"]);
    const count = counts.get(chapterKey(sourceId, ord)) ?? { targets: 0, met: 0 };
    const chapterTitle = String(row["chapter_title"]);
    source.chapters.push({
      ord,
      title: chapterTitle,
      startPage: Number(row["start_page"]),
      endPage: Number(row["end_page"]),
      targets: count.targets,
      met: count.met,
    });
    if (!isFrontOrBackMatter(chapterTitle)) source.mainChapterCount += 1;
  }

  for (const row of chapterlessRows) {
    const sourceId = String(row["source_id"]);
    sources.push({
      sourceId,
      title: materialTitle(
        typeof row["title"] === "string" ? row["title"] : undefined,
        typeof row["origin"] === "string" ? row["origin"] : undefined,
        sourceId,
      ),
      chapters: [],
      mainChapterCount: 0,
      resumeSessionId: resumeSessionIdFor(sourceId, sessionsBySource),
    });
  }

  const continueCards = continueCardsFor(
    sources,
    sessionsBySource,
    latestBySource,
    reviewsBySource,
    filled,
    allTargets,
    memberships,
    chapterTitles,
  );

  return {
    area: "estudar.capitulos",
    sources,
    continueCards,
    concursosInProgress: countExamProfiles(evidence),
    actions,
  };
}

interface StoredSession {
  sessionId: string;
  target: Target;
  phase: Phase;
  updatedAt: string;
}

function readStoredSessions(learner: DatabaseSync | null): StoredSession[] {
  if (learner === null) return [];
  const rows = learner
    .prepare("SELECT session_id, target_json, phase, updated_at FROM exercises ORDER BY updated_at DESC, session_id")
    .all() as Row[];
  const sessions: StoredSession[] = [];
  for (const row of rows) {
    try {
      const target = JSON.parse(String(row["target_json"])) as Target;
      if (typeof target?.targetId !== "string") continue;
      sessions.push({
        sessionId: String(row["session_id"]),
        target,
        phase: String(row["phase"]) as Phase,
        updatedAt: String(row["updated_at"]),
      });
    } catch {
      // A corrupt row never hides the rest of the material's sessions.
    }
  }
  return sessions;
}

/** Catalog targets plus the ones only the learner's exercises remember. */
function mergeTargets(catalog: readonly Target[], stored: readonly Target[]): Target[] {
  const byId = new Map<string, Target>();
  for (const target of catalog) byId.set(target.targetId, target);
  for (const target of stored) if (!byId.has(target.targetId)) byId.set(target.targetId, target);
  return [...byId.values()];
}

/** Every source a target belongs to, following `lineage.from` (ADR-020 §1). */
function materialMemberships(targets: readonly Target[]): Map<string, Set<string>> {
  const byId = new Map(targets.map((target) => [target.targetId, target]));
  const memberships = new Map<string, Set<string>>();
  for (const target of targets) {
    const sourceIds = new Set<string>();
    for (const sourceId of sourceIdsOf(target)) sourceIds.add(sourceId);

    const visited = new Set<string>();
    let from = target.lineage?.from;
    while (typeof from === "string" && !visited.has(from)) {
      visited.add(from);
      const parent = byId.get(from);
      if (parent === undefined) break;
      for (const sourceId of sourceIdsOf(parent)) sourceIds.add(sourceId);
      from = parent.lineage?.from;
    }

    memberships.set(target.targetId, sourceIds);
  }
  return memberships;
}

function sourceIdsOf(target: Target): string[] {
  const ids = new Set<string>();
  const sourceId = target.publicParameters?.["sourceId"];
  if (typeof sourceId === "string" && sourceId.length > 0) ids.add(sourceId);
  for (const id of target.sourceIds ?? []) if (typeof id === "string" && id.length > 0) ids.add(id);
  return [...ids];
}

function sessionsByMaterial(
  sessions: readonly StoredSession[],
  memberships: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, StoredSession[]> {
  const bySource = new Map<string, StoredSession[]>();
  for (const session of sessions) {
    for (const sourceId of memberships.get(session.target.targetId) ?? []) {
      const list = bySource.get(sourceId) ?? [];
      list.push(session);
      bySource.set(sourceId, list);
    }
  }
  for (const list of bySource.values()) {
    list.sort((left, right) =>
      left.updatedAt === right.updatedAt
        ? left.sessionId.localeCompare(right.sessionId)
        : right.updatedAt < left.updatedAt
          ? -1
          : 1,
    );
  }
  return bySource;
}

function latestActivityByMaterial(
  learner: DatabaseSync | null,
  memberships: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, string> {
  const latest = new Map<string, string>();
  if (learner === null) return latest;

  const rows = learner
    .prepare(
      `SELECT exercises.target_json AS target_json, exercises.updated_at AS updated_at,
              attempts.created_at AS attempted_at
         FROM exercises
         LEFT JOIN attempts ON attempts.session_id = exercises.session_id`,
    )
    .all() as Row[];

  for (const row of rows) {
    let target: Target;
    try {
      target = JSON.parse(String(row["target_json"])) as Target;
    } catch {
      continue;
    }
    const attemptAt = row["attempted_at"] === null ? null : String(row["attempted_at"]);
    const at = attemptAt ?? String(row["updated_at"]);
    for (const sourceId of memberships.get(target.targetId) ?? []) {
      const previous = latest.get(sourceId);
      if (previous === undefined || at > previous) latest.set(sourceId, at);
    }
  }
  return latest;
}

/** Reviews that are due today (or overdue), counted per material. */
function dueReviewsByMaterial(
  learner: DatabaseSync | null,
  targets: readonly Target[],
  memberships: ReadonlyMap<string, ReadonlySet<string>>,
  now: Date,
  timeZone: string,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (learner === null) return counts;

  const today = dayKey(now.toISOString(), timeZone);
  const rows = learner.prepare("SELECT target_id, due_at FROM schedule WHERE archived = 0").all() as Row[];
  const known = new Set(targets.map((target) => target.targetId));

  for (const row of rows) {
    const targetId = String(row["target_id"]);
    if (!known.has(targetId)) continue;
    let dueDay: string;
    try {
      dueDay = dayKey(String(row["due_at"]), timeZone);
    } catch {
      continue;
    }
    if (dueDay > today) continue;
    for (const sourceId of memberships.get(targetId) ?? []) {
      counts.set(sourceId, (counts.get(sourceId) ?? 0) + 1);
    }
  }
  return counts;
}

function continueCardsFor(
  sources: readonly EstudarSourceLine[],
  sessionsBySource: ReadonlyMap<string, readonly StoredSession[]>,
  latestBySource: ReadonlyMap<string, string>,
  reviewsBySource: ReadonlyMap<string, number>,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  targets: readonly Target[],
  memberships: ReadonlyMap<string, ReadonlySet<string>>,
  chapterTitles: ReadonlyMap<string, string>,
): EstudarContinueCard[] {
  const cards: EstudarContinueCard[] = [];

  for (const source of sources) {
    const sessions = sessionsBySource.get(source.sourceId) ?? [];
    const unfinishedSession = sessions.find((session) => !isCompletedPhase(session.phase)) ?? null;
    const reviewsToday = reviewsBySource.get(source.sourceId) ?? 0;
    const unfinishedTarget = hasUnfinishedTarget(source.sourceId, targets, filled, sessions, memberships);
    if (unfinishedSession === null && reviewsToday === 0 && !unfinishedTarget) continue;

    // "Continue where you left off": the chapter of the session that resumes,
    // and only then the most recent one.
    const current = unfinishedSession ?? sessions[0] ?? null;
    const chapterOrd = chapterOrdOf(current?.target ?? null);
    const chapterTitle = chapterOrd === null ? null : chapterTitles.get(chapterKey(source.sourceId, chapterOrd));
    cards.push({
      sourceId: source.sourceId,
      title: source.title,
      chapter: chapterOrd === null ? null : { ord: chapterOrd, title: chapterTitle ?? `Capítulo ${chapterOrd}` },
      progress: source.chapters.reduce(
        (total, chapter) => ({ met: total.met + chapter.met, total: total.total + chapter.targets }),
        { met: 0, total: 0 },
      ),
      reviewsToday,
      sessionId: unfinishedSession?.sessionId ?? null,
      lastStudiedAt: latestBySource.get(source.sourceId) ?? sessions[0]?.updatedAt ?? "",
    });
  }

  return cards.sort(
    (left, right) =>
      right.lastStudiedAt.localeCompare(left.lastStudiedAt) || left.title.localeCompare(right.title, "pt-BR"),
  );
}

/** A target already studied whose objective is still not met. */
function hasUnfinishedTarget(
  sourceId: string,
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  sessions: readonly StoredSession[],
  memberships: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const started = new Set(sessions.map((session) => session.target.targetId));
  for (const target of targets) {
    if (!started.has(target.targetId)) continue;
    if (!(memberships.get(target.targetId)?.has(sourceId) ?? false)) continue;
    const slots = (filled.get(target.targetId) ?? []).map((slot) => ({ slot }));
    if (!objectiveMet(target, slots)) return true;
  }
  return false;
}

function chapterOrdOf(target: Target | null): number | null {
  const ord = target?.publicParameters?.["chapterOrd"];
  return isPositiveInteger(ord) ? ord : null;
}

function isCompletedPhase(phase: Phase): boolean {
  return phase === "Gate" || phase === "Schedule" || phase === "Advance";
}

function resumeSessionIdFor(
  sourceId: string,
  sessionsBySource: ReadonlyMap<string, readonly StoredSession[]>,
): string | null {
  return sessionsBySource.get(sourceId)?.find((session) => !isCompletedPhase(session.phase))?.sessionId ?? null;
}

function countExamProfiles(evidence: DatabaseSync): number {
  try {
    const row = evidence.prepare("SELECT COUNT(*) AS n FROM exam_profiles").get() as Row | undefined;
    return Number(row?.["n"] ?? 0);
  } catch {
    return 0;
  }
}

/**
 * The active investigation and the flow around it. The expected solution is not
 * in the LearnerStore, and the entry texts are deliberately left out: only the
 * question, the stage and the outcome cross into the browser.
 */
export function estudarInvestigar(learner: DatabaseSync | null, harness: HarnessState): EstudarInvestigarView {
  const unlocked = harness.sessionId === null || harness.sourceVisibility === "visible";
  const row =
    learner === null
      ? undefined
      : (learner
          .prepare(
            `SELECT id, question, phase, outcome
               FROM investigations
              WHERE phase != 'closed'
              ORDER BY created_at DESC, id DESC
              LIMIT 1`,
          )
          .get() as Row | undefined);

  const active: EstudarInvestigationLine | null =
    row === undefined
      ? null
      : {
          investigationId: String(row["id"]),
          question: String(row["question"]),
          stage: String(row["phase"]) as InvestigationPhase,
          assessment: row["outcome"] === null ? null : (String(row["outcome"]) as InvestigationOutcome),
        };

  const index = active === null ? -1 : stageIndex(active.stage);
  return {
    area: "estudar.investigar",
    unlocked,
    active,
    stages: INVESTIGATION_STAGES.map((phase, position) => ({
      phase,
      done: index > position,
      current: index === position,
    })),
    outcomes: [...INVESTIGATION_OUTCOMES],
    actions:
      active === null
        ? []
        : [
            { label: "status", command: "/investigate status" },
            { label: "encerrar", command: "/investigate close" },
          ],
  };
}

/**
 * S-145 — the end-of-activity screen drawn by `docs/design/v3.2/Estudo-Fim.dc.html`.
 *
 * It reports only what the harness already persisted: the score with the source
 * closed, the slots this session filled, the schedule entry that exists and the
 * failed items whose pages come from the reading item's citations. The key is
 * never selected. `visible` is the screen's own guard: objective met, or the
 * session goal of S-147 reached; otherwise the Estudar area keeps studying.
 */
export function estudarFim(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
  harness: HarnessState,
  options: EstudarFimOptions = {},
): EstudarFimView {
  const storedTarget =
    learner === null || harness.sessionId === null ? null : readStoredTarget(learner, harness.sessionId);
  const target = storedTarget ?? targets.find((candidate) => candidate.targetId === harness.targetId) ?? null;
  const targetId = target?.targetId ?? harness.targetId ?? "";
  const filled = target === null ? [] : (filledSlots(learner).get(target.targetId) ?? []);
  const objective =
    target !== null &&
    objectiveMet(
      target,
      filled.map((slot) => ({ slot })),
    );
  const visible = target !== null && harness.sessionId !== null && (objective || options.sessionGoalReached === true);

  const attempts =
    learner === null || harness.sessionId === null ? [] : readSessionAttempts(learner, harness.sessionId);
  const failed = failedItems(attempts);
  const slotsFilledNow =
    learner === null || harness.sessionId === null ? [] : readSessionSlots(learner, harness.sessionId);
  const sourceId = target?.publicParameters["sourceId"];
  const rawChapterOrd = target?.publicParameters["chapterOrd"];
  const chapterOrd = isPositiveInteger(rawChapterOrd) ? rawChapterOrd : null;
  const chapter =
    evidence === null || typeof sourceId !== "string" || chapterOrd === null
      ? null
      : readChapterTitle(evidence, sourceId, chapterOrd);
  const category = target?.publicParameters["category"];
  const nextTarget = nextCatalogTarget(targets, targetId);
  const review = target === null || target.retention !== "fluente" ? null : readNextReview(learner, target.targetId);

  return {
    area: ESTUDAR_FIM_VIEW,
    visible,
    targetId,
    chapter: chapter === null ? null : { ord: chapter.ord, title: chapter.title },
    category: typeof category === "string" ? category : null,
    correctClosed: attempts.filter((attempt) => attempt.ok === true).length,
    attemptsClosed: attempts.length,
    slotsFilledNow,
    nextReview: review,
    errors: failed.items.map((itemId) => ({
      itemId,
      page: evidence === null ? null : readCitationPage(evidence, itemId),
    })),
    reviewQuestion: failed.firstPosition,
    next: nextTarget === null ? null : { targetId: nextTarget.targetId, label: targetLabel(nextTarget) },
    actions: endActions(targetId, failed.firstPosition, nextTarget),
  };
}

/**
 * S-157 — the optional video card. It reads only the suggestion row and the
 * harness snapshot: the source must be visible, the attempt closed, no
 * simulation active and the feature on. A watched or dismissed row is history
 * and produces no card; the same segment is still available through `/video`.
 */
export function estudarVideo(
  learner: DatabaseSync | null,
  harness: HarnessState,
  options: EstudarVideoOptions = {},
): EstudarVideoView {
  const featureOn = options.featureOn === true;
  const attemptClosed = options.attemptClosed ?? (options.attemptId !== null && options.attemptId !== undefined);
  const examActive = options.examActive === true;
  const row = learner === null ? undefined : readVideoSuggestion(learner, options.attemptId ?? null, harness.targetId);
  const suggestion = row === undefined ? null : videoCardOf(row);
  const visible =
    suggestion !== null &&
    String(row?.["status"]) === "suggested" &&
    featureOn &&
    attemptClosed &&
    !examActive &&
    harness.sourceVisibility === "visible";

  return {
    area: ESTUDAR_VIDEO_VIEW,
    visible,
    suggestion: visible ? suggestion : null,
    actions: [],
  };
}

/**
 * The official embedded player, limited to the segment. Only an accepted
 * YouTube link yields an iframe source; any other host returns null and the
 * card offers no player. Nothing is downloaded.
 */
export function videoEmbedUrl(url: string, startSec: number, endSec: number): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const videoId = youtubeVideoId(parsed);
  if (videoId === null) return null;
  if (!Number.isInteger(startSec) || !Number.isInteger(endSec) || startSec < 0 || endSec <= startSec) return null;

  const embed = new URL(`/embed/${encodeURIComponent(videoId)}`, VIDEO_EMBED_ORIGIN);
  embed.searchParams.set("start", String(startSec));
  embed.searchParams.set("end", String(endSec));
  embed.searchParams.set("rel", "0");
  return embed.toString();
}

interface VideoSuggestionRow {
  id: string;
  title: string;
  url: string;
  start_s: number;
  end_s: number;
  status: string;
}

function readVideoSuggestion(
  learner: DatabaseSync,
  attemptId: string | null,
  targetId: string | null,
): VideoSuggestionRow | undefined {
  if (attemptId !== null) {
    return learner
      .prepare(
        `SELECT id, title, url, start_s, end_s, status
           FROM video_suggestions
          WHERE attempt_id = ?`,
      )
      .get(attemptId) as VideoSuggestionRow | undefined;
  }
  if (targetId === null) return undefined;
  return learner
    .prepare(
      `SELECT id, title, url, start_s, end_s, status
         FROM video_suggestions
        WHERE target_id = ?
        ORDER BY rowid DESC
        LIMIT 1`,
    )
    .get(targetId) as VideoSuggestionRow | undefined;
}

function videoCardOf(row: VideoSuggestionRow): EstudarVideoSuggestion | null {
  const startSec = Number(row.start_s);
  const endSec = Number(row.end_s);
  const embedUrl = videoEmbedUrl(String(row.url), startSec, endSec);
  if (embedUrl === null) return null;
  return {
    suggestionId: String(row.id),
    title: String(row.title),
    durationSec: Math.max(0, endSec - startSec),
    url: String(row.url),
    embedUrl,
  };
}

/** The video id of an accepted YouTube URL; `/embed`, `/shorts` and `youtu.be` included. */
function youtubeVideoId(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (host === "youtu.be" || host === "www.youtu.be") {
    const id = parsed.pathname.split("/").filter((part) => part.length > 0)[0];
    return id !== undefined && /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
  }
  if (!host.endsWith("youtube.com")) return null;

  const watch = parsed.searchParams.get("v");
  if (watch !== null && /^[A-Za-z0-9_-]+$/.test(watch)) return watch;
  const parts = parsed.pathname.split("/").filter((part) => part.length > 0);
  if (parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "live") {
    const id = parts[1];
    return id !== undefined && /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
  }
  return null;
}

interface SessionAttempt {
  itemId: string;
  ok: boolean | null;
}

function readStoredTarget(learner: DatabaseSync, sessionId: string): Target | null {
  const row = learner.prepare("SELECT target_json FROM exercises WHERE session_id = ?").get(sessionId) as
    | Row
    | undefined;
  return row === undefined ? null : (JSON.parse(String(row["target_json"])) as Target);
}

/** The closed attempts of the session, in the order they were produced. */
function readSessionAttempts(learner: DatabaseSync, sessionId: string): SessionAttempt[] {
  const rows = learner
    .prepare("SELECT item_id, source_visibility, verification_json FROM attempts WHERE session_id = ? ORDER BY rowid")
    .all(sessionId) as Row[];

  const attempts: SessionAttempt[] = [];
  for (const row of rows) {
    if (String(row["source_visibility"]) !== "hidden") continue;
    attempts.push({ itemId: String(row["item_id"]), ok: verificationOk(row["verification_json"]) });
  }
  return attempts;
}

function verificationOk(raw: SQLOutputValue | undefined): boolean | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as { ok?: unknown };
    if (parsed.ok === true) return true;
    if (parsed.ok === false) return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * The failed items, in the order they failed, dropping one that a later attempt
 * answered correctly. `firstPosition` is the 1-based question number the review
 * button names; it is null when there is nothing to revisit.
 */
function failedItems(attempts: readonly SessionAttempt[]): { items: string[]; firstPosition: number | null } {
  const failed = new Map<string, number>();
  const passed = new Set<string>();

  attempts.forEach((attempt, index) => {
    if (attempt.ok === true) {
      passed.add(attempt.itemId);
      return;
    }
    if (attempt.ok === false && !failed.has(attempt.itemId)) failed.set(attempt.itemId, index + 1);
  });

  const items = [...failed.keys()].filter((itemId) => !passed.has(itemId));
  return { items, firstPosition: items.length === 0 ? null : (failed.get(items[0] ?? "") ?? null) };
}

function readSessionSlots(learner: DatabaseSync, sessionId: string): string[] {
  const rows = learner.prepare("SELECT slot FROM slots WHERE session_id = ? ORDER BY rowid").all(sessionId) as Row[];
  return [...new Set(rows.map((row) => String(row["slot"])))];
}

function readNextReview(learner: DatabaseSync | null, targetId: string): string | null {
  if (learner === null) return null;
  const row = learner.prepare("SELECT due_at, archived FROM schedule WHERE target_id = ?").get(targetId) as
    | Row
    | undefined;
  if (row === undefined || Number(row["archived"]) !== 0) return null;
  return String(row["due_at"]);
}

/** The next target in catalog order; the catalog is the only source of "next". */
function nextCatalogTarget(targets: readonly Target[], targetId: string): Target | null {
  const index = targets.findIndex((target) => target.targetId === targetId);
  return index === -1 ? null : (targets[index + 1] ?? null);
}

/** `cap. 2 · aplicar`, the label the design puts on the primary button. */
function targetLabel(target: Target): string {
  const ord = target.publicParameters["chapterOrd"];
  const category = target.publicParameters["category"];
  if (isPositiveInteger(ord) && typeof category === "string") return `cap. ${ord} · ${category}`;
  return target.statement;
}

function endActions(targetId: string, reviewPosition: number | null, next: Target | null): ViewAction[] {
  const actions: ViewAction[] = [];
  if (reviewPosition !== null) {
    actions.push({ label: `Rever a pergunta ${reviewPosition}`, command: `/study ${targetId}` });
  }
  actions.push({
    label: next === null ? "Próxima" : `Próxima: ${targetLabel(next)}`,
    command: next === null ? "/next" : `/study ${next.targetId}`,
  });
  actions.push({ label: "Anotar no caderno", command: "/note" });
  actions.push({ label: "Voltar ao início", command: "/hoje" });
  return actions;
}

/**
 * The chapter title from the evidence store; only metadata, never chapter text.
 */
function readChapterTitle(
  evidence: DatabaseSync,
  sourceId: string,
  ord: number,
): { ord: number; title: string } | null {
  const row = evidence
    .prepare("SELECT title FROM source_chapters WHERE source_id = ? AND ord = ?")
    .get(sourceId, ord) as Row | undefined;
  return row === undefined ? null : { ord, title: String(row["title"]) };
}

/**
 * The cited page of one reading item. Only the citations are read: `key_json`
 * is never selected, so a screen payload cannot carry an answer.
 */
function readCitationPage(evidence: DatabaseSync, itemId: string): number | null {
  const item = evidence.prepare("SELECT source_id, citations_json FROM reading_items WHERE item_id = ?").get(itemId) as
    | Row
    | undefined;
  if (item === undefined) return null;

  let citations: { blockId?: unknown }[];
  try {
    citations = JSON.parse(String(item["citations_json"])) as { blockId?: unknown }[];
  } catch {
    return null;
  }

  for (const citation of citations) {
    if (typeof citation.blockId !== "string") continue;
    const block = evidence
      .prepare("SELECT locator FROM evidence WHERE source_id = ? AND block_id = ?")
      .get(String(item["source_id"]), citation.blockId) as Row | undefined;
    if (block === undefined) continue;
    const page = pageFromLocator(String(block["locator"]));
    if (page !== null) return page;
  }
  return null;
}

/** The same locator rule as the runtime summary: `p. 61`, `página 61`, `page 61`. */
function pageFromLocator(locator: string): number | null {
  const match = /\b(?:p(?:[áa]g(?:ina)?)?\.?|page)\s*(\d+)\b/i.exec(locator);
  if (match?.[1] === undefined) return null;
  const page = Number(match[1]);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

function chapterKey(sourceId: string, ord: number): string {
  return `${sourceId}\u0000${ord}`;
}

/** Catalog targets per chapter, with how many already meet their objective. */
function chapterTargetCounts(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
): Map<string, { targets: number; met: number }> {
  const counts = new Map<string, { targets: number; met: number }>();
  for (const target of targets) {
    const sourceId = target.publicParameters["sourceId"];
    const ord = target.publicParameters["chapterOrd"];
    if (typeof sourceId !== "string" || !isPositiveInteger(ord)) continue;

    const key = chapterKey(sourceId, ord);
    const count = counts.get(key) ?? { targets: 0, met: 0 };
    count.targets += 1;
    if (
      objectiveMet(
        target,
        (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
      )
    ) {
      count.met += 1;
    }
    counts.set(key, count);
  }
  return counts;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** The last stage of the flow is `evaluation`; `closed` marks them all done. */
function stageIndex(phase: InvestigationPhase): number {
  const index = INVESTIGATION_STAGES.indexOf(phase);
  return index === -1 ? INVESTIGATION_STAGES.length : index;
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

/** Raised by `loadView("study.current")` when the harness names no session. */
export class StudyNotActiveError extends Error {
  readonly status = 409;

  constructor(message = "nenhuma sessão de estudo ativa") {
    super(message);
    this.name = "StudyNotActiveError";
  }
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

interface StudyBoundBlock {
  sourceId: string;
  chapterOrd: number;
  index: number;
  startPage: number;
  endPage: number;
  itemIds: string[];
  readOnly: boolean;
}

interface StudyPlanRow {
  origin: "auto" | "tutor";
  reason: string | null;
  blocks: PlannedBlock[];
  readThroughPage: number;
}

interface StudyItemRow {
  itemId: string;
  category: PlanItem["category"];
  citations: { blockId: string }[];
  keySignature: string | null;
}

interface ItemProgress {
  attempted: number;
  correct: boolean;
}

function readBoundBlock(target: Target | null): StudyBoundBlock | null {
  const raw = target?.publicParameters["block"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const sourceId = record["sourceId"];
  const chapterOrd = record["chapterOrd"];
  const index = record["index"];
  const startPage = record["startPage"];
  const endPage = record["endPage"];
  const itemIds = record["itemIds"];
  const readOnly = record["readOnly"];
  if (
    typeof sourceId !== "string" ||
    typeof chapterOrd !== "number" ||
    !Number.isInteger(chapterOrd) ||
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    typeof startPage !== "number" ||
    !Number.isInteger(startPage) ||
    typeof endPage !== "number" ||
    !Number.isInteger(endPage) ||
    !Array.isArray(itemIds) ||
    itemIds.some((id) => typeof id !== "string") ||
    typeof readOnly !== "boolean"
  ) {
    return null;
  }
  return {
    sourceId,
    chapterOrd,
    index,
    startPage,
    endPage,
    itemIds: itemIds as string[],
    readOnly,
  };
}

function readStudyPlanRow(learner: DatabaseSync | null, sourceId: string, chapterOrd: number): StudyPlanRow | null {
  if (learner === null) return null;
  const row = learner
    .prepare(
      `SELECT origin, reason, blocks_json, read_through_page
         FROM reading_plans
        WHERE source_id = ? AND chapter_ord = ? AND status = 'active'
        ORDER BY version DESC
        LIMIT 1`,
    )
    .get(sourceId, chapterOrd) as Row | undefined;
  if (row === undefined) return null;
  let blocks: PlannedBlock[] = [];
  try {
    const parsed = JSON.parse(String(row["blocks_json"])) as PlannedBlock[];
    blocks = parsed.map((block) => ({
      startPage: Number(block.startPage),
      endPage: Number(block.endPage),
      title: block.title === null || block.title === undefined ? null : String(block.title),
      readOnly: block.readOnly === true,
    }));
  } catch {
    blocks = [];
  }
  return {
    origin: String(row["origin"]) === "tutor" ? "tutor" : "auto",
    reason: row["reason"] === null ? null : String(row["reason"]),
    blocks,
    readThroughPage:
      row["read_through_page"] === null || row["read_through_page"] === undefined
        ? 0
        : Number(row["read_through_page"]),
  };
}

function readStudyItems(evidence: DatabaseSync | null, sourceId: string, chapterOrd: number): StudyItemRow[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare(
      `SELECT item_id, category, citations_json, key_json
         FROM reading_items
        WHERE source_id = ? AND chapter_ord = ? AND status = 'active'
        ORDER BY created_at, item_id`,
    )
    .all(sourceId, chapterOrd) as Row[];
  return rows.map((row) => {
    let citations: { blockId: string }[] = [];
    try {
      const parsed = JSON.parse(String(row["citations_json"])) as Array<{ blockId?: unknown }>;
      citations = parsed
        .filter((entry) => typeof entry.blockId === "string")
        .map((entry) => ({ blockId: String(entry.blockId) }));
    } catch {
      citations = [];
    }
    let keySignature: string | null = null;
    try {
      const key = JSON.parse(String(row["key_json"])) as {
        kind: "multiple_choice" | "true_false" | "short" | "numeric";
        answer: string | number | boolean;
      };
      keySignature = normalizeReadingKey({ kind: key.kind, answer: key.answer });
    } catch {
      keySignature = null;
    }
    const category = String(row["category"]);
    return {
      itemId: String(row["item_id"]),
      category: (category === "aplicar" || category === "relacionar" ? category : "reconhecer") as PlanItem["category"],
      citations,
      keySignature,
    };
  });
}

function readAttemptProgress(learner: DatabaseSync | null): Map<string, ItemProgress> {
  const byItem = new Map<string, ItemProgress>();
  if (learner === null) return byItem;
  const rows = learner.prepare("SELECT item_id, verification_json FROM attempts").all() as Row[];
  for (const row of rows) {
    const itemId = String(row["item_id"] ?? "");
    if (itemId === "") continue;
    const progress = byItem.get(itemId) ?? { attempted: 0, correct: false };
    progress.attempted += 1;
    const verificationJson = row["verification_json"];
    if (verificationJson !== null && verificationJson !== undefined) {
      try {
        const parsed = JSON.parse(String(verificationJson)) as { ok?: unknown };
        if (parsed.ok === true) progress.correct = true;
      } catch {
        // An unreadable verification is not a correct answer.
      }
    }
    byItem.set(itemId, progress);
  }
  return byItem;
}

function readBlockFirstLines(
  evidence: DatabaseSync | null,
  sourceId: string,
  chapter: { startPage: number; endPage: number },
): Map<number, string> {
  const lines = new Map<number, string>();
  if (evidence === null) return lines;
  const rows = evidence
    .prepare("SELECT block_id, locator, verbatim FROM evidence WHERE source_id = ? ORDER BY rowid")
    .all(sourceId) as Row[];
  for (const row of rows) {
    const locator = String(row["locator"] ?? "");
    const blockId = String(row["block_id"] ?? "");
    const locatorPage = /^p\.?\s*(\d+)/iu.exec(locator.trim());
    const idPage = /^p(\d+)(?:[-_.]|$)/iu.exec(blockId.trim());
    const page = Number(locatorPage?.[1] ?? idPage?.[1] ?? Number.NaN);
    if (!Number.isInteger(page) || page < chapter.startPage || page > chapter.endPage || lines.has(page)) continue;
    const first = String(row["verbatim"] ?? "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line !== "");
    if (first !== undefined) lines.set(page, first);
  }
  return lines;
}

function blockIsDone(
  itemIds: readonly string[],
  itemsById: ReadonlyMap<string, StudyItemRow>,
  progress: ReadonlyMap<string, ItemProgress>,
): boolean {
  if (itemIds.length === 0) return false;
  const attempted = itemIds.filter((itemId) => (progress.get(itemId)?.attempted ?? 0) > 0);
  if (attempted.length === 0) return false;
  if (attempted.length === itemIds.length) return true;
  const attemptedKeys = new Set(
    attempted.map((itemId) => itemsById.get(itemId)?.keySignature ?? null).filter((key): key is string => key !== null),
  );
  return itemIds.every((itemId) => {
    if (attempted.includes(itemId)) return true;
    const key = itemsById.get(itemId)?.keySignature ?? null;
    return key !== null && attemptedKeys.has(key);
  });
}

/**
 * S-140 — the study flow's current state. The harness state file is the
 * authoritative phase/visibility snapshot (the same one the source routes use);
 * the exercise row only adds what the target is and which item is bound.
 *
 * S-244 adds the bound reading block, the chapter's block progress and the
 * active plan origin, all derived read-only from attempts and the stored plan.
 * While a block is bound, `chapter` carries the block's page range so the
 * existing source column (and `sourcePages`) draws only those pages.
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

  const bound = readBoundBlock(target);
  const boundMatches =
    bound !== null && sourceId !== null && bound.sourceId === sourceId && bound.chapterOrd === chapterOrd;
  const boundBlock = boundMatches ? bound : null;

  let planInfo: StudyPlanInfo | null = null;
  let blockLines: StudyBlockLine[] = [];
  let blockView: StudyBlockView | null = null;
  let viewChapter = chapter;

  if (sourceId !== null && chapterOrd !== null && chapter !== null) {
    const items = readStudyItems(evidence, sourceId, chapterOrd);
    const planItems: PlanItem[] = items.map((item) => ({
      itemId: item.itemId,
      category: item.category,
      citations: item.citations,
    }));
    const storedPlan = readStudyPlanRow(learner, sourceId, chapterOrd);
    // S-272 — a chapter with no stored plan and no bound block has no plan
    // yet, so the reader keeps the whole chapter range until a block is bound.
    const plan: StudyPlanRow | null =
      storedPlan ??
      (boundBlock !== null
        ? {
            origin: "auto",
            reason: null,
            blocks: autoPlan(chapter, planItems, readBlockFirstLines(evidence, sourceId, chapter)).blocks,
            readThroughPage: 0,
          }
        : null);
    if (plan !== null) {
      planInfo = { origin: plan.origin, reason: plan.reason };

      const assignment = assignItems({ blocks: plan.blocks }, planItems);
      const itemsById = new Map(items.map((item) => [item.itemId, item] as const));
      const progress = readAttemptProgress(learner);
      const done = assignment.blocks.map((block) =>
        block.readOnly ? block.endPage <= plan.readThroughPage : blockIsDone(block.itemIds, itemsById, progress),
      );
      const currentIndex =
        boundBlock !== null ? boundBlock.index : assignment.blocks.findIndex((_block, index) => done[index] !== true);

      blockLines = assignment.blocks.map((block, index) => {
        const itemIds = block.itemIds;
        let answered = 0;
        let correct = 0;
        for (const itemId of itemIds) {
          const itemProgress = progress.get(itemId);
          if ((itemProgress?.attempted ?? 0) > 0) answered += 1;
          if (itemProgress?.correct === true) correct += 1;
        }
        const state: StudyBlockLine["state"] =
          done[index] === true ? "done" : index === currentIndex ? "current" : "next";
        const planned = plan.blocks[index];
        return {
          index,
          startPage: block.startPage,
          endPage: block.endPage,
          title: planned?.title ?? block.title,
          questions: itemIds.length,
          answered,
          correct,
          state,
        };
      });

      if (boundBlock !== null) {
        const closing = boundBlock.index >= plan.blocks.length;
        const planned = plan.blocks[boundBlock.index];
        blockView = {
          index: boundBlock.index,
          count: plan.blocks.length,
          startPage: boundBlock.startPage,
          endPage: boundBlock.endPage,
          title: closing ? null : (planned?.title ?? null),
          readOnly: boundBlock.readOnly,
          closing,
        };
        viewChapter = {
          ...chapter,
          startPage: boundBlock.startPage,
          endPage: boundBlock.endPage,
        };
      }
    }
  }

  return {
    area: "study.current",
    target: {
      targetId,
      statement: target?.statement ?? targetId,
      category: typeof target?.publicParameters["category"] === "string" ? target.publicParameters["category"] : null,
    },
    source,
    chapter: viewChapter,
    phase,
    sourceVisible,
    item: sourceVisible ? null : readCurrentItem(evidence, row, target),
    slots: (target?.requiredSlots ?? []).map((slot) => ({ slot, filled: filled.includes(slot) })),
    fim:
      phase === "Gate" && harness.sessionId !== null ? estudarFim(evidence, learner, catalog.targets, harness) : null,
    block: blockView,
    blocks: blockLines,
    plan: planInfo,
  };
}

export const views: Record<string, ViewBuilder> = {
  "estudar.capitulos": ({ databases, options, paths }) =>
    estudarCapitulos(
      databases.evidence,
      databases.learner,
      (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
    ),
  "estudar.revisar": ({ databases, options, now, paths }) =>
    reviewsView(databases.learner, databases.evidence, options.catalog ?? loadCatalogSet(paths.catalogDir), now),
  "estudar.investigar": ({ databases, harness }) => estudarInvestigar(databases.learner, harness),
  "study.current": ({ databases, harness, options, paths }) =>
    studyCurrentView(
      databases.learner,
      databases.evidence,
      harness,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
    ),
};
