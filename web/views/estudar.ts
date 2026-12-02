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

import {
  INVESTIGATION_OUTCOMES,
  type InvestigationOutcome,
  type InvestigationPhase,
} from "../../src/core/investigation.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";

import type { HarnessState, ViewAction } from "./index.ts";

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

/** One book in progress: only sources that already have chapters. */
export interface EstudarSourceLine {
  sourceId: string;
  title: string;
  chapters: EstudarChapterLine[];
}

/** The Capítulos sub-tab: read-only, no source text. */
export interface EstudarCapitulosView {
  area: "estudar.capitulos";
  sources: EstudarSourceLine[];
  actions: ViewAction[];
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
 */
export function estudarCapitulos(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
): EstudarCapitulosView {
  const actions: ViewAction[] = [{ label: "biblioteca", command: "/library" }];
  if (evidence === null) return { area: "estudar.capitulos", sources: [], actions };

  const rows = evidence
    .prepare(
      `SELECT sources.source_id AS source_id, sources.title AS title,
              source_chapters.ord AS ord, source_chapters.title AS chapter_title,
              source_chapters.start_page AS start_page, source_chapters.end_page AS end_page
         FROM sources
         JOIN source_chapters ON source_chapters.source_id = sources.source_id
        ORDER BY sources.source_id, source_chapters.ord`,
    )
    .all() as Row[];

  const filled = filledSlots(learner);
  const counts = chapterTargetCounts(targets, filled);
  const bySource = new Map<string, EstudarSourceLine>();
  const sources: EstudarSourceLine[] = [];

  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    let source = bySource.get(sourceId);
    if (source === undefined) {
      source = {
        sourceId,
        title: typeof row["title"] === "string" ? row["title"] : sourceId,
        chapters: [],
      };
      bySource.set(sourceId, source);
      sources.push(source);
    }

    const ord = Number(row["ord"]);
    const count = counts.get(chapterKey(sourceId, ord)) ?? { targets: 0, met: 0 };
    source.chapters.push({
      ord,
      title: String(row["chapter_title"]),
      startPage: Number(row["start_page"]),
      endPage: Number(row["end_page"]),
      targets: count.targets,
      met: count.met,
    });
  }

  return { area: "estudar.capitulos", sources, actions };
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
