/**
 * Core vocabulary of the Learning_OS harness.
 *
 * Everything here is runtime-agnostic: no Pi, no SQLite, no I/O.
 * See docs/architecture/harness-specification.md and learner-state.md.
 */

/** Controller phases (harness-specification.md, "Controlador"). */
export type Phase =
  | "Target"
  | "Input"
  | "ClosedAttempt"
  | "Diagnose"
  | "Intervene"
  | "Vary"
  | "ModelSelect"
  | "Gate"
  | "Schedule"
  | "Advance"
  | "Prerequisite";

/** Exactly one per TutorTurn. */
export type ActionKind =
  | "orient"
  | "read"
  | "attempt"
  | "hint"
  | "retry"
  | "vary"
  | "select_model"
  | "stop"
  | "advance";

export const ACTION_KINDS: readonly ActionKind[] = [
  "orient",
  "read",
  "attempt",
  "hint",
  "retry",
  "vary",
  "select_model",
  "stop",
  "advance",
];

/** Hint ladder. Anything above H0 (and `reveal`) never fills an unaided slot. */
export type HintLevel = "none" | "H0" | "H1" | "H2" | "H3" | "H4" | "reveal";

export const HINT_LEVELS: readonly HintLevel[] = ["none", "H0", "H1", "H2", "H3", "H4", "reveal"];

/** The four live bottlenecks (Compasso). The long taxonomy maps onto these. */
export type Diagnosis = "sem_modelo" | "sem_acesso" | "sem_execucao" | "sem_selecao";

export const DIAGNOSES: readonly Diagnosis[] = ["sem_modelo", "sem_acesso", "sem_execucao", "sem_selecao"];

export type SourceVisibility = "visible" | "hidden";

/**
 * How the exercise treats help (S-102). One field in the harness, not a second
 * harness: `study` is the default, `diagnostic_training` records every help and
 * `exam_simulation` refuses help until the learner submits.
 */
export type SessionMode = "study" | "diagnostic_training" | "exam_simulation";

/** Retention decided in "ANTES": discard, consult, or fluent. */
export type Retention = "descartar" | "consultar" | "fluente";

/** Mastery slots are named by what they prove, never by a score. */
export type SlotKind =
  | "closed_production" // production with the source closed, in the target's format
  | "distinction" // neighbour / example / counterexample (conceptual targets)
  | "new_item_execution" // executes a new item (procedures)
  | "unlabelled_selection" // picks the method without a label
  | "later_retrieval"; // retrieval in a later session, no source, no hint

/** A non-prerequisite relation to another catalog target (S-69). */
export type RelationKind = "deepening" | "application";

export interface TargetRelation {
  readonly kind: RelationKind;
  readonly target: string;
}

export interface Target {
  targetId: string;
  /** One sentence with an action verb. */
  statement: string;
  domainId: string;
  domainVersion: string;
  retention: Retention;
  requiredSlots: readonly SlotKind[];
  /** Strings that must never appear in a `select_model` instruction or in hints. */
  hiddenCues: readonly string[];
  /** Public parameters of the exercise item the learner sees. */
  publicParameters: Readonly<Record<string, unknown>>;
  /** Catalog target this item was derived from, when it is a derived practice. */
  lineage?: { readonly from: string };
  /** Area the target belongs to, shown by the catalog (S-62). */
  discipline?: string;
  /** Targets that should be studied first (S-62). */
  deps?: readonly string[];
  /** Sources a derived target was authored from; stored only for now (S-62). */
  sourceIds?: readonly string[];
  /** Transversal skills the target exercises (S-69). */
  skills?: readonly string[];
  /** Non-prerequisite relations to other targets (S-69). Prerequisites stay in `deps`. */
  relations?: readonly TargetRelation[];
}

/** An ordered course of catalog targets (S-62). */
export interface Course {
  courseId: string;
  title: string;
  discipline: string;
  /** Target ids, in study order. */
  targets: readonly string[];
}

