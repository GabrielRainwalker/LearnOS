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
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { openDatabase, withTransaction } from "./db.ts";

type Row = Record<string, SQLOutputValue>;

/** Confidence of the extraction, never of the proposition. */
export type ExtractionConfidence = "high" | "medium" | "low" | "failed";

export type SourceRole = "primary" | "secondary" | "exercise" | "notes";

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
}

export interface EvidenceBlock {
  sourceId: string;
  blockId: string;
  locator: string;
  verbatim: string;
  extractionConfidence: ExtractionConfidence;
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

    this.db
      .prepare(
        `INSERT INTO sources (source_id, hash, role, authority, lineage, lineage_reason, title, edition, pages, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id) DO UPDATE SET
           hash = excluded.hash,
           role = excluded.role,
           authority = excluded.authority,
           lineage = excluded.lineage,
           lineage_reason = excluded.lineage_reason,
           title = excluded.title,
           edition = excluded.edition,
           pages = excluded.pages,
           origin = excluded.origin`,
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
      );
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

  close(): void {
    this.db.close();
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
        `SELECT source_id, hash, role, authority, lineage, lineage_reason, title, edition, pages, origin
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
          `SELECT source_id, hash, role, authority, lineage, lineage_reason, title, edition, pages, origin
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

function hydrateBlock(row: Row): EvidenceBlock {
  return {
    sourceId: String(row["source_id"]),
    blockId: String(row["block_id"]),
    locator: String(row["locator"]),
    verbatim: String(row["verbatim"]),
    extractionConfidence: String(row["extraction_confidence"]) as ExtractionConfidence,
  };
}

function hydrateSource(row: Row): SourceInput {
  const lineageReason = row["lineage_reason"];
  const title = row["title"];
  const edition = row["edition"];
  const pages = row["pages"];
  const origin = row["origin"];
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
  };
}

function requireNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new EvidenceError("invalid_input", `${field} must be a non-empty string`);
  }
}

function assertOneOf<T extends string>(value: T, allowed: readonly T[], field: string): void {
  if (!allowed.includes(value)) {
    throw new EvidenceError("invalid_input", `${field} must be one of: ${allowed.join(", ")}`);
  }
}
