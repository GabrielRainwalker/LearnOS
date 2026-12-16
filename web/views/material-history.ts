/**
 * S-210 — the material's history (ADR-020 §2–3).
 *
 * One source, its targets and the evidence those targets produced: sessions,
 * attempts, open gaps and scheduled reviews. The view opens no handle (the
 * caller owns the read-only databases) and writes nothing; it mirrors the read
 * shapes of the learner store instead of using the stores, whose constructors
 * create tables.
 *
 * Membership is derived, never duplicated (ADR-020 §1): a target belongs to the
 * material when its `sourceIds` names the source, and a derived practice belongs
 * to the material of the target its `lineage.from` names. An attempt or session
 * belongs to the material of its target, so the history of one material never
 * lists another's attempts.
 *
 * The S-113 closure still rules: while the source is hidden, reading-item
 * prompts are replaced by "pergunta do capítulo N" and no key, expected value,
 * hidden cue or source text leaves this module.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { type GapEvent, openGaps } from "../../src/core/gaps.ts";
import { isUnaided, taintedAtProduction } from "../../src/core/policy.ts";
import { type Recurrence, type RecurrenceAttempt, recurring } from "../../src/core/recurrence.ts";
import type {
  Attempt,
  Diagnosis,
  ExerciseState,
  HintLevel,
  Phase,
  SlotKind,
  Target,
  VerifyResult,
} from "../../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";

import type { MaterialSourceLine, MaterialsView } from "./biblioteca.ts";
import type { HarnessState } from "./index.ts";
import type { ProgressoPattern } from "./progresso.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

/** `carregar mais` asks for the next page of this many sessions. */
export const MATERIAL_HISTORY_DEFAULT_LIMIT = 30;

/** The longest page a single request may ask for. */
const MAX_LIMIT = 200;

/** The four diagnoses in the learner's own words (S-186, invariant 7). */
export const DIAGNOSIS_LABELS: Record<Diagnosis, string> = {
  sem_modelo: "não sabia o conceito",
  sem_acesso: "não lembrei na hora",
  sem_execucao: "sabia, errei a execução",
  sem_selecao: "não reconheci o que a questão pedia",
};

export type AttemptResult = "certo" | "errado" | "pendente";

export type MaterialHistoryEndState = "completed" | "in_progress";

/** One attempt of the material, newest first in the payload. */
export interface MaterialHistoryAttemptLine {
  attemptId: string;
  sessionId: string;
  targetId: string;
  /** ISO-8601, UTC. */
  at: string;
  /** The chapter the item belongs to, or null when the target carries none. */
  chapter: number | null;
  /** The stored prompt the learner saw, never the key. */
  prompt: string;
  result: AttemptResult;
  hintLevel: HintLevel;
  diagnosis: Diagnosis | null;
  /** The diagnosis in pt-BR; null when the attempt carried none. */
  diagnosisLabel: string | null;
}

/** One session of the material: its attempts, slots and how it ended. */
export interface MaterialHistorySessionLine {
  sessionId: string;
  targetId: string;
  targetStatement: string;
  /** Date of the newest attempt of the session, ISO-8601. */
  at: string;
  chapter: number | null;
  attempts: number;
  slotsFilled: SlotKind[];
  phase: Phase;
  endState: MaterialHistoryEndState;
}

/** One confirmed gap (S-72) on a skill of the material's targets. */
export interface MaterialHistoryGapLine {
  skill: string;
  diagnosis: Diagnosis;
  diagnosisLabel: string;
  attempts: number;
  sessions: number;
  openedAt: string;
}

/** One scheduled retrieval of the material's targets. */
export interface MaterialHistoryReviewLine {
  targetId: string;
  targetStatement: string;
  question: string;
  dueAt: string;
  retrievals: number;
  archived: boolean;
}

/** The small summary the tab shows above the groups. */
export interface MaterialHistorySummary {
  sessions: number;
  attempts: number;
  correct: number;
  wrong: number;
  pending: number;
  /** Correct / (correct + wrong); 0 when nothing was judged yet. */
  accuracy: number;
  openGaps: number;
}

