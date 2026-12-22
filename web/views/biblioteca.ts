/**
 * S-146 — the `biblioteca.lista` view.
 *
 * The list is still read-only: it opens no handle (the caller owns the
 * read-only databases) and writes nothing. Each source carries its chapter
 * list, how many reading items each chapter has and how many chapter targets
 * are already met. The gaps notice compares the catalog and the editais with
 * the imported corpus through the pure `libraryGaps` helper.
 *
 * Visible and hidden behave as in S-112: while the harness hides source
 * material, the view lists ids, titles and counts only — no edition, page
 * count, figure, synthesis text or video link (S-191: the title is not source
 * text). Chapter titles and item counts are
 * outline metadata (S-137), like the source outline, and stay available.
 */
import { basename, extname } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { isFrontOrBackMatter } from "../../src/core/chapters.ts";
import type { ExamProfile } from "../../src/core/exam.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";
import { coverage } from "../../src/ingestion/coverage.ts";
import { type LibraryGap, libraryGaps, type SourceSummary } from "../../src/ingestion/library-gaps.ts";
import { DEFAULT_READING_ITEMS } from "../../src/ingestion/reading-items.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import type { FigureClass, SourceLanguage, SynthesisStatus } from "../../src/state/evidence-store.ts";
import { readBuildEstimate, readProfiles } from "./concursos.ts";
import type { HarnessState, ViewAction } from "./index.ts";
import { isDemoTarget } from "./learner-filter.ts";
import { withMaterialPatterns } from "./material-history.ts";
import { patternsOf } from "./progresso.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

export interface FigureLine {
  assetId: string;
  figureClass: FigureClass;
  file: string;
  locator: string | null;
  /** S-198 — the learner already approved this figure as a stimulus. */
  approved: boolean;
}

/** S-198 — one pending proposal, as the source's review list shows it. */
export interface ReviewItemLine {
  proposalId: string;
  targetId: string;
  statement: string;
  skills: string[];
  uncertainty: string;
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
  /** S-191 — the learner reads the target's statement, never the id. */
  targetStatement?: string;
  version: number;
  status: SynthesisStatus;
  sourceIds: string[];
  statementCount: number;
  /** Visible only: the statements this version carries. */
  statementList?: { claimId: string; text: string }[];
}

/** S-191 — a gap keeps its id for commands but carries the statement the learner sees. */
export interface LibraryGapLine extends LibraryGap {
  statement?: string;
  /** A catalog fixture (`ponder`/`adicao`/`bragg`/language demos): hidden unless it is studied. */
  demo?: boolean;
  /** S-216 — the edital a gap belongs to, so the shelf can fold it under its concurso. */
  profileTitle?: string;
}

/** One chapter row: page range, active items and chapter-target progress. */
export interface LibraryChapterLine {
  ord: number;
  /**
   * S-187 — the single number the learner sees: the book's own chapter number
   * when the title starts with one, the order otherwise.
   */
  number: number;
  title: string;
  startPage: number;
  endPage: number;
  itemCount: number;
  /** Targets generated for this chapter (S-139). */
  targetCount: number;
  /** The first chapter target, so the row can offer `/study <targetId>`. */
  targetId: string | null;
  met: number;
}

export interface LibrarySourceLine {
  sourceId: string;
  /** Visible only: bibliographic metadata is source material too. */
  title?: string;
  /** S-209 — the imported file name, the fallback title of a material. */
  origin?: string;
  edition?: string;
  pages?: number;
  /** S-187 — the detected or learner-chosen language, when known. */
  language?: SourceLanguage;
  blocks: number;
  figureCount: number;
  /** Visible only: the figure assets of this source. */
  figureList?: FigureLine[];
  /** S-198 — pending proposals the review menu decides, statement only. */
  reviewItems?: ReviewItemLine[];
  /** The catalog discipline the source supports, when a target names it. */
  discipline: string | null;
  chapterCount: number;
  chapters: LibraryChapterLine[];
  itemCount: number;
  /** Chapter targets met / generated. */
  progress: { met: number; total: number };
  actions: ViewAction[];
}

