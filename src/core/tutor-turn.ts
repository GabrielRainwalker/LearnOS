/**
 * Validation of the TutorTurn object and of the single-instruction rule.
 *
 * Dependency-free on purpose: the Pi extension wraps the same checks with a
 * TypeBox schema for the tool parameters, but the authority lives here.
 */
import {
  ACTION_KINDS,
  type ActionKind,
  DIAGNOSES,
  type Diagnosis,
  HINT_LEVELS,
  type HintLevel,
  type Phase,
  type SourceVisibility,
  type TutorTurn,
} from "./types.ts";

const PHASES: readonly Phase[] = [
  "Target",
  "Input",
  "ClosedAttempt",
  "Diagnose",
  "Intervene",
  "Vary",
  "ModelSelect",
  "Gate",
  "Schedule",
  "Advance",
  "Prerequisite",
];

export type TurnValidation = { ok: true; turn: TutorTurnWithStimulus } | { ok: false; errors: readonly string[] };

/**
 * S-136 — a `TutorTurn` may name the one approved stimulus figure the current
 * item needs (ADR-014 §4). The field lives outside `TutorTurn` itself (the
 * harness keeps that interface minimal) but is part of a validated turn.
 */
export interface TutorTurnWithStimulus extends TutorTurn {
  stimulusFigureId?: string;
}

/** Actions that put an item in front of the learner; only they may name a figure. */
const ITEM_POSING_ACTIONS: readonly ActionKind[] = ["attempt", "retry", "hint", "vary", "select_model"];

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Structural validation. Does not know the current phase; see policy.ts for that. */
export function validateTutorTurn(raw: unknown): TurnValidation {
  const errors: string[] = [];
  if (!isRecord(raw)) return { ok: false, errors: ["turn must be an object"] };

  const phase = raw["phase"];
  if (!PHASES.includes(phase as Phase)) errors.push(`phase must be one of ${PHASES.join("|")}`);

  const actionKind = raw["actionKind"];
  if (!ACTION_KINDS.includes(actionKind as ActionKind))
    errors.push(`actionKind must be one of ${ACTION_KINDS.join("|")}`);

  const instruction = raw["instruction"];
  if (typeof instruction !== "string" || instruction.trim().length === 0)
    errors.push("instruction must be a non-empty string");

  const sourceVisibility = raw["sourceVisibility"];
  if (sourceVisibility !== "visible" && sourceVisibility !== "hidden")
    errors.push("sourceVisibility must be visible|hidden");

  const hintLevel = raw["hintLevel"];
  if (!HINT_LEVELS.includes(hintLevel as HintLevel)) errors.push(`hintLevel must be one of ${HINT_LEVELS.join("|")}`);

  const diagnosis = raw["diagnosis"];
  if (!(diagnosis === null || diagnosis === undefined || DIAGNOSES.includes(diagnosis as Diagnosis)))
    errors.push(`diagnosis must be null or one of ${DIAGNOSES.join("|")}`);

  // S-136: a turn may name one approved stimulus figure, but only while it
  // poses an item. Approval and source are checked at the runtime boundary,
  // where the evidence store lives (see `stimulusFigureRefusal`).
  const stimulusFigureId = raw["stimulusFigureId"];
  if (stimulusFigureId !== undefined) {
    if (typeof stimulusFigureId !== "string" || stimulusFigureId.trim().length === 0) {
      errors.push("stimulusFigureId must be a non-empty string");
    } else if (!ITEM_POSING_ACTIONS.includes(actionKind as ActionKind)) {
      errors.push("stimulusFigureId is only allowed on a turn that poses an item");
    }
  }

  // No mastery fields exist on the schema. Their presence is a violation, not a feature.
  for (const forbidden of ["fluent", "mastery", "isTrue", "is_true", "score", "instructions"]) {
    if (forbidden in raw) errors.push(`field '${forbidden}' is not part of TutorTurn`);
  }

  if (actionKind === "hint" && !DIAGNOSES.includes(diagnosis as Diagnosis)) errors.push("hint requires a diagnosis");
  if (actionKind === "hint" && hintLevel === "none") errors.push("hint requires hintLevel H0..H4 or reveal");
  if (actionKind === "retry" && hintLevel !== "none" && hintLevel !== "H0")
    errors.push("content that teaches is a hint: use actionKind 'hint' with that level");

  if (typeof instruction === "string" && !isSingleInstruction(instruction))
    errors.push("instruction contains more than one order");

  if (errors.length > 0) return { ok: false, errors };

  const turn: TutorTurnWithStimulus = {
    phase: phase as Phase,
    actionKind: actionKind as ActionKind,
    instruction: (instruction as string).trim(),
    sourceVisibility: sourceVisibility as SourceVisibility,
    hintLevel: hintLevel as HintLevel,
    diagnosis: (diagnosis ?? null) as Diagnosis | null,
  };
  if (typeof raw["internalNotes"] === "string") turn.internalNotes = raw["internalNotes"];
  if (typeof stimulusFigureId === "string") turn.stimulusFigureId = stimulusFigureId.trim();
  return { ok: true, turn };
}

