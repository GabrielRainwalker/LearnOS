/**
 * S-158 — the Idiomas area: languages, today's session, vocabulary and Escuta.
 *
 * Read-only, like every view: the caller owns the read-only databases and this
 * builder opens no handle.
 *
 * `idiomas.escuta` follows ADR-017 §4. The embedded segment is the stimulus and
 * is part of the payload during the attempt; the transcript is a source and is
 * never in the payload before the answer. After the answer the transcript blocks
 * appear with the block that supports the answer marked. The key and the
 * supporting quote live in `listening_keys` and only leave the database here,
 * after an attempt exists for the session.
 *
 * S-230 — a listening transcript reaches `/listening add` through the inbox
 * upload (kind `transcript`), never a path typed in the form; this view stays
 * read-only and carries no file path.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { parseRubric, type Rubric } from "../../src/core/rubric.ts";
import type { Target } from "../../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import {
  type InterpretationParameters,
  LANGUAGE_PT_ID,
  readParameters,
  WRITING_MAX_LINES,
  writingOpinionRubric,
} from "../../src/packs/language-pt/index.ts";
import type { HarnessState, ViewAction } from "./index.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

/** The two languages the canvas ships; another appears when its pack does. */
const BASE_LANGUAGES: readonly { id: string; label: string; packId: string }[] = [
  { id: "en", label: "Inglês", packId: "language.en" },
  { id: "pt", label: "Português", packId: "language.pt" },
  { id: "es", label: "Espanhol", packId: "language.es" },
];

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  es: "Espanhol",
  fr: "Francês",
  de: "Alemão",
  it: "Italiano",
};

export const ADD_LANGUAGE_LABEL = "+ adicionar idioma";

export interface IdiomasLanguage {
  id: string;
  label: string;
  /** True when a `language.*` pack already offers targets for it. */
  available: boolean;
}

export interface IdiomasVocabularyWord {
  text: string;
  origin: "due" | "mistake";
  /** The listening item a mistake came from. */
  itemId?: string;
  segmentId?: string;
  segmentTitle?: string;
}

export interface IdiomasSessionBlock {
  kind: "vocabulary" | "reading" | "listening";
  label: string;
  detail: string;
  command: string | null;
}

export interface IdiomasSessionView {
  area: "idiomas.sessao";
  lang: string;
  minutes: number;
  noLookup: boolean;
  streakDays: number;
  blocks: IdiomasSessionBlock[];
  actions: ViewAction[];
}

export interface IdiomasReadingLine {
  sourceId: string;
  title: string;
  /** S-187 — the language of the source; the list shows only the selected one. */
  language: string | null;
  itemCount: number;
  targetId: string | null;
}

export interface IdiomasListeningLine {
  segmentId: string;
  title: string;
  startSec: number;
  endSec: number;
}

/** S-200 — one listening segment with the number of items it already has. */
export interface IdiomasListeningSegmentLine {
  segmentId: string;
  title: string;
  lang: string;
  startSec: number;
  endSec: number;
  url: string;
  level: string | null;
  itemCount: number;
}

/** S-200 — one video segment the Vídeo section lists and opens. */
export interface IdiomasVideoLine {
  segmentId: string;
  title: string;
  url: string;
  startSec: number;
  endSec: number;
  provenance: string;
  targetIds: string[];
}

export interface IdiomasView {
  area: "idiomas";
  selected: string;
  languages: IdiomasLanguage[];
  addLanguageLabel: string;
  session: IdiomasSessionBlock[];
  minutes: number;
  noLookup: boolean;
  streakDays: number;
  vocabulary: {
    due: number;
    words: IdiomasVocabularyWord[];
  };
  readings: IdiomasReadingLine[];
  listening: IdiomasListeningLine | null;
  /** S-200 — every listening segment, with its item count. */
  listeningSegments: IdiomasListeningSegmentLine[];
  /** S-200 — every video segment, so the Vídeo section can list and open it. */
  videos: IdiomasVideoLine[];
  actions: ViewAction[];
}

export interface EscutaSegmentLine {
  segmentId: string;
  url: string;
  start_s: number;
  end_s: number;
  title: string;
  lang: string;
  level: string | null;
}

export interface EscutaItemLine {
  itemId: string;
  prompt: string;
  options?: string[];
}