export interface LibraryView {
  area: "library";
  /** True while the harness hides source material. */
  closed: boolean;
  /** Disciplines the filter offers, in catalog order. */
  disciplines: string[];
  sources: LibrarySourceLine[];
  /** Catalog and edital gaps, from the pure S-146 helper. */
  gaps: LibraryGapLine[];
  videoCount: number;
  /** Visible only. */
  videos?: VideoLine[];
  syntheses: SynthesisLine[];
  actions: ViewAction[];
}

/** S-209 — what a material is, as the shelf names it. */
export const MATERIAL_KINDS = ["book", "apostila", "other"] as const;

export type MaterialKind = (typeof MATERIAL_KINDS)[number];

/** One chapter of the material page; front and back matter is folded. */
export interface MaterialChapterLine extends LibraryChapterLine {
  /** S-198 — contents, preface, index…, shown under "outras seções". */
  matter: boolean;
}

/** S-242 — the cover the shelf draws for one material. */
export interface MaterialCover {
  kind: "page" | "simple";
  page: number;
  url: string;
}

/** S-247 — what "Preparar o livro" will ask the model for this material. */
export interface MaterialPrepareState {
  chapters: number;
  calls: number;
  estimateUsd: number | null;
}

/**
 * S-209 — one card on the shelf. The same entry opens the material page, so it
 * carries the chapter list, the pending questions and the figure gallery too.
 */
export interface MaterialSourceLine {
  sourceId: string;
  title: string;
  /** S-242 — author line of the typographic cover when the material has one. */
  author?: string;
  kind: MaterialKind;
  /** Visible only: page count is source material. */
  pages?: number;
  /** Main chapters only; front and back matter does not count. */
  chapterCount: number;
  itemCount: number;
  progress: { met: number; total: number };
  /** Newest attempt on any of this material's targets, ISO-8601, or null. */
  lastStudiedAt: string | null;
  /** S-242 — the cover choice, the page and the cover route. */
  cover: MaterialCover;
  /** S-247 — offered when the chapters are confirmed and the material has no questions. */
  prepare?: MaterialPrepareState | null;
  /** @deprecated S-209 field replaced by `cover`; kept optional for old fixtures. */
  coverUrl?: string | null;
  discipline: string | null;
  /** Outline metadata, available with the source closed. */
  chapters: MaterialChapterLine[];
  /** S-198 — pending proposals the review menu decides, statement only. */
  reviewItems: ReviewItemLine[];
  /** Visible only: the figure assets of this source. */
  figureList?: FigureLine[];
  actions: ViewAction[];
}

/** S-209 — the bookshelf (`#/biblioteca`) and the material page it opens. */
export interface MaterialsView {
  area: "materials";
  /** True while the harness hides source material. */
  closed: boolean;
  disciplines: string[];
  sources: MaterialSourceLine[];
  gaps: LibraryGapLine[];
  videoCount: number;
  /** Visible only. */
  videos?: VideoLine[];
  syntheses: SynthesisLine[];
  actions: ViewAction[];
}

/**
 * Builds `biblioteca.lista` (also served as the historical `library` area).
 * `profiles` are the editais S-125 stores; the caller reads them with the same
 * read-only handle.
 */
