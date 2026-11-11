/**
 * Derived practice (S-06).
 *
 * A derived practice is a new item generated from an approved original target:
 * it has its own identity and public parameters, and it records lineage to the
 * target it came from. It is never a renamed copy of the original passage.
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */
import type { Retention, SlotKind, Target } from "../core/types.ts";

export interface DerivedPracticeParams {
  /** Stable identity of the derived practice; also used as its targetId. */
  itemId: string;
  /** Learner-facing statement; defaults to the original statement. */
  statement?: string;
  /** Public parameters of the new item. When omitted, the remaining keys are used. */
  publicParameters?: Readonly<Record<string, unknown>>;
  /** Cues hints must not reveal; defaults to the original's cues. */
  hiddenCues?: readonly string[];
  /** Domain parameters may also be passed directly (e.g. `addends`). */
  [parameter: string]: unknown;
}

export interface DerivedTarget extends Target {
  readonly itemId: string;
  readonly lineage: { readonly from: string };
}

export function derivePractice(
  original: Target,
  params: DerivedPracticeParams,
  retention: Retention,
): DerivedTarget {
  const itemId = params.itemId;
  if (typeof itemId !== "string" || itemId.trim() === "") {
    throw new Error("derivePractice: itemId must be a non-empty string");
  }
  if (itemId === original.targetId) {
    throw new Error("derivePractice: itemId must differ from the original targetId");
  }

  const statement = params.statement ?? original.statement;
  if (typeof statement !== "string" || statement.trim() === "") {
    throw new Error("derivePractice: statement must be a non-empty string");
  }

  const hiddenCues = params.hiddenCues ?? original.hiddenCues;
  if (!Array.isArray(hiddenCues) || hiddenCues.some((cue) => typeof cue !== "string")) {
    throw new Error("derivePractice: hiddenCues must be an array of strings");
  }

  return {
    ...original,
    targetId: itemId,
    statement,
    retention,
    requiredSlots: slotsForRetention(retention),
    hiddenCues,
    publicParameters: publicParametersFrom(params),
    itemId,
    lineage: { from: original.targetId },
  };
}

/**
 * The pack owns the retention → slots rule. `src/ingestion` cannot import
 * `src/packs`, so the same narrow rule is repeated here rather than storing a
 * stale `requiredSlots` from the parent target.
 */
function slotsForRetention(retention: Retention): readonly SlotKind[] {
  switch (retention) {
    case "descartar":
      return [];
    case "consultar":
      return ["closed_production"];
    case "fluente":
      return ["closed_production", "new_item_execution", "later_retrieval"];
  }
}

function publicParametersFrom(params: DerivedPracticeParams): Readonly<Record<string, unknown>> {
  const explicit = params.publicParameters;
  if (explicit !== undefined) {
    if (!isRecord(explicit)) throw new Error("derivePractice: publicParameters must be an object");
    return explicit;
  }
  const {
    itemId: _itemId,
    statement: _statement,
    publicParameters: _publicParameters,
    hiddenCues: _hiddenCues,
    ...parameters
  } = params;
  return parameters;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
