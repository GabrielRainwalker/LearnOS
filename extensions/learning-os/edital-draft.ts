/**
 * S-166 — pure draft assembly for `/concurso from-edital`.
 *
 * A long edital is read in chunks. Each chunk proposes profile fields and
 * knowledge objects; an object only survives when its quote appears verbatim
 * on the page it names (invariant 8, the ADR-016 check). This module merges the
 * chunks and validates quotes, without I/O: the orchestration in `bank-build`
 * does the calls and writes the draft next to the PDF.
 */
import type { ExamProfile } from "../../src/core/exam.ts";
import { normalizeReadingQuote } from "../../src/ingestion/reading-items.ts";

/** One object the edital names, with the verbatim line and page that support it. */
export interface DraftObject {
  skill: string;
  label: string;
  description?: string;
  quote: string;
  page: number;
}

/** One chunk's proposal: the profile fields it could read and its objects. */
export interface DraftChunk {
  objects: DraftObject[];
  fields: Partial<ExamProfile>;
}

/** The merged proposal; a conflicted field is absent and named in `conflicts`. */
export interface MergedDraft {
  objects: DraftObject[];
  fields: Partial<ExamProfile>;
  conflicts: string[];
}

/**
 * S-166 — merges the per-chunk proposals. Objects are merged by `skill`, the
 * first proposal winning. A field two chunks disagree on is removed from the
 * result and listed under `conflicts`, so the learner fills it instead of the
 * harness silently picking one.
 */
export function mergeEditalChunks(chunks: readonly DraftChunk[]): MergedDraft {
  const objects: DraftObject[] = [];
  const seenSkills = new Set<string>();
  const values = new Map<string, unknown>();
  const conflicted = new Set<string>();
  const conflicts: string[] = [];

  for (const chunk of chunks) {
    for (const object of chunk.objects) {
      if (seenSkills.has(object.skill)) continue;
      seenSkills.add(object.skill);
      objects.push(copyObject(object));
    }

    for (const [key, value] of Object.entries(chunk.fields) as [keyof ExamProfile, unknown][]) {
      if (value === undefined || conflicted.has(key)) continue;
      if (!values.has(key)) {
        values.set(key, value);
        continue;
      }
      if (sameValue(values.get(key), value)) continue;
      values.delete(key);
      conflicted.add(key);
      conflicts.push(key);
    }
  }

  return { objects, fields: Object.fromEntries(values) as Partial<ExamProfile>, conflicts };
}

/**
 * S-166 — keeps the objects whose quote is verbatim on their page and lists the
 * rest. Matching is whitespace- and hyphenation-tolerant, on top of the S-138
 * quote normalization, because a PDF breaks words across lines.
 */
export function validateQuotes(
  objects: readonly DraftObject[],
  pages: ReadonlyMap<number, string>,
): { kept: DraftObject[]; dropped: DraftObject[] } {
  const kept: DraftObject[] = [];
  const dropped: DraftObject[] = [];
  for (const object of objects) {
    const text = pages.get(object.page);
    if (text !== undefined && pageContainsQuote(text, object.quote)) kept.push(copyObject(object));
    else dropped.push(copyObject(object));
  }
  return { kept, dropped };
}

/** True when `quote` appears in `page`, tolerating PDF whitespace and hyphenation. */
export function pageContainsQuote(page: string, quote: string): boolean {
  const needle = normalizeReadingQuote(quote);
  if (needle === "") return false;
  if (normalizeReadingQuote(page).includes(needle)) return true;
  return dehyphenate(page).includes(dehyphenate(quote));
}

/** NFKC, soft hyphens removed, a line-break hyphen joined, whitespace collapsed. */
function dehyphenate(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u00ad/gu, "")
    .replace(/(\p{Ll})-\s+(\p{Ll})/gu, "$1$2")
    .replace(/\s+/gu, " ")
    .trim();
}

function copyObject(object: DraftObject): DraftObject {
  return {
    skill: object.skill,
    label: object.label,
    quote: object.quote,
    page: object.page,
    ...(object.description === undefined ? {} : { description: object.description }),
  };
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => sameValue(value, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => key in right && sameValue(left[key], right[key]));
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