export function bibliotecaLista(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  harness: HarnessState,
  catalog: CatalogSet,
  profiles: readonly ExamProfile[],
): LibraryView {
  const closed = harness.sourceVisibility !== "visible";

  if (evidence === null) {
    return {
      area: "library",
      closed,
      disciplines: [],
      sources: [],
      gaps: [],
      videoCount: 0,
      syntheses: [],
      actions: libraryActions(),
    };
  }

  const sourceRows = (
    closed
      ? // S-191 — the title and the imported file name identify the source
        // even while the blocks are closed; they are not source text (S-209).
        evidence.prepare("SELECT source_id, title, origin FROM sources ORDER BY source_id").all()
      : evidence
          .prepare("SELECT source_id, title, origin, edition, pages, language FROM sources ORDER BY source_id")
          .all()
  ) as Row[];

  const blockCounts = countBy(evidence, "SELECT source_id AS key, COUNT(*) AS n FROM evidence GROUP BY source_id");
  const figureCounts = countBy(evidence, "SELECT source_id AS key, COUNT(*) AS n FROM assets GROUP BY source_id");
  const figureRows = closed
    ? []
    : (evidence
        .prepare(
          `SELECT asset_id, source_id, figure_class, file, locator,
                  EXISTS(SELECT 1 FROM stimulus_approvals WHERE stimulus_approvals.asset_id = assets.asset_id) AS approved
             FROM assets ORDER BY asset_id`,
        )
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
      approved: Number(row["approved"] ?? 0) === 1,
    });
    figuresBySource.set(sourceId, list);
  }

  const reviewBySource = readReviewItems(evidence);
  const itemCounts = readingItemCounts(evidence);
  const targetsByChapter = chapterTargets(catalog.targets);
  const filled = filledSlots(learner);
  const chaptersBySource = readChapters(evidence, itemCounts, targetsByChapter, filled);

  const sources = sourceRows.map((row): LibrarySourceLine => {
    const sourceId = String(row["source_id"]);
    const chapters = chaptersBySource.get(sourceId) ?? [];
    return {
      sourceId,
      // S-191 — the title identifies the source and stays visible while the
      // blocks are closed; edition, pages and language are source material.
      ...(row["title"] === null ? {} : { title: String(row["title"]) }),
      ...(row["origin"] === null ? {} : { origin: String(row["origin"]) }),
      ...(closed
        ? {}
        : {
            ...(row["edition"] === null ? {} : { edition: String(row["edition"]) }),
            ...(row["pages"] === null ? {} : { pages: Number(row["pages"]) }),
            ...(row["language"] === null ? {} : { language: String(row["language"]) as SourceLanguage }),
          }),
      blocks: blockCounts.get(sourceId) ?? 0,
      figureCount: figureCounts.get(sourceId) ?? 0,
      ...(closed ? {} : { figureList: figuresBySource.get(sourceId) ?? [] }),
      reviewItems: reviewBySource.get(sourceId) ?? [],
      discipline: sourceDiscipline(sourceId, catalog.targets),
      chapterCount: chapters.length,
      chapters,
      itemCount: chapters.reduce((total, chapter) => total + chapter.itemCount, 0),
      progress: {
        met: chapters.reduce((total, chapter) => total + chapter.met, 0),
        total: chapters.reduce((total, chapter) => total + chapter.targetCount, 0),
      },
      actions: [{ label: "revisar", command: `/library review ${sourceId}` }],
    };
  });

  const videoCountRow = evidence.prepare("SELECT COUNT(*) AS n FROM video_segments").get() as Row | undefined;
  const videoCount = Number(videoCountRow?.["n"] ?? 0);
  const videos = closed ? undefined : readVideos(evidence);

  return {
    area: "library",
    closed,
    disciplines: [...new Set(sources.map((source) => source.discipline).filter(isString))],
    sources,
    gaps: gapsFor(evidence, catalog, profiles, sources, harness.targetId),
    videoCount,
    ...(videos === undefined ? {} : { videos }),
    syntheses: readSyntheses(evidence, closed, catalog.targets),
    actions: libraryActions(),
  };
}

/**
 * S-209 — the bookshelf. One entry per imported source; front and back matter
 * is folded out of the chapter count, the cover obeys the S-113 closure, and
 * the last attempt on any of the material's targets dates the card.
 *
 * The S-84 classification proposes catalog targets, not a source-level kind, so
 * the view takes a `kind` the proposal does carry when it has one (`book` or
 * `apostila`) and otherwise names the material by its shape: chapters make a
 * book, continuous blocks make an apostila, anything else is `other`.
 */