export interface Attempt {
  attemptId: string;
  targetId: string;
  sessionId: string;
  /** Phase the harness was in when the learner produced this attempt. */
  phase: Phase;
  /** Item the attempt was produced on (`currentItem.itemId` at that moment). */
  itemId: string;
  production: string;
  values: Readonly<Record<string, unknown>>;
  sourceVisibility: SourceVisibility;
  /** Hint level in force when the learner produced this attempt. */
  hintLevel: HintLevel;
  verification?: VerifyResult;
  diagnosis?: Diagnosis;
  /** `state.itemTainted` at the moment the attempt was produced (before this attempt could change it).
   *  Absent on attempts written before migration 4. */
  itemTaintedAtProduction?: boolean;
  /** `state.retrievalSessionId` at the moment of production; set only on the attempt that answers a
   *  `/retrieve` sitting. Absent otherwise and on attempts written before migration 4. */
  retrievalSessionId?: string;
  /** Set on the first diagnostic-training attempt after resuming a suspended session (S-231). */
  resumedAfterPause?: boolean;
  createdAt: string;
}

export interface VerifyFieldResult {
  field: string;
  expected: number;
  observed: number | undefined;
  tolerance: number;
  ok: boolean;
}

export interface VerifyResult {
  /** True only if every required field is within tolerance. */
  ok: boolean;
  fields: readonly VerifyFieldResult[];
  /** Deterministic hint for diagnosis: which fields failed. Not a diagnosis by itself. */
  failedFields: readonly string[];
}

/** The only valid output of the tutor. UI renders `instruction` and nothing else. */
export interface TutorTurn {
  phase: Phase;
  actionKind: ActionKind;
  instruction: string;
  sourceVisibility: SourceVisibility;
  hintLevel: HintLevel;
  diagnosis: Diagnosis | null;
  internalNotes?: string;
}

/**
 * One help the learner received in `diagnostic_training` (S-102): a hint, or an
 * intervention after one. Append-only, stored next to the exercise.
 */
export interface HelpEvent {
  sessionId: string;
  at: string;
  kind: "hint" | "intervene";
  hintLevel: HintLevel;
}

export interface SlotRecord {
  targetId: string;
  slot: SlotKind;
  /** Points to the unaided attempt that filled it. */
  attemptId: string;
  filledAt: string;
}

export interface ScheduleEntry {
  targetId: string;
  /** Retrieval question kept outside the source, never a summary. */
  question: string;
  dueAt: string;
  /** Correct retrievals in distinct sessions so far (3 → archived). */
  retrievals: number;
  archived: boolean;
}

export type ViolationCode =
  | "invalid_turn_object"
  | "multiple_instructions"
  | "phase_not_authorized"
  | "hidden_cue_leaked"
  | "early_reveal"
  | "mastery_in_prose"
  | "schedule_without_fluency"
  | "attempt_with_source_visible"
  | "mode_forbids_action"
  | "tool_blocked_during_closed_attempt";

export interface Violation {
  code: ViolationCode;
  detail: string;
  at: string;
}

/** The item the learner is working on right now. Written only by the harness. */
export interface CurrentItem {
  itemId: string;
  publicParameters: Readonly<Record<string, unknown>>;
  kind: "original" | "isomorph" | "selection";
}

/** Live state of one exercise (one target bound to one session). */
export interface ExerciseState {
  sessionId: string;
  target: Target;
  phase: Phase;
  sourceVisibility: SourceVisibility;
  /** Hint level currently in force for the next attempt. */
  hintLevel: HintLevel;
  /** Item the verifier checks against; `vary`/`select_model` replace it. */
  currentItem: CurrentItem;
  attempts: Attempt[];
  slots: SlotRecord[];
  violations: Violation[];
  lastDiagnosis: Diagnosis | null;
  schedule: ScheduleEntry | null;
  /** An item corrected under a hint above H0 cannot fill a new slot until `vary`. */
  itemTainted: boolean;
  /** Sitting that opened a later retrieval, if any (distinct from the bound session). */
  retrievalSessionId: string | null;
  /** Count of consecutive turn rejections, reset on acceptance. */
  rejectionStreak: number;
  /** Exercise mode (S-102). Absent on a state written before migration 13: `study`. */
  mode?: SessionMode;
  /** When the exam closes, ISO. Only `exam_simulation` sets it. */
  deadlineAt?: string | null;
  /** When the learner handed the exam in, ISO. Review answers never credit after it. */
  submittedAt?: string | null;
}