export interface EscutaTranscriptBlock {
  blockId: string;
  locator: string;
  verbatim: string;
  /** True only for the block that supports the answer. */
  marked: boolean;
}

export interface IdiomasEscutaView {
  area: "idiomas.escuta";
  segment: EscutaSegmentLine;
  item: EscutaItemLine;
  answered: boolean;
  transcript: { sourceId: string; blocks: EscutaTranscriptBlock[] } | null;
  supportingQuote: string | null;
  actions: ViewAction[];
}

/** Raised when the profile has no listening segment to show. */
export class EscutaUnavailableError extends Error {
  readonly status = 409;

  constructor(message = "nenhum trecho de escuta disponível") {
    super(message);
    this.name = "EscutaUnavailableError";
  }
}

function languagesIn(catalog: CatalogSet): IdiomasLanguage[] {
  const offered = new Set(BASE_LANGUAGES.map((language) => language.packId));
  const languages: IdiomasLanguage[] = BASE_LANGUAGES.map((language) => ({
    id: language.id,
    label: language.label,
    available: false,
  }));
  const byPack = new Map(languages.map((language) => [language.id, language]));

  for (const language of languages) {
    const packId = BASE_LANGUAGES.find((entry) => entry.id === language.id)?.packId ?? "";
    language.available = catalog.targets.some((target) => target.domainId === packId);
  }

  // Another language.* pack adds its language to the list.
  for (const target of catalog.targets) {
    if (!target.domainId.startsWith("language.")) continue;
    if (offered.has(target.domainId)) continue;
    offered.add(target.domainId);
    const id = target.domainId.slice("language.".length);
    if (id === "" || byPack.has(id)) continue;
    const language: IdiomasLanguage = {
      id,
      label: LANGUAGE_LABELS[id] ?? id.toUpperCase(),
      available: true,
    };
    byPack.set(id, language);
    languages.push(language);
  }

  return languages;
}

/** One attempt per item, latest wins; a miss stays only while it is the latest. */
function latestAttempts(learner: DatabaseSync | null): Map<string, Row> {
  const latest = new Map<string, Row>();
  if (learner === null) return latest;
  const rows = learner
    .prepare("SELECT item_id, production, verification_json, created_at FROM attempts ORDER BY created_at, rowid")
    .all() as Row[];
  for (const row of rows) {
    latest.set(String(row["item_id"]), row);
  }
  return latest;
}

function attemptOk(row: Row | undefined): boolean {
  if (row === undefined) return false;
  const raw = row["verification_json"];
  if (raw === null || raw === undefined) return false;
  try {
    const parsed = JSON.parse(String(raw)) as { ok?: unknown };
    return parsed.ok === true;
  } catch {
    return false;
  }
}

function listeningMistakes(evidence: DatabaseSync | null, learner: DatabaseSync | null): IdiomasVocabularyWord[] {
  if (evidence === null) return [];
  const words: IdiomasVocabularyWord[] = [];
  const seen = new Set<string>();
  for (const [itemId, row] of latestAttempts(learner)) {
    if (attemptOk(row)) continue;
    const item = evidence.prepare("SELECT segment_id FROM listening_items WHERE item_id = ?").get(itemId) as
      | Row
      | undefined;
    if (item === undefined) continue;
    const key = evidence.prepare("SELECT key_json FROM listening_keys WHERE item_id = ?").get(itemId) as
      | Row
      | undefined;
    if (key === undefined) continue;
    let answer: unknown;
    try {
      answer = (JSON.parse(String(key["key_json"])) as { answer?: unknown }).answer;
    } catch {
      continue;
    }
    if (typeof answer !== "string" || answer.trim() === "" || seen.has(answer)) continue;
    seen.add(answer);
    const segmentId = String(item["segment_id"]);
    const segment = evidence.prepare("SELECT title FROM listening_segments WHERE segment_id = ?").get(segmentId) as
      | Row
      | undefined;
    words.push({
      text: answer,
      origin: "mistake",
      itemId,
      segmentId,
      ...(segment === undefined ? {} : { segmentTitle: String(segment["title"]) }),
    });
  }
  return words;
}

