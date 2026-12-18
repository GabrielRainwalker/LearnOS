/**
 * SQLite evidence store (docs/architecture/source-ingestion-and-provenance.md).
 *
 * Evidence is the verbatim source text plus its locator. A Claim is a separate,
 * normalized record; a ClaimEvidence link joins them through an anchor that must
 * be contained in the verbatim. The store refuses an anchor that is not present
 * and refuses `common` without two independent supporting sources.
 *
 * Pure data access: no PDF parsing, no model calls, no tutoring.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import {
  EXAM_RULE_KEYS,
  type ExamProfile,
  type ExamRuleKey,
  type RuleOrigin,
  readExamRuleValue,
} from "../core/exam.ts";
import { type ConceptRelation, type ConceptRelationKind, type ConceptRelationStatus, wouldCycle } from "../core/map.ts";
import { parseRubric, type Rubric } from "../core/rubric.ts";

export type { ConceptRelation, ConceptRelationKind, ConceptRelationStatus } from "../core/map.ts";

import type { Target } from "../core/types.ts";
import { openDatabase, withTransaction } from "./db.ts";

type Row = Record<string, SQLOutputValue>;

/** Confidence of the extraction, never of the proposition. */
export type ExtractionConfidence = "high" | "medium" | "low" | "failed";

export type SourceRole = "primary" | "secondary" | "exercise" | "notes";

/**
 * S-187 — the languages the library and the Idiomas area know about. `null`
 * (the column's absent value) means "not detected", never a guess.
 */
export type SourceLanguage = "pt" | "en" | "es";

export const SOURCE_LANGUAGES: readonly SourceLanguage[] = ["pt", "en", "es"];

/**
 * `presumed_independent` keeps the tension recorded in
 * source-ingestion-and-provenance.md; when used, a reason is required.
 */
export type SourceLineage = "independent" | "derivative" | "unknown" | "presumed_independent";

export type ClaimRelation =
  | "supports"
  | "contradicts"
  | "mentions"
  | "illustrates"
  | "instantiates"
  | "ambiguous_support";

export type ClaimAuthor = "rule" | "human" | "model";

export type SupportStrength = "weak" | "moderate" | "strong";

/** Labels from source-ingestion-and-provenance.md, "Status de sustentação". */
export const SUPPORT_STATUSES = [
  "common",
  "single_source",
  "repeated_lineage",
  "corroboration_unchecked",
  "conflict",
  "compatible_variants",
  "ambiguous",
  "source_suspect",
  "visual_unresolved",
  "extract_incomplete",
] as const;

export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export interface SourceInput {
  sourceId: string;
  hash: string;
  role: SourceRole;
  /** User-designated ordinal, not a claim of truth. */
  authority: number;
  lineage: SourceLineage;
  /** Required when `lineage` is `presumed_independent`. */
  lineageReason?: string;
  /** Optional bibliographic metadata; PDF import (S-59) fills it. */
  title?: string;
  edition?: string;
  /** Page count of the source. */
  pages?: number;
  /** Original file name when the source came from a file. */
  origin?: string;
  /** S-187 — detected at import; `undefined` leaves the stored value untouched. */
  language?: SourceLanguage;
}

export interface EvidenceBlock {
  sourceId: string;
  blockId: string;
  locator: string;
  verbatim: string;
  extractionConfidence: ExtractionConfidence;
}

/** S-137 — where a chapter list came from. */
export type ChapterOrigin = "ai" | "manual" | "outline";

/**
 * S-137 — one chapter as the evidence store keeps it: a page range of a source.
 * The pure rules live in `src/ingestion/chapters.ts`; the store repeats the
 * shape because `src/state` may not import `src/ingestion`.
 */
export interface SourceChapter {
  ord: number;
  title: string;
  startPage: number;
  endPage: number;
  origin: ChapterOrigin;
}

/**
 * S-138 — the four item kinds `reading.generic` verifies without a model. The
 * pack lives in `src/packs` and may only import `src/core`, so the store keeps
 * its own structural copy of the shapes, as it does for `SourceChapter`.
 */
export type ReadingItemKind = "multiple_choice" | "true_false" | "short" | "numeric";

export type ReadingItemCategory = "reconhecer" | "aplicar" | "relacionar";

/** The answer the deterministic verifier checks; never a catalog value. */
export interface ReadingItemKey {
  kind: ReadingItemKind;
  answer: string | number | boolean;
  /** Other accepted forms of a short or multiple-choice answer. */
  accepted?: string[];
  /** Numeric answers only. */
  tolerance?: number;
}

/** One source citation an item rests on (ADR-016 §2). */
export interface ReadingCitation {
  blockId: string;
  quote: string;
}

export type ReadingItemStatus = "active" | "retired";

/** One item as `addReadingItems` takes it; a new item is always `active`. */
export interface ReadingItemInput {
  itemId: string;
  sourceId: string;
  chapterOrd: number;
  kind: ReadingItemKind;
  category: ReadingItemCategory;
  prompt: string;
  options?: string[];
  key: ReadingItemKey;
  citations: ReadingCitation[];
  /** Who produced it (`ai`, `manual`, …); free text, never a mastery claim. */
  origin: string;
  /** S-196 — the chapter figure this item's prompt is about, when there is one. */
  promptFigure?: string;
}

export interface ReadingItem extends ReadingItemInput {
  status: ReadingItemStatus;
  createdAt: string;
}

/** Narrows `readingItems`; absent fields mean "any". */
export interface ReadingItemFilter {
  sourceId?: string;
  chapterOrd?: number;
  status?: ReadingItemStatus;
}

/** Narrows `listeningSegments`; absent fields mean "any". */
export interface ListeningSegmentFilter {
  lang?: string;
}

/** The answer the listening verifier compares, plus the quote that supports it. */
export interface ListeningKey {
  answer: string;
  accepted?: string[];
}

/**
 * S-158 — one real segment of a talk: the official link, the interval and the
 * transcript source whose blocks carry time locators. Nothing is downloaded.
 */
export interface ListeningSegmentInput {
  segmentId: string;
  lang: string;
  url: string;
  /** Whole seconds from the beginning of the talk. */
  startSec: number;
  /** Whole seconds; must be greater than `startSec`. */
  endSec: number;
  title: string;
  /** Free-text level label (`B1`, `B1–B2`), display only. */
  level?: string;
  /** The source whose blocks carry the transcript; it is hidden like a book. */
  transcriptSourceId: string;
}

export interface ListeningSegment extends ListeningSegmentInput {
  createdAt: string;
}

/** One listening item as it is stored: what the learner sees, never the key. */
export interface ListeningItem {
  itemId: string;
  segmentId: string;
  prompt: string;
  options?: string[];
}

/** One item and its key, as `addListeningItems` takes it. */
export interface ListeningItemInput extends ListeningItem {
  key: ListeningKey;
  /** A verbatim substring of one transcript block; absent quotes are discarded. */
  quote: string;
}

/** What the verifier may read: the key and the quote that supports it. */
export interface ListeningKeyRecord {
  key: ListeningKey;
  quote: string;
}

/**
 * The read-only window the `language.en` pack uses for listening items. The
 * extension injects the store-backed implementation, so a key never reaches the
 * catalog, a target or the tutor's context (ADR-016 §3).
 */
export interface ListeningKeyResolver {
  key(itemId: string): ListeningKey | null;
  /** What the learner sees; never the key. */
  prompt(itemId: string): { text: string; options?: string[] } | null;
  /** Item ids of one segment in stable order (for `varyItem`). */
  pool(segmentId: string): readonly string[];
}

export interface EvidenceBlockInput {
  blockId: string;
  locator: string;
  verbatim: string;
  extractionConfidence: ExtractionConfidence;
}

export interface ClaimInput {
  claimId: string;
  normalizedText: string;
  supportStatus?: SupportStatus;
  supportStrength?: SupportStrength;
}

export interface ClaimRecord {
  claimId: string;
  normalizedText: string;
  supportStatus: SupportStatus;
  supportStrength: SupportStrength;
}

export interface ClaimEvidenceInput {
  claimId: string;
  sourceId: string;
  blockId: string;
  relation: ClaimRelation;
  /** Substring contained in the target block's verbatim. */
  anchor: string;
  author: ClaimAuthor;
}

export interface ClaimEvidenceRecord extends ClaimEvidenceInput {
  id: number;
}

/** The three classes of ADR-009; Learning_OS records the class, never the runtime. */
export type FigureClass = "original_source_figure" | "reconstructed_figure" | "ai_generated_figure";

export const FIGURE_CLASSES: readonly FigureClass[] = [
  "original_source_figure",
  "reconstructed_figure",
  "ai_generated_figure",
];

export interface FigureAssetInput {
  assetId: string;
  figureClass: FigureClass;
  /** Path relative to the profile's figures directory. */
  file: string;
  sha256: string;
  /** `original_source_figure`: required sourceId + locator. */
  sourceId?: string;
  locator?: string;
  /** `reconstructed_figure`: required derivedFrom (an original asset) + changes. */
  derivedFrom?: string;
  changes?: string;
  /** `ai_generated_figure`: required brief + at least one claimId. */
  brief?: string;
  claimIds?: readonly string[];
}

export interface FigureAsset {
  assetId: string;
  figureClass: FigureClass;
  file: string;
  sha256: string;
  sourceId?: string;
  locator?: string;
  derivedFrom?: string;
  changes?: string;
  brief?: string;
  claimIds?: readonly string[];
}

/**
 * One video segment as evidence (S-100): the link, the interval and where it
 * came from. The URL must be `https:` and the interval is `0 ≤ start < end`.
 * Nothing is downloaded, embedded or transcribed.
 */
export interface VideoSegmentInput {
  segmentId: string;
  url: string;
  /** Whole seconds from the beginning of the video. */
  startSec: number;
  /** Whole seconds; must be greater than `startSec`. */
  endSec: number;
  title: string;
  /** Who published it and where it was found. */
  provenance: string;
  targetIds: string[];
}

export interface VideoSegment extends VideoSegmentInput {
  createdAt: string;
}

/** A bank is either the official key of an exam or model-generated practice. */
export type QuestionBankOrigin = "official" | "ai_generated";

export const QUESTION_BANK_ORIGINS: readonly QuestionBankOrigin[] = ["official", "ai_generated"];

export type QuestionKind = "multiple_choice" | "short_answer" | "discursive";

export const QUESTION_KINDS: readonly QuestionKind[] = ["multiple_choice", "short_answer", "discursive"];

/** The notice (edital) a bank belongs to; a reference, never source text. */
export interface BankNotice {
  title: string;
  sourceId?: string;
  rubricIds?: string[];
}

export interface BankQuestionInput {
  questionId: string;
  statement: string;
  kind: QuestionKind;
  options?: string[];
  /** Required for `multiple_choice` and `short_answer`; written to `question_keys`. */
  key?: string;
  /** Required for `discursive`. */
  rubricId?: string;
  skills?: string[];
  /** Optional marker; an official bank refuses an `ai_generated` question. */
  origin?: QuestionBankOrigin;
  /** S-124: figures the statement needs; `ord` defaults to the position. */
  figures?: BankQuestionFigureInput[];
}

/** One figure a question needs, already copied and registered as an asset. */
export interface BankQuestionFigureInput {
  assetId: string;
  caption?: string;
  /** Display order inside the question; defaults to the array position. */
  ord?: number;
}

/** A question→figure link as `questionFigures` returns it. */
export interface QuestionFigure {
  assetId: string;
  caption: string | null;
  ord: number;
}

export interface QuestionBankInput {
  bankId: string;
  origin: QuestionBankOrigin;
  board?: string;
  year?: number;
  notice?: BankNotice;
  questions: BankQuestionInput[];
  /** Rubrics the discursive questions name (S-105); `official` needs an official notice. */
  rubrics?: Rubric[];
  /** S-125: the exam profile this bank belongs to, when it was linked on import. */
  profileId?: string;
}

/** A bank as listings see it: metadata and counts, never a key. */
export interface QuestionBankSummary {
  bankId: string;
  origin: QuestionBankOrigin;
  board?: string;
  year?: number;
  notice?: BankNotice;
  questionCount: number;
  /** S-125: the exam profile this bank is linked to, if any. */
  profileId?: string;
}

/** Counts `/bank show` prints; never a key or a rubric descriptor. */
export interface BankStats {
  total: number;
  byKind: Record<string, number>;
  bySkill: Record<string, number>;
  withoutKey: number;
  withFigures: number;
}

/**
 * A question as `getQuestion` and `listQuestions` return it: everything the
 * tutor or the simulation may know, and never the key (`question_keys`).
 */
export interface QuestionMeta {
  questionId: string;
  bankId: string;
  /** The bank's origin, so a simulation can keep generated questions apart. */
  origin: QuestionBankOrigin;
  kind: QuestionKind;
  statement: string;
  options?: string[];
  rubricId?: string;
  skills?: string[];
}

/** S-152 — a proposed rule's origin: the edital item, the past exams or the learner. */
export type ExamRuleOrigin = RuleOrigin;

export type ExamRuleStatus = "draft" | "confirmed";

export const EXAM_RULE_STATUSES: readonly ExamRuleStatus[] = ["draft", "confirmed"];

/** The reason a proposal was not stored: its quote is not in the imported edital. */
export const EXAM_RULE_REJECTED_BY_SOURCE = "não confirmada pela fonte";

/** One rule as the helper proposes it; every proposal starts as a draft. */
export interface ExamRuleInput {
  profileId: string;
  key: ExamRuleKey;
  value: unknown;
  origin: ExamRuleOrigin;
}

/** One stored rule; only `confirmed` rows reach scoring. */
export interface ExamRuleRecord {
  profileId: string;
  key: ExamRuleKey;
  value: unknown;
  origin: ExamRuleOrigin;
  status: ExamRuleStatus;
  proposedAt: string;
  confirmedAt: string | null;
}

/** A proposal the store refused, with the reason the command shows. */
export interface ExamRuleRejection {
  key: string;
  reason: string;
}

export interface ExamRuleProposalResult {
  stored: ExamRuleRecord[];
  dropped: ExamRuleRejection[];
}

/** The extraction helper's confidence in a proposal, never a mastery judgement. */
export type ProposalUncertainty = "low" | "medium" | "high";

/** An import proposal is pending until the learner decides (S-85). */
export type ProposalStatus = "pending" | "approved" | "rejected";

export const PROPOSAL_UNCERTAINTIES: readonly ProposalUncertainty[] = ["low", "medium", "high"];
export const PROPOSAL_STATUSES: readonly ProposalStatus[] = ["pending", "approved", "rejected"];

/** One proposal to store. New proposals always start `pending`. */
export interface ProposalInput {
  proposalId: string;
  sourceId: string;
  /** Block ids the proposal rests on; at least one, all of `sourceId`. */
  fromBlocks: readonly string[];
  target: Target;
  uncertainty: ProposalUncertainty;
  /** Shown to the learner, never to the tutor. */
  rationale: string;
  /** The `provider/id` that produced the proposal. */
  helperModel: string;
}

export interface ProposalRecord {
  proposalId: string;
  sourceId: string;
  fromBlocks: string[];
  target: Target;
  uncertainty: ProposalUncertainty;
  rationale: string;
  status: ProposalStatus;
  createdAt: string;
  decidedAt: string | null;
  helperModel: string;
}

/** Narrows `listProposals`; absent means every proposal. */
export interface ProposalFilter {
  sourceId?: string;
  status?: ProposalStatus;
}

/** A synthesis version is `draft` until the learner decides (S-89). */
export type SynthesisStatus = "draft" | "approved" | "rejected";

export const SYNTHESIS_STATUSES: readonly SynthesisStatus[] = ["draft", "approved", "rejected"];

/** Decision F1: these labels are shown flagged and need an explicit acceptance. */
export const FLAGGED_SUPPORT_STATUSES: readonly SupportStatus[] = ["conflict", "ambiguous", "source_suspect"];

export function isFlaggedSupportStatus(status: SupportStatus): boolean {
  return FLAGGED_SUPPORT_STATUSES.includes(status);
}

/** A synthesis statement only supports or mentions its blocks. */
export type SynthesisEvidenceRelation = "supports" | "mentions";

export interface SynthesisEvidenceRef {
  sourceId: string;
  blockId: string;
  relation: SynthesisEvidenceRelation;
}

/** One statement of a synthesis: a `Claim` plus the blocks it rests on. */
export interface SynthesisStatement {
  claimId: string;
  text: string;
  evidence: SynthesisEvidenceRef[];
}

