/**
 * Deterministic policy: what the harness refuses, which phase each action
 * belongs to, which hint levels still count as unaided, and the slot rules.
 *
 * Pure functions over ExerciseState. No I/O.
 */
import type {
  ActionKind,
  Attempt,
  ExerciseState,
  HintLevel,
  Phase,
  Retention,
  SessionMode,
  SlotKind,
  SourceVisibility,
  Target,
  TutorTurn,
} from "./types.ts";

/** An exercise with no activity for longer than this is suspended (ADR-021 §2). */
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

/** Phases in which the source view is visible to the learner (and to the model). */
export function visibilityForPhase(phase: Phase): SourceVisibility {
  switch (phase) {
    case "Target":
    case "Input":
    case "Prerequisite":
    case "Advance":
      return "visible";
    default:
      return "hidden";
  }
}

/**
 * What `figureVisible` needs: the phase rule, the current question and the
 * figures linked to it (ADR-014 §2). `approvedStimulus` is S-136: the learner
 * approved *this* asset as a stimulus (ADR-014 §4).
 */
export interface FigureVisibilityInput {
  phase: Phase;
  mode: SessionMode;
  assetId: string;
  /** The question in front of the learner, or null outside a running simulation. */
  currentQuestionId: string | null;
  /** Figures linked to `currentQuestionId`, in display order. */
  questionFigureIds: readonly string[];
  /** S-136: the learner approved this figure as a stimulus. */
  approvedStimulus: boolean;
  /**
   * S-196: the figure the current reading item's own prompt names, with the
   * source and chapter range it must belong to. Resolved from the stores, so a
   * request never chooses it.
   */
  promptFigure?: PromptFigureVisibility | null;
  /** S-196: the asset's own source, read from the store. */
  assetSourceId?: string | null;
  /** S-196: the asset's own page, read from its locator. */
  assetPage?: number | null;
}

/** S-196 — the reading item's `promptFigure` plus the chapter it must sit in. */
export interface PromptFigureVisibility {
  assetId: string;
  sourceId: string;
  startPage: number;
  endPage: number;
}

/**
 * Whether `/figure` (and, from S-133/S-134, the web route) may hand the asset
 * to the learner.
 *
 * Outside the closed phases of a simulation this is exactly `visibilityForPhase`
 * (invariant 3). With a simulation active and the phase rule hiding the source,
 * only the figures linked to the question in front of the learner are visible;
 * a figure of another question of the same bank stays hidden (ADR-014 §2). The
 * source text itself is never affected.
 *
 * S-136 adds one exception for a book exercise: while the phase hides the
 * source, the figure the current item names stays visible when the learner
 * approved it as a stimulus (ADR-014 §4). The figure must be both approved and
 * named by the current item; an approved figure of another item stays hidden,
 * exactly like every unapproved one.
 *
 * S-196 adds a second exception for a reading item: while the source is hidden,
 * the figure its own prompt names stays visible, but only while that item is in
 * front of the learner and only for the same source and chapter. Every other
 * figure of the book remains hidden (invariant 3).
 */
export function figureVisible(input: FigureVisibilityInput): boolean {
  const phaseVisible = visibilityForPhase(input.phase) === "visible";
  // A running simulation hands out only the figures of the question in front of
  // the learner (ADR-014 §2). After submission the caller passes no current
  // question and the phase rule decides again.
  if (input.mode === "exam_simulation" && input.currentQuestionId !== null) {
    return input.questionFigureIds.includes(input.assetId);
  }
  // S-136: the approved stimulus figure named by the current item is part of
  // the question, so the closed phase doesn't hide it.
  if (!phaseVisible && input.approvedStimulus && input.questionFigureIds.includes(input.assetId)) {
    return true;
  }
  // S-196: the current reading item's own prompt figure is part of the question.
  if (!phaseVisible && promptFigureVisible(input)) return true;
  return phaseVisible;
}

/** S-196 — the asset is exactly the current reading item's promptFigure. */
function promptFigureVisible(input: FigureVisibilityInput): boolean {
  const prompt = input.promptFigure;
  if (prompt === undefined || prompt === null) return false;
  if (prompt.assetId !== input.assetId) return false;
  if (input.assetSourceId === undefined || input.assetSourceId !== prompt.sourceId) return false;
  if (input.assetPage === undefined || input.assetPage === null) return false;
  return input.assetPage >= prompt.startPage && input.assetPage <= prompt.endPage;
}