export function materialsView(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  harness: HarnessState,
  catalog: CatalogSet,
  profiles: readonly ExamProfile[],
): MaterialsView {
  const list = bibliotecaLista(evidence, learner, harness, catalog, profiles);
  const closed = list.closed;
  const classified = evidence === null ? new Map<string, MaterialKind>() : readClassifiedKinds(evidence);
  const lastStudied = lastStudiedBySource(learner);
  const preparePrices = preparePriceRates();

  const sources = list.sources.map((source): MaterialSourceLine => {
    const chapters = materialChapterLines(source.chapters);
    const main = chapters.filter((chapter) => !chapter.matter);
    const choice = readCoverChoice(learner, source.sourceId);
    const prepare = prepareStateFor(source.itemCount, main, preparePrices);
    return {
      sourceId: source.sourceId,
      title: materialTitle(source.title, source.origin, source.sourceId),
      kind: classified.get(source.sourceId) ?? materialKind(main.length, source.blocks),
      ...(source.pages === undefined ? {} : { pages: source.pages }),
      chapterCount: main.length,
      itemCount: source.itemCount,
      progress: source.progress,
      lastStudiedAt: lastStudied.get(source.sourceId) ?? null,
      cover: coverFor(source.sourceId, choice),
      ...(prepare === null ? {} : { prepare }),
      discipline: source.discipline,
      chapters,
      reviewItems: source.reviewItems ?? [],
      ...(source.figureList === undefined ? {} : { figureList: source.figureList }),
      actions: source.actions,
    };
  });

  return {
    area: "materials",
    closed,
    disciplines: list.disciplines,
    sources,
    gaps: list.gaps,
    videoCount: list.videoCount,
    ...(list.videos === undefined ? {} : { videos: list.videos }),
    syntheses: list.syntheses,
    actions: list.actions,
  };
}

/**
 * S-242 — the short acronyms an all-caps title keeps. S-216 kept every 2–4
 * letter token, which turned "NEWTON'S LAWS" into "Newton's LAWS"; only this
 * small list survives now.
 */
const KEPT_ACRONYMS = new Set(["SI", "DNA", "RNA", "PDF", "CPU", "GPU", "LED", "USB", "HTML", "SQL", "AC", "DC", "PH"]);

/** S-216/S-242 — `1 VECTORS AND KINEMATICS` → `1 Vectors and kinematics`; `SI`/`DNA` survive. */
function sentenceCase(title: string): string {
  if (title.length === 0) return title;
  // Only an all-caps title is rewritten: a title the source already wrote in
  // mixed case is left exactly as imported.
  if (/\p{Ll}/u.test(title) || !/\p{Lu}/u.test(title)) return title;
  return title
    .split(/\s+/u)
    .map((word, index) => sentenceCaseWord(word, index))
    .join(" ");
}

function sentenceCaseWord(word: string, index: number): string {
  const core = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const lower = word.toLocaleLowerCase("pt-BR");
  const acronym = /^\p{Lu}+$/u.test(core) && KEPT_ACRONYMS.has(core.toLocaleUpperCase("pt-BR"));
  if (acronym) return word;
  if (index > 0) return lower;
  const [first, ...rest] = [...lower];
  return `${first?.toLocaleUpperCase("pt-BR") ?? ""}${rest.join("")}`;
}

/**
 * S-216 — the title the material page shows: the book's own number (from
 * `^\d+\s`) kept in front and the all-caps remainder in sentence case.
 */
export function materialChapterTitle(title: string): string {
  const clean = title.trim();
  const match = /^(\d+)\s+(.*)$/u.exec(clean);
  if (match === null) return sentenceCase(clean);
  const own = match[1] ?? "";
  const rest = sentenceCase((match[2] ?? "").trim());
  return rest.length === 0 ? own : `${own} ${rest}`;
}

/**
 * S-216 — main chapters are numbered 1…n in their own order (front and back
 * matter does not take a position), and the title loses the book's own number
 * only where it is shown separately in front of it. `ord` stays untouched: the
 * commands that open a chapter keep using the stored order.
 */
export function materialChapterLines(chapters: readonly LibraryChapterLine[]): MaterialChapterLine[] {
  let position = 0;
  return chapters.map((chapter): MaterialChapterLine => {
    if (isFrontOrBackMatter(chapter.title)) return { ...chapter, matter: true };
    position += 1;
    return { ...chapter, matter: false, number: position, title: materialChapterTitle(chapter.title) };
  });
}