/** An immutable, numbered version of a synthesis about one target. */
export interface SynthesisVersion {
  synthesisId: string;
  targetId: string;
  version: number;
  status: SynthesisStatus;
  statements: SynthesisStatement[];
  sourceIds: string[];
  createdAt: string;
  decidedAt: string | null;
  helperModel: string | null;
  flaggedAccepted: boolean;
}

/** What a draft writer supplies; the store numbers and timestamps the version. */
export interface SynthesisDraftInput {
  targetId: string;
  statements: SynthesisStatement[];
  helperModel: string | null;
}

export interface SynthesisStatementStatus {
  claimId: string;
  supportStatus: SupportStatus;
  flagged: boolean;
}

/** S-155 — how a source candidate was found. */
export type SourceCandidateMode = "suggest" | "search";

export const SOURCE_CANDIDATE_MODES: readonly SourceCandidateMode[] = ["suggest", "search"];

/** A candidate waits for the learner; only approval imports or lists it. */
export type SourceCandidateStatus = "proposed" | "approved" | "rejected";

export const SOURCE_CANDIDATE_STATUSES: readonly SourceCandidateStatus[] = ["proposed", "approved", "rejected"];

/** One candidate to store; the fields are the finder's text, kept as data. */
export interface SourceCandidateInput {
  subject: string;
  profileId?: string;
  mode: SourceCandidateMode;
  title: string;
  author?: string;
  locator?: string;
  url?: string;
}

export interface SourceCandidate extends SourceCandidateInput {
  candidateId: string;
  status: SourceCandidateStatus;
  createdAt: string;
  decidedAt: string | null;
}

/** Narrows `listSourceCandidates`; absent fields mean "any". */
export interface SourceCandidateFilter {
  subject?: string;
  profileId?: string;
  status?: SourceCandidateStatus;
}

/** S-169 — one relation as the suggestion stores it; a new row is always `proposed`. */
export interface ConceptRelationInput {
  /** Optional id, for a deterministic import; otherwise the store generates one. */
  relationId?: string;
  from: string;
  to: string;
  kind: ConceptRelationKind;
  justification: string;
  /** Verbatim source text; absent when the library had no supporting quote. */
  quote?: string;
  /** Locator of the block the quote came from; stored as JSON. */
  locator?: unknown;
  sourceId?: string;
}

/** Narrows `listConceptRelations`; absent fields mean "any". */
export interface ConceptRelationFilter {
  status?: ConceptRelationStatus;
  from?: string;
  to?: string;
}

/** What `decideConceptRelation` may use to refuse a cycle. */
export interface ConceptRelationDecision {
  /** The catalog's `deps` before this relation; defaults to the approved rows. */
  deps?: ReadonlyMap<string, readonly string[]>;
}

export class EvidenceError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "EvidenceError";
  }
}

const EXTRACTION_CONFIDENCES: readonly ExtractionConfidence[] = ["high", "medium", "low", "failed"];
const SOURCE_ROLES: readonly SourceRole[] = ["primary", "secondary", "exercise", "notes"];
const SOURCE_LINEAGES: readonly SourceLineage[] = ["independent", "derivative", "unknown", "presumed_independent"];
const CHAPTER_ORIGINS: readonly ChapterOrigin[] = ["ai", "manual", "outline"];
const CLAIM_RELATIONS: readonly ClaimRelation[] = [
  "supports",
  "contradicts",
  "mentions",
  "illustrates",
  "instantiates",
  "ambiguous_support",
];
const CLAIM_AUTHORS: readonly ClaimAuthor[] = ["rule", "human", "model"];
const SUPPORT_STRENGTHS: readonly SupportStrength[] = ["weak", "moderate", "strong"];
const READING_ITEM_KINDS: readonly ReadingItemKind[] = ["multiple_choice", "true_false", "short", "numeric"];
const READING_ITEM_CATEGORIES: readonly ReadingItemCategory[] = ["reconhecer", "aplicar", "relacionar"];
const READING_ITEM_STATUSES: readonly ReadingItemStatus[] = ["active", "retired"];

const READING_ITEM_SELECT = `SELECT item_id, source_id, chapter_ord, kind, category, prompt, options_json,
         key_json, citations_json, origin, prompt_figure, status, created_at
  FROM reading_items`;

const PROPOSAL_SELECT = `SELECT proposal_id, source_id, payload_json, from_blocks_json,
         uncertainty, rationale, status, created_at, decided_at, helper_model
  FROM proposals`;

const SYNTHESIS_SELECT = `SELECT synthesis_id, target_id, version, status, source_ids_json,
         created_at, decided_at, helper_model, flagged_accepted
  FROM syntheses`;

const SYNTHESIS_EVIDENCE_RELATIONS: readonly SynthesisEvidenceRelation[] = ["supports", "mentions"];
const SYNTHESIS_DECISIONS: readonly ("approved" | "rejected")[] = ["approved", "rejected"];

const VIDEO_SEGMENT_SELECT = `SELECT segment_id, url, start_sec, end_sec, title, provenance, target_ids_json, created_at
  FROM video_segments`;

const LISTENING_SEGMENT_SELECT = `SELECT segment_id, lang, url, start_s, end_s, title, level,
         transcript_source_id, created_at
  FROM listening_segments`;

const LISTENING_ITEM_SELECT = `SELECT item_id, segment_id, prompt, options_json
  FROM listening_items`;

const QUESTION_BANK_SELECT = `SELECT b.bank_id, b.origin, b.board, b.year, b.notice_json, b.profile_id,
         COUNT(q.question_id) AS question_count
  FROM question_banks b LEFT JOIN questions q ON q.bank_id = b.bank_id`;

const QUESTION_SELECT = `SELECT q.question_id, q.bank_id, b.origin, q.kind, q.statement,
         q.options_json, q.rubric_id, q.skills_json
  FROM questions q JOIN question_banks b ON b.bank_id = q.bank_id`;

const EXAM_RULE_SELECT = `SELECT profile_id, rule_key, value_json, origin_kind, origin_ref,
         status, proposed_at, confirmed_at
  FROM exam_rules`;

const SOURCE_CANDIDATE_SELECT = `SELECT candidate_id, subject, profile_id, mode, title, author,
         locator, url, status, created_at, decided_at
  FROM source_candidates`;

const CONCEPT_RELATION_SELECT = `SELECT relation_id, from_target, to_target, kind, justification,
         quote, locator_json, source_id, status, created_at, decided_at
  FROM concept_relations`;

const CONCEPT_RELATION_KINDS: readonly ConceptRelationKind[] = ["prerequisite", "deepening", "application"];
const CONCEPT_RELATION_STATUSES: readonly ConceptRelationStatus[] = ["proposed", "approved", "rejected"];

export class SqliteEvidenceStore {
  private readonly db: DatabaseSync;

  /** `":memory:"` is allowed for tests. The schema lives in `migrations/evidence/`. */
  constructor(path: string) {
    this.db = openDatabase(path, "evidence");
  }

  addSource(source: SourceInput): void {
    requireNonEmpty(source.sourceId, "sourceId");
    requireNonEmpty(source.hash, "hash");
    assertOneOf(source.role, SOURCE_ROLES, "role");
    assertOneOf(source.lineage, SOURCE_LINEAGES, "lineage");
    if (!Number.isInteger(source.authority) || source.authority < 0) {
      throw new EvidenceError("invalid_source", "authority must be a non-negative integer");
    }
    if (source.lineage === "presumed_independent" && !source.lineageReason?.trim()) {
      throw new EvidenceError("invalid_source", "lineage 'presumed_independent' requires a recorded lineageReason");
    }
    if (source.title !== undefined && source.title.trim() === "") {
      throw new EvidenceError("invalid_source", "title must be a non-empty string when present");
    }
    if (source.edition !== undefined && source.edition.trim() === "") {
      throw new EvidenceError("invalid_source", "edition must be a non-empty string when present");
    }
    if (source.origin !== undefined && source.origin.trim() === "") {
      throw new EvidenceError("invalid_source", "origin must be a non-empty string when present");
    }
    if (source.pages !== undefined && (!Number.isInteger(source.pages) || source.pages < 0)) {
      throw new EvidenceError("invalid_source", "pages must be a non-negative integer when present");
    }
    if (source.language !== undefined) {
      assertOneOf(source.language, SOURCE_LANGUAGES, "language");
    }

    this.db
      .prepare(
        `INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason, title, edition, pages, origin, language)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id) DO UPDATE SET
           hash = excluded.hash,
           role = excluded.role,
           authority = excluded.authority,
           lineage = excluded.lineage,
           lineage_reason = excluded.lineage_reason,
           title = excluded.title,
           edition = excluded.edition,
           pages = excluded.pages,
           origin = excluded.origin,
           language = COALESCE(excluded.language, sources.language)`,
      )
      .run(
        source.sourceId,
        source.hash,
        source.role,
        source.authority,
        source.lineage,
        source.lineageReason?.trim() || null,
        source.title?.trim() || null,
        source.edition?.trim() || null,
        source.pages ?? null,
        source.origin?.trim() || null,
        source.language ?? null,
      );
  }

  /**
   * S-187 — the learner corrects the language detected at import. `null`
   * clears it; an unknown source is refused like every other write.
   */
  setSourceLanguage(sourceId: string, language: SourceLanguage | null): void {
    this.requireSource(sourceId);
    if (language !== null) assertOneOf(language, SOURCE_LANGUAGES, "language");
    this.db.prepare("UPDATE sources SET language = ? WHERE source_id = ?").run(language, sourceId);
  }

  addBlocks(sourceId: string, blocks: readonly EvidenceBlockInput[]): void {
    this.requireSource(sourceId);
    withTransaction(this.db, () => {
      const insert = this.db.prepare(
        `INSERT INTO evidence (source_id, block_id, locator, verbatim, extraction_confidence)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(source_id, block_id) DO UPDATE SET
           locator = excluded.locator,
           verbatim = excluded.verbatim,
           extraction_confidence = excluded.extraction_confidence`,
      );
      for (const block of blocks) {
        requireNonEmpty(block.blockId, "blockId");
        requireNonEmpty(block.locator, "locator");
        requireNonEmpty(block.verbatim, "verbatim");
        assertOneOf(block.extractionConfidence, EXTRACTION_CONFIDENCES, "extractionConfidence");
        insert.run(sourceId, block.blockId, block.locator, block.verbatim, block.extractionConfidence);
      }
    });
  }

  getBlock(sourceId: string, blockId: string): EvidenceBlock | null {
    const row = this.db
      .prepare(
        `SELECT source_id, block_id, locator, verbatim, extraction_confidence
         FROM evidence WHERE source_id = ? AND block_id = ?`,
      )
      .get(sourceId, blockId);
    return row ? hydrateBlock(row) : null;
  }

  listBlocks(sourceId: string): EvidenceBlock[] {
    return (
      this.db
        .prepare(
          `SELECT source_id, block_id, locator, verbatim, extraction_confidence
           FROM evidence WHERE source_id = ? ORDER BY rowid`,
        )
        .all(sourceId) as Row[]
    ).map(hydrateBlock);
  }

