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
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import type { HarnessState, ViewAction } from "./index.ts";

type Row = Record<string, SQLOutputValue>;

/** The two languages the canvas ships; another appears when its pack does. */
const BASE_LANGUAGES: readonly { id: string; label: string; packId: string }[] = [
  { id: "en", label: "Inglês", packId: "language.en" },
  { id: "pt", label: "Português", packId: "language.pt" },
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
  itemCount: number;
  targetId: string | null;
}

export interface IdiomasListeningLine {
  segmentId: string;
  title: string;
  startSec: number;
  endSec: number;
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

function readingLines(evidence: DatabaseSync | null, catalog: CatalogSet): IdiomasReadingLine[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare(
      `SELECT r.source_id AS source_id, COUNT(*) AS n, s.title AS title
       FROM reading_items r LEFT JOIN sources s ON s.source_id = r.source_id
       WHERE r.status = 'active'
       GROUP BY r.source_id
       ORDER BY r.source_id`,
    )
    .all() as Row[];
  return rows.map((row) => {
    const sourceId = String(row["source_id"]);
    const target = catalog.targets.find(
      (candidate) => candidate.domainId === "reading.generic" && candidate.publicParameters["sourceId"] === sourceId,
    );
    const title = row["title"];
    return {
      sourceId,
      title: title === null || title === undefined ? sourceId : String(title),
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
  const readings = readingLines(evidence, catalog);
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