/** Phases in which a learner message is a production and may become an attempt. */
export const PRODUCTION_PHASES: readonly Phase[] = ["ClosedAttempt", "Intervene", "Vary", "ModelSelect"];

export function isProductionPhase(phase: Phase): boolean {
  return PRODUCTION_PHASES.includes(phase);
}

/**
 * S-231 — resuming a suspended exercise while an attempt is open taints the
 * current item: the learner could have read the source while the exercise was
 * detached, so that item can no longer fill a slot (invariant 1). An open or
 * visible-source phase resumes clean.
 */
export function suspensionTaint(
  state: Pick<ExerciseState, "phase" | "sourceVisibility"> & { suspendedAt?: string | null },
): boolean {
  if (state.suspendedAt === undefined || state.suspendedAt === null) return false;
  return state.sourceVisibility === "hidden" && isProductionPhase(state.phase);
}

/** Phase the harness enters when it accepts a turn with this action. */
export function phaseAfterAction(action: ActionKind): Phase {
  switch (action) {
    case "orient":
      return "Target";
    case "read":
      return "Input";
    case "attempt":
    case "retry":
      return "ClosedAttempt";
    case "hint":
      return "Intervene";
    case "vary":
      return "Vary";
    case "select_model":
      return "ModelSelect";
    case "stop":
      return "Gate";
    case "advance":
      return "Advance";
  }
}

/** Which actions the harness authorizes from a given phase. */
export function allowedActions(phase: Phase, ctx: ActionContext = STUDY): readonly ActionKind[] {
  const actions = phaseActions(phase);
  if (ctx.mode !== "exam_simulation" || ctx.submitted) return actions;
  // Before the exam is handed in only receiving answers and stopping remain:
  // no hint, no reveal, no diagnosis, no intervention (S-102).
  return actions.filter((action) => EXAM_BEFORE_SUBMISSION.has(action));
}

/** Session facts `allowedActions` needs; `study` is the default so old calls stand. */
export interface ActionContext {
  mode: SessionMode;
  submitted: boolean;
}

const STUDY: ActionContext = { mode: "study", submitted: false };

/** Actions an `exam_simulation` keeps before submission. */
const EXAM_BEFORE_SUBMISSION: ReadonlySet<ActionKind> = new Set(["orient", "attempt", "stop"]);

function phaseActions(phase: Phase): readonly ActionKind[] {
  switch (phase) {
    case "Target":
      return ["orient", "read", "attempt", "stop"];
    case "Input":
      return ["read", "attempt", "stop"];
    case "ClosedAttempt":
      // Waiting for the learner. The tutor may only stop; the next turn comes after an attempt.
      return ["stop"];
    case "Diagnose":
      return ["hint", "retry", "vary", "select_model", "stop", "read"];
    case "Intervene":
      return ["retry", "hint", "stop", "read"];
    case "Vary":
    case "ModelSelect":
      return ["stop"];
    case "Gate":
      return ["advance", "vary", "select_model", "read", "stop"];
    case "Prerequisite":
      return ["read", "attempt", "stop"];
    case "Schedule":
    case "Advance":
      return ["orient", "advance", "stop"];
  }
}

/**
 * The name of the help an `exam_simulation` refuses before submission, or null
 * when the turn is allowed. `reveal` is named before `hint`, and a carried
 * diagnosis before its carrier, so the violation says what the exam forbade.
 */
export function examForbidden(turn: Pick<TutorTurn, "actionKind" | "hintLevel" | "diagnosis">): string | null {
  if (turn.actionKind === "hint" && turn.hintLevel === "reveal") return "reveal";
  if (turn.actionKind === "hint") return "hint";
  if (turn.diagnosis !== null) return "diagnosis";
  if (turn.actionKind === "retry" || turn.actionKind === "vary" || turn.actionKind === "select_model") {
    return "intervene";
  }
  return null;
}

/** Only `none` and `H0` keep an attempt unaided. */
export function isUnaided(hint: HintLevel): boolean {
  return hint === "none" || hint === "H0";
}

export function hintRank(hint: HintLevel): number {
  return ["none", "H0", "H1", "H2", "H3", "H4", "reveal"].indexOf(hint);
}

