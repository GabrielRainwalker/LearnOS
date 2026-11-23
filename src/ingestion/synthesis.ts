/**
 * S-87 — synthesis versions, pure side.
 *
 * A synthesis is a short text about one target, stored as immutable, numbered
 * versions. The rows and their rules live in `src/state/evidence-store.ts`;
 * this module is the narrow surface the synthesis helper (S-88) and the review
 * command (S-89) read, without reaching into the store module for a type.
 *
 * The record types are defined next to the store because `src/state` imports
 * `src/core` only (AGENTS.md); they are re-exported here so `src/ingestion`
 * callers have one synthesis module. Nothing here writes the store.
 */
import type { SynthesisStatement } from "../state/evidence-store.ts";

export type {
  SynthesisEvidenceRef,
  SynthesisEvidenceRelation,
  SynthesisStatement,
  SynthesisStatementStatus,
  SynthesisStatus,
  SynthesisVersion,
} from "../state/evidence-store.ts";
export {
  FLAGGED_SUPPORT_STATUSES,
  isFlaggedSupportStatus,
  SYNTHESIS_STATUSES,
} from "../state/evidence-store.ts";

/** Distinct source ids a version rests on, in first-seen order. */
export function synthesisSourceIds(statements: readonly SynthesisStatement[]): string[] {
  const seen = new Set<string>();
  for (const statement of statements) {
    for (const pair of statement.evidence) seen.add(pair.sourceId);
  }
  return [...seen];
}