  /**
   * S-137 — replaces the chapter list of one source in a single transaction.
   * The list is validated before the delete, so a bad proposal leaves the stored
   * one untouched. An empty list clears the chapters. Nothing here copies the
   * PDF: chapters are page ranges only.
   */
  setChapters(sourceId: string, chapters: readonly SourceChapter[]): void {
    const source = this.getSource(sourceId);
    if (!source) {
      throw new EvidenceError("unknown_source", `source '${sourceId}' does not exist`);
    }
    validateChapterList(chapters, source.pages);

    const createdAt = new Date().toISOString();
    withTransaction(this.db, () => {
      this.db.prepare("DELETE FROM source_chapters WHERE source_id = ?").run(sourceId);
      const insert = this.db.prepare(
        `INSERT INTO source_chapters (source_id, ord, title, start_page, end_page, origin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const chapter of chapters) {
        insert.run(
          sourceId,
          chapter.ord,
          chapter.title.trim(),
          chapter.startPage,
          chapter.endPage,
          chapter.origin,
          createdAt,
        );
      }
    });
  }

  /**
   * S-233 — removes exactly the given chapter rows of one source and retires
   * their active reading items in one transaction. Other `ord` values are kept
   * unchanged, so gaps stay allowed; attempts and history live in the learner
   * store and are never touched here. Returns the rows removed and the active
   * items newly retired.
   */
  removeChapters(sourceId: string, ords: readonly number[]): { chaptersRemoved: number; itemsRetired: number } {
    this.requireSource(sourceId);
    const uniqueOrds = [...new Set(ords)];
    for (const ord of uniqueOrds) {
      if (!Number.isInteger(ord) || ord < 1) {
        throw new EvidenceError("invalid_chapters", `chapter ord must be a positive integer, got ${ord}`);
      }
    }
    if (uniqueOrds.length === 0) return { chaptersRemoved: 0, itemsRetired: 0 };

    const placeholders = uniqueOrds.map(() => "?").join(", ");
    return withTransaction(this.db, () => {
      const removed = this.db
        .prepare(`DELETE FROM source_chapters WHERE source_id = ? AND ord IN (${placeholders})`)
        .run(sourceId, ...uniqueOrds);
      const retired = this.db
        .prepare(
          `UPDATE reading_items SET status = 'retired'
            WHERE source_id = ? AND status = 'active' AND chapter_ord IN (${placeholders})`,
        )
        .run(sourceId, ...uniqueOrds);
      return {
        chaptersRemoved: Number(removed.changes),
        itemsRetired: Number(retired.changes),
      };
    });
  }

  /** S-137 — the chapters of one source, ordered by `ord`; unknown means empty. */
  chapters(sourceId: string): SourceChapter[] {
    return (
      this.db
        .prepare(
          `SELECT ord, title, start_page, end_page, origin
           FROM source_chapters WHERE source_id = ? ORDER BY ord`,
        )
        .all(sourceId) as Row[]
    ).map((row) => ({
      ord: Number(row.ord),
      title: String(row.title),
      startPage: Number(row.start_page),
      endPage: Number(row.end_page),
      origin: String(row.origin) as ChapterOrigin,
    }));
  }

  /**
   * S-244 — the first non-empty line of the first block on each page of a
   * chapter. The automatic reading plan reads section-heading lines from this
   * map to title its blocks; nothing here copies whole source text.
   */
  chapterBlockFirstLines(
    sourceId: string,
    chapter: number | { startPage: number; endPage: number; [key: string]: unknown },
  ): Map<number, string> {
    const spec =
      typeof chapter === "number" ? this.chapters(sourceId).find((candidate) => candidate.ord === chapter) : chapter;
    const lines = new Map<number, string>();
    if (spec === undefined) return lines;
    for (const block of this.listBlocks(sourceId)) {
      const page = blockPageOf(block.blockId, block.locator);
      if (page === null || page < spec.startPage || page > spec.endPage || lines.has(page)) continue;
      const first = block.verbatim
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .find((line) => line !== "");
      if (first !== undefined) lines.set(page, first);
    }
    return lines;
  }

  /**
   * S-138 — stores reading items, one transaction per batch. Every item is
   * validated before anything is written, so a bad batch changes nothing. A
   * re-run updates the item in place; a retired item stays retired, because
   * only a contest may retire it and nothing here may bring it back.
   */
  addReadingItems(items: readonly ReadingItemInput[]): void {
    if (!Array.isArray(items) || items.length === 0) {
      throw new EvidenceError("invalid_reading_item", "at least one reading item is required");
    }
    for (const item of items) this.validateReadingItem(item);

    const createdAt = new Date().toISOString();
    withTransaction(this.db, () => {
      const upsert = this.db.prepare(
        `INSERT INTO reading_items
           (item_id, source_id, chapter_ord, kind, category, prompt, options_json,
            key_json, citations_json, origin, prompt_figure, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
         ON CONFLICT(item_id) DO UPDATE SET
           source_id = excluded.source_id,
           chapter_ord = excluded.chapter_ord,
           kind = excluded.kind,
           category = excluded.category,
           prompt = excluded.prompt,
           options_json = excluded.options_json,
           key_json = excluded.key_json,
           citations_json = excluded.citations_json,
           origin = excluded.origin,
           prompt_figure = excluded.prompt_figure`,
      );
      for (const item of items) {
        upsert.run(
          item.itemId.trim(),
          item.sourceId.trim(),
          item.chapterOrd,
          item.kind,
          item.category,
          item.prompt.trim(),
          item.options === undefined ? null : JSON.stringify(item.options.map((option: string) => option.trim())),
          JSON.stringify(item.key),
          JSON.stringify(item.citations),
          item.origin.trim(),
          item.promptFigure === undefined || item.promptFigure.trim() === "" ? null : item.promptFigure.trim(),
          createdAt,
        );
      }
    });
  }

  /** S-138 — one item, key included; null when unknown. Callers never show it to the tutor. */
  readingItem(itemId: string): ReadingItem | null {
    const row = this.db.prepare(`${READING_ITEM_SELECT} WHERE item_id = ?`).get(itemId);
    return row ? hydrateReadingItem(row) : null;
  }

  /**
   * S-138 — items filtered by source, chapter and/or status, in stable draw
   * order (`created_at`, then `item_id`). The resolver builds its pool from the
   * `active` rows of one `(sourceId, chapterOrd, category)`.
   */
  readingItems(filter: ReadingItemFilter = {}): ReadingItem[] {
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (filter.sourceId !== undefined) {
      conditions.push("source_id = ?");
      values.push(filter.sourceId);
    }
    if (filter.chapterOrd !== undefined) {
      conditions.push("chapter_ord = ?");
      values.push(filter.chapterOrd);
    }
    if (filter.status !== undefined) {
      assertOneOf(filter.status, READING_ITEM_STATUSES, "status");
      conditions.push("status = ?");
      values.push(filter.status);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db.prepare(`${READING_ITEM_SELECT}${where} ORDER BY created_at, item_id`).all(...values) as Row[];
    return rows.map(hydrateReadingItem);
  }

  /**
   * S-138 / ADR-016 §5 — retires one item after an upheld contest. The row, its
   * key and its citations stay for the audit trail; the draw pool skips it and
   * the verifier answers `item indisponível` from then on. Retiring twice is
   * harmless.
   */
  retireReadingItem(itemId: string): void {
    if (this.readingItem(itemId) === null) {
      throw new EvidenceError("unknown_reading_item", `reading item '${itemId}' does not exist`);
    }
    this.db.prepare("UPDATE reading_items SET status = 'retired' WHERE item_id = ?").run(itemId);
  }

  private validateReadingItem(item: ReadingItemInput): void {
    requireReadingString(item.itemId, "itemId");
    requireReadingString(item.sourceId, "sourceId");
    requireReadingString(item.prompt, "prompt");
    requireReadingString(item.origin, "origin");
    if (item.promptFigure !== undefined) requireReadingString(item.promptFigure, "promptFigure");
    if (!Number.isInteger(item.chapterOrd) || item.chapterOrd < 1) {
      throw invalidReading(`chapterOrd must be a positive integer, got ${item.chapterOrd}`);
    }
    if (!READING_ITEM_KINDS.includes(item.kind)) {
      throw invalidReading(`kind must be one of: ${READING_ITEM_KINDS.join(", ")}`);
    }
    if (!READING_ITEM_CATEGORIES.includes(item.category)) {
      throw invalidReading(`category must be one of: ${READING_ITEM_CATEGORIES.join(", ")}`);
    }
    if (!this.getSource(item.sourceId)) {
      throw new EvidenceError("unknown_source", `source '${item.sourceId}' does not exist`);
    }
    if (item.options !== undefined) {
      if (
        !Array.isArray(item.options) ||
        item.options.some((option) => typeof option !== "string" || option.trim() === "")
      ) {
        throw invalidReading("options must be a non-empty string array when present");
      }
    }
    if (item.kind === "multiple_choice" && (item.options === undefined || item.options.length < 2)) {
      throw invalidReading("a multiple_choice item needs at least two options");
    }
    if (!Array.isArray(item.citations) || item.citations.length === 0) {
      throw invalidReading("a reading item must cite at least one source block");
    }
    for (const citation of item.citations) {
      requireReadingString(citation.blockId, "citations[].blockId");
      requireReadingString(citation.quote, "citations[].quote");
    }
    validateReadingKey(item.key, item.kind);
  }

  addClaim(claim: ClaimInput): ClaimRecord {
    requireNonEmpty(claim.claimId, "claimId");
    requireNonEmpty(claim.normalizedText, "normalizedText");
    const supportStatus = claim.supportStatus ?? "single_source";
    const supportStrength = claim.supportStrength ?? "weak";
    assertOneOf(supportStatus, SUPPORT_STATUSES, "supportStatus");
    assertOneOf(supportStrength, SUPPORT_STRENGTHS, "supportStrength");

    // `common` is only a label the store may grant, never a client-supplied fact.
    if (supportStatus === "common") this.assertCommonCriteria(claim.claimId);

    this.db
      .prepare(
        `INSERT INTO claims (claim_id, normalized_text, support_status, support_strength)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(claim_id) DO UPDATE SET
           normalized_text = excluded.normalized_text,
           support_status = excluded.support_status,
           support_strength = excluded.support_strength`,
      )
      .run(claim.claimId, claim.normalizedText, supportStatus, supportStrength);
    return { claimId: claim.claimId, normalizedText: claim.normalizedText, supportStatus, supportStrength };
  }

  getClaim(claimId: string): ClaimRecord | null {
    const row = this.db
      .prepare("SELECT claim_id, normalized_text, support_status, support_strength FROM claims WHERE claim_id = ?")
      .get(claimId);
    if (!row) return null;
    return {
      claimId: String(row["claim_id"]),
      normalizedText: String(row["normalized_text"]),
      supportStatus: String(row["support_status"]) as SupportStatus,
      supportStrength: String(row["support_strength"]) as SupportStrength,
    };
  }

  /**
   * Joins a Claim to a piece of Evidence. The anchor must be a non-empty
   * substring of the block's verbatim; a link without one is invalid.
   */
  addClaimEvidence(link: ClaimEvidenceInput): ClaimEvidenceRecord {
    if (!this.getClaim(link.claimId)) {
      throw new EvidenceError("unknown_claim", `claim '${link.claimId}' does not exist`);
    }
    assertOneOf(link.relation, CLAIM_RELATIONS, "relation");
    assertOneOf(link.author, CLAIM_AUTHORS, "author");
    requireNonEmpty(link.anchor, "anchor");

    const block = this.getBlock(link.sourceId, link.blockId);
    if (!block) {
      throw new EvidenceError("unknown_evidence", `evidence '${link.sourceId}/${link.blockId}' does not exist`);
    }
    if (!block.verbatim.includes(link.anchor)) {
      throw new EvidenceError(
        "invalid_anchor",
        `anchor is not contained in the verbatim of '${link.sourceId}/${link.blockId}'`,
      );
    }

    const result = this.db
      .prepare(
        `INSERT INTO claim_evidence (claim_id, source_id, block_id, relation, anchor, author)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(link.claimId, link.sourceId, link.blockId, link.relation, link.anchor, link.author);
    return { ...link, id: Number(result.lastInsertRowid) };
  }

  listClaimEvidence(claimId: string): ClaimEvidenceRecord[] {
    return (
      this.db
        .prepare(
          `SELECT id, claim_id, source_id, block_id, relation, anchor, author
           FROM claim_evidence WHERE claim_id = ? ORDER BY id`,
        )
        .all(claimId) as Row[]
    ).map(
      (row): ClaimEvidenceRecord => ({
        id: Number(row["id"]),
        claimId: String(row["claim_id"]),
        sourceId: String(row["source_id"]),
        blockId: String(row["block_id"]),
        relation: String(row["relation"]) as ClaimRelation,
        anchor: String(row["anchor"]),
        author: String(row["author"]) as ClaimAuthor,
      }),
    );
  }

  /**
   * Sets the claim's support label. `common` is refused unless at least two
   * independent sources have anchored `supports` links and no active
   * `contradicts` link exists.
   */
  setSupportStatus(claimId: string, status: SupportStatus): ClaimRecord {
    const claim = this.getClaim(claimId);
    if (!claim) throw new EvidenceError("unknown_claim", `claim '${claimId}' does not exist`);
    assertOneOf(status, SUPPORT_STATUSES, "supportStatus");
    if (status === "common") this.assertCommonCriteria(claimId);

    this.db.prepare("UPDATE claims SET support_status = ? WHERE claim_id = ?").run(status, claimId);
    return { ...claim, supportStatus: status };
  }

  /**
   * Stores one figure asset. ADR-009 allows exactly one class, and each class
   * carries its own provenance: an original points at a source and a locator, a
   * reconstruction at an existing original and what changed, and a generated
   * figure at its brief and its claims. Any other combination is refused with
   * `invalid_asset`.
   */
  addAsset(input: FigureAssetInput): FigureAsset {
    this.validateAsset(input);
    // S-136: an approval belongs to the bytes the learner looked at. Reusing an
    // asset id for a different file drops the old approval instead of lending it
    // to a figure nobody saw.
    const previous = this.getAsset(input.assetId);
    if (previous !== null && previous.sha256 !== input.sha256) this.revokeStimulus(input.assetId);

    this.db
      .prepare(
        `INSERT INTO assets
           (asset_id, figure_class, file, sha256, source_id, locator, derived_from, changes, brief, claim_ids)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           figure_class = excluded.figure_class,
           file = excluded.file,
           sha256 = excluded.sha256,
           source_id = excluded.source_id,
           locator = excluded.locator,
           derived_from = excluded.derived_from,
           changes = excluded.changes,
           brief = excluded.brief,
           claim_ids = excluded.claim_ids`,
      )
      .run(
        input.assetId,
        input.figureClass,
        input.file,
        input.sha256,
        input.sourceId ?? null,
        input.locator ?? null,
        input.derivedFrom ?? null,
        input.changes ?? null,
        input.brief ?? null,
        input.claimIds === undefined ? null : JSON.stringify(input.claimIds),
      );

    const stored = this.getAsset(input.assetId);
    if (!stored) throw new EvidenceError("invalid_asset", `asset '${input.assetId}' was not stored`);
    return stored;
  }

  getAsset(assetId: string): FigureAsset | null {
    const row = this.db
      .prepare(
        `SELECT asset_id, figure_class, file, sha256, source_id, locator, derived_from, changes, brief, claim_ids
         FROM assets WHERE asset_id = ?`,
      )
      .get(assetId);
    return row ? hydrateAsset(row) : null;
  }

  /** Every asset, or only those extracted from `sourceId`, ordered by asset id. */
  listAssets(sourceId?: string): FigureAsset[] {
    const rows = (
      sourceId === undefined
        ? this.db
            .prepare(
              `SELECT asset_id, figure_class, file, sha256, source_id, locator, derived_from, changes, brief, claim_ids
               FROM assets ORDER BY asset_id`,
            )
            .all()
        : this.db
            .prepare(
              `SELECT asset_id, figure_class, file, sha256, source_id, locator, derived_from, changes, brief, claim_ids
               FROM assets WHERE source_id = ? ORDER BY asset_id`,
            )
            .all(sourceId)
    ) as Row[];
    return rows.map(hydrateAsset);
  }

  /**
   * S-136 — records the learner's approval of one figure as a stimulus. Only a
   * figure extracted from the source (original) or derived from one
   * (reconstruction) may be approved; an `ai_generated_figure` is refused with
   * `invalid_approval`, because it never carries the visual credential of the
   * source (ADR-009). Re-approving an asset refreshes the moment and the note.
   */
  approveStimulus(assetId: string, note?: string): void {
    const asset = this.getAsset(assetId);
    if (!asset) {
      throw new EvidenceError("unknown_asset", `asset '${assetId}' does not exist`);
    }
    if (asset.figureClass !== "original_source_figure" && asset.figureClass !== "reconstructed_figure") {
      throw new EvidenceError(
        "invalid_approval",
        `asset '${assetId}' is ${asset.figureClass}; only an original or a reconstructed figure can be a stimulus`,
      );
    }
    const trimmed = note?.trim();
    if (note !== undefined && trimmed === "") {
      throw new EvidenceError("invalid_approval", "note must be a non-empty string when present");
    }

    this.db
      .prepare(
        `INSERT INTO stimulus_approvals (asset_id, approved_at, note) VALUES (?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           approved_at = excluded.approved_at,
           note = excluded.note`,
      )
      .run(assetId, new Date().toISOString(), trimmed ?? null);
  }

  /** S-136 — drops the learner's approval, if any. Revoking is idempotent. */
  revokeStimulus(assetId: string): void {
    this.db.prepare("DELETE FROM stimulus_approvals WHERE asset_id = ?").run(assetId);
  }

  /** S-136 — whether the learner approved this figure as a stimulus. */
  isApprovedStimulus(assetId: string): boolean {
    return this.db.prepare("SELECT 1 FROM stimulus_approvals WHERE asset_id = ?").get(assetId) !== undefined;
  }

  /**
   * S-136 — the source a figure came from: its own for an original, the
   * original's for a reconstruction, and null for anything else (a generated
   * figure or an unknown asset). A stimulus must come from the exercise's
   * source, so the turn check compares this value with `Target.sourceIds`.
   */
  sourceOfAsset(assetId: string): string | null {
    const seen = new Set<string>();
    let current = this.getAsset(assetId);
    while (current) {
      if (current.figureClass === "original_source_figure") return current.sourceId ?? null;
      if (current.figureClass !== "reconstructed_figure") return null;
      const derivedFrom = current.derivedFrom;
      if (!derivedFrom || seen.has(derivedFrom)) return null;
      seen.add(derivedFrom);
      current = this.getAsset(derivedFrom);
    }
    return null;
  }

  /**
   * Stores one video segment. The URL must be `https:`, the interval must be
   * `0 ≤ start < end` in whole seconds, the provenance must be non-empty and
   * every target id must exist in the catalog set the caller passes (the store
   * cannot import the catalog itself). Nothing is fetched.
   */
  addVideoSegment(input: VideoSegmentInput, knownTargetIds: Iterable<string>): VideoSegment {
    requireNonEmpty(input.segmentId, "segmentId");
    requireNonEmpty(input.url, "url");
    requireNonEmpty(input.title, "title");
    requireNonEmpty(input.provenance, "provenance");
    requireHttpsUrl(input.url);
    requireInterval(input.startSec, input.endSec);
    if (!Array.isArray(input.targetIds)) {
      throw new EvidenceError("invalid_video_segment", "targetIds must be an array of target ids");
    }
    const known = new Set(knownTargetIds);
    for (const targetId of input.targetIds) {
      requireNonEmpty(targetId, "targetIds[]");
      if (!known.has(targetId)) {
        throw new EvidenceError("unknown_target", `target '${targetId}' does not exist in the catalog set`);
      }
    }

    this.db
      .prepare(
        `INSERT INTO video_segments
           (segment_id, url, start_sec, end_sec, title, provenance, target_ids_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(segment_id) DO UPDATE SET
           url = excluded.url,
           start_sec = excluded.start_sec,
           end_sec = excluded.end_sec,
           title = excluded.title,
           provenance = excluded.provenance,
           target_ids_json = excluded.target_ids_json`,
      )
      .run(
        input.segmentId,
        input.url,
        input.startSec,
        input.endSec,
        input.title.trim(),
        input.provenance.trim(),
        JSON.stringify(input.targetIds),
        new Date().toISOString(),
      );

    const stored = this.getVideoSegment(input.segmentId);
    if (!stored) throw new EvidenceError("invalid_video_segment", `segment '${input.segmentId}' was not stored`);
    return stored;
  }

  getVideoSegment(segmentId: string): VideoSegment | null {
    const row = this.db.prepare(`${VIDEO_SEGMENT_SELECT} WHERE segment_id = ?`).get(segmentId);
    return row ? hydrateVideoSegment(row) : null;
  }

  /** Every segment, or only those attached to `targetId`, by creation order. */
  listVideoSegments(targetId?: string): VideoSegment[] {
    const rows = this.db.prepare(`${VIDEO_SEGMENT_SELECT} ORDER BY created_at, rowid`).all() as Row[];
    const segments = rows.map(hydrateVideoSegment);
    return targetId === undefined ? segments : segments.filter((segment) => segment.targetIds.includes(targetId));
  }

  /**
   * S-158 — stores one listening segment. The URL must be `https:`, the
   * interval `0 ≤ start < end` in whole seconds, and the transcript must be a
   * source already imported, because the transcript is read through the same
   * visibility rule as a book (ADR-017 §4). Nothing is fetched.
   */
  addListeningSegment(input: ListeningSegmentInput): ListeningSegment {
    requireNonEmpty(input.segmentId, "segmentId");
    requireNonEmpty(input.lang, "lang");
    requireNonEmpty(input.title, "title");
    requireHttpsUrl(input.url);
    requireInterval(input.startSec, input.endSec);
    this.requireSource(input.transcriptSourceId);
    if (input.level !== undefined && input.level.trim() === "") {
      throw new EvidenceError("invalid_listening_segment", "level must be a non-empty string when present");
    }

    this.db
      .prepare(
        `INSERT INTO listening_segments
           (segment_id, lang, url, start_s, end_s, title, level, transcript_source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(segment_id) DO UPDATE SET
           lang = excluded.lang,
           url = excluded.url,
           start_s = excluded.start_s,
           end_s = excluded.end_s,
           title = excluded.title,
           level = excluded.level,
           transcript_source_id = excluded.transcript_source_id`,
      )
      .run(
        input.segmentId,
        input.lang.trim(),
        input.url,
        input.startSec,
        input.endSec,
        input.title.trim(),
        input.level?.trim() ?? null,
        input.transcriptSourceId,
        new Date().toISOString(),
      );

    const stored = this.getListeningSegment(input.segmentId);
    if (!stored) {
      throw new EvidenceError("invalid_listening_segment", `segment '${input.segmentId}' was not stored`);
    }
    return stored;
  }

  getListeningSegment(segmentId: string): ListeningSegment | null {
    const row = this.db.prepare(`${LISTENING_SEGMENT_SELECT} WHERE segment_id = ?`).get(segmentId);
    return row ? hydrateListeningSegment(row) : null;
  }

  /** Every segment, or only those of one language, by creation order. */
  listListeningSegments(filter: ListeningSegmentFilter = {}): ListeningSegment[] {
    const rows = this.db.prepare(`${LISTENING_SEGMENT_SELECT} ORDER BY created_at, rowid`).all() as Row[];
    const segments = rows.map(hydrateListeningSegment);
    return filter.lang === undefined ? segments : segments.filter((segment) => segment.lang === filter.lang);
  }

  /**
   * S-158 — stores listening items and their keys. An item whose quote is not a
   * verbatim substring of the transcript is discarded, not stored (ADR-016 §2),
   * and a malformed key is refused. The batch is a single transaction.
   */
  addListeningItems(items: readonly ListeningItemInput[]): ListeningItem[] {
    if (!Array.isArray(items)) {
      throw new EvidenceError("invalid_listening_item", "listening items must be an array");
    }

    const kept: ListeningItemInput[] = [];
    for (const item of items) {
      requireNonEmpty(item.itemId, "itemId");
      requireNonEmpty(item.prompt, "prompt");
      if (item.options !== undefined && !isNonEmptyStringArray(item.options)) {
        throw new EvidenceError("invalid_listening_item", "options must be non-empty strings when present");
      }
      validateListeningKey(item.key);
      const segment = this.getListeningSegment(item.segmentId);
      if (segment === null) {
        throw new EvidenceError("unknown_listening_segment", `segment '${item.segmentId}' does not exist`);
      }
      if (!quoteInTranscript(this.listBlocks(segment.transcriptSourceId), item.quote)) continue;
      kept.push(item);
    }
    if (kept.length === 0) return [];

    withTransaction(this.db, () => {
      const upsertItem = this.db.prepare(
        `INSERT INTO listening_items (item_id, segment_id, prompt, options_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET
           segment_id = excluded.segment_id,
           prompt = excluded.prompt,
           options_json = excluded.options_json`,
      );
      const upsertKey = this.db.prepare(
        `INSERT INTO listening_keys (item_id, key_json, quote)
         VALUES (?, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET
           key_json = excluded.key_json,
           quote = excluded.quote`,
      );
      for (const item of kept) {
        upsertItem.run(
          item.itemId,
          item.segmentId,
          item.prompt.trim(),
          item.options === undefined ? null : JSON.stringify(item.options),
        );
        upsertKey.run(item.itemId, JSON.stringify(item.key), item.quote.trim());
      }
    });

    return kept.map((item) => this.listeningItem(item.itemId)).filter((item): item is ListeningItem => item !== null);
  }

  /** What the learner sees; the key and the quote never leave the store here. */
  listeningItem(itemId: string): ListeningItem | null {
    const row = this.db.prepare(`${LISTENING_ITEM_SELECT} WHERE item_id = ?`).get(itemId);
    return row ? hydrateListeningItem(row) : null;
  }

  /** Every item of one segment, in insertion order. */
  listeningItems(segmentId: string): ListeningItem[] {
    const rows = this.db
      .prepare(`${LISTENING_ITEM_SELECT} WHERE segment_id = ? ORDER BY rowid`)
      .all(segmentId) as Row[];
    return rows.map(hydrateListeningItem);
  }

  /** The answer and the supporting quote, for the injected resolver only. */
  listeningKey(itemId: string): ListeningKeyRecord | null {
    const row = this.db.prepare("SELECT key_json, quote FROM listening_keys WHERE item_id = ?").get(itemId);
    if (!row) return null;
    return {
      key: JSON.parse(String(row["key_json"])) as ListeningKey,
      quote: String(row["quote"]),
    };
  }

  /**
   * Stores one import proposal as `pending`. A re-run of the same classification
   * keeps the proposal's decision: an upsert refreshes the payload but never
   * moves an approved or rejected proposal back to pending.
   */
  addProposal(input: ProposalInput): ProposalRecord {
    requireNonEmpty(input.proposalId, "proposalId");
    requireNonEmpty(input.sourceId, "sourceId");
    requireNonEmpty(input.rationale, "rationale");
    requireNonEmpty(input.helperModel, "helperModel");
    assertOneOf(input.uncertainty, PROPOSAL_UNCERTAINTIES, "uncertainty");
    this.requireSource(input.sourceId);

    if (input.fromBlocks.length === 0) {
      throw new EvidenceError("invalid_proposal", "a proposal must cite at least one block");
    }
    for (const blockId of input.fromBlocks) {
      requireNonEmpty(blockId, "fromBlocks[]");
      if (!this.getBlock(input.sourceId, blockId)) {
        throw new EvidenceError(
          "unknown_evidence",
          `proposal '${input.proposalId}' cites '${input.sourceId}/${blockId}', which does not exist`,
        );
      }
    }
    if (typeof input.target !== "object" || input.target === null) {
      throw new EvidenceError("invalid_proposal", "target must be an object");
    }
    requireNonEmpty(input.target.targetId, "target.targetId");

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO proposals
           (proposal_id, source_id, kind, payload_json, from_blocks_json,
            uncertainty, rationale, status, created_at, decided_at, helper_model)
         VALUES (?, ?, 'target', ?, ?, ?, ?, 'pending', ?, NULL, ?)
         ON CONFLICT(proposal_id) DO UPDATE SET
           source_id = excluded.source_id,
           payload_json = excluded.payload_json,
           from_blocks_json = excluded.from_blocks_json,
           uncertainty = excluded.uncertainty,
           rationale = excluded.rationale,
           helper_model = excluded.helper_model`,
      )
      .run(
        input.proposalId,
        input.sourceId,
        JSON.stringify(input.target),
        JSON.stringify(input.fromBlocks),
        input.uncertainty,
        input.rationale,
        now,
        input.helperModel,
      );

    const stored = this.getProposal(input.proposalId);
    if (!stored) throw new EvidenceError("invalid_proposal", `proposal '${input.proposalId}' was not stored`);
    return stored;
  }

  getProposal(proposalId: string): ProposalRecord | null {
    const row = this.db.prepare(`${PROPOSAL_SELECT} WHERE proposal_id = ?`).get(proposalId);
    return row ? hydrateProposal(row) : null;
  }

  /** Every proposal, or those of one source and/or one status, by creation order. */
  listProposals(filter: ProposalFilter = {}): ProposalRecord[] {
    const conditions: string[] = [];
    const values: string[] = [];
    if (filter.sourceId !== undefined) {
      conditions.push("source_id = ?");
      values.push(filter.sourceId);
    }
    if (filter.status !== undefined) {
      assertOneOf(filter.status, PROPOSAL_STATUSES, "status");
      conditions.push("status = ?");
      values.push(filter.status);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db.prepare(`${PROPOSAL_SELECT}${where} ORDER BY rowid`).all(...values) as Row[];
    return rows.map(hydrateProposal);
  }

  /**
   * Records the learner's decision (S-85). A proposal that is already decided
   * may still be changed; setting it back to `pending` clears `decided_at`.
   */
  setProposalStatus(proposalId: string, status: ProposalStatus): ProposalRecord {
    const proposal = this.getProposal(proposalId);
    if (!proposal) {
      throw new EvidenceError("unknown_proposal", `proposal '${proposalId}' does not exist`);
    }
    assertOneOf(status, PROPOSAL_STATUSES, "status");
    const decidedAt = status === "pending" ? null : new Date().toISOString();

    this.db
      .prepare("UPDATE proposals SET status = ?, decided_at = ? WHERE proposal_id = ?")
      .run(status, decidedAt, proposalId);
    return { ...proposal, status, decidedAt };
  }

  /**
   * Stores one synthesis as the next version of `targetId`.
   *
   * Every evidence pair must name an existing block; an unknown one refuses the
   * whole draft with `unknown_block`. Each statement becomes a claim created
   * without a support status, so the store's own default applies, and each pair
   * becomes a `ClaimEvidence` link anchored on the block's verbatim. Claims,
   * links, the version row and the statement rows are written in one
   * transaction. A claim that already states a synthesis version is refused:
   * editing a stored version is not a supported operation (S-87).
   */
  addSynthesisDraft(input: SynthesisDraftInput): SynthesisVersion {
    requireNonEmpty(input.targetId, "targetId");
    if (input.helperModel !== null) requireNonEmpty(input.helperModel, "helperModel");
    const statements = validateSynthesisStatements(input.statements);

    for (const statement of statements) {
      for (const pair of statement.evidence) {
        if (!this.getBlock(pair.sourceId, pair.blockId)) {
          throw new EvidenceError(
            "unknown_block",
            `statement '${statement.claimId}' cites '${pair.sourceId}/${pair.blockId}', which does not exist`,
          );
        }
      }
    }
    for (const statement of statements) {
      const stored = this.db
        .prepare("SELECT 1 FROM synthesis_statements WHERE claim_id = ? LIMIT 1")
        .get(statement.claimId);
      if (stored) {
        throw new EvidenceError(
          "claim_in_synthesis",
          `claim '${statement.claimId}' already states a synthesis version; a change needs a new claim id`,
        );
      }
    }

    return withTransaction(this.db, () => {
      const next = this.db
        .prepare("SELECT COALESCE(MAX(version), 0) + 1 AS version FROM syntheses WHERE target_id = ?")
        .get(input.targetId) as Row;
      const version = Number(next["version"]);
      const synthesisId = `syn-${randomUUID()}`;
      const sourceIds = [
        ...new Set(statements.flatMap((statement) => statement.evidence.map((pair) => pair.sourceId))),
      ];

      this.db
        .prepare(
          `INSERT INTO syntheses
             (synthesis_id, target_id, version, status, source_ids_json, created_at, decided_at, helper_model,
              flagged_accepted)
           VALUES (?, ?, ?, 'draft', ?, ?, NULL, ?, 0)`,
        )
        .run(
          synthesisId,
          input.targetId,
          version,
          JSON.stringify(sourceIds),
          new Date().toISOString(),
          input.helperModel,
        );

      const insertStatement = this.db.prepare(
        `INSERT INTO synthesis_statements (synthesis_id, position, claim_id, text) VALUES (?, ?, ?, ?)`,
      );
      statements.forEach((statement, position) => {
        this.addClaim({ claimId: statement.claimId, normalizedText: statement.text });
        for (const pair of statement.evidence) {
          const block = this.getBlock(pair.sourceId, pair.blockId);
          if (!block) {
            throw new EvidenceError(
              "unknown_block",
              `statement '${statement.claimId}' cites '${pair.sourceId}/${pair.blockId}', which does not exist`,
            );
          }
          this.addClaimEvidence({
            claimId: statement.claimId,
            sourceId: pair.sourceId,
            blockId: pair.blockId,
            relation: pair.relation,
            anchor: block.verbatim,
            author: "model",
          });
        }
        insertStatement.run(synthesisId, position, statement.claimId, statement.text);
      });

      const stored = this.getSynthesis(synthesisId);
      if (!stored) throw new EvidenceError("invalid_synthesis", `synthesis '${synthesisId}' was not stored`);
      return stored;
    });
  }

  getSynthesis(synthesisId: string): SynthesisVersion | null {
    const row = this.db.prepare(`${SYNTHESIS_SELECT} WHERE synthesis_id = ?`).get(synthesisId);
    return row ? this.hydrateSynthesis(row) : null;
  }

  /** Every version of one target, newest first. */
  listSyntheses(targetId: string): SynthesisVersion[] {
    const rows = this.db
      .prepare(`${SYNTHESIS_SELECT} WHERE target_id = ? ORDER BY version DESC`)
      .all(targetId) as Row[];
    return rows.map((row) => this.hydrateSynthesis(row));
  }

  /** The newest approved version of one target, or null. Drafts and rejections are skipped. */
  latestApproved(targetId: string): SynthesisVersion | null {
    const row = this.db
      .prepare(`${SYNTHESIS_SELECT} WHERE target_id = ? AND status = 'approved' ORDER BY version DESC LIMIT 1`)
      .get(targetId);
    return row ? this.hydrateSynthesis(row) : null;
  }

  /**
   * Records the learner's decision (decision F1). Only a `draft` may be decided;
   * approving one with flagged statements requires `acceptFlagged`. A decided
   * version never changes again (`synthesis_decided`).
   */
  decideSynthesis(
    synthesisId: string,
    decision: "approved" | "rejected",
    opts: { acceptFlagged?: boolean } = {},
  ): SynthesisVersion {
    assertOneOf(decision, SYNTHESIS_DECISIONS, "decision");
    const version = this.getSynthesis(synthesisId);
    if (!version) {
      throw new EvidenceError("unknown_synthesis", `synthesis '${synthesisId}' does not exist`);
    }
    if (version.status !== "draft") {
      throw new EvidenceError("synthesis_decided", `synthesis '${synthesisId}' is already ${version.status}`);
    }

    const flagged = this.statementStatuses(version).some((statement) => statement.flagged);
    if (decision === "approved" && flagged && opts.acceptFlagged !== true) {
      throw new EvidenceError(
        "flagged_requires_accept",
        `synthesis '${synthesisId}' has flagged statements; approve again with acceptFlagged to accept them`,
      );
    }

    const accepted = decision === "approved" && opts.acceptFlagged === true;
    const result = this.db
      .prepare(
        `UPDATE syntheses SET status = ?, decided_at = ?, flagged_accepted = ?
         WHERE synthesis_id = ? AND status = 'draft'`,
      )
      .run(decision, new Date().toISOString(), accepted ? 1 : 0, synthesisId);
    if (Number(result.changes) === 0) {
      throw new EvidenceError("synthesis_decided", `synthesis '${synthesisId}' is no longer a draft`);
    }

    const stored = this.getSynthesis(synthesisId);
    if (!stored) throw new EvidenceError("unknown_synthesis", `synthesis '${synthesisId}' does not exist`);
    return stored;
  }

  /** The claim's support status for each statement, with the flagged mark of decision F1. */
  statementStatuses(version: SynthesisVersion): SynthesisStatementStatus[] {
    return version.statements.map((statement) => {
      const claim = this.getClaim(statement.claimId);
      if (!claim) {
        throw new EvidenceError("unknown_claim", `claim '${statement.claimId}' does not exist`);
      }
      return {
        claimId: statement.claimId,
        supportStatus: claim.supportStatus,
        flagged: isFlaggedSupportStatus(claim.supportStatus),
      };
    });
  }

  /**
   * Stores one rubric (S-105). The S-99 schema is validated here, so a caller
   * cannot write a rubric that would later make a grade ambiguous.
   */
  addRubric(rubric: Rubric): Rubric {
    const parsed = validateRubricValue(rubric);
    this.ensureRubricTable();
    this.writeRubric(parsed);
    return parsed;
  }

  /** One rubric by id, or null. */
  getRubric(rubricId: string): Rubric | null {
    if (!this.hasRubricTable()) return null;
    const row = this.db.prepare("SELECT payload_json FROM rubrics WHERE rubric_id = ?").get(rubricId);
    return row ? (JSON.parse(String(row["payload_json"])) as Rubric) : null;
  }

  private hasRubricTable(): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'rubrics'").get() !== undefined;
  }

  /**
   * Created on first use, not in the constructor: an untouched evidence file
   * keeps exactly the tables its migrations define (S-105 adds no migration).
   */
  private ensureRubricTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rubrics (
        rubric_id    TEXT PRIMARY KEY,
        official     INTEGER NOT NULL CHECK (official IN (0, 1)),
        payload_json TEXT NOT NULL,
        created_at   TEXT NOT NULL
      );
    `);
  }

  private writeRubric(rubric: Rubric): void {
    this.ensureRubricTable();
    this.db
      .prepare(
        `INSERT INTO rubrics (rubric_id, official, payload_json, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(rubric_id) DO UPDATE SET
           official = excluded.official,
           payload_json = excluded.payload_json`,
      )
      .run(rubric.rubricId, rubric.official ? 1 : 0, JSON.stringify(rubric), new Date().toISOString());
  }

  /**
   * S-125 — stores one exam profile. The id must be new: a re-import is refused
   * instead of silently replacing a profile a simulation may cite.
   */
  addProfile(profile: ExamProfile): ExamProfile {
    validateProfile(profile);
    if (this.getProfile(profile.profileId) !== null) {
      throw new EvidenceError("profile_exists", `profile '${profile.profileId}' already exists`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO exam_profiles (profile_id, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(profile.profileId, JSON.stringify(profile), now, now);
    return profile;
  }

  /** S-125 — replaces (or inserts) a profile with the same `profileId`. */
  replaceProfile(profile: ExamProfile): ExamProfile {
    validateProfile(profile);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO exam_profiles (profile_id, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(profile_id) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
      )
      .run(profile.profileId, JSON.stringify(profile), now, now);
    return profile;
  }

  /** One exam profile, or null. */
  getProfile(profileId: string): ExamProfile | null {
    const row = this.db.prepare("SELECT payload_json FROM exam_profiles WHERE profile_id = ?").get(profileId);
    return row ? (JSON.parse(String(row["payload_json"])) as ExamProfile) : null;
  }

  /** Every exam profile, ordered by id. */
  listProfiles(): ExamProfile[] {
    return (this.db.prepare("SELECT payload_json FROM exam_profiles ORDER BY profile_id").all() as Row[]).map(
      (row) => JSON.parse(String(row["payload_json"])) as ExamProfile,
    );
  }

  /**
   * S-155 — stores the finder's results as `proposed` candidates. Every field is
   * data: the store validates that a title exists and that the mode and status
   * are known, and writes the text as received. A row that would repeat the same
   * URL or the same (title, author) for one subject is skipped, whatever its
   * status; that is also how a rejected candidate never comes back.
   */
  addSourceCandidates(inputs: readonly SourceCandidateInput[]): SourceCandidate[] {
    if (inputs.length === 0) return [];
    for (const input of inputs) this.validateSourceCandidate(input);

    const now = new Date().toISOString();
    const inserted: string[] = [];
    withTransaction(this.db, () => {
      const insert = this.db.prepare(
        `INSERT INTO source_candidates
           (candidate_id, subject, profile_id, mode, title, author, locator, url, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, NULL)`,
      );
      for (const input of inputs) {
        if (this.sourceCandidateExists(input)) continue;
        const candidateId = `cand-${randomUUID()}`;
        insert.run(
          candidateId,
          input.subject.trim(),
          input.profileId?.trim() || null,
          input.mode,
          input.title.trim(),
          input.author?.trim() || null,
          input.locator?.trim() || null,
          input.url?.trim() || null,
          now,
        );
        inserted.push(candidateId);
      }
    });

    return inserted.flatMap((candidateId) => {
      const candidate = this.getSourceCandidate(candidateId);
      return candidate === null ? [] : [candidate];
    });
  }

  /** S-155 — the candidates of one subject (or of one profile), oldest first. */
  listSourceCandidates(filter: SourceCandidateFilter = {}): SourceCandidate[] {
    const conditions: string[] = [];
    const values: string[] = [];
    if (filter.subject !== undefined) {
      conditions.push("subject = ?");
      values.push(filter.subject);
    }
    if (filter.profileId !== undefined) {
      conditions.push("profile_id = ?");
      values.push(filter.profileId);
    }
    if (filter.status !== undefined) {
      assertOneOf(filter.status, SOURCE_CANDIDATE_STATUSES, "status");
      conditions.push("status = ?");
      values.push(filter.status);
    }
    const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
    const rows = this.db
      .prepare(`${SOURCE_CANDIDATE_SELECT}${where} ORDER BY created_at, candidate_id`)
      .all(...values) as Row[];
    return rows.map(hydrateSourceCandidate);
  }

  /** S-155 — one candidate, or null. */
  getSourceCandidate(candidateId: string): SourceCandidate | null {
    const row = this.db.prepare(`${SOURCE_CANDIDATE_SELECT} WHERE candidate_id = ?`).get(candidateId);
    return row ? hydrateSourceCandidate(row) : null;
  }

  /**
   * S-155 — records the learner's decision. Only a `proposed` candidate may be
   * decided; deciding it again with the same status is a no-op, and trying to
   * turn an approved or rejected row into the other status is refused.
   */
  decideSourceCandidate(candidateId: string, decision: "approved" | "rejected"): SourceCandidate {
    const candidate = this.getSourceCandidate(candidateId);
    if (candidate === null) {
      throw new EvidenceError("unknown_candidate", `candidate '${candidateId}' does not exist`);
    }
    if (candidate.status === decision) return candidate;
    if (candidate.status !== "proposed") {
      throw new EvidenceError(
        "candidate_decided",
        `candidate '${candidateId}' is already ${candidate.status}; a decision cannot be changed`,
      );
    }

    const decidedAt = new Date().toISOString();
    this.db
      .prepare("UPDATE source_candidates SET status = ?, decided_at = ? WHERE candidate_id = ? AND status = 'proposed'")
      .run(decision, decidedAt, candidateId);
    const updated = this.getSourceCandidate(candidateId);
    if (updated === null) throw new EvidenceError("unknown_candidate", `candidate '${candidateId}' disappeared`);
    return updated;
  }

  private validateSourceCandidate(input: SourceCandidateInput): void {
    requireNonEmpty(input.subject, "subject");
    requireNonEmpty(input.title, "title");
    assertOneOf(input.mode, SOURCE_CANDIDATE_MODES, "mode");
    if (input.profileId !== undefined) {
      requireNonEmpty(input.profileId, "profileId");
      if (this.getProfile(input.profileId) === null) {
        throw new EvidenceError("unknown_profile", `profile '${input.profileId}' does not exist`);
      }
    }
    for (const field of [input.author, input.locator, input.url]) {
      if (field !== undefined && field.trim() === "") {
        throw new EvidenceError("invalid_candidate", "optional candidate fields must be non-empty when present");
      }
    }
  }

  private sourceCandidateExists(input: SourceCandidateInput): boolean {
    const subject = input.subject.trim();
    const url = input.url?.trim();
    if (url !== undefined) {
      const byUrl = this.db.prepare("SELECT 1 FROM source_candidates WHERE subject = ? AND url = ?").get(subject, url);
      if (byUrl) return true;
    }
    const author = input.author?.trim() || null;
    const byTitle = this.db
      .prepare("SELECT 1 FROM source_candidates WHERE subject = ? AND title = ? AND author IS ?")
      .get(subject, input.title.trim(), author);
    return byTitle !== undefined && byTitle !== null;
  }

  /**
   * S-169 — stores the helper's suggestions as `proposed`. A relation naming an
   * unknown target, or pointing at itself, is dropped. A pair that already has
   * a row (whatever its status) is skipped: that is how a rejected relation is
   * never proposed again. Nothing here changes a `deps` or a schedule.
   */
  addConceptRelations(inputs: readonly ConceptRelationInput[], knownTargetIds?: Iterable<string>): ConceptRelation[] {
    if (inputs.length === 0) return [];
    const known = knownTargetIds === undefined ? null : new Set(knownTargetIds);
    const now = new Date().toISOString();
    const inserted: string[] = [];
    const seenPairs = new Set<string>();

    withTransaction(this.db, () => {
      const insert = this.db.prepare(
        `INSERT INTO concept_relations
           (relation_id, from_target, to_target, kind, justification, quote, locator_json,
            source_id, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, NULL)`,
      );
      for (const input of inputs) {
        this.validateConceptRelation(input);
        if (known !== null && (!known.has(input.from) || !known.has(input.to))) continue;
        if (input.from === input.to) continue;

        const pair = `${input.from}\u0000${input.to}`;
        if (seenPairs.has(pair) || this.conceptRelationExists(input.from, input.to)) continue;
        seenPairs.add(pair);

        const relationId = input.relationId?.trim() || `rel-${randomUUID()}`;
        if (this.getConceptRelation(relationId) !== null) continue;
        const stored = this.quotedRelation(input);
        insert.run(
          relationId,
          input.from,
          input.to,
          input.kind,
          stored.justification,
          stored.quote ?? null,
          stored.locator === undefined ? null : JSON.stringify(stored.locator),
          stored.sourceId ?? null,
          now,
        );
        inserted.push(relationId);
      }
    });

    return inserted.flatMap((relationId) => {
      const relation = this.getConceptRelation(relationId);
      return relation === null ? [] : [relation];
    });
  }

  /** S-169 — alias kept for callers that name the table rather than the concept. */
  addRelations(inputs: readonly ConceptRelationInput[], knownTargetIds?: Iterable<string>): ConceptRelation[] {
    return this.addConceptRelations(inputs, knownTargetIds);
  }

  /** S-169 — relations filtered by status, from target or to target, oldest first. */
  listConceptRelations(filter: ConceptRelationFilter | ConceptRelationStatus = {}): ConceptRelation[] {
    const normalized: ConceptRelationFilter = typeof filter === "string" ? { status: filter } : filter;
    const conditions: string[] = [];
    const values: string[] = [];
    if (normalized.status !== undefined) {
      assertOneOf(normalized.status, CONCEPT_RELATION_STATUSES, "status");
      conditions.push("status = ?");
      values.push(normalized.status);
    }
    if (normalized.from !== undefined) {
      conditions.push("from_target = ?");
      values.push(normalized.from);
    }
    if (normalized.to !== undefined) {
      conditions.push("to_target = ?");
      values.push(normalized.to);
    }
    const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
    const rows = this.db
      .prepare(`${CONCEPT_RELATION_SELECT}${where} ORDER BY created_at, relation_id`)
      .all(...values) as Row[];
    return rows.map(hydrateConceptRelation);
  }

  /** S-169 — alias for `listConceptRelations`. */
  listRelations(filter: ConceptRelationFilter | ConceptRelationStatus = {}): ConceptRelation[] {
    return this.listConceptRelations(filter);
  }

  /** S-169 — one relation, or null. */
  getConceptRelation(relationId: string): ConceptRelation | null {
    const row = this.db.prepare(`${CONCEPT_RELATION_SELECT} WHERE relation_id = ?`).get(relationId);
    return row ? hydrateConceptRelation(row) : null;
  }

  /** S-169 — alias for `getConceptRelation`. */
  getRelation(relationId: string): ConceptRelation | null {
    return this.getConceptRelation(relationId);
  }

  /**
   * S-169 — records the learner's decision. Only a `proposed` relation may be
   * decided and the decision cannot be changed later. Approving a prerequisite
   * that would create a cycle is refused with `relation_cycle`: the catalog's
   * `deps` may be supplied, otherwise the already approved relations are used.
   */
  decideConceptRelation(
    relationId: string,
    decision: "approved" | "rejected",
    options: ConceptRelationDecision = {},
  ): ConceptRelation {
    const relation = this.getConceptRelation(relationId);
    if (relation === null) {
      throw new EvidenceError("unknown_relation", `relation '${relationId}' does not exist`);
    }
    if (relation.status === decision) return relation;
    if (relation.status !== "proposed") {
      throw new EvidenceError(
        "relation_decided",
        `relation '${relationId}' is already ${relation.status}; a decision cannot be changed`,
      );
    }

    if (decision === "approved" && relation.kind === "prerequisite") {
      const deps = options.deps ?? this.approvedPrerequisiteDeps();
      if (wouldCycle(deps, relation.from, relation.to)) {
        throw new EvidenceError(
          "relation_cycle",
          `approving '${relation.from}' before '${relation.to}' would create a dependency cycle`,
        );
      }
    }

    this.db
      .prepare("UPDATE concept_relations SET status = ?, decided_at = ? WHERE relation_id = ? AND status = 'proposed'")
      .run(decision, new Date().toISOString(), relationId);
    const updated = this.getConceptRelation(relationId);
    if (updated === null) throw new EvidenceError("unknown_relation", `relation '${relationId}' disappeared`);
    return updated;
  }

  /** S-169 — the two decisions as named methods, for the command. */
  approveConceptRelation(relationId: string, options: ConceptRelationDecision = {}): ConceptRelation {
    return this.decideConceptRelation(relationId, "approved", options);
  }

  rejectConceptRelation(relationId: string): ConceptRelation {
    return this.decideConceptRelation(relationId, "rejected");
  }

  /** S-169 — alias for `decideConceptRelation`. */
  decideRelation(
    relationId: string,
    decision: "approved" | "rejected",
    options: ConceptRelationDecision = {},
  ): ConceptRelation {
    return this.decideConceptRelation(relationId, decision, options);
  }

  /**
   * S-169 — a quote survives only when it is verbatim text of an imported
   * source. The block supplies the locator and the source id, never the model
   * reply. A quote that does not check out is dropped and the justification
   * keeps the "sem citação" marker.
   */
  private quotedRelation(input: ConceptRelationInput): {
    justification: string;
    quote?: string;
    locator?: unknown;
    sourceId?: string;
  } {
    const justification = input.justification.trim();
    const quote = input.quote?.trim();
    if (quote === undefined || quote === "") return { justification };

    const sourceId = input.sourceId?.trim();
    const sourceIds = sourceId ? [sourceId] : this.listSources().map((source) => source.sourceId);
    for (const candidate of sourceIds) {
      for (const block of this.listBlocks(candidate)) {
        if (!block.verbatim.includes(quote)) continue;
        return { justification, quote, locator: block.locator, sourceId: block.sourceId };
      }
    }
    return {
      justification: justification.includes("sem citação") ? justification : `${justification} (sem citação)`,
    };
  }

  private validateConceptRelation(input: ConceptRelationInput): void {
    requireNonEmpty(input.from, "from");
    requireNonEmpty(input.to, "to");
    requireNonEmpty(input.justification, "justification");
    assertOneOf(input.kind, CONCEPT_RELATION_KINDS, "kind");
    for (const field of [input.quote, input.sourceId]) {
      if (field !== undefined && field.trim() === "") {
        throw new EvidenceError("invalid_relation", "optional relation fields must be non-empty when present");
      }
    }
  }

  private conceptRelationExists(from: string, to: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM concept_relations WHERE from_target = ? AND to_target = ?").get(from, to) !==
      undefined
    );
  }

  /** The already approved prerequisite rows as a `deps` map, for the cycle guard. */
  private approvedPrerequisiteDeps(): Map<string, string[]> {
    const deps = new Map<string, string[]>();
    for (const relation of this.listConceptRelations("approved")) {
      if (relation.kind !== "prerequisite") continue;
      const list = deps.get(relation.to) ?? [];
      list.push(relation.from);
      deps.set(relation.to, list);
    }
    return deps;
  }

  /**
   * S-152 — stores proposed rules as drafts. Every rule must name a profile that
   * exists, a known key, a valid value for that key and an origin with a
   * non-empty reference. An `edital` rule is stored only when its quoted line
   * appears verbatim in a block of the profile's imported edital; otherwise it
   * is dropped and reported as `não confirmada pela fonte`. Re-proposing a key
   * replaces the value and drops any earlier confirmation, because a changed
   * rule must be confirmed again.
   */
  proposeExamRules(inputs: readonly ExamRuleInput[]): ExamRuleProposalResult {
    const storedKeys: { profileId: string; key: ExamRuleKey }[] = [];
    const dropped: ExamRuleRejection[] = [];
    if (inputs.length === 0) return { stored: [], dropped };

    for (const input of inputs) this.validateExamRuleInput(input);

    const noticeSources = new Map<string, string[]>();
    const sourcesOf = (profileId: string): string[] => {
      const cached = noticeSources.get(profileId);
      if (cached !== undefined) return cached;
      const sources = this.editalSourceIds(profileId);
      noticeSources.set(profileId, sources);
      return sources;
    };

    const now = new Date().toISOString();
    const upsert = this.db.prepare(
      `INSERT INTO exam_rules
         (profile_id, rule_key, value_json, origin_kind, origin_ref, status, proposed_at, confirmed_at)
       VALUES (?, ?, ?, ?, ?, 'draft', ?, NULL)
       ON CONFLICT(profile_id, rule_key) DO UPDATE SET
         value_json = excluded.value_json,
         origin_kind = excluded.origin_kind,
         origin_ref = excluded.origin_ref,
         status = 'draft',
         proposed_at = excluded.proposed_at,
         confirmed_at = NULL`,
    );

    withTransaction(this.db, () => {
      for (const input of inputs) {
        if (input.origin.kind === "edital" && !this.editalQuoteExists(input.origin.ref, sourcesOf(input.profileId))) {
          dropped.push({ key: input.key, reason: EXAM_RULE_REJECTED_BY_SOURCE });
          continue;
        }
        upsert.run(
          input.profileId,
          input.key,
          JSON.stringify(input.value),
          input.origin.kind,
          input.origin.ref.trim(),
          now,
        );
        storedKeys.push({ profileId: input.profileId, key: input.key });
      }
    });

    const stored = storedKeys.flatMap(({ profileId, key }) => {
      const record = this.examRule(profileId, key);
      return record === null ? [] : [record];
    });
    return { stored, dropped };
  }

  /**
   * S-152 — promotes drafts to `confirmed`. With no keys, every draft of the
   * profile is confirmed. An unknown key refuses the whole call, so a typo
   * never silently confirms nothing.
   */
  confirmExamRules(profileId: string, keys: readonly string[] = []): ExamRuleRecord[] {
    if (this.getProfile(profileId) === null) {
      throw new EvidenceError("unknown_profile", `profile '${profileId}' does not exist`);
    }
    const current = this.listExamRules(profileId);
    const present = new Set(current.map((rule) => rule.key));
    const targets =
      keys.length === 0
        ? current.filter((rule) => rule.status === "draft").map((rule) => rule.key)
        : [...new Set(keys)];

    for (const key of targets) {
      if (!EXAM_RULE_KEYS.includes(key as ExamRuleKey)) {
        throw new EvidenceError("unknown_exam_rule", `'${key}' is not an exam rule key`);
      }
      if (!present.has(key as ExamRuleKey)) {
        throw new EvidenceError(
          "unknown_exam_rule",
          `profile '${profileId}' has no proposed rule '${key}'; use /concurso rules propose first`,
        );
      }
    }

    const now = new Date().toISOString();
    const update = this.db.prepare(
      `UPDATE exam_rules SET status = 'confirmed', confirmed_at = ?
       WHERE profile_id = ? AND rule_key = ? AND status = 'draft'`,
    );
    withTransaction(this.db, () => {
      for (const key of targets) update.run(now, profileId, key);
    });

    const confirmed = this.listExamRules(profileId, { status: "confirmed" });
    return confirmed.filter((rule) => targets.includes(rule.key));
  }

  /** S-152 — the rules of one profile, drafts and confirmed alike unless filtered. */
  listExamRules(profileId: string, filter: { status?: ExamRuleStatus } = {}): ExamRuleRecord[] {
    const conditions = ["profile_id = ?"];
    const values: string[] = [profileId];
    if (filter.status !== undefined) {
      assertOneOf(filter.status, EXAM_RULE_STATUSES, "status");
      conditions.push("status = ?");
      values.push(filter.status);
    }
    const rows = this.db
      .prepare(`${EXAM_RULE_SELECT} WHERE ${conditions.join(" AND ")} ORDER BY rule_key`)
      .all(...values) as Row[];
    return rows.map(hydrateExamRule);
  }

  /** One stored rule, or null. */
  examRule(profileId: string, key: ExamRuleKey): ExamRuleRecord | null {
    const row = this.db.prepare(`${EXAM_RULE_SELECT} WHERE profile_id = ? AND rule_key = ?`).get(profileId, key);
    return row ? hydrateExamRule(row) : null;
  }

  private validateExamRuleInput(input: ExamRuleInput): void {
    requireNonEmpty(input.profileId, "profileId");
    requireNonEmpty(input.origin.ref, "origin.ref");
    if (this.getProfile(input.profileId) === null) {
      throw new EvidenceError("unknown_profile", `profile '${input.profileId}' does not exist`);
    }
    if (!EXAM_RULE_KEYS.includes(input.key)) {
      throw new EvidenceError("invalid_exam_rule", `unknown rule key '${input.key}'`);
    }
    if (input.value === undefined || readExamRuleValue(input.key, input.value) === null) {
      throw new EvidenceError("invalid_exam_rule", `rule '${input.key}' has an invalid value`);
    }
  }

  /** The sources of the edital this profile's linked banks cite. */
  private editalSourceIds(profileId: string): string[] {
    const sources = new Set<string>();
    for (const bank of this.listBanks()) {
      if (bank.profileId !== profileId) continue;
      const sourceId = bank.notice?.sourceId;
      if (sourceId !== undefined && sourceId.trim() !== "") sources.add(sourceId);
    }
    return [...sources];
  }

  /** The ADR-016 verbatim check, applied to the quoted line of an edital rule. */
  private editalQuoteExists(quote: string, sourceIds: readonly string[]): boolean {
    const needle = quote.trim();
    if (needle === "") return false;
    return sourceIds.some((sourceId) => this.listBlocks(sourceId).some((block) => block.verbatim.includes(needle)));
  }

  /** S-125 — links one bank to one profile; both must exist. */
  linkBank(profileId: string, bankId: string): void {
    if (this.getProfile(profileId) === null) {
      throw new EvidenceError("unknown_profile", `profile '${profileId}' does not exist`);
    }
    if (this.getBank(bankId) === null) {
      throw new EvidenceError("unknown_bank", `bank '${bankId}' does not exist`);
    }
    this.db.prepare("UPDATE question_banks SET profile_id = ? WHERE bank_id = ?").run(profileId, bankId);
  }

  /**
   * Stores one imported question bank (S-103). The bank id must be new: a
   * re-import is refused instead of replacing a bank that an exam may cite.
   *
   * A `multiple_choice` or `short_answer` question needs a key, which is written
   * only to `question_keys`; a `discursive` one needs a rubric. An official
   * bank refuses a question marked `ai_generated`: generated questions live in
   * their own bank and are labelled by the bank's origin.
   */
  addBank(bank: QuestionBankInput): QuestionBankSummary {
    const validated = this.validateBankMeta(bank);
    if (this.getBank(bank.bankId)) {
      throw new EvidenceError("bank_exists", `bank '${bank.bankId}' already exists`);
    }
    this.validateBankQuestions(bank);

    withTransaction(this.db, () => this.writeBank(bank, validated));

    const stored = this.getBank(bank.bankId);
    if (!stored) throw invalidBank(`bank '${bank.bankId}' was not stored`);
    return stored;
  }

  /**
   * S-123 — deletes every question and key of one bank and, when no remaining
   * question or notice uses it, its rubrics. Everything happens in one
   * transaction. Stored simulations (S-119) are self-contained and stay
   * readable: nothing here touches them.
   */
  removeBank(bankId: string): { questions: number } {
    if (!this.getBank(bankId)) {
      throw new EvidenceError("unknown_bank", `bank '${bankId}' does not exist`);
    }
    let questions = 0;
    withTransaction(this.db, () => {
      questions = this.deleteBankRows(bankId, new Set());
    });
    return { questions };
  }

  /**
   * S-123 — replaces a bank with the same `bankId`. Validation runs before the
   * transaction and the delete + insert share one transaction, so an invalid
   * bank leaves the old one untouched. Question ids may be reused because the
   * old rows are gone before the new ones are written.
   */
  replaceBank(bank: QuestionBankInput): QuestionBankSummary {
    const previous = this.getBank(bank.bankId);
    const effective =
      bank.profileId === undefined && previous?.profileId !== undefined
        ? { ...bank, profileId: previous.profileId }
        : bank;
    const validated = this.validateBankMeta(effective);
    this.validateBankQuestions(effective);
    const keepRubrics = new Set(validated.rubrics.map((rubric) => rubric.rubricId));

    withTransaction(this.db, () => {
      this.deleteBankRows(effective.bankId, keepRubrics);
      this.writeBank(effective, validated);
    });

    const stored = this.getBank(effective.bankId);
    if (!stored) throw invalidBank(`bank '${effective.bankId}' was not stored`);
    return stored;
  }

  /** Counts for `/bank show` and the web bank browser; never a key. */
  bankStats(bankId: string): BankStats {
    const questions = this.listQuestions(bankId);
    const byKind: Record<string, number> = {};
    const bySkill: Record<string, number> = {};
    for (const question of questions) {
      byKind[question.kind] = (byKind[question.kind] ?? 0) + 1;
      for (const skill of question.skills ?? []) {
        bySkill[skill] = (bySkill[skill] ?? 0) + 1;
      }
    }

    const missingKey = this.db
      .prepare(
        `SELECT COUNT(*) AS missing FROM questions q
         LEFT JOIN question_keys k ON k.question_id = q.question_id
         WHERE q.bank_id = ? AND q.kind IN ('multiple_choice', 'short_answer') AND k.question_id IS NULL`,
      )
      .get(bankId) as Row | undefined;

    return {
      total: questions.length,
      byKind,
      bySkill,
      withoutKey: Number(missingKey?.["missing"] ?? 0),
      withFigures: this.countQuestionsWithFigures(bankId),
    };
  }

  /** Metadata of one bank with its question count, or null. Never a key. */
  getBank(bankId: string): QuestionBankSummary | null {
    const row = this.db.prepare(`${QUESTION_BANK_SELECT} WHERE b.bank_id = ? GROUP BY b.bank_id`).get(bankId);
    return row ? hydrateQuestionBank(row) : null;
  }

  /** Every bank with its question count, ordered by bank id. Never a key. */
  listBanks(): QuestionBankSummary[] {
    return (this.db.prepare(`${QUESTION_BANK_SELECT} GROUP BY b.bank_id ORDER BY b.bank_id`).all() as Row[]).map(
      hydrateQuestionBank,
    );
  }

  /** One question without its key, or null. */
  getQuestion(questionId: string): QuestionMeta | null {
    const row = this.db.prepare(`${QUESTION_SELECT} WHERE q.question_id = ?`).get(questionId);
    return row ? hydrateQuestion(row) : null;
  }

  /** The questions of one bank without their keys, in import order. */
  listQuestions(bankId: string): QuestionMeta[] {
    return (this.db.prepare(`${QUESTION_SELECT} WHERE q.bank_id = ? ORDER BY q.rowid`).all(bankId) as Row[]).map(
      hydrateQuestion,
    );
  }

  /**
   * S-124 — the figures linked to one question, in display order. Before the
   * `question_figures` migration exists there is no link and the list is empty.
   */
  questionFigures(questionId: string): QuestionFigure[] {
    if (!this.hasTable("question_figures")) return [];
    const rows = this.db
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

  /**
   * Checks one answer against the key of `questionId`. This is the only method
   * that reads `question_keys`; an unknown or keyless question is `ok: false`.
   * Comparison ignores surrounding and repeated spaces and letter case; a
   * multiple-choice answer may be the letter or the option text.
   */
  verifyAnswer(questionId: string, answer: string): { ok: boolean } {
    const row = this.db
      .prepare(
        `SELECT q.kind, q.options_json, k.key
         FROM questions q JOIN question_keys k ON k.question_id = q.question_id
         WHERE q.question_id = ?`,
      )
      .get(questionId);
    if (!row) return { ok: false };

    const options = row["options_json"] === null ? undefined : (JSON.parse(String(row["options_json"])) as string[]);
    return { ok: answerMatches(String(row["kind"]) as QuestionKind, options, String(row["key"]), answer) };
  }

  close(): void {
    this.db.close();
  }

  private validateBankMeta(bank: QuestionBankInput): { notice?: BankNotice; rubrics: Rubric[] } {
    requireBankString(bank.bankId, "bankId");
    assertBankOneOf(bank.origin, QUESTION_BANK_ORIGINS, "origin");
    if (bank.board !== undefined) requireBankString(bank.board, "board");
    if (bank.year !== undefined && (!Number.isInteger(bank.year) || bank.year <= 0 || bank.year > 9999)) {
      throw invalidBank("year must be a positive integer when present");
    }
    if (bank.profileId !== undefined) {
      requireBankString(bank.profileId, "profileId");
      if (this.getProfile(bank.profileId) === null) {
        throw new EvidenceError("unknown_profile", `profile '${bank.profileId}' does not exist`);
      }
    }
    const notice = bank.notice === undefined ? undefined : validateBankNotice(bank.notice);
    const rubrics = validateBankRubrics(bank.rubrics, bank.origin, notice);

    if (!Array.isArray(bank.questions) || bank.questions.length === 0) {
      throw invalidBank("a bank needs at least one question");
    }
    return notice === undefined ? { rubrics } : { notice, rubrics };
  }

  /** A question may keep an id the bank being replaced already owns. */
  private validateBankQuestions(bank: QuestionBankInput): void {
    const seen = new Set<string>();
    for (const question of bank.questions) {
      validateBankQuestion(question, bank.origin, seen);
      const existing = this.getQuestion(question.questionId);
      if (existing !== null && existing.bankId !== bank.bankId) {
        throw new EvidenceError("question_exists", `question '${question.questionId}' already belongs to another bank`);
      }
    }
  }

  private writeBank(bank: QuestionBankInput, validated: { notice?: BankNotice; rubrics: Rubric[] }): void {
    this.db
      .prepare(
        "INSERT INTO question_banks (bank_id, origin, board, year, notice_json, profile_id) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        bank.bankId,
        bank.origin,
        bank.board?.trim() ?? null,
        bank.year ?? null,
        validated.notice === undefined ? null : JSON.stringify(validated.notice),
        bank.profileId?.trim() ?? null,
      );

    const insertQuestion = this.db.prepare(
      `INSERT INTO questions
         (question_id, bank_id, kind, statement, options_json, rubric_id, skills_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertKey = this.db.prepare("INSERT INTO question_keys (question_id, key) VALUES (?, ?)");
    const insertFigure = this.db.prepare(
      "INSERT INTO question_figures (question_id, asset_id, ord, caption) VALUES (?, ?, ?, ?)",
    );
    for (const question of bank.questions) {
      insertQuestion.run(
        question.questionId,
        bank.bankId,
        question.kind,
        question.statement,
        question.options === undefined ? null : JSON.stringify(question.options),
        question.rubricId?.trim() ?? null,
        question.skills === undefined ? null : JSON.stringify(question.skills),
      );
      if (question.key !== undefined) insertKey.run(question.questionId, question.key.trim());
      (question.figures ?? []).forEach((figure, index) => {
        insertFigure.run(question.questionId, figure.assetId, figure.ord ?? index, figure.caption ?? null);
      });
    }
    for (const rubric of validated.rubrics) this.writeRubric(rubric);
  }

  /**
   * Deletes one bank's questions and keys, then every rubric only it used and
   * `keepRubrics` does not preserve. Returns the number of removed questions.
   */
  private deleteBankRows(bankId: string, keepRubrics: ReadonlySet<string>): number {
    const bank = this.getBank(bankId);
    if (bank === null) return 0;

    const questions = this.listQuestions(bankId);
    const candidates = new Set<string>(bank.notice?.rubricIds ?? []);
    for (const question of questions) {
      if (question.rubricId !== undefined) candidates.add(question.rubricId);
    }

    this.db
      .prepare("DELETE FROM question_keys WHERE question_id IN (SELECT question_id FROM questions WHERE bank_id = ?)")
      .run(bankId);
    if (this.hasTable("question_figures")) {
      this.db
        .prepare(
          "DELETE FROM question_figures WHERE question_id IN (SELECT question_id FROM questions WHERE bank_id = ?)",
        )
        .run(bankId);
    }
    this.db.prepare("DELETE FROM questions WHERE bank_id = ?").run(bankId);
    this.db.prepare("DELETE FROM question_banks WHERE bank_id = ?").run(bankId);
    // S-124: the copied figures belonged to this bank; the command deletes the
    // files under figures/banks/<bankId>/, the store unlinks the assets.
    // S-136: their approvals go with them, so a re-import cannot inherit one.
    this.db
      .prepare("DELETE FROM stimulus_approvals WHERE asset_id IN (SELECT asset_id FROM assets WHERE source_id = ?)")
      .run(`bank:${bankId}`);
    this.db.prepare("DELETE FROM assets WHERE source_id = ?").run(`bank:${bankId}`);

    if (this.hasRubricTable() && candidates.size > 0) {
      const stillUsed = this.rubricIdsInUse();
      const remove = this.db.prepare("DELETE FROM rubrics WHERE rubric_id = ?");
      for (const rubricId of candidates) {
        if (!keepRubrics.has(rubricId) && !stillUsed.has(rubricId)) remove.run(rubricId);
      }
    }
    return questions.length;
  }

  /** Rubric ids a remaining question or another bank's notice still names. */
  private rubricIdsInUse(): Set<string> {
    const used = new Set<string>();
    const rows = this.db.prepare("SELECT DISTINCT rubric_id FROM questions WHERE rubric_id IS NOT NULL").all() as Row[];
    for (const row of rows) used.add(String(row.rubric_id));
    for (const bank of this.listBanks()) {
      for (const rubricId of bank.notice?.rubricIds ?? []) used.add(rubricId);
    }
    return used;
  }

  /**
   * S-124 adds `question_figures`; before it exists a bank has no figure
   * linkage and the count is zero.
   */
  private countQuestionsWithFigures(bankId: string): number {
    if (!this.hasTable("question_figures")) return 0;
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT q.question_id) AS with_figures
         FROM questions q JOIN question_figures f ON f.question_id = q.question_id
         WHERE q.bank_id = ?`,
      )
      .get(bankId) as Row | undefined;
    return Number(row?.with_figures ?? 0);
  }

  private hasTable(name: string): boolean {
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
  }

  private hydrateSynthesis(row: Row): SynthesisVersion {
    const synthesisId = String(row["synthesis_id"]);
    const statements = (
      this.db
        .prepare(
          `SELECT claim_id, text FROM synthesis_statements
           WHERE synthesis_id = ? ORDER BY position`,
        )
        .all(synthesisId) as Row[]
    ).map(
      (statement): SynthesisStatement => ({
        claimId: String(statement["claim_id"]),
        text: String(statement["text"]),
        evidence: this.synthesisEvidence(String(statement["claim_id"])),
      }),
    );
    const decidedAt = row["decided_at"];
    const helperModel = row["helper_model"];
    return {
      synthesisId,
      targetId: String(row["target_id"]),
      version: Number(row["version"]),
      status: String(row["status"]) as SynthesisStatus,
      statements,
      sourceIds: JSON.parse(String(row["source_ids_json"])) as string[],
      createdAt: String(row["created_at"]),
      decidedAt: decidedAt === null || decidedAt === undefined ? null : String(decidedAt),
      helperModel: helperModel === null || helperModel === undefined ? null : String(helperModel),
      flaggedAccepted: Number(row["flagged_accepted"]) === 1,
    };
  }

  /** The pairs a synthesis statement cites; later links of other relations are not part of it. */
  private synthesisEvidence(claimId: string): SynthesisEvidenceRef[] {
    const rows = this.db
      .prepare(
        `SELECT source_id, block_id, relation FROM claim_evidence
         WHERE claim_id = ? AND relation IN ('supports', 'mentions') ORDER BY id`,
      )
      .all(claimId) as Row[];
    return rows.map((row) => ({
      sourceId: String(row["source_id"]),
      blockId: String(row["block_id"]),
      relation: String(row["relation"]) as SynthesisEvidenceRelation,
    }));
  }

  private validateAsset(input: FigureAssetInput): void {
    requireAssetString(input.assetId, "assetId");
    requireAssetString(input.file, "file");
    requireAssetString(input.sha256, "sha256");
    if (!FIGURE_CLASSES.includes(input.figureClass)) {
      throw invalidAsset(`figureClass must be one of: ${FIGURE_CLASSES.join(", ")}`);
    }

    if (input.figureClass === "original_source_figure") {
      forbidFields(input, ["derivedFrom", "changes", "brief", "claimIds"]);
      requireAssetString(input.sourceId, "sourceId");
      requireAssetString(input.locator, "locator");
      if (!this.getSource(input.sourceId)) {
        throw invalidAsset(`original_source_figure '${input.assetId}' points at unknown source '${input.sourceId}'`);
      }
      return;
    }

    if (input.figureClass === "reconstructed_figure") {
      forbidFields(input, ["sourceId", "locator", "brief", "claimIds"]);
      requireAssetString(input.derivedFrom, "derivedFrom");
      requireAssetString(input.changes, "changes");
      const original = this.getAsset(input.derivedFrom);
      if (!original || original.figureClass !== "original_source_figure") {
        throw invalidAsset(
          `reconstructed_figure '${input.assetId}' must derive from an existing original_source_figure; ` +
            `'${input.derivedFrom}' is not one`,
        );
      }
      return;
    }

    forbidFields(input, ["sourceId", "locator", "derivedFrom", "changes"]);
    requireAssetString(input.brief, "brief");
    if (!Array.isArray(input.claimIds) || input.claimIds.length === 0) {
      throw invalidAsset(`ai_generated_figure '${input.assetId}' requires at least one claimId`);
    }
    for (const claimId of input.claimIds) {
      requireAssetString(claimId, "claimId");
    }
  }

  private assertCommonCriteria(claimId: string): void {
    const links = this.listClaimEvidence(claimId);
    const supports = links.filter((link) => link.relation === "supports");
    const sourceIds = [...new Set(supports.map((link) => link.sourceId))];

    if (supports.length < 2 || sourceIds.length < 2) {
      throw new EvidenceError(
        "support_not_common",
        "support status 'common' requires at least two supports links from two distinct, independent sources",
      );
    }
    if (links.some((link) => link.relation === "contradicts")) {
      throw new EvidenceError(
        "support_not_common",
        "support status 'common' is refused while an active contradicts link exists",
      );
    }

    const hashes = new Set<string>();
    for (const sourceId of sourceIds) {
      const source = this.getSource(sourceId);
      if (!source) {
        throw new EvidenceError("support_not_common", `source '${sourceId}' does not exist`);
      }
      if (source.lineage === "derivative" || source.lineage === "unknown") {
        throw new EvidenceError(
          "support_not_common",
          `support status 'common' requires independent sources; '${sourceId}' is ${source.lineage}`,
        );
      }
      if (source.lineage === "presumed_independent" && !source.lineageReason?.trim()) {
        throw new EvidenceError(
          "support_not_common",
          `support status 'common' requires a recorded reason for 'presumed_independent' source '${sourceId}'`,
        );
      }
      if (hashes.has(source.hash)) {
        throw new EvidenceError(
          "support_not_common",
          `support status 'common' requires independent sources; '${sourceId}' shares a hash with another supporting source`,
        );
      }
      hashes.add(source.hash);
    }
  }

  /** Metadata of one source, or null. */
  getSource(sourceId: string): SourceInput | null {
    const row = this.db
      .prepare(
        `SELECT source_id, hash, role, authority, lineage, lineage_reason, title, edition, pages, origin, language
         FROM sources WHERE source_id = ?`,
      )
      .get(sourceId);
    return row ? hydrateSource(row) : null;
  }

  /** Every source, ordered by id. */
  listSources(): SourceInput[] {
    return (
      this.db
        .prepare(
          `SELECT source_id, hash, role, authority, lineage, lineage_reason, title, edition, pages, origin, language
           FROM sources ORDER BY source_id`,
        )
        .all() as Row[]
    ).map(hydrateSource);
  }

  private requireSource(sourceId: string): void {
    if (!this.getSource(sourceId)) {
      throw new EvidenceError("unknown_source", `source '${sourceId}' does not exist`);
    }
  }
}

/** S-137 — the store's own checks; `src/state` cannot import the pure rules. */
function validateChapterList(chapters: readonly SourceChapter[], pageCount: number | undefined): void {
  let previousEnd = 0;
  chapters.forEach((chapter, index) => {
    if (!Number.isInteger(chapter.ord) || chapter.ord !== index + 1) {
      throw new EvidenceError("invalid_chapters", `chapter ${index + 1}: ord ${chapter.ord} is out of sequence`);
    }
    if (typeof chapter.title !== "string" || chapter.title.trim() === "") {
      throw new EvidenceError("invalid_chapters", `chapter ${index + 1}: title is empty`);
    }
    assertOneOf(chapter.origin, CHAPTER_ORIGINS, "origin");
    if (!Number.isInteger(chapter.startPage) || !Number.isInteger(chapter.endPage)) {
      throw new EvidenceError("invalid_chapters", `chapter ${index + 1}: pages must be integers`);
    }
    if (chapter.startPage < 1 || chapter.startPage > chapter.endPage) {
      throw new EvidenceError(
        "invalid_chapters",
        `chapter ${index + 1}: pages ${chapter.startPage}-${chapter.endPage} are not a valid range`,
      );
    }
    if (pageCount !== undefined && chapter.endPage > pageCount) {
      throw new EvidenceError(
        "invalid_chapters",
        `chapter ${index + 1}: end page ${chapter.endPage} is beyond the ${pageCount}-page document`,
      );
    }
    if (chapter.startPage <= previousEnd) {
      throw new EvidenceError(
        "invalid_chapters",
        `chapter ${index + 1}: starts on page ${chapter.startPage}, which overlaps the previous chapter (ends on page ${previousEnd})`,
      );
    }
    previousEnd = chapter.endPage;
  });
}

function hydrateReadingItem(row: Row): ReadingItem {
  const options = row["options_json"];
  const promptFigure = row["prompt_figure"];
  return {
    itemId: String(row["item_id"]),
    sourceId: String(row["source_id"]),
    chapterOrd: Number(row["chapter_ord"]),
    kind: String(row["kind"]) as ReadingItemKind,
    category: String(row["category"]) as ReadingItemCategory,
    prompt: String(row["prompt"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
    key: JSON.parse(String(row["key_json"])) as ReadingItemKey,
    citations: JSON.parse(String(row["citations_json"])) as ReadingCitation[],
    origin: String(row["origin"]),
    ...(typeof promptFigure !== "string" || promptFigure === "" ? {} : { promptFigure }),
    status: String(row["status"]) as ReadingItemStatus,
    createdAt: String(row["created_at"]),
  };
}

/** S-138 — the key must answer the same kind the item declares, in a type it can compare. */
function validateReadingKey(key: ReadingItemKey, kind: ReadingItemKind): void {
  if (typeof key !== "object" || key === null || Array.isArray(key)) {
    throw invalidReading("key must be an object");
  }
  if (key.kind !== kind) {
    throw invalidReading(`key.kind '${String(key.kind)}' does not match the item kind '${kind}'`);
  }
  if (key.accepted !== undefined) {
    if (!Array.isArray(key.accepted) || key.accepted.some((form) => typeof form !== "string" || form.trim() === "")) {
      throw invalidReading("key.accepted must be a non-empty string array when present");
    }
  }
  switch (kind) {
    case "multiple_choice":
    case "short":
      requireReadingString(key.answer as string, "key.answer");
      break;
    case "true_false":
      if (typeof key.answer !== "boolean") throw invalidReading("a true_false key needs a boolean answer");
      break;
    case "numeric":
      if (typeof key.answer !== "number" || !Number.isFinite(key.answer)) {
        throw invalidReading("a numeric key needs a finite number answer");
      }
      if (
        key.tolerance !== undefined &&
        (typeof key.tolerance !== "number" || !Number.isFinite(key.tolerance) || key.tolerance < 0)
      ) {
        throw invalidReading("key.tolerance must be a non-negative finite number when present");
      }
      break;
  }
}

function requireReadingString(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidReading(`${field} must be a non-empty string`);
  }
}

function invalidReading(message: string): EvidenceError {
  return new EvidenceError("invalid_reading_item", message);
}

function hydrateBlock(row: Row): EvidenceBlock {
  return {
    sourceId: String(row["source_id"]),
    blockId: String(row["block_id"]),
    locator: String(row["locator"]),
    verbatim: String(row["verbatim"]),
    extractionConfidence: String(row["extraction_confidence"]) as ExtractionConfidence,
  };
}

/** S-169 — the locator is JSON in the column and comes back as the value it was. */
function hydrateConceptRelation(row: Row): ConceptRelation {
  const quote = row["quote"];
  const locator = row["locator_json"];
  const sourceId = row["source_id"];
  return {
    relationId: String(row["relation_id"]),
    from: String(row["from_target"]),
    to: String(row["to_target"]),
    kind: String(row["kind"]) as ConceptRelationKind,
    justification: String(row["justification"]),
    ...(quote === null || quote === undefined ? {} : { quote: String(quote) }),
    ...(locator === null || locator === undefined ? {} : { locator: JSON.parse(String(locator)) as unknown }),
    ...(sourceId === null || sourceId === undefined ? {} : { sourceId: String(sourceId) }),
    status: String(row["status"]) as ConceptRelationStatus,
  };
}

function hydrateSourceCandidate(row: Row): SourceCandidate {
  const profileId = row["profile_id"];
  const author = row["author"];
  const locator = row["locator"];
  const url = row["url"];
  const decidedAt = row["decided_at"];
  return {
    candidateId: String(row["candidate_id"]),
    subject: String(row["subject"]),
    ...(profileId === null || profileId === undefined ? {} : { profileId: String(profileId) }),
    mode: String(row["mode"]) as SourceCandidateMode,
    title: String(row["title"]),
    ...(author === null || author === undefined ? {} : { author: String(author) }),
    ...(locator === null || locator === undefined ? {} : { locator: String(locator) }),
    ...(url === null || url === undefined ? {} : { url: String(url) }),
    status: String(row["status"]) as SourceCandidateStatus,
    createdAt: String(row["created_at"]),
    decidedAt: decidedAt === null || decidedAt === undefined ? null : String(decidedAt),
  };
}

function hydrateSource(row: Row): SourceInput {
  const lineageReason = row["lineage_reason"];
  const title = row["title"];
  const edition = row["edition"];
  const pages = row["pages"];
  const origin = row["origin"];
  const language = row["language"];
  return {
    sourceId: String(row["source_id"]),
    hash: String(row["hash"]),
    role: String(row["role"]) as SourceRole,
    authority: Number(row["authority"]),
    lineage: String(row["lineage"]) as SourceLineage,
    ...(lineageReason === null || lineageReason === undefined ? {} : { lineageReason: String(lineageReason) }),
    ...(title === null || title === undefined ? {} : { title: String(title) }),
    ...(edition === null || edition === undefined ? {} : { edition: String(edition) }),
    ...(pages === null || pages === undefined ? {} : { pages: Number(pages) }),
    ...(origin === null || origin === undefined ? {} : { origin: String(origin) }),
    ...(language === null || language === undefined ? {} : { language: String(language) as SourceLanguage }),
  };
}

function hydrateAsset(row: Row): FigureAsset {
  const sourceId = row["source_id"];
  const locator = row["locator"];
  const derivedFrom = row["derived_from"];
  const changes = row["changes"];
  const brief = row["brief"];
  const claimIds = row["claim_ids"];
  return {
    assetId: String(row["asset_id"]),
    figureClass: String(row["figure_class"]) as FigureClass,
    file: String(row["file"]),
    sha256: String(row["sha256"]),
    ...(sourceId === null || sourceId === undefined ? {} : { sourceId: String(sourceId) }),
    ...(locator === null || locator === undefined ? {} : { locator: String(locator) }),
    ...(derivedFrom === null || derivedFrom === undefined ? {} : { derivedFrom: String(derivedFrom) }),
    ...(changes === null || changes === undefined ? {} : { changes: String(changes) }),
    ...(brief === null || brief === undefined ? {} : { brief: String(brief) }),
    ...(claimIds === null || claimIds === undefined
      ? {}
      : { claimIds: JSON.parse(String(claimIds)) as readonly string[] }),
  };
}

function hydrateVideoSegment(row: Row): VideoSegment {
  return {
    segmentId: String(row["segment_id"]),
    url: String(row["url"]),
    startSec: Number(row["start_sec"]),
    endSec: Number(row["end_sec"]),
    title: String(row["title"]),
    provenance: String(row["provenance"]),
    targetIds: JSON.parse(String(row["target_ids_json"])) as string[],
    createdAt: String(row["created_at"]),
  };
}

function hydrateListeningSegment(row: Row): ListeningSegment {
  const level = row["level"];
  return {
    segmentId: String(row["segment_id"]),
    lang: String(row["lang"]),
    url: String(row["url"]),
    startSec: Number(row["start_s"]),
    endSec: Number(row["end_s"]),
    title: String(row["title"]),
    ...(level === null || level === undefined ? {} : { level: String(level) }),
    transcriptSourceId: String(row["transcript_source_id"]),
    createdAt: String(row["created_at"]),
  };
}

function hydrateListeningItem(row: Row): ListeningItem {
  const options = row["options_json"];
  return {
    itemId: String(row["item_id"]),
    segmentId: String(row["segment_id"]),
    prompt: String(row["prompt"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
  };
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.trim() !== "");
}

function validateListeningKey(key: ListeningKey): void {
  if (typeof key !== "object" || key === null || Array.isArray(key)) {
    throw new EvidenceError("invalid_listening_key", "key must be an object");
  }
  requireNonEmpty(key.answer, "key.answer");
  if (key.accepted !== undefined && !isNonEmptyStringArray(key.accepted)) {
    throw new EvidenceError("invalid_listening_key", "key.accepted must be a non-empty string array when present");
  }
}

/** Whitespace-normalized, so a transcript's line breaks do not lie about a quote. */
function normalizeQuote(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/** True when the quote is a verbatim substring of one transcript block. */
function quoteInTranscript(blocks: readonly EvidenceBlock[], quote: string): boolean {
  const wanted = normalizeQuote(quote);
  if (wanted === "") return false;
  return blocks.some((block) => normalizeQuote(block.verbatim).includes(wanted));
}

/**
 * S-158 — the store-backed resolver inside `src/state`, so the extension can
 * install it without copying SQL. `src/state` may import `src/core` only; the
 * pack's structural copy of this interface is checked by the pack's tests.
 */
export function listeningKeyResolver(store: {
  listeningKey(itemId: string): ListeningKeyRecord | null;
  listeningItem(itemId: string): ListeningItem | null;
  listeningItems(segmentId: string): ListeningItem[];
}): ListeningKeyResolver {
  return {
    key(itemId: string): ListeningKey | null {
      return store.listeningKey(itemId)?.key ?? null;
    },
    prompt(itemId: string): { text: string; options?: string[] } | null {
      const item = store.listeningItem(itemId);
      if (item === null) return null;
      return item.options === undefined ? { text: item.prompt } : { text: item.prompt, options: item.options };
    },
    pool(segmentId: string): readonly string[] {
      return store.listeningItems(segmentId).map((item) => item.itemId);
    },
  };
}

function hydrateExamRule(row: Row): ExamRuleRecord {
  const confirmedAt = row["confirmed_at"];
  return {
    profileId: String(row["profile_id"]),
    key: String(row["rule_key"]) as ExamRuleKey,
    value: JSON.parse(String(row["value_json"])) as unknown,
    origin: {
      kind: String(row["origin_kind"]),
      ref: String(row["origin_ref"]),
    } as RuleOrigin,
    status: String(row["status"]) as ExamRuleStatus,
    proposedAt: String(row["proposed_at"]),
    confirmedAt: confirmedAt === null || confirmedAt === undefined ? null : String(confirmedAt),
  };
}

function hydrateQuestionBank(row: Row): QuestionBankSummary {
  const board = row["board"];
  const year = row["year"];
  const notice = row["notice_json"];
  const profileId = row["profile_id"];
  return {
    bankId: String(row["bank_id"]),
    origin: String(row["origin"]) as QuestionBankOrigin,
    ...(board === null || board === undefined ? {} : { board: String(board) }),
    ...(year === null || year === undefined ? {} : { year: Number(year) }),
    ...(notice === null || notice === undefined ? {} : { notice: JSON.parse(String(notice)) as BankNotice }),
    questionCount: Number(row["question_count"]),
    ...(profileId === null || profileId === undefined ? {} : { profileId: String(profileId) }),
  };
}

function hydrateQuestion(row: Row): QuestionMeta {
  const options = row["options_json"];
  const rubricId = row["rubric_id"];
  const skills = row["skills_json"];
  return {
    questionId: String(row["question_id"]),
    bankId: String(row["bank_id"]),
    origin: String(row["origin"]) as QuestionBankOrigin,
    kind: String(row["kind"]) as QuestionKind,
    statement: String(row["statement"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
    ...(rubricId === null || rubricId === undefined ? {} : { rubricId: String(rubricId) }),
    ...(skills === null || skills === undefined ? {} : { skills: JSON.parse(String(skills)) as string[] }),
  };
}

function validateBankNotice(notice: BankNotice): BankNotice {
  requireBankString(notice.title, "notice.title");
  if (notice.sourceId !== undefined) requireBankString(notice.sourceId, "notice.sourceId");
  if (notice.rubricIds !== undefined) requireBankStringArray(notice.rubricIds, "notice.rubricIds");
  return {
    title: notice.title.trim(),
    ...(notice.sourceId === undefined ? {} : { sourceId: notice.sourceId.trim() }),
    ...(notice.rubricIds === undefined ? {} : { rubricIds: [...notice.rubricIds] }),
  };
}

function validateBankRubrics(
  rubrics: readonly Rubric[] | undefined,
  bankOrigin: QuestionBankOrigin,
  notice: BankNotice | undefined,
): Rubric[] {
  if (rubrics === undefined) return [];
  if (!Array.isArray(rubrics)) throw invalidRubric("rubrics must be an array when present");

  const validated: Rubric[] = [];
  const seen = new Set<string>();
  for (const rubric of rubrics) {
    const parsed = validateRubricValue(rubric);
    if (seen.has(parsed.rubricId)) {
      throw invalidRubric(`rubric '${parsed.rubricId}' appears twice in the same bank`);
    }
    seen.add(parsed.rubricId);
    if (parsed.official) {
      if (bankOrigin !== "official") {
        throw invalidRubric(
          `rubric '${parsed.rubricId}' is official inside an '${bankOrigin}' bank; ` +
            "an official rubric needs an official notice",
        );
      }
      if (!(notice?.rubricIds ?? []).includes(parsed.rubricId)) {
        throw invalidRubric(`rubric '${parsed.rubricId}' is official but notice.rubricIds does not name it`);
      }
    }
    validated.push(parsed);
  }
  return validated;
}

function validateRubricValue(rubric: Rubric): Rubric {
  try {
    return parseRubric(rubric);
  } catch (error) {
    throw invalidRubric(error instanceof Error ? error.message : String(error));
  }
}

function validateBankQuestion(question: BankQuestionInput, bankOrigin: QuestionBankOrigin, seen: Set<string>): void {
  requireBankString(question.questionId, "questions[].questionId");
  if (seen.has(question.questionId)) {
    throw invalidBank(`question '${question.questionId}' appears twice in the same bank`);
  }
  seen.add(question.questionId);

  requireBankString(question.statement, "questions[].statement");
  assertBankOneOf(question.kind, QUESTION_KINDS, "questions[].kind");

  if (question.options !== undefined) {
    requireBankStringArray(question.options, "questions[].options");
    if (question.kind === "multiple_choice" && question.options.length < 2) {
      throw invalidBank(`multiple_choice question '${question.questionId}' needs at least two options`);
    }
  } else if (question.kind === "multiple_choice") {
    throw invalidBank(`multiple_choice question '${question.questionId}' needs options`);
  }

  if (question.key !== undefined) requireBankString(question.key, "questions[].key");
  if ((question.kind === "multiple_choice" || question.kind === "short_answer") && question.key === undefined) {
    throw invalidBank(`${question.kind} question '${question.questionId}' needs a key`);
  }

  if (question.rubricId !== undefined) requireBankString(question.rubricId, "questions[].rubricId");
  if (question.kind === "discursive" && question.rubricId === undefined) {
    throw invalidBank(`discursive question '${question.questionId}' needs a rubricId`);
  }

  if (question.skills !== undefined) requireBankStringArray(question.skills, "questions[].skills");

  if (question.figures !== undefined) {
    if (!Array.isArray(question.figures)) {
      throw invalidBank(`question '${question.questionId}' figures must be an array when present`);
    }
    const assetIds = new Set<string>();
    question.figures.forEach((figure, index) => {
      requireBankString(figure.assetId, `questions[].figures[${index}].assetId`);
      if (assetIds.has(figure.assetId)) {
        throw invalidBank(`question '${question.questionId}' links figure '${figure.assetId}' more than once`);
      }
      assetIds.add(figure.assetId);
      if (figure.ord !== undefined && (!Number.isInteger(figure.ord) || figure.ord < 0)) {
        throw invalidBank(`questions[].figures[${index}].ord must be a non-negative integer when present`);
      }
      if (figure.caption !== undefined) requireBankString(figure.caption, `questions[].figures[${index}].caption`);
    });
  }

  if (question.origin !== undefined) {
    assertBankOneOf(question.origin, QUESTION_BANK_ORIGINS, "questions[].origin");
    if (question.origin !== bankOrigin) {
      throw invalidBank(
        bankOrigin === "official"
          ? `question '${question.questionId}' is marked '${question.origin}' inside an official bank`
          : `question '${question.questionId}' is marked '${question.origin}' inside an '${bankOrigin}' bank`,
      );
    }
  }
}

function requireBankString(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidBank(`${field} must be a non-empty string`);
  }
}

function requireBankStringArray(value: readonly string[], field: string): void {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "string" || item.trim() === "")
  ) {
    throw invalidBank(`${field} must be a non-empty array of non-empty strings`);
  }
}

function assertBankOneOf<T extends string>(value: T, allowed: readonly T[], field: string): void {
  if (!allowed.includes(value)) throw invalidBank(`${field} must be one of: ${allowed.join(", ")}`);
}

function invalidBank(message: string): EvidenceError {
  return new EvidenceError("invalid_bank", message);
}

function invalidRubric(message: string): EvidenceError {
  return new EvidenceError("invalid_rubric", message);
}

/** S-125 — the store refuses a profile the parser would have rejected. */
function validateProfile(profile: ExamProfile): void {
  requireBankString(profile.profileId, "profileId");
  requireBankString(profile.title, "title");
  requireBankString(profile.board, "board");
  if (!Number.isInteger(profile.year) || profile.year <= 0 || profile.year > 9999) {
    throw invalidProfile("year must be a positive integer");
  }
  if (profile.examDate !== undefined) requireBankString(profile.examDate, "examDate");
  if (!Number.isInteger(profile.durationMinutes) || profile.durationMinutes <= 0) {
    throw invalidProfile("durationMinutes must be a positive integer");
  }
  if (profile.optionsPerQuestion !== 4 && profile.optionsPerQuestion !== 5) {
    throw invalidProfile("optionsPerQuestion must be 4 or 5");
  }
  if (!Array.isArray(profile.sections) || profile.sections.length === 0) {
    throw invalidProfile("sections must be a non-empty array");
  }
  const seen = new Set<string>();
  for (const section of profile.sections) {
    requireBankString(section.id, "sections[].id");
    if (seen.has(section.id)) throw invalidProfile(`section '${section.id}' appears twice in the same profile`);
    seen.add(section.id);
    requireBankString(section.label, "sections[].label");
    assertProfileOneOf(section.kind, ["multiple_choice", "discursive"], "sections[].kind");
    if (!Number.isInteger(section.count) || section.count <= 0) {
      throw invalidProfile(`section '${section.id}' count must be a positive integer`);
    }
    if (section.skills !== undefined) requireBankStringArray(section.skills, "sections[].skills");
  }
  if (!Array.isArray(profile.knowledge)) throw invalidProfile("knowledge must be an array");
  const skills = new Set<string>();
  for (const item of profile.knowledge) {
    requireBankString(item.skill, "knowledge[].skill");
    if (skills.has(item.skill)) throw invalidProfile(`knowledge skill '${item.skill}' appears twice`);
    skills.add(item.skill);
    requireBankString(item.label, "knowledge[].label");
    if (item.description !== undefined) requireBankString(item.description, "knowledge[].description");
  }
  if (profile.scoringNotes !== undefined) requireBankString(profile.scoringNotes, "scoringNotes");
}

function assertProfileOneOf<T extends string>(value: T, allowed: readonly T[], field: string): void {
  if (!allowed.includes(value)) throw invalidProfile(`${field} must be one of: ${allowed.join(", ")}`);
}

function invalidProfile(message: string): EvidenceError {
  return new EvidenceError("invalid_profile", message);
}

function normalizeAnswer(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The option text a letter names (`B` → `options[1]`), or null. */
function optionText(options: readonly string[], value: string): string | null {
  const letter = value.trim().toUpperCase();
  if (letter.length !== 1) return null;
  const index = letter.charCodeAt(0) - "A".charCodeAt(0);
  return options[index] ?? null;
}

/** Exact text, or a multiple-choice letter against its option text. */
function answerMatches(
  kind: QuestionKind,
  options: readonly string[] | undefined,
  key: string,
  answer: string,
): boolean {
  const expected = normalizeAnswer(key);
  const given = normalizeAnswer(answer);
  if (expected === given) return true;
  if (kind !== "multiple_choice" || options === undefined) return false;

  const keyText = optionText(options, key);
  const answerText = optionText(options, answer);
  return (
    (keyText !== null && normalizeAnswer(keyText) === given) ||
    (answerText !== null && normalizeAnswer(answerText) === expected) ||
    (keyText !== null && answerText !== null && normalizeAnswer(keyText) === normalizeAnswer(answerText))
  );
}

function hydrateProposal(row: Row): ProposalRecord {
  const decidedAt = row["decided_at"];
  return {
    proposalId: String(row["proposal_id"]),
    sourceId: String(row["source_id"]),
    fromBlocks: JSON.parse(String(row["from_blocks_json"])) as string[],
    target: JSON.parse(String(row["payload_json"])) as Target,
    uncertainty: String(row["uncertainty"]) as ProposalUncertainty,
    rationale: String(row["rationale"]),
    status: String(row["status"]) as ProposalStatus,
    createdAt: String(row["created_at"]),
    decidedAt: decidedAt === null || decidedAt === undefined ? null : String(decidedAt),
    helperModel: String(row["helper_model"]),
  };
}

function blockPageOf(blockId: string, locator: string): number | null {
  const locatorPage = /^p\.?\s*(\d+)/iu.exec(locator.trim());
  if (locatorPage?.[1] !== undefined) {
    const page = Number(locatorPage[1]);
    return Number.isSafeInteger(page) && page > 0 ? page : null;
  }
  const idPage = /^p(\d+)(?:[-_.]|$)/iu.exec(blockId.trim());
  if (idPage?.[1] === undefined) return null;
  const page = Number(idPage[1]);
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

function requireNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new EvidenceError("invalid_input", `${field} must be a non-empty string`);
  }
}

/** A source material link must be `https:`; a malformed URL is refused too. */
function requireHttpsUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new EvidenceError("invalid_video_segment", `url '${value}' is not a valid URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new EvidenceError("invalid_video_segment", "a video segment url must use https:");
  }
}

/** Whole seconds, `0 ≤ start < end`. */
function requireInterval(startSec: number, endSec: number): void {
  if (!Number.isInteger(startSec) || !Number.isInteger(endSec) || startSec < 0 || endSec <= startSec) {
    throw new EvidenceError("invalid_video_segment", "the interval must be whole seconds with 0 ≤ start < end");
  }
}

function validateSynthesisStatements(statements: readonly SynthesisStatement[]): readonly SynthesisStatement[] {
  if (!Array.isArray(statements) || statements.length === 0) {
    throw new EvidenceError("invalid_synthesis", "a synthesis needs at least one statement");
  }
  const claimIds = new Set<string>();
  for (const statement of statements) {
    requireNonEmpty(statement.claimId, "statements[].claimId");
    requireNonEmpty(statement.text, "statements[].text");
    if (claimIds.has(statement.claimId)) {
      throw new EvidenceError(
        "invalid_synthesis",
        `claim '${statement.claimId}' states more than one statement in the same draft`,
      );
    }
    claimIds.add(statement.claimId);
    if (!Array.isArray(statement.evidence) || statement.evidence.length === 0) {
      throw new EvidenceError("invalid_synthesis", `statement '${statement.claimId}' cites no evidence`);
    }
    for (const pair of statement.evidence) {
      requireNonEmpty(pair.sourceId, "statements[].evidence[].sourceId");
      requireNonEmpty(pair.blockId, "statements[].evidence[].blockId");
      assertOneOf(pair.relation, SYNTHESIS_EVIDENCE_RELATIONS, "statements[].evidence[].relation");
    }
  }
  return statements;
}

function assertOneOf<T extends string>(value: T, allowed: readonly T[], field: string): void {
  if (!allowed.includes(value)) {
    throw new EvidenceError("invalid_input", `${field} must be one of: ${allowed.join(", ")}`);
  }
}

function invalidAsset(message: string): EvidenceError {
  return new EvidenceError("invalid_asset", message);
}

function requireAssetString(value: string | undefined, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidAsset(`${field} must be a non-empty string`);
  }
}

/** Presence matters: an empty optional field is still a rule violation. */
function forbidFields(input: FigureAssetInput, fields: readonly (keyof FigureAssetInput)[]): void {
  const present = fields.filter((field) => input[field] !== undefined);
  if (present.length > 0) {
    throw invalidAsset(`${input.figureClass} cannot carry ${present.join(", ")}`);
  }
}