/**
 * True when an attempt BEFORE `index` in `attempts` was produced on the same
 * itemId under a hint above H0: the item had already been corrected when the
 * attempt at `index` was produced.
 */
export function wasItemTaintedBefore(attempts: readonly Attempt[], index: number): boolean {
  const attempt = attempts[index];
  if (!attempt) return false;
  return attempts
    .slice(0, index)
    .some((earlier) => earlier.itemId === attempt.itemId && hintRank(earlier.hintLevel) > hintRank("H0"));
}

/**
 * True when an attempt before `index` on the same `itemId` failed verification
 * (`verification.ok === false`). Such an item has just been corrected: a later
 * attempt on it fills no slot, whatever its hint level. `vary`/`select_model`
 * bind a new item and so end it. A contest that upholds the earlier failure
 * (its stored verification becomes ok) lifts it, because the earlier attempt
 * no longer failed.
 */
export function correctedBefore(attempts: readonly Attempt[], index: number): boolean {
  const attempt = attempts[index];
  if (!attempt) return false;
  return attempts
    .slice(0, index)
    .some((earlier) => earlier.itemId === attempt.itemId && earlier.verification?.ok === false);
}

/**
 * True when an attempt before `index` on the same `itemId` passed verification.
 *
 * An item is evidence at most once: repeating an item the learner already
 * answered correctly credits nothing. `later_retrieval` is unaffected — it is
 * by design a later re-answer of the original item through its own path.
 */
export function solvedBefore(attempts: readonly Attempt[], index: number): boolean {
  const attempt = attempts[index];
  if (!attempt) return false;
  return attempts
    .slice(0, index)
    .some((earlier) => earlier.itemId === attempt.itemId && earlier.verification?.ok === true);
}

/**
 * The taint the attempt at `index` met: `attempt.itemTaintedAtProduction` when
 * recorded, otherwise the legacy inference `wasItemTaintedBefore(attempts, index)`.
 * The recorded value is the only one that sees an exposure no attempt was
 * produced under (audit C-01): an accepted H3 followed by H0 and a retry.
 */
export function taintedAtProduction(attempts: readonly Attempt[], index: number): boolean {
  const attempt = attempts[index];
  if (!attempt) return false;
  if (attempt.itemTaintedAtProduction !== undefined) return attempt.itemTaintedAtProduction;
  return wasItemTaintedBefore(attempts, index);
}

/**
 * The current item is spent when its last attempt passed verification but could
 * fill no slot: the item had been corrected (`correctedBefore`) or tainted
 * (`taintedAtProduction`). Repeating it can never produce evidence, so only a
 * new item (vary/select_model), stop or read make sense.
 */
export function itemSpent(attempts: readonly Attempt[], currentItemId: string): boolean {
  for (let index = attempts.length - 1; index >= 0; index--) {
    const attempt = attempts[index];
    if (!attempt || attempt.itemId !== currentItemId) continue;
    if (attempt.verification?.ok !== true) return false;
    return correctedBefore(attempts, index) || taintedAtProduction(attempts, index);
  }
  return false;
}

/**
 * Attempts that count toward "the learner insisted" for `itemId`: walk
 * `attempts` from the latest backwards, keep those with `itemId`, and stop
 * right AFTER the first one carrying a `retrievalSessionId` (that attempt
 * opens its sitting and is counted; anything older is not). Outside a retrieval
 * sitting this is every attempt on `itemId`.
 */
export function attemptsInCurrentSitting(attempts: readonly Attempt[], itemId: string): number {
  let count = 0;
  for (let index = attempts.length - 1; index >= 0; index--) {
    const attempt = attempts[index];
    if (!attempt || attempt.itemId !== itemId) continue;
    count += 1;
    if (attempt.retrievalSessionId !== undefined) break;
  }
  return count;
}

/**
 * Which slot an accepted, verified, unaided attempt fills, given the phase it was
 * produced in. Returns null when nothing is filled (hint > H0, wrong phase, etc.).
 */
export function slotForAttempt(
  target: Target,
  phase: Phase,
  hint: HintLevel,
  verifiedOk: boolean,
  repeatsCorrectedItem: boolean,
): SlotKind | null {
  if (!verifiedOk || !isUnaided(hint) || repeatsCorrectedItem) return null;
  let candidate: SlotKind | null = null;
  switch (phase) {
    case "ClosedAttempt":
      candidate = "closed_production";
      break;
    case "Vary":
      candidate = "new_item_execution";
      break;
    case "ModelSelect":
      candidate = "unlabelled_selection";
      break;
    default:
      candidate = null;
  }
  if (candidate && target.requiredSlots.includes(candidate)) return candidate;
  return null;
}