function dueVocabulary(learner: DatabaseSync | null, catalog: CatalogSet, now: Date): IdiomasVocabularyWord[] {
  if (learner === null) return [];
  const due = learner
    .prepare("SELECT target_id FROM schedule WHERE archived = 0 AND due_at <= ? ORDER BY due_at, target_id")
    .all(now.toISOString()) as Row[];
  const byId = new Map(catalog.targets.filter(isVocabularyTarget).map((target) => [target.targetId, target]));
  const words: IdiomasVocabularyWord[] = [];
  for (const row of due) {
    const target = byId.get(String(row["target_id"]));
    if (target === undefined) continue;
    const prompt = target.publicParameters["prompt"];
    if (typeof prompt !== "string" || prompt.trim() === "") continue;
    words.push({ text: prompt, origin: "due" });
  }
  return words;
}

function isVocabularyTarget(target: Target): boolean {
  if (target.skills?.includes("en-vocabulary") === true) return true;
  return target.targetId.startsWith("en-vocab");
}

function streakDays(learner: DatabaseSync | null, now: Date): number {
  if (learner === null) return 0;
  const rows = learner.prepare("SELECT created_at FROM attempts").all() as Row[];
  const days = new Set(rows.map((row) => String(row["created_at"]).slice(0, 10)));
  let count = 0;
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  while (days.has(cursor.toISOString().slice(0, 10))) {
    count += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return count;
}

/**
 * S-187 — only the texts written in the selected language. A source whose
 * language is unknown is not listed: showing it again under every language is
 * the bug this fixes.
 */
function readingLines(evidence: DatabaseSync | null, catalog: CatalogSet, lang: string): IdiomasReadingLine[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare(
      `SELECT r.source_id AS source_id, COUNT(*) AS n, s.title AS title, s.language AS language
       FROM reading_items r LEFT JOIN sources s ON s.source_id = r.source_id
       WHERE r.status = 'active' AND s.language = ?
       GROUP BY r.source_id
       ORDER BY r.source_id`,
    )
    .all(lang) as Row[];
  return rows.map((row) => {
    const sourceId = String(row["source_id"]);
    const target = catalog.targets.find(
      (candidate) => candidate.domainId === "reading.generic" && candidate.publicParameters["sourceId"] === sourceId,
    );
    const title = row["title"];
    return {
      sourceId,
      title: title === null || title === undefined ? sourceId : String(title),
      language: row["language"] === null || row["language"] === undefined ? null : String(row["language"]),
      itemCount: Number(row["n"]),
      targetId: target?.targetId ?? null,
    };
  });
}

function latestSegment(evidence: DatabaseSync | null, lang: string): IdiomasListeningLine | null {
  if (evidence === null) return null;
  const row = evidence
    .prepare(
      `SELECT segment_id, title, start_s, end_s FROM listening_segments
       WHERE lang = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(lang) as Row | undefined;
  if (row === undefined) return null;
  return {
    segmentId: String(row["segment_id"]),
    title: String(row["title"]),
    startSec: Number(row["start_s"]),
    endSec: Number(row["end_s"]),
  };
}

function sessionBlocks(
  vocabulary: number,
  readings: readonly IdiomasReadingLine[],
  listening: IdiomasListeningLine | null,
  evidence: DatabaseSync | null,
): IdiomasSessionBlock[] {
  const blocks: IdiomasSessionBlock[] = [
    {
      kind: "vocabulary",
      label: "Vocabulário",
      detail: `${vocabulary} cartão(ões) vencido(s) · 6 min`,
      command: vocabulary > 0 ? "/study en-vocab-science" : null,
    },
  ];

  const reading = readings[0];
  if (reading !== undefined) {
    blocks.push({
      kind: "reading",
      label: "Leitura",
      detail: `${reading.title} · ${reading.itemCount} perguntas · 7 min`,
      command: reading.targetId === null ? null : `/study ${reading.targetId}`,
    });
  }

  if (listening !== null) {
    const itemCount =
      evidence === null
        ? 0
        : Number(
            (
              evidence
                .prepare("SELECT COUNT(*) AS n FROM listening_items WHERE segment_id = ?")
                .get(listening.segmentId) as Row | undefined
            )?.["n"] ?? 0,
          );
    blocks.push({
      kind: "listening",
      label: "Escuta",
      detail:
        itemCount > 0
          ? `${listening.title} · legenda escondida · ${itemCount} perguntas · 7 min`
          : `${listening.title} · legenda escondida · sem itens ainda · 7 min`,
      command: "/listening items " + listening.segmentId,
    });
  }

  return blocks;
}

/**
 * S-200 — every listening segment with its item count, so the Escuta section
 * lists and generates items without a command first. Ids and titles only.
 */
function listeningSegmentLines(evidence: DatabaseSync | null): IdiomasListeningSegmentLine[] {
  if (evidence === null || !tableExists(evidence, "listening_segments") || !tableExists(evidence, "listening_items")) {
    return [];
  }
  const rows = evidence
    .prepare(
      `SELECT segments.segment_id AS segment_id, segments.title AS title, segments.lang AS lang,
              segments.start_s AS start_s, segments.end_s AS end_s, segments.url AS url,
              segments.level AS level,
              (SELECT COUNT(*) FROM listening_items AS items WHERE items.segment_id = segments.segment_id) AS items
         FROM listening_segments AS segments
        ORDER BY segments.created_at, segments.rowid`,
    )
    .all() as Row[];
  return rows.map((row) => {
    const level = row["level"];
    return {
      segmentId: String(row["segment_id"]),
      title: String(row["title"]),
      lang: String(row["lang"]),
      startSec: Number(row["start_s"]),
      endSec: Number(row["end_s"]),
      url: String(row["url"]),
      level: level === null || level === undefined ? null : String(level),
      itemCount: Number(row["items"]),
    };
  });
}

/** S-200 — every video segment, for the Vídeo section. Never a download. */
function videoLines(evidence: DatabaseSync | null): IdiomasVideoLine[] {
  if (evidence === null || !tableExists(evidence, "video_segments")) return [];
  const rows = evidence
    .prepare(
      `SELECT segment_id, title, url, start_sec, end_sec, provenance, target_ids_json
         FROM video_segments ORDER BY created_at, rowid`,
    )
    .all() as Row[];
  return rows.map((row) => ({
    segmentId: String(row["segment_id"]),
    title: String(row["title"]),
    url: String(row["url"]),
    startSec: Number(row["start_sec"]),
    endSec: Number(row["end_sec"]),
    provenance: String(row["provenance"]),
    targetIds: parseStringArray(row["target_ids_json"]),
  }));
}

function parseStringArray(value: SQLOutputValue | undefined): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/** Builds `idiomas` and its `idiomas.sessao` payload. */
export function idiomasView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  now: Date = new Date(),
): IdiomasView {
  const selected = "en";
  const due = dueVocabulary(learner, catalog, now);
  const mistakes = listeningMistakes(evidence, learner);
  const readings = readingLines(evidence, catalog, selected);
  const listening = latestSegment(evidence, selected);
  const blocks = sessionBlocks(due.length, readings, listening, evidence);

  return {
    area: "idiomas",
    selected,
    languages: languagesIn(catalog),
    addLanguageLabel: ADD_LANGUAGE_LABEL,
    session: blocks,
    minutes: 20,
    noLookup: true,
    streakDays: streakDays(learner, now),
    vocabulary: { due: due.length, words: [...due, ...mistakes] },
    readings,
    listening,
    listeningSegments: listeningSegmentLines(evidence),
    videos: videoLines(evidence),
    actions: [],
  };
}

/** `idiomas.sessao`: the same blocks as the Hoje tab, without the other tabs. */
export function idiomasSessao(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  now: Date = new Date(),
): IdiomasSessionView {
  const view = idiomasView(learner, evidence, catalog, now);
  return {
    area: "idiomas.sessao",
    lang: view.selected,
    minutes: view.minutes,
    noLookup: view.noLookup,
    streakDays: view.streakDays,
    blocks: view.session,
    actions: [],
  };
}

function segmentRow(evidence: DatabaseSync, id: string | undefined): Row {
  const row =
    id === undefined
      ? (evidence
          .prepare(
            `SELECT segment_id, lang, url, start_s, end_s, title, level, transcript_source_id
             FROM listening_segments ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          )
          .get() as Row | undefined)
      : (evidence
          .prepare(
            `SELECT segment_id, lang, url, start_s, end_s, title, level, transcript_source_id
             FROM listening_segments WHERE segment_id = ?`,
          )
          .get(id) as Row | undefined);
  if (row === undefined) throw new EscutaUnavailableError();
  return row;
}