/**
 * S-209 — a source without a usable bibliographic title is named by the file it
 * was imported from. "fonte" was the old placeholder and is not a title either.
 */
export function materialTitle(title: string | undefined, origin: string | undefined, sourceId: string): string {
  const clean = typeof title === "string" ? title.trim() : "";
  if (clean.length > 0 && clean.toLowerCase() !== "fonte") return clean;
  const file = typeof origin === "string" ? basename(origin.trim(), extname(origin.trim())).trim() : "";
  return file.length > 0 ? file : sourceId;
}

/** S-209 — chapters name a book; blocks with no chapter list name an apostila. */
export function materialKind(mainChapters: number, blocks: number): MaterialKind {
  if (mainChapters > 0) return "book";
  if (blocks > 0) return "apostila";
  return "other";
}

interface PreparePriceRates {
  input: number | null;
  output: number | null;
}

function preparePriceRates(): PreparePriceRates {
  const estimate = readBuildEstimate();
  return { input: estimate.inputPerMTok, output: estimate.outputPerMTok };
}

/** S-247 — the prepare offer exists only with confirmed chapters and no questions. */
function prepareStateFor(
  itemCount: number,
  mainChapters: readonly MaterialChapterLine[],
  prices: PreparePriceRates,
): MaterialPrepareState | null {
  if (itemCount > 0 || mainChapters.length === 0) return null;
  const chapters = mainChapters.filter((chapter) => chapter.itemCount === 0).length;
  if (chapters === 0) return null;
  const calls = chapters * (DEFAULT_READING_ITEMS + 2);
  const estimateUsd =
    prices.input === null || prices.output === null
      ? null
      : (calls * 1500 * (prices.input + prices.output)) / 1_000_000;
  return { chapters, calls, estimateUsd };
}

/** S-242 — the cover route of one material (page 1 by default, or the stored choice). */
export function coverUrl(sourceId: string): string {
  return `/api/source/${encodeURIComponent(sourceId)}/cover.png`;
}

/** S-242 — reads `cover:<sourceId>` from the learner settings; missing means page 1. */
function readCoverChoice(learner: DatabaseSync | null, sourceId: string): string {
  if (learner === null) return "page:1";
  try {
    const row = learner.prepare("SELECT value FROM settings WHERE key = ?").get(`cover:${sourceId}`) as Row | undefined;
    const raw = row?.["value"] === null || row?.["value"] === undefined ? "" : String(row["value"]).trim();
    if (raw === "simple") return "simple";
    const match = /^page:(\d+)$/u.exec(raw);
    if (match?.[1] !== undefined) {
      const page = Number(match[1]);
      if (Number.isSafeInteger(page) && page >= 1) return `page:${page}`;
    }
  } catch {
    // A profile without settings (or an unreadable one) keeps the default.
  }
  return "page:1";
}

function coverFor(sourceId: string, choice: string): MaterialCover {
  const url = coverUrl(sourceId);
  if (choice === "simple") return { kind: "simple", page: 1, url };
  const match = /^page:(\d+)$/u.exec(choice);
  const page = match?.[1] === undefined ? 1 : Math.max(1, Number(match[1]));
  return { kind: "page", page, url };
}

/**
 * S-84 proposals may carry a source-level kind in the proposed target's public
 * parameters. When they do, the shelf uses it; invalid values are ignored.
 */
function readClassifiedKinds(evidence: DatabaseSync): Map<string, MaterialKind> {
  const rows = evidence
    .prepare(
      `SELECT source_id, payload_json
         FROM proposals
        ORDER BY created_at, proposal_id`,
    )
    .all() as Row[];
  const kinds = new Map<string, MaterialKind>();
  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    if (kinds.has(sourceId)) continue;
    let target: Target;
    try {
      target = JSON.parse(String(row["payload_json"])) as Target;
    } catch {
      continue;
    }
    const kind = target?.publicParameters?.["kind"];
    if (typeof kind === "string" && (MATERIAL_KINDS as readonly string[]).includes(kind)) {
      kinds.set(sourceId, kind as MaterialKind);
    }
  }
  return kinds;
}

