/**
 * Hand-written source corpus loader (S-04).
 *
 * One source is a directory `data/sources/<sourceId>/blocks.json`. The file
 * carries the Source metadata and an ordered list of verbatim blocks with their
 * locators. It is loaded into the evidence store as-is: no PDF parsing, no
 * rewriting, no synthesis.
 *
 * Schema of blocks.json:
 * {
 *   "source": { "sourceId", "hash", "role", "authority", "lineage", "lineageReason"?,
 *               "title"?, "edition"?, "pages"?, "origin"? },
 *   "blocks": [{ "blockId", "locator", "verbatim", "extractionConfidence" }]
 * }
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  type EvidenceBlock,
  type EvidenceBlockInput,
  EvidenceError,
  type ExtractionConfidence,
  type SourceInput,
  type SourceLineage,
  type SourceRole,
  type SqliteEvidenceStore,
} from "../state/evidence-store.ts";

export interface SourceCorpus {
  source: SourceInput;
  blocks: EvidenceBlockInput[];
}

const ROLES: readonly SourceRole[] = ["primary", "secondary", "exercise", "notes"];
const LINEAGES: readonly SourceLineage[] = ["independent", "derivative", "unknown", "presumed_independent"];
const CONFIDENCES: readonly ExtractionConfidence[] = ["high", "medium", "low", "failed"];

/** `LEARNING_OS_DATA_DIR/sources` when configured, otherwise `data/sources`. */
export function defaultSourcesDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env["LEARNING_OS_DATA_DIR"]?.trim();
  return configured ? join(configured, "sources") : join("data", "sources");
}

export function loadSourceCorpus(sourceId: string, sourcesDir: string = defaultSourcesDir()): SourceCorpus {
  const path = resolve(sourcesDir, sourceId, "blocks.json");
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new EvidenceError("invalid_corpus", `${path}: expected a JSON object`);

  const source = parseSource(parsed["source"], path);
  if (source.sourceId !== sourceId) {
    throw new EvidenceError(
      "invalid_corpus",
      `${path}: source.sourceId '${source.sourceId}' does not match directory '${sourceId}'`,
    );
  }

  const rawBlocks = parsed["blocks"];
  if (!Array.isArray(rawBlocks)) throw new EvidenceError("invalid_corpus", `${path}: blocks must be an array`);
  const blocks = rawBlocks.map((block, index) => parseBlock(block, `${path}: blocks[${index}]`));

  const seen = new Set<string>();
  for (const block of blocks) {
    if (seen.has(block.blockId)) {
      throw new EvidenceError("invalid_corpus", `${path}: duplicate blockId '${block.blockId}'`);
    }
    seen.add(block.blockId);
  }

  return { source, blocks };
}

/** Reads the corpus and returns Evidence rows tagged with their sourceId. */
export function loadSourceBlocks(sourceId: string, sourcesDir: string = defaultSourcesDir()): EvidenceBlock[] {
  const corpus = loadSourceCorpus(sourceId, sourcesDir);
  return corpus.blocks.map((block) => ({ sourceId: corpus.source.sourceId, ...block }));
}

/** Idempotent batch step: loads `blocks.json` and writes Source + Evidence rows. */
export function ingestSourceCorpus(
  store: SqliteEvidenceStore,
  sourceId: string,
  sourcesDir: string = defaultSourcesDir(),
): SourceCorpus {
  const corpus = loadSourceCorpus(sourceId, sourcesDir);
  store.addSource(corpus.source);
  store.addBlocks(corpus.source.sourceId, corpus.blocks);
  return corpus;
}

function parseSource(value: unknown, where: string): SourceInput {
  if (!isRecord(value)) throw new EvidenceError("invalid_corpus", `${where}: source must be an object`);
  const sourceId = requiredString(value["sourceId"], `${where}: source.sourceId`);
  const hash = requiredString(value["hash"], `${where}: source.hash`);
  const role = oneOf(value["role"], ROLES, `${where}: source.role`);
  const lineage = oneOf(value["lineage"], LINEAGES, `${where}: source.lineage`);
  const authority = value["authority"];
  if (typeof authority !== "number" || !Number.isInteger(authority) || authority < 0) {
    throw new EvidenceError("invalid_corpus", `${where}: source.authority must be a non-negative integer`);
  }
  const lineageReason = value["lineageReason"];
  if (lineageReason !== undefined && typeof lineageReason !== "string") {
    throw new EvidenceError("invalid_corpus", `${where}: source.lineageReason must be a string`);
  }
  if (lineage === "presumed_independent" && !lineageReason?.trim()) {
    throw new EvidenceError(
      "invalid_corpus",
      `${where}: source.lineage 'presumed_independent' requires source.lineageReason`,
    );
  }
  const title = optionalString(value["title"], `${where}: source.title`);
  const edition = optionalString(value["edition"], `${where}: source.edition`);
  const origin = optionalString(value["origin"], `${where}: source.origin`);
  const pages = optionalPages(value["pages"], `${where}: source.pages`);
  return {
    sourceId,
    hash,
    role,
    authority,
    lineage,
    ...(lineageReason ? { lineageReason } : {}),
    ...(title === undefined ? {} : { title }),
    ...(edition === undefined ? {} : { edition }),
    ...(origin === undefined ? {} : { origin }),
    ...(pages === undefined ? {} : { pages }),
  };
}

function parseBlock(value: unknown, where: string): EvidenceBlockInput {
  if (!isRecord(value)) throw new EvidenceError("invalid_corpus", `${where}: block must be an object`);
  return {
    blockId: requiredString(value["blockId"], `${where}.blockId`),
    locator: requiredString(value["locator"], `${where}.locator`),
    verbatim: requiredString(value["verbatim"], `${where}.verbatim`),
    extractionConfidence: oneOf(value["extractionConfidence"], CONFIDENCES, `${where}.extractionConfidence`),
  };
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new EvidenceError("invalid_corpus", `${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new EvidenceError("invalid_corpus", `${field} must be a non-empty string when present`);
  }
  return value;
}

function optionalPages(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new EvidenceError("invalid_corpus", `${field} must be a non-negative integer when present`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new EvidenceError("invalid_corpus", `${field} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