function escutaItem(evidence: DatabaseSync, segmentId: string, targetId: string | null): EscutaItemLine | null {
  const preferred =
    targetId === null
      ? undefined
      : (evidence
          .prepare("SELECT item_id, prompt, options_json FROM listening_items WHERE item_id = ? AND segment_id = ?")
          .get(targetId, segmentId) as Row | undefined);
  const row =
    preferred ??
    (evidence
      .prepare(
        `SELECT item_id, prompt, options_json FROM listening_items
         WHERE segment_id = ? ORDER BY rowid LIMIT 1`,
      )
      .get(segmentId) as Row | undefined);
  if (row === undefined) return null;
  const options = row["options_json"];
  return {
    itemId: String(row["item_id"]),
    prompt: String(row["prompt"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
  };
}

function answered(learner: DatabaseSync | null, sessionId: string | null): boolean {
  if (learner === null || sessionId === null) return false;
  const row = learner.prepare("SELECT COUNT(*) AS n FROM attempts WHERE session_id = ?").get(sessionId) as
    | Row
    | undefined;
  return Number(row?.["n"] ?? 0) > 0;
}

/** Phases in which a production is still open: the transcript must stay hidden. */
const OPEN_PRODUCTION_PHASES: ReadonlySet<string> = new Set(["ClosedAttempt", "Intervene", "Vary", "ModelSelect"]);

/** `idiomas.escuta`: the segment and one item, never the transcript before the answer. */
export function idiomasEscuta(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  harness: HarnessState,
  id?: string,
): IdiomasEscutaView {
  if (evidence === null) throw new EscutaUnavailableError();
  const row = segmentRow(evidence, id);
  const segmentId = String(row["segment_id"]);
  const item = escutaItem(evidence, segmentId, harness.targetId);
  if (item === null) throw new EscutaUnavailableError("o trecho de escuta ainda não tem itens");

  const segment: EscutaSegmentLine = {
    segmentId,
    url: String(row["url"]),
    start_s: Number(row["start_s"]),
    end_s: Number(row["end_s"]),
    title: String(row["title"]),
    lang: String(row["lang"]),
    level: row["level"] === null || row["level"] === undefined ? null : String(row["level"]),
  };

  const answeredNow = answered(learner, harness.sessionId) && !OPEN_PRODUCTION_PHASES.has(harness.phase ?? "");
  if (!answeredNow) {
    return {
      area: "idiomas.escuta",
      segment,
      item,
      answered: false,
      transcript: null,
      supportingQuote: null,
      actions: [],
    };
  }

  const key = evidence.prepare("SELECT quote FROM listening_keys WHERE item_id = ?").get(item.itemId) as
    | Row
    | undefined;
  const quote = key === undefined ? "" : String(key["quote"]);
  const sourceId = String(row["transcript_source_id"]);
  const blocks = evidence
    .prepare(
      `SELECT block_id, locator, verbatim FROM evidence
       WHERE source_id = ? ORDER BY rowid`,
    )
    .all(sourceId) as Row[];
  const wanted = normalize(quote);

  return {
    area: "idiomas.escuta",
    segment,
    item,
    answered: true,
    transcript: {
      sourceId,
      blocks: blocks.map((block) => {
        const verbatim = String(block["verbatim"]);
        return {
          blockId: String(block["block_id"]),
          locator: String(block["locator"]),
          verbatim,
          marked: wanted !== "" && normalize(verbatim).includes(wanted),
        };
      }),
    },
    supportingQuote: quote === "" ? null : quote,
    actions: [],
  };
}

function normalize(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

// ---- S-159: Português — interpretação, leitura crítica e escrita ------------

export const PORTUGUES_AREA = "idiomas.portugues";

/** One numbered paragraph of the text, verbatim from the evidence store. */
export interface PortuguesParagraph {
  /** 1-based, the number the questions cite. */
  ord: number;
  locator: string;
  text: string;
}

/** One question as the page shows it: prompt and options, never the key. */
export interface PortuguesQuestionLine {
  itemId: string;
  /** 1-based position; the fifth is the critical-reading question. */
  position: number;
  role: "interpretation" | "critical";
  prompt: string;
  options?: string[];
}

/** The week's writing: which rubric applies and that the grade is formative. */
export interface PortuguesWritingLine {
  rubricId: string;
  /** `edital` only when a confirmed concurso essay rule names the notice rubric. */
  source: "edital" | "pack";
  maxLines: number;
  label: "formativa";
  note: string;
  criteria: { id: string; title: string }[];
}

export interface PortuguesTextLine {
  sourceId: string;
  title: string;
  paragraphCount: number;
  wordCount: number;
  /** Null while the harness hides the text: the learner is answering. */
  paragraphs: PortuguesParagraph[] | null;
}

/** S-159 — `idiomas.portugues`: the text, its five questions and the writing. */
export interface IdiomasPortuguesView {
  area: "idiomas.portugues";
  text: PortuguesTextLine;
  /** True while the text is a closed source: the page shows the questions only. */
  closed: boolean;
  questions: PortuguesQuestionLine[];
  writing: PortuguesWritingLine;
  /** The other approved texts, so "Trocar por outro texto" never invents one. */
  others: { sourceId: string; title: string }[];
  actions: ViewAction[];
}

/** Raised when the profile has no approved Portuguese text to show. */
export class PortuguesUnavailableError extends Error {
  readonly status = 409;

  constructor(message = "nenhum texto aprovado na biblioteca") {
    super(message);
    this.name = "PortuguesUnavailableError";
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function sourceTitle(evidence: DatabaseSync, sourceId: string): string {
  const row = evidence.prepare("SELECT title FROM sources WHERE source_id = ?").get(sourceId) as Row | undefined;
  const title = row?.["title"];
  return title === null || title === undefined || String(title).trim() === "" ? sourceId : String(title);
}

/** The source's blocks in reading order, numbered for the questions. */
function paragraphLines(evidence: DatabaseSync, sourceId: string): PortuguesParagraph[] {
  if (!tableExists(evidence, "evidence")) return [];
  const rows = evidence
    .prepare("SELECT locator, verbatim FROM evidence WHERE source_id = ? ORDER BY rowid")
    .all(sourceId) as Row[];
  return rows.map((row, index) => ({
    ord: index + 1,
    locator: String(row["locator"]),
    text: String(row["verbatim"]),
  }));
}

/** One reading item as the page shows it; `key_json` is never selected. */
function questionLine(evidence: DatabaseSync, itemId: string): { prompt: string; options?: string[] } | null {
  if (!tableExists(evidence, "reading_items")) return null;
  const row = evidence
    .prepare("SELECT prompt, options_json FROM reading_items WHERE item_id = ? AND status = 'active'")
    .get(itemId) as Row | undefined;
  if (row === undefined) return null;
  const raw = row["options_json"];
  if (raw === null || raw === undefined) return { prompt: String(row["prompt"]) };
  try {
    const options = JSON.parse(String(raw)) as unknown;
    return Array.isArray(options)
      ? {
          prompt: String(row["prompt"]),
          options: options.filter((option): option is string => typeof option === "string"),
        }
      : { prompt: String(row["prompt"]) };
  } catch {
    return { prompt: String(row["prompt"]) };
  }
}

/** The catalog targets of approved texts: one `language.pt` interpretation each. */
function interpretationTargets(catalog: CatalogSet): Target[] {
  return catalog.targets.filter(
    (target) => target.domainId === LANGUAGE_PT_ID && target.publicParameters["kind"] === "interpretation",
  );
}

function interpretationParameters(target: Target): InterpretationParameters {
  const parameters = readParameters(target.publicParameters);
  if (parameters.kind !== "interpretation") {
    throw new PortuguesUnavailableError("o alvo de português não declara um texto de interpretação");
  }
  return parameters;
}

/**
 * The edital's rubric, only for a concurso whose essay rule the learner
 * confirmed (S-152) and that carries an official rubric (S-105). A draft rule or
 * a notice without a rubric never selects one.
 */
function editalEssayRubric(evidence: DatabaseSync): Rubric | null {
  if (!tableExists(evidence, "exam_rules") || !tableExists(evidence, "rubrics")) return null;
  const rules = evidence
    .prepare(
      "SELECT value_json FROM exam_rules WHERE rule_key = 'kinds' AND status = 'confirmed' AND origin_kind = 'edital'",
    )
    .all() as Row[];
  const hasEssay = rules.some((row) => {
    try {
      const value = JSON.parse(String(row["value_json"])) as unknown;
      return Array.isArray(value) && value.includes("discursive");
    } catch {
      return false;
    }
  });
  if (!hasEssay) return null;

  const row = evidence
    .prepare("SELECT payload_json FROM rubrics WHERE official = 1 ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get() as Row | undefined;
  if (row === undefined) return null;
  try {
    return parseRubric(JSON.parse(String(row["payload_json"])) as unknown);
  } catch {
    return null;
  }
}

function writingLine(evidence: DatabaseSync): PortuguesWritingLine {
  const edital = editalEssayRubric(evidence);
  const choice =
    edital === null
      ? { rubric: writingOpinionRubric(), source: "pack" as const }
      : { rubric: edital, source: "edital" as const };
  return {
    rubricId: choice.rubric.rubricId,
    source: choice.source,
    maxLines: WRITING_MAX_LINES,
    label: "formativa",
    note: "nota formativa, não oficial",
    criteria: choice.rubric.criteria.map((criterion) => ({ id: criterion.id, title: criterion.title })),
  };
}

/**
 * `idiomas.portugues` — one approved text with numbered paragraphs, its four
 * interpretation questions plus the critical-reading one, and the week's
 * writing. The payload never carries a key, and the paragraphs disappear while
 * the harness keeps the text closed. `id` picks the text (a source id or a
 * target id); without it the first approved text is shown.
 */
export function idiomasPortugues(
  _learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  catalog: CatalogSet,
  harness: HarnessState,
  id?: string,
): IdiomasPortuguesView {
  if (evidence === null) throw new PortuguesUnavailableError();
  const targets = interpretationTargets(catalog);
  if (targets.length === 0) throw new PortuguesUnavailableError();

  const current =
    id === undefined
      ? targets[0]
      : (targets.find((target) => target.publicParameters["sourceId"] === id) ??
        targets.find((target) => target.targetId === id) ??
        targets[0]);
  if (current === undefined) throw new PortuguesUnavailableError();

  const parameters = interpretationParameters(current);
  const sourceId = parameters.sourceId;
  const paragraphs = paragraphLines(evidence, sourceId);
  const closed = harness.sessionId !== null && (harness.phase === null || OPEN_PRODUCTION_PHASES.has(harness.phase));

  const questions: PortuguesQuestionLine[] = [
    ...parameters.itemIds.map((itemId, index) => portuguesQuestion(evidence, itemId, index + 1, "interpretation")),
    portuguesQuestion(evidence, parameters.criticalItemId, parameters.itemIds.length + 1, "critical"),
  ];

  const others = targets
    .filter((target) => target !== current)
    .map((target) => {
      const other = interpretationParameters(target);
      return { sourceId: other.sourceId, title: sourceTitle(evidence, other.sourceId) };
    });

  return {
    area: "idiomas.portugues",
    text: {
      sourceId,
      title: sourceTitle(evidence, sourceId),
      paragraphCount: paragraphs.length,
      wordCount: paragraphs.reduce(
        (total, paragraph) => total + paragraph.text.split(/\s+/u).filter(Boolean).length,
        0,
      ),
      paragraphs: closed ? null : paragraphs,
    },
    closed,
    questions,
    writing: writingLine(evidence),
    others,
    actions: [],
  };
}

function portuguesQuestion(
  evidence: DatabaseSync,
  itemId: string,
  position: number,
  role: "interpretation" | "critical",
): PortuguesQuestionLine {
  const line = questionLine(evidence, itemId);
  return line === null
    ? { itemId, position, role, prompt: itemId }
    : line.options === undefined
      ? { itemId, position, role, prompt: line.prompt }
      : { itemId, position, role, prompt: line.prompt, options: line.options };
}

export const views: Record<string, ViewBuilder> = {
  idiomas: ({ databases, options, now, paths }) =>
    idiomasView(databases.learner, databases.evidence, options.catalog ?? loadCatalogSet(paths.catalogDir), now),
  "idiomas.sessao": ({ databases, options, now, paths }) =>
    idiomasSessao(databases.learner, databases.evidence, options.catalog ?? loadCatalogSet(paths.catalogDir), now),
  "idiomas.escuta": ({ databases, harness, options }) =>
    idiomasEscuta(databases.learner, databases.evidence, harness, options.id),
  "idiomas.portugues": ({ databases, harness, options, paths }) =>
    idiomasPortugues(
      databases.learner,
      databases.evidence,
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      harness,
      options.id,
    ),
};