/**
 * S-209 — the newest attempt on any target that belongs to a source. A target
 * belongs by `publicParameters.sourceId` or by its `sourceIds` (ADR-020 §1); the
 * attempt's `target_json` is read directly so a retired target still dates the
 * material it came from.
 */
export function lastStudiedBySource(learner: DatabaseSync | null): Map<string, string> {
  const last = new Map<string, string>();
  if (learner === null) return last;

  const rows = learner
    .prepare(
      `SELECT exercises.target_json AS target_json, MAX(attempts.created_at) AS last
         FROM attempts
         JOIN exercises ON exercises.session_id = attempts.session_id
        GROUP BY exercises.target_json`,
    )
    .all() as Row[];

  for (const row of rows) {
    if (row["last"] === null) continue;
    let target: Target;
    try {
      target = JSON.parse(String(row["target_json"])) as Target;
    } catch {
      continue;
    }
    if (target === null || typeof target !== "object") continue;
    const at = String(row["last"]);
    for (const sourceId of sourceIdsOf(target)) {
      const previous = last.get(sourceId);
      if (previous === undefined || Date.parse(at) > Date.parse(previous)) last.set(sourceId, at);
    }
  }
  return last;
}

function sourceIdsOf(target: Target): string[] {
  const ids = new Set<string>();
  const sourceId = target.publicParameters?.["sourceId"];
  if (typeof sourceId === "string" && sourceId.length > 0) ids.add(sourceId);
  for (const id of target.sourceIds ?? []) if (id.length > 0) ids.add(id);
  return [...ids];
}

function libraryActions(): ViewAction[] {
  return [
    { label: "biblioteca", command: "/library" },
    { label: "cobertura", command: "/coverage" },
  ];
}

function readChapters(
  evidence: DatabaseSync,
  itemCounts: Map<string, number>,
  targetsByChapter: Map<string, Target[]>,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
): Map<string, LibraryChapterLine[]> {
  const rows = evidence
    .prepare(
      `SELECT source_id, ord, title, start_page, end_page
         FROM source_chapters
        ORDER BY source_id, ord`,
    )
    .all() as Row[];

  const bySource = new Map<string, LibraryChapterLine[]>();
  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    const ord = Number(row["ord"]);
    const key = `${sourceId}:${ord}`;
    const targets = targetsByChapter.get(key) ?? [];
    const title = String(row["title"]);
    const chapter: LibraryChapterLine = {
      ord,
      number: chapterNumber(ord, title),
      title,
      startPage: Number(row["start_page"]),
      endPage: Number(row["end_page"]),
      itemCount: itemCounts.get(key) ?? 0,
      targetCount: targets.length,
      targetId: targets[0]?.targetId ?? null,
      met: targets.filter((target) =>
        objectiveMet(
          target,
          (filled.get(target.targetId) ?? []).map((slot) => ({ slot })),
        ),
      ).length,
    };
    const list = bySource.get(sourceId) ?? [];
    list.push(chapter);
    bySource.set(sourceId, list);
  }
  return bySource;
}

/**
 * S-187 — one number per chapter. When the imported title already starts with a
 * number ("4. Imperfeições nos Sólidos"), that is the chapter's number and the
 * order never appears beside it. Otherwise the order is the number.
 */
export function chapterNumber(ord: number, title: string): number {
  const match = /^\s*(\d+)\s*[.)\-–]\s+\S/u.exec(title);
  const own = match === null ? Number.NaN : Number(match[1]);
  return Number.isSafeInteger(own) && own > 0 ? own : ord;
}

/**
 * S-198 — the pending proposals of every source, grouped by source id. The
 * review menu only needs what it shows and what the command needs: the id, the
 * target's statement, skills and how sure the helper was. Block text is never
 * read here.
 */
