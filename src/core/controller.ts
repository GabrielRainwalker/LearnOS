/**
 * The live controller: one exercise = one target bound to one session.
 *
 * The tutor proposes (TutorTurn). The harness transitions, hides, records and
 * refuses. State lives in a LearnerStore (see state/), never in the transcript.
 *
 * Pure in-memory logic; persistence is injected through `LearnerStore`.
 */
import {
  allowedActions,
  hintRank,
  mayCreateSchedule,
  phaseAfterAction,
  slotForAttempt,
  slotsRemaining,
  visibilityForPhase,
} from "./policy.ts";
import { leaksHiddenCue, narratesMastery, validateTutorTurn } from "./tutor-turn.ts";
import type {
  Attempt,
  ExerciseState,
  HintLevel,
  Phase,
  ScheduleEntry,
  SlotKind,
  Target,
  TutorTurn,
  VerifyResult,
  Violation,
  ViolationCode,
} from "./types.ts";
import type { DomainPack } from "../packs/pack.ts";

export interface Clock {
  now(): Date;
  id(): string;
}

export const systemClock: Clock = {
  now: () => new Date(),
  id: () => globalThis.crypto.randomUUID(),
};

/** Minimal persistence contract. In-memory for tests; SQLite in state/learner-store.ts. */
export interface LearnerStore {
  load(sessionId: string): ExerciseState | null;
  save(state: ExerciseState): void;
}

export class MemoryStore implements LearnerStore {
  private readonly states = new Map<string, ExerciseState>();
  load(sessionId: string): ExerciseState | null {
    const s = this.states.get(sessionId);
    return s ? structuredClone(s) : null;
  }
  save(state: ExerciseState): void {
    this.states.set(state.sessionId, structuredClone(state));
  }
}

export type TurnDecision =
  | { status: "accepted"; turn: TutorTurn; instruction: string; sourceVisibility: ExerciseState["sourceVisibility"] }
  | { status: "replaced"; turn: TutorTurn; instruction: string; sourceVisibility: ExerciseState["sourceVisibility"]; violation: Violation }
  | { status: "rejected"; errors: readonly string[]; violation: Violation }
  | { status: "terminate"; errors: readonly string[]; violation: Violation };

export interface AttemptOutcome {
  attempt: Attempt;
  verification: VerifyResult;
  slotFilled: SlotKind | null;
  slotsRemaining: readonly SlotKind[];
  phase: Phase;
}

export class HarnessError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
  }
}

const TERMINATING_ON_REPEAT: ReadonlySet<ViolationCode> = new Set([
  "hidden_cue_leaked",
  "early_reveal",
  "mastery_in_prose",
]);

export class Harness {
  private state: ExerciseState;
  /** Items corrected under a hint cannot fill a new slot until a new item exists. */
  private itemTainted = false;

  constructor(
    private readonly pack: DomainPack,
    private readonly store: LearnerStore,
    private readonly clock: Clock = systemClock,
    initial?: ExerciseState,
  ) {
    if (!initial) throw new HarnessError("no_state", "use Harness.begin or Harness.resume");
    this.state = initial.currentItem
      ? initial
      : {
          ...initial,
          currentItem: { itemId: initial.target.targetId, publicParameters: initial.target.publicParameters, kind: "original" },
        };
  }

  /** Trusted host operation: binds a target to a session. Never a model tool. */
  static begin(pack: DomainPack, store: LearnerStore, sessionId: string, target: Target, clock: Clock = systemClock): Harness {
    if (target.domainId !== pack.id) throw new HarnessError("pack_mismatch");
    const existing = store.load(sessionId);
    if (existing) {
      if (existing.target.targetId !== target.targetId) throw new HarnessError("session_already_bound");
      return new Harness(pack, store, clock, existing);
    }
    const state: ExerciseState = {
      sessionId,
      target,
      phase: "Target",
      sourceVisibility: "visible",
      hintLevel: "none",
      currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
      attempts: [],
      slots: [],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      rejectionStreak: 0,
    };
    store.save(state);
    return new Harness(pack, store, clock, state);
  }

  static resume(pack: DomainPack, store: LearnerStore, sessionId: string, clock: Clock = systemClock): Harness {
    const existing = store.load(sessionId);
    if (!existing) throw new HarnessError("unknown_session");
    return new Harness(pack, store, clock, existing);
  }

  snapshot(): ExerciseState {
    return structuredClone(this.state);
  }