/** A chapter the filter offers; outline metadata, available while closed. */
export interface MaterialHistoryChapterLine {
  ord: number;
  title: string;
}

export interface MaterialHistoryView {
  area: "material.history";
  sourceId: string;
  /** The chapter filter in force, or null for every chapter. */
  chapter: number | null;
  /** True while the harness hides source material. */
  closed: boolean;
  sessions: MaterialHistorySessionLine[];
  attempts: MaterialHistoryAttemptLine[];
  gaps: MaterialHistoryGapLine[];
  reviews: MaterialHistoryReviewLine[];
  summary: MaterialHistorySummary;
  chapters: MaterialHistoryChapterLine[];
  /** The page size in force. */
  limit: number;
  /** Cursor for "carregar mais": the oldest session date of this page. */
  next: string | null;
}

/** What the view accepts; the server passes the cursor through `query` (S-210). */
export interface MaterialHistoryInput {
  sourceId?: string | undefined;
  chapter?: number | undefined;
  before?: string | undefined;
  limit?: number | undefined;
  /** The compact cursor the client sends as `q`: JSON `{sourceId, chapter, before, limit}`. */
  query?: string | undefined;
}

/**
 * Builds the history of one material. `limit` counts sessions; the attempts of
 * those sessions travel with them so the tab can group by session, and `next`
 * dates the oldest returned session when more remain.
 */
export function materialHistoryView(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  catalog: CatalogSet,
  harness: HarnessState,
  input: MaterialHistoryInput = {},
): MaterialHistoryView {
  const closed = harness.sourceVisibility !== "visible";
  const cursor = parseCursor(input.query);
  const sourceId = firstNonEmpty(input.sourceId, cursor.sourceId) ?? "";
  const chapter = positiveInteger(input.chapter) ?? positiveInteger(cursor.chapter) ?? null;
  const before = firstNonEmpty(input.before, cursor.before) ?? null;
  const limit = clampLimit(positiveInteger(input.limit) ?? positiveInteger(cursor.limit));

  if (sourceId === "") {
    return emptyView(sourceId, chapter, closed, limit);
  }

  const storedTargets = readStoredTargets(learner);
  const targets = mergeTargets(catalog.targets, storedTargets);
  const materialIds = materialTargetIds(targets, sourceId);
  const materialTargets = targets.filter((target) => materialIds.has(target.targetId));
  const chapterTargets =
    chapter === null ? materialTargets : materialTargets.filter((target) => chapterOfTarget(target) === chapter);
  const chapters = readChapters(evidence, sourceId);
  const items = readReadingItems(evidence);
  const slots = readSlots(learner);
  const sessions = readSessionBuckets(learner, materialIds);

  const allAttempts: MaterialHistoryAttemptLine[] = [];
  const sessionLines: MaterialHistorySessionLine[] = [];
  for (const bucket of sessions) {
    const lines = bucket.attempts.map((attempt) =>
      attemptLine(attempt, bucket.target, items, sourceId, closed, chapterOfItem(attempt, items, bucket.target)),
    );
    const kept = chapter === null ? lines : lines.filter((line) => line.chapter === chapter);
    if (kept.length === 0) continue;

    const newest = kept.reduce(
      (latest, line) => (line.at > latest ? line.at : latest),
      kept[0]?.at ?? bucket.updatedAt,
    );
    allAttempts.push(...kept);
    sessionLines.push({
      sessionId: bucket.sessionId,
      targetId: bucket.target.targetId,
      targetStatement: bucket.target.statement,
      at: newest,
      chapter: kept.find((line) => line.at === newest)?.chapter ?? chapterOfTarget(bucket.target),
      attempts: kept.length,
      slotsFilled: slots.get(bucket.sessionId) ?? [],
      phase: bucket.phase,
      endState: isCompleted(bucket.phase) ? "completed" : "in_progress",
    });
  }

  const orderedSessions = [...sessionLines].sort(compareSessionDesc);
  const orderedAttempts = [...allAttempts].sort(compareAttemptDesc);
  const pageSessions = olderThan(orderedSessions, before).slice(0, limit);
  const pageSessionIds = new Set(pageSessions.map((session) => session.sessionId));
  const pageAttempts = orderedAttempts.filter((attempt) => pageSessionIds.has(attempt.sessionId));
  const remaining = olderThan(orderedSessions, before).length > pageSessions.length;
  const next = remaining ? (pageSessions[pageSessions.length - 1]?.at ?? null) : null;

  const skills = new Set(chapterTargets.flatMap((target) => target.skills ?? []));
  const gaps = openGaps(recurrences(learner), gapEvents(learner))
    .filter((gap) => skills.has(gap.skill))
    .map((gap) => ({
      skill: gap.skill,
      diagnosis: gap.diagnosis,
      diagnosisLabel: DIAGNOSIS_LABELS[gap.diagnosis],
      attempts: gap.attempts.length,
      sessions: gap.sessions,
      openedAt: gap.openedAt,
    }));

  const reviewTargets = chapter === null ? materialIds : new Set(chapterTargets.map((target) => target.targetId));
  const reviews = readReviews(learner, targets, reviewTargets);
  const summary = summarize(allAttempts, gaps.length);

  return {
    area: "material.history",
    sourceId,
    chapter,
    closed,
    sessions: pageSessions,
    attempts: pageAttempts,
    gaps,
    reviews,
    summary,
    chapters,
    limit,
    next,
  };
}