function readReviewItems(evidence: DatabaseSync): Map<string, ReviewItemLine[]> {
  const rows = evidence
    .prepare(
      `SELECT source_id, proposal_id, payload_json, uncertainty
         FROM proposals
        WHERE status = 'pending'
        ORDER BY created_at, proposal_id`,
    )
    .all() as Row[];

  const bySource = new Map<string, ReviewItemLine[]>();
  for (const row of rows) {
    let target: Target;
    try {
      target = JSON.parse(String(row["payload_json"])) as Target;
    } catch {
      continue;
    }
    if (typeof target?.targetId !== "string") continue;
    const sourceId = String(row["source_id"]);
    const list = bySource.get(sourceId) ?? [];
    list.push({
      proposalId: String(row["proposal_id"]),
      targetId: target.targetId,
      statement: target.statement,
      skills: [...(target.skills ?? [])],
      uncertainty: String(row["uncertainty"]),
    });
    bySource.set(sourceId, list);
  }
  return bySource;
}

/** Active reading items per `sourceId:chapterOrd`. */
function readingItemCounts(evidence: DatabaseSync): Map<string, number> {
  const rows = evidence
    .prepare(
      `SELECT source_id, chapter_ord, COUNT(*) AS n
         FROM reading_items
        WHERE status = 'active'
        GROUP BY source_id, chapter_ord`,
    )
    .all() as Row[];

  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(`${String(row["source_id"])}:${Number(row["chapter_ord"])}`, Number(row["n"]));
  }
  return counts;
}

/** S-139 targets grouped by the source and chapter their public parameters name. */
function chapterTargets(targets: readonly Target[]): Map<string, Target[]> {
  const byChapter = new Map<string, Target[]>();
  for (const target of targets) {
    const sourceId = target.publicParameters["sourceId"];
    const ord = target.publicParameters["chapterOrd"];
    if (typeof sourceId !== "string" || typeof ord !== "number" || !Number.isInteger(ord) || ord < 1) continue;
    const key = `${sourceId}:${ord}`;
    const list = byChapter.get(key) ?? [];
    list.push(target);
    byChapter.set(key, list);
  }
  return byChapter;
}

/**
 * The discipline a source supports: the first catalog target that references
 * the source and is not itself a chapter target (whose discipline is the book
 * title). Null when no target names one.
 */
function sourceDiscipline(sourceId: string, targets: readonly Target[]): string | null {
  for (const target of targets) {
    if (typeof target.publicParameters["sourceId"] === "string") continue;
    if (target.discipline !== undefined && (target.sourceIds ?? []).includes(sourceId)) return target.discipline;
  }
  return null;
}

/**
 * The pure gaps helper needs to know which target and skill each source
 * covers, and on which pages it has blocks. Both are read here and passed as
 * data; the helper itself never touches SQLite.
 */
function gapsFor(
  evidence: DatabaseSync,
  catalog: CatalogSet,
  profiles: readonly ExamProfile[],
  sources: readonly LibrarySourceLine[],
  studiedTargetId: string | null,
): LibraryGapLine[] {
  const blockPages = blockPagesBySource(evidence);
  const summaries = sources.map((source): SourceSummary => {
    const covering = catalog.targets.filter((target) => (target.sourceIds ?? []).includes(source.sourceId));
    return {
      sourceId: source.sourceId,
      ...(source.title === undefined ? {} : { title: source.title }),
      ...(source.pages === undefined ? {} : { pages: source.pages }),
      blocks: source.blocks,
      covers: covering.map((target) => ({
        targetId: target.targetId,
        discipline: target.discipline ?? null,
      })),
      skills: [...new Set(covering.flatMap((target) => target.skills ?? []))],
      blockPages: blockPages.get(source.sourceId) ?? [],
    };
  });

  const report = coverage(
    { targets: catalog.targets },
    summaries.map((source) => ({ sourceId: source.sourceId, blocks: source.blocks })),
  );
  return learnerGapLines(
    libraryGaps({ coverage: report, profiles, sources: summaries }),
    catalog.targets,
    studiedTargetId,
    profiles,
  );
}