  get phase(): Phase {
    return this.state.phase;
  }

  /** Host-side act of closing the source (the learner's /close or the tutor's `attempt`). */
  closeSource(): void {
    this.transition("ClosedAttempt");
  }

  /**
   * The learner produced something. Accepted only while the source is hidden.
   * Records the attempt with the hint level in force; writes at most one slot.
   */
  submitAttempt(raw: string): AttemptOutcome {
    const phaseWhenProduced = this.state.phase;
    if (this.state.sourceVisibility !== "hidden") {
      this.violate("attempt_with_source_visible", `phase=${phaseWhenProduced}`);
      throw new HarnessError("attempt_with_source_visible");
    }
    const parsed = this.pack.parseSubmission(raw);
    // The verifier checks the item the learner is actually solving, not the original target.
    const itemTarget: Target = { ...this.state.target, publicParameters: this.state.currentItem.publicParameters };
    const verification = this.pack.verify(itemTarget, parsed.values);
    const attempt: Attempt = {
      attemptId: this.clock.id(),
      targetId: this.state.target.targetId,
      sessionId: this.state.sessionId,
      production: parsed.production,
      values: parsed.values,
      sourceVisibility: "hidden",
      hintLevel: this.state.hintLevel,
      verification,
      createdAt: this.clock.now().toISOString(),
    };
    this.state.attempts.push(attempt);

    const slot = slotForAttempt(this.state.target, phaseWhenProduced, this.state.hintLevel, verification.ok, this.itemTainted);
    if (slot && !this.state.slots.some((s) => s.slot === slot)) {
      this.state.slots.push({ targetId: this.state.target.targetId, slot, attemptId: attempt.attemptId, filledAt: attempt.createdAt });
    }
    if (hintRank(this.state.hintLevel) > hintRank("H0")) this.itemTainted = true;

    this.state.phase = "Diagnose";
    this.state.sourceVisibility = "hidden";
    this.persist();
    return {
      attempt,
      verification,
      slotFilled: slot && this.state.slots.some((s) => s.attemptId === attempt.attemptId) ? slot : null,
      slotsRemaining: slotsRemaining(this.state.target, this.state.slots),
      phase: this.state.phase,
    };
  }

  /** The model emitted a turn. Validate, enforce, transition. State is untouched on rejection. */
  acceptTurn(raw: unknown): TurnDecision {
    const validation = validateTutorTurn(raw);
    if (!validation.ok) {
      const multi = validation.errors.some((e) => e.includes("more than one order"));
      if (multi && validation.errors.length === 1) {
        // Only the single-order rule failed. Second failure → canonical template.
        const prior = this.state.rejectionStreak;
        if (prior >= 1 && typeof (raw as { actionKind?: unknown })?.actionKind === "string") {
          const r = raw as Record<string, unknown>;
          const replaced = validateTutorTurn({
            ...r,
            instruction: this.pack.canonicalInstruction(r["actionKind"] as TutorTurn["actionKind"], (r["hintLevel"] as HintLevel) ?? "none"),
          });
          if (replaced.ok) {
            const violation = this.violate("multiple_instructions", "replaced by canonical template");
            const applied = this.apply(replaced.turn);
            if (applied.status === "accepted") return { ...applied, status: "replaced", violation };
            return applied;
          }
        }
        const violation = this.violate("multiple_instructions", validation.errors.join("; "));
        this.state.rejectionStreak += 1;
        this.persist();
        return { status: "rejected", errors: validation.errors, violation };
      }
      const violation = this.violate("invalid_turn_object", validation.errors.join("; "));
      this.state.rejectionStreak += 1;
      this.persist();
      return { status: "rejected", errors: validation.errors, violation };
    }
    return this.apply(validation.turn);
  }

  /** Host request to schedule a later retrieval. Refused unless fluency conditions hold. */
  requestSchedule(question: string, dueAt: Date): { ok: true; entry: ScheduleEntry } | { ok: false; reason: string } {
    if (!mayCreateSchedule(this.state.target, this.state.slots)) {
      this.violate("schedule_without_fluency", `retention=${this.state.target.retention} remaining=${slotsRemaining(this.state.target, this.state.slots).join(",")}`);
      return { ok: false, reason: "fluency not granted: retention must be fluente and all unaided slots filled" };
    }
    const entry: ScheduleEntry = { targetId: this.state.target.targetId, question, dueAt: dueAt.toISOString(), retrievals: 0, archived: false };
    this.state.schedule = entry;
    this.state.phase = "Schedule";
    this.persist();
    return { ok: true, entry };
  }