export function slotsRemaining(target: Target, filled: readonly { slot: SlotKind }[]): SlotKind[] {
  const done = new Set(filled.map((s) => s.slot));
  return target.requiredSlots.filter((s) => !done.has(s));
}

/**
 * `vary` can credit only while `new_item_execution` is not filled;
 * `select_model` only while `unlabelled_selection` is not filled. A target that
 * does not require the slot keeps today's behaviour (vary stays allowed), so
 * packs and tests that use vary for practice are unaffected.
 */
export function variationCanCredit(action: "vary" | "select_model", slots: readonly { slot: SlotKind }[]): boolean {
  const filledByAction: SlotKind = action === "vary" ? "new_item_execution" : "unlabelled_selection";
  return !slots.some((filled) => filled.slot === filledByAction);
}

/**
 * True when every required slot of the target is filled, ignoring `later_retrieval`,
 * which is the schedule's job (invariant 5). A target with no required slot other
 * than `later_retrieval` is met only after one closed production
 * (`closed_production` filled): without that, an empty `requiredSlots` would be
 * met before any evidence exists.
 */
export function objectiveMet(target: Target, filled: readonly { slot: SlotKind }[]): boolean {
  const done = new Set(filled.map((entry) => entry.slot));
  const required = target.requiredSlots.filter((slot) => slot !== "later_retrieval");
  if (required.length === 0) return done.has("closed_production");
  return required.every((slot) => done.has(slot));
}

/**
 * `advance` is allowed only from Gate, and for a `fluente` target only when every
 * required slot except `later_retrieval` is filled. `descartar`/`consultar` targets
 * may advance from Gate.
 */
export function advanceAllowed(target: Target, phase: Phase, slots: readonly { slot: SlotKind }[]): boolean {
  if (phase !== "Gate") return false;
  if (target.retention !== "fluente") return true;
  return slotsRemaining(target, slots).every((slot) => slot === "later_retrieval");
}

/** S-248 — what `effectiveRetention` reads from a pick. */
export type RetentionPickKind = "central" | "prerequisite" | "repair";
export type RetentionPickStatus = "proposed" | "confirmed" | "declined" | "retired";

export interface RetentionPick {
  sourceId: string;
  chapterOrd: number;
  targetId: string;
  itemId: string;
  pointerPage: number;
  pointerLine: string;
  reason: string;
  kind: RetentionPickKind;
  status: RetentionPickStatus;
  createdAt: string;
  decidedAt: string | null;
}

export interface RetentionPickFilter {
  sourceId?: string;
  chapterOrd?: number;
  targetId?: string;
  itemId?: string;
  status?: RetentionPickStatus;
}

export interface RetentionPickLike {
  readonly targetId: string;
  readonly itemId?: string;
  readonly status: string;
}

/**
 * S-248 — a reading target counts as fluent while it has a confirmed pick;
 * otherwise it keeps its catalog retention. A confirmed pick on a target whose
 * catalog retention is already fluent changes nothing.
 */
export function effectiveRetention(
  target: Pick<Target, "targetId" | "retention">,
  picks: readonly RetentionPickLike[],
): Retention {
  const confirmed = picks.some((pick) => pick.targetId === target.targetId && pick.status === "confirmed");
  return confirmed ? "fluente" : target.retention;
}

/** S-248 — the confirmed pick that promotes a target, oldest first as stored. */
export function confirmedPickFor(
  target: Pick<Target, "targetId">,
  picks: readonly RetentionPickLike[],
): RetentionPickLike | null {
  return picks.find((pick) => pick.targetId === target.targetId && pick.status === "confirmed") ?? null;
}

/** Schedule exists only for effectively fluent targets whose non-retrieval slots are all filled. */
export function mayCreateSchedule(
  target: Target,
  filled: readonly { slot: SlotKind }[],
  picks: readonly RetentionPickLike[] = [],
): boolean {
  if (effectiveRetention(target, picks) !== "fluente") return false;
  const remaining = slotsRemaining(target, filled).filter((s) => s !== "later_retrieval");
  return remaining.length === 0;
}