/**
 * S-191 — the learner's gap list speaks in statements. A target that belongs to
 * the `ponder`/`adicao`/`bragg` or language fixtures is marked `demo` and
 * hidden, unless it is the target the learner is studying right now.
 *
 * S-216 — the edital line also carries the profile title, so the shelf folds
 * the object under the concurso it belongs to.
 */
export function learnerGapLines(
  gaps: readonly LibraryGap[],
  targets: readonly Pick<Target, "targetId" | "statement">[],
  studiedTargetId: string | null,
  profiles: readonly Pick<ExamProfile, "profileId" | "title">[] = [],
): LibraryGapLine[] {
  const byId = new Map(targets.map((target) => [target.targetId, target]));
  const profileTitles = new Map(profiles.map((profile) => [profile.profileId, profile.title]));
  const lines: LibraryGapLine[] = [];
  for (const gap of gaps) {
    const target = byId.get(gap.label);
    const demo = target !== undefined && isDemoTarget(target.targetId);
    if (demo && gap.label !== studiedTargetId) continue;
    const profileTitle = gap.profileId === undefined ? undefined : profileTitles.get(gap.profileId);
    lines.push({
      ...gap,
      ...(target === undefined ? {} : { statement: target.statement }),
      ...(demo ? { demo: true } : {}),
      ...(profileTitle === undefined ? {} : { profileTitle }),
    });
  }
  return lines;
}

/** Every page where a source has at least one block, parsed from its locators. */
function blockPagesBySource(evidence: DatabaseSync): Map<string, number[]> {
  const rows = evidence.prepare("SELECT source_id, locator FROM evidence ORDER BY source_id, rowid").all() as Row[];
  const bySource = new Map<string, Set<number>>();
  for (const row of rows) {
    const sourceId = String(row["source_id"]);
    const pages = bySource.get(sourceId) ?? new Set<number>();
    for (const page of locatorPages(String(row["locator"]))) pages.add(page);
    bySource.set(sourceId, pages);
  }
  return new Map([...bySource].map(([sourceId, pages]) => [sourceId, [...pages].sort((a, b) => a - b)]));
}

/** `p. 12`, `p. 12-14`, `pp. 12–14, §3` → the pages the block spans. */
function locatorPages(locator: string): number[] {
  const match = /\bp{1,2}\.\s*(\d+)(?:\s*[-–]\s*(\d+))?/i.exec(locator);
  if (match === null) return [];
  const start = Number(match[1]);
  const end = match[2] === undefined ? start : Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return [];
  const pages: number[] = [];
  for (let page = start; page <= end && pages.length < 1000; page += 1) pages.push(page);
  return pages;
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

function countBy(evidence: DatabaseSync, sql: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of evidence.prepare(sql).all() as Row[]) {
    if (row["key"] === null) continue;
    counts.set(String(row["key"]), Number(row["n"]));
  }
  return counts;
}

function readSyntheses(evidence: DatabaseSync, closed: boolean, targets: readonly Target[]): SynthesisLine[] {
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
    const targetId = String(row["target_id"]);
    const target = targets.find((candidate) => candidate.targetId === targetId);
    const statementList = statements.get(synthesisId);
    return {
      synthesisId,
      targetId,
      ...(target === undefined ? {} : { targetStatement: target.statement }),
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

function isString(value: string | null): value is string {
  return typeof value === "string" && value.length > 0;
}

export const views: Record<string, ViewBuilder> = {
  library: ({ databases, harness, options, paths }) =>
    bibliotecaLista(
      databases.evidence,
      databases.learner,
      harness,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      readProfiles(databases.evidence),
    ),
  "biblioteca.lista": ({ databases, harness, options, paths }) =>
    bibliotecaLista(
      databases.evidence,
      databases.learner,
      harness,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      readProfiles(databases.evidence),
    ),
  materials: ({ databases, harness, options, paths }) => {
    const catalog = options.catalog ?? loadCatalogSet(paths.catalogDir);
    const shelf = materialsView(
      databases.evidence,
      databases.learner,
      harness,
      catalog,
      readProfiles(databases.evidence),
    );
    const patterns = patternsOf(databases.learner, databases.evidence, catalog);
    return withMaterialPatterns(shelf, patterns);
  },
};