  // ---- internals ------------------------------------------------------------

  private apply(turn: TutorTurn): TurnDecision {
    const errors: string[] = [];
    const phase = this.state.phase;
    const target = this.state.target;

    if (!allowedActions(phase).includes(turn.actionKind)) {
      errors.push(`action '${turn.actionKind}' not authorized in phase '${phase}' (allowed: ${allowedActions(phase).join(", ")})`);
      return this.reject("phase_not_authorized", errors);
    }
    if (narratesMastery(turn.instruction)) {
      errors.push("instruction narrates mastery; the harness writes slots, not prose");
      return this.reject("mastery_in_prose", errors);
    }
    if (turn.actionKind === "select_model" || turn.actionKind === "hint") {
      const cue = leaksHiddenCue(turn.instruction, target.hiddenCues);
      if (cue) {
        errors.push(`instruction reveals hidden cue '${cue}'`);
        return this.reject("hidden_cue_leaked", errors);
      }
    }
    if (turn.actionKind === "hint" && turn.hintLevel !== "reveal") {
      const leaked = this.revealsFailedValue(turn.instruction);
      if (leaked) {
        errors.push(`hint '${turn.hintLevel}' contains the expected value for '${leaked}'`);
        return this.reject("early_reveal", errors);
      }
    }
    if (turn.actionKind === "hint" && turn.hintLevel === "reveal" && this.state.attempts.length < 2) {
      errors.push("reveal before the learner insisted (fewer than two attempts)");
      return this.reject("early_reveal", errors);
    }

    // Accept: the harness, not the model, decides phase and visibility.
    const nextPhase = phaseAfterAction(turn.actionKind);
    this.state.phase = nextPhase;
    this.state.sourceVisibility = visibilityForPhase(nextPhase);
    if (turn.actionKind === "hint") {
      this.state.hintLevel = turn.hintLevel;
      this.state.lastDiagnosis = turn.diagnosis;
      // Diagnosis is recorded on the attempt it explains.
      const last = this.state.attempts.at(-1);
      if (last && !last.diagnosis && turn.diagnosis) last.diagnosis = turn.diagnosis;
    } else if (turn.actionKind === "vary" || turn.actionKind === "select_model") {
      this.state.hintLevel = "none";
      this.itemTainted = false;
      // The pack, never the model, defines the new item's public parameters.
      const produced = this.pack.varyItem(this.state.currentItem.publicParameters, this.state.attempts.length);
      this.state.currentItem = {
        itemId: this.clock.id(),
        publicParameters: produced.publicParameters,
        kind: turn.actionKind === "vary" ? "isomorph" : "selection",
      };
    } else if (turn.actionKind === "attempt" || turn.actionKind === "read" || turn.actionKind === "advance") {
      // A fresh attempt on the same item keeps the hint in force; reading resets nothing.
    }
    this.state.rejectionStreak = 0;
    this.persist();
    return { status: "accepted", turn, instruction: turn.instruction, sourceVisibility: this.state.sourceVisibility };
  }

  private reject(code: ViolationCode, errors: string[]): TurnDecision {
    const repeat = this.state.violations.at(-1)?.code === code && this.state.rejectionStreak >= 1;
    const violation = this.violate(code, errors.join("; "));
    this.state.rejectionStreak += 1;
    this.persist();
    if (repeat && TERMINATING_ON_REPEAT.has(code)) return { status: "terminate", errors, violation };
    return { status: "rejected", errors, violation };
  }

  private revealsFailedValue(instruction: string): string | null {
    const last = this.state.attempts.at(-1);
    if (!last?.verification) return null;
    for (const f of last.verification.fields) {
      if (f.ok) continue;
      const candidates = new Set([f.expected.toFixed(1), f.expected.toFixed(2), f.expected.toFixed(3)]);
      for (const c of candidates) {
        if (instruction.includes(c) || instruction.includes(c.replace(".", ","))) return f.field;
      }
    }
    return null;
  }

  private transition(phase: Phase): void {
    this.state.phase = phase;
    this.state.sourceVisibility = visibilityForPhase(phase);
    this.persist();
  }

  private violate(code: ViolationCode, detail: string): Violation {
    const v: Violation = { code, detail, at: this.clock.now().toISOString() };
    this.state.violations.push(v);
    return v;
  }

  private persist(): void {
    this.store.save(this.state);
  }
}