/**
 * S-136 — the approval check for `stimulusFigureId`. Pure: the runtime reads
 * the evidence store and passes the three facts. The figure must be approved by
 * the learner and come from a source the exercise names (`Target.sourceIds`).
 * Returns the log token `stimulus_not_approved` on refusal, or null when the
 * figure may accompany the item.
 */
export interface StimulusFigureFacts {
  stimulusFigureId: string;
  /** `EvidenceStore.isApprovedStimulus(stimulusFigureId)`. */
  approved: boolean;
  /** `EvidenceStore.sourceOfAsset(stimulusFigureId)`. */
  figureSourceId: string | null;
  /** `Target.sourceIds`, empty when the exercise names no source. */
  exerciseSourceIds: readonly string[];
}

export function stimulusFigureRefusal(facts: StimulusFigureFacts): "stimulus_not_approved" | null {
  if (!facts.approved) return "stimulus_not_approved";
  if (facts.figureSourceId === null) return "stimulus_not_approved";
  if (!facts.exerciseSourceIds.includes(facts.figureSourceId)) return "stimulus_not_approved";
  return null;
}

/**
 * Single-order filter (harness-specification.md, "Uma ação por turno", step 2).
 *
 * Conservative on purpose: rejects numbered/bulleted task lists and the explicit
 * "do X and then do Y" shape. Prose like "lembre que ..." is not an order.
 * The enum `actionKind` is the primary guard; this is the secondary one.
 */
export function isSingleInstruction(text: string): boolean {
  const t = text.trim();
  // Numbered or bulleted list with 2+ items.
  const listItems = t.split(/\r?\n/).filter((l) => /^\s*(\d+[.)]|[-*•])\s+\S/.test(l));
  if (listItems.length >= 2) return false;
  // Explicit sequencing of two orders, in any sentence.
  if (/\b(e depois|em seguida|e então|and then|after that)\b/i.test(t)) return false;
  // Weak sequencing only counts across two or more sentences.
  const sentences = t.split(/[.;!?]\s+/).filter((s) => s.trim().length > 0);
  if (sentences.length >= 2 && /\b(depois|então|then)\b/i.test(t)) return false;
  // "Leia X e resolva Y" — two action verbs joined by "e"/"and" in one sentence.
  const verb =
    "leia|ler|releia|reler|reveja|resolva|calcule|explique|reconstrua|derive|implemente|preveja|critique|feche|abra|tente|refaça|repita|compare|desenhe|escreva|volte|read|reread|solve|compute|explain|derive|implement|predict|critique|close|open|try|redo|repeat|compare|draw|write";
  const twoImperatives = new RegExp(`\\b(${verb})\\b[^.;]*\\b(e|and)\\b\\s+(${verb})\\b`, "i");
  if (twoImperatives.test(t)) return false;
  return true;
}

/** Text that narrates mastery is ignored for state, but it is logged as a violation. */
export function narratesMastery(text: string): boolean {
  return /\b(marc[oa]\s+como\s+fluente|fluente\b|dominou|masteria|mastered|fluent\b|slot\s+preenchido)\b/i.test(text);
}

/**
 * Text and cue are compared after: NFKC (so ² → 2), lower case, "^2" → "2",
 * "sin" → "sen", and removing whitespace and the multiplication signs · * ×.
 *
 * NFKC runs before the "^2" mapping: it turns `²` into `2`, so a cue written
 * with `²` and a text written with `^2` must both end up as the same `2`.
 */
export function normalizeForCues(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\^2/g, "2")
    .replace(/sin/g, "sen")
    .replace(/[·*×]/g, "")
    .replace(/\s+/g, "");
}

export function leaksHiddenCue(text: string, hiddenCues: readonly string[]): string | null {
  const normalized = normalizeForCues(text);
  for (const cue of hiddenCues) {
    const needle = normalizeForCues(cue);
    if (needle.length > 0 && normalized.includes(needle)) return cue;
  }
  return null;
}