function emptyView(sourceId: string, chapter: number | null, closed: boolean, limit: number): MaterialHistoryView {
  return {
    area: "material.history",
    sourceId,
    chapter,
    closed,
    sessions: [],
    attempts: [],
    gaps: [],
    reviews: [],
    summary: summarize([], 0),
    chapters: [],
    limit,
    next: null,
  };
}

/* — input — */

/** The client sends its cursor as JSON in `q`; a bare string is a source id. */
function parseCursor(raw: string | undefined): MaterialHistoryInput {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") return {};
  if (!text.startsWith("{")) return { sourceId: text };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  return {
    ...(typeof record["sourceId"] === "string" ? { sourceId: record["sourceId"] } : {}),
    ...(typeof record["chapter"] === "number" ? { chapter: record["chapter"] } : {}),
    ...(typeof record["before"] === "string" ? { before: record["before"] } : {}),
    ...(typeof record["limit"] === "number" ? { limit: record["limit"] } : {}),
  };
}

function firstNonEmpty(...values: (string | undefined)[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
}

function positiveInteger(value: number | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

function clampLimit(value: number | null): number {
  if (value === null) return MATERIAL_HISTORY_DEFAULT_LIMIT;
  return Math.min(value, MAX_LIMIT);
}

/* — targets — */

/** The targets the learner's exercises stored, including retired targets. */
function readStoredTargets(learner: DatabaseSync | null): Target[] {
  if (learner === null) return [];
  const rows = learner.prepare("SELECT target_json FROM exercises").all() as Row[];
  const targets: Target[] = [];
  for (const row of rows) {
    try {
      const target = JSON.parse(String(row["target_json"])) as Target;
      if (typeof target?.targetId === "string") targets.push(target);
    } catch {
      // A corrupt row never hides the rest of the material's history.
    }
  }
  return targets;
}

function mergeTargets(catalog: readonly Target[], stored: readonly Target[]): Target[] {
  const byId = new Map<string, Target>();
  for (const target of catalog) byId.set(target.targetId, target);
  for (const target of stored) if (!byId.has(target.targetId)) byId.set(target.targetId, target);
  return [...byId.values()];
}

/**
 * ADR-020 §1 — membership is derived. A target whose `sourceIds` names the
 * source belongs to it; a derived practice whose `lineage.from` names one of
 * its targets belongs too (one level is enough for the stored shape, but the
 * fixpoint costs nothing and keeps a chain honest).
 */
function materialTargetIds(targets: readonly Target[], sourceId: string): Set<string> {
  const ids = new Set<string>();
  for (const target of targets) {
    if (sourceIdsOf(target).includes(sourceId)) ids.add(target.targetId);
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const target of targets) {
      if (ids.has(target.targetId)) continue;
      const from = target.lineage?.from;
      if (from !== undefined && ids.has(from)) {
        ids.add(target.targetId);
        grew = true;
      }
    }
  }
  return ids;
}

function sourceIdsOf(target: Target): string[] {
  const ids = new Set<string>();
  const sourceId = target.publicParameters?.["sourceId"];
  if (typeof sourceId === "string" && sourceId.length > 0) ids.add(sourceId);
  for (const id of target.sourceIds ?? []) if (typeof id === "string" && id.length > 0) ids.add(id);
  return [...ids];
}

function chapterOfTarget(target: Target): number | null {
  return positiveIntegerValue(target.publicParameters?.["chapterOrd"]);
}

function positiveIntegerValue(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

/* — evidence — */

interface ItemInfo {
  itemId: string;
  sourceId: string;
  chapterOrd: number;
  prompt: string;
}

/** The stored prompts only; `key_json` is never selected (invariant 4). */
function readReadingItems(evidence: DatabaseSync | null): Map<string, ItemInfo> {
  const items = new Map<string, ItemInfo>();
  if (evidence === null) return items;
  const rows = evidence.prepare("SELECT item_id, source_id, chapter_ord, prompt FROM reading_items").all() as Row[];
  for (const row of rows) {
    items.set(String(row["item_id"]), {
      itemId: String(row["item_id"]),
      sourceId: String(row["source_id"]),
      chapterOrd: Number(row["chapter_ord"]),
      prompt: String(row["prompt"]),
    });
  }
  return items;
}

function readChapters(evidence: DatabaseSync | null, sourceId: string): MaterialHistoryChapterLine[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare("SELECT ord, title FROM source_chapters WHERE source_id = ? ORDER BY ord")
    .all(sourceId) as Row[];
  return rows.map((row) => ({ ord: Number(row["ord"]), title: String(row["title"]) }));
}

/* — learner — */

interface SessionBucket {
  sessionId: string;
  target: Target;
  phase: Phase;
  updatedAt: string;
  attempts: Attempt[];
}

function readSessionBuckets(learner: DatabaseSync | null, materialIds: ReadonlySet<string>): SessionBucket[] {
  if (learner === null) return [];

  const buckets = new Map<string, SessionBucket>();
  const sessionRows = learner
    .prepare("SELECT session_id, target_json, phase, updated_at FROM exercises ORDER BY updated_at, rowid")
    .all() as Row[];
  for (const row of sessionRows) {
    let target: Target;
    try {
      target = JSON.parse(String(row["target_json"])) as Target;
    } catch {
      continue;
    }
    if (!materialIds.has(target.targetId)) continue;
    buckets.set(String(row["session_id"]), {
      sessionId: String(row["session_id"]),
      target,
      phase: String(row["phase"]) as Phase,
      updatedAt: String(row["updated_at"]),
      attempts: [],
    });
  }

  const attemptRows = learner
    .prepare(
      `SELECT attempt_id, session_id, phase, item_id, production, values_json, source_visibility,
              hint_level, verification_json, diagnosis, item_tainted_at_production, created_at
         FROM attempts ORDER BY created_at, rowid`,
    )
    .all() as Row[];
  for (const row of attemptRows) {
    const bucket = buckets.get(String(row["session_id"]));
    if (bucket === undefined) continue;
    bucket.attempts.push(hydrateAttempt(row, bucket.target));
  }

  return [...buckets.values()].filter((bucket) => bucket.attempts.length > 0);
}

function hydrateAttempt(row: Row, target: Target): Attempt {
  const verification = parseVerification(row["verification_json"]);
  const diagnosis = row["diagnosis"] === null ? undefined : (String(row["diagnosis"]) as Diagnosis);
  const tainted = row["item_tainted_at_production"];
  return {
    attemptId: String(row["attempt_id"]),
    targetId: target.targetId,
    sessionId: String(row["session_id"]),
    phase: row["phase"] === null ? "ClosedAttempt" : (String(row["phase"]) as Phase),
    itemId: row["item_id"] === null ? target.targetId : String(row["item_id"]),
    production: String(row["production"]),
    values: {},
    sourceVisibility: String(row["source_visibility"]) as ExerciseState["sourceVisibility"],
    hintLevel: String(row["hint_level"]) as HintLevel,
    ...(verification === null ? {} : { verification }),
    ...(diagnosis === undefined ? {} : { diagnosis }),
    ...(tainted === null || tainted === undefined ? {} : { itemTaintedAtProduction: Number(tainted) !== 0 }),
    createdAt: String(row["created_at"]),
  };
}

function parseVerification(raw: SQLOutputValue | undefined): VerifyResult | null {
  if (raw === null || raw === undefined) return null;
  try {
    const value = JSON.parse(String(raw)) as VerifyResult;
    return typeof value === "object" && value !== null && typeof value.ok === "boolean" ? value : null;
  } catch {
    return null;
  }
}

function readSlots(learner: DatabaseSync | null): Map<string, SlotKind[]> {
  const slots = new Map<string, SlotKind[]>();
  if (learner === null) return slots;
  const rows = learner.prepare("SELECT session_id, slot FROM slots ORDER BY rowid").all() as Row[];
  for (const row of rows) {
    const sessionId = String(row["session_id"]);
    const list = slots.get(sessionId) ?? [];
    list.push(String(row["slot"]) as SlotKind);
    slots.set(sessionId, list);
  }
  return slots;
}

/** The global pattern list, so the gaps shown match Progresso (S-70/S-72). */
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
    bucket.attempts.push(hydrateAttempt(row, target));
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

function readReviews(
  learner: DatabaseSync | null,
  targets: readonly Target[],
  targetIds: ReadonlySet<string>,
): MaterialHistoryReviewLine[] {
  if (learner === null) return [];
  const byId = new Map(targets.map((target) => [target.targetId, target]));
  const rows = learner
    .prepare(
      "SELECT target_id, question, due_at, retrievals, archived FROM schedule WHERE archived = 0 ORDER BY due_at, target_id",
    )
    .all() as Row[];
  const reviews: MaterialHistoryReviewLine[] = [];
  for (const row of rows) {
    const targetId = String(row["target_id"]);
    if (!targetIds.has(targetId)) continue;
    const target = byId.get(targetId);
    reviews.push({
      targetId,
      targetStatement: target?.statement ?? targetId,
      question: String(row["question"]),
      dueAt: String(row["due_at"]),
      retrievals: Number(row["retrievals"]),
      archived: Number(row["archived"] ?? 0) === 1,
    });
  }
  return reviews;
}

/* — lines — */

function chapterOfItem(attempt: Attempt, items: Map<string, ItemInfo>, target: Target): number | null {
  const item = items.get(attempt.itemId);
  if (item !== undefined && item.sourceId.length > 0) return item.chapterOrd;
  return chapterOfTarget(target);
}

function attemptLine(
  attempt: Attempt,
  target: Target,
  items: Map<string, ItemInfo>,
  sourceId: string,
  closed: boolean,
  chapter: number | null,
): MaterialHistoryAttemptLine {
  const item = items.get(attempt.itemId);
  const ownItem = item !== undefined && item.sourceId === sourceId ? item : null;
  return {
    attemptId: attempt.attemptId,
    sessionId: attempt.sessionId,
    targetId: target.targetId,
    at: attempt.createdAt,
    chapter,
    prompt: promptFor(attempt, target, ownItem, closed),
    result: resultOf(attempt),
    hintLevel: attempt.hintLevel,
    diagnosis: attempt.diagnosis ?? null,
    diagnosisLabel: attempt.diagnosis === undefined ? null : DIAGNOSIS_LABELS[attempt.diagnosis],
  };
}

/**
 * Never the key and never source text: the learner sees the stored prompt while
 * the source is visible, and only the chapter label while it is hidden (S-113).
 */
function promptFor(attempt: Attempt, target: Target, item: ItemInfo | null, closed: boolean): string {
  if (item !== null) return closed ? `pergunta do capítulo ${item.chapterOrd}` : item.prompt;
  const stored = target.publicParameters?.["prompt"];
  if (!closed && typeof stored === "string" && stored.trim().length > 0) return stored;
  return target.statement;
}

function resultOf(attempt: Attempt): AttemptResult {
  if (attempt.verification === undefined) return "pendente";
  return attempt.verification.ok ? "certo" : "errado";
}

function isCompleted(phase: Phase): boolean {
  return phase === "Gate" || phase === "Schedule" || phase === "Advance";
}

function summarize(attempts: readonly MaterialHistoryAttemptLine[], openGapCount: number): MaterialHistorySummary {
  const correct = attempts.filter((attempt) => attempt.result === "certo").length;
  const wrong = attempts.filter((attempt) => attempt.result === "errado").length;
  const pending = attempts.filter((attempt) => attempt.result === "pendente").length;
  const judged = correct + wrong;
  return {
    sessions: new Set(attempts.map((attempt) => attempt.sessionId)).size,
    attempts: attempts.length,
    correct,
    wrong,
    pending,
    accuracy: judged === 0 ? 0 : Math.round((correct / judged) * 100) / 100,
    openGaps: openGapCount,
  };
}

function olderThan<T extends { at: string }>(lines: readonly T[], before: string | null): T[] {
  return before === null ? [...lines] : lines.filter((line) => line.at < before);
}

function compareSessionDesc(left: MaterialHistorySessionLine, right: MaterialHistorySessionLine): number {
  if (left.at !== right.at) return left.at < right.at ? 1 : -1;
  return left.sessionId < right.sessionId ? 1 : left.sessionId > right.sessionId ? -1 : 0;
}

function compareAttemptDesc(left: MaterialHistoryAttemptLine, right: MaterialHistoryAttemptLine): number {
  if (left.at !== right.at) return left.at < right.at ? 1 : -1;
  return left.attemptId < right.attemptId ? 1 : left.attemptId > right.attemptId ? -1 : 0;
}

/* — S-212: the patterns that touch a material — */

/** One material as the page receives it: its own patterns, no one else's. */
export interface MaterialPatternSourceLine extends MaterialSourceLine {
  patterns: ProgressoPattern[];
}

export interface MaterialsWithPatterns extends Omit<MaterialsView, "sources"> {
  sources: MaterialPatternSourceLine[];
}

/** The recurrences whose supporting attempts include this material's targets. */
export function patternsTouchingMaterial(patterns: readonly ProgressoPattern[], sourceId: string): ProgressoPattern[] {
  return patterns.filter((pattern) => pattern.materials.some((material) => material.sourceId === sourceId));
}

/**
 * S-212 — copies the shelf and attaches to each material only the patterns that
 * touch it. The original view is left untouched, so a caller can still serve
 * the plain bookshelf.
 */
export function withMaterialPatterns(
  view: MaterialsView,
  patterns: readonly ProgressoPattern[],
): MaterialsWithPatterns {
  return {
    ...view,
    sources: view.sources.map(
      (source): MaterialPatternSourceLine => ({
        ...source,
        patterns: patternsTouchingMaterial(patterns, source.sourceId),
      }),
    ),
  };
}

export const views: Record<string, ViewBuilder> = {
  "material.history": ({ databases, harness, options, paths }) =>
    materialHistoryView(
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
    ),
};
