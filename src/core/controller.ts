/**
 * The live controller: one exercise = one target bound to one session.
 *
 * The tutor proposes (TutorTurn). The harness transitions, hides, records and
 * refuses. State lives in a LearnerStore (see state/), never in the transcript.
 *
 * Pure in-memory logic; persistence is injected through `LearnerStore`.
 */

import { revealsExpectedValue } from "./leaks.ts";
import type { DomainPack } from "./pack.ts";
import {
  advanceAllowed,
  allowedActions,
  attemptsInCurrentSitting,
  confirmedPickFor,
  correctedBefore,
  examForbidden,
  hintRank,
  isProductionPhase,
  isUnaided,
  itemSpent,
  mayCreateSchedule,
  phaseAfterAction,
  type RetentionPick,
  type RetentionPickFilter,
  type RetentionPickLike,
  SESSION_IDLE_MS,
  slotForAttempt,
  slotsRemaining,
  solvedBefore,
  suspensionTaint,
  taintedAtProduction,
  variationCanCredit,
  visibilityForPhase,
} from "./policy.ts";
import { nextDueAt, recordRetrieval } from "./schedule.ts";
import { leaksHiddenCue, narratesMastery, validateTutorTurn } from "./tutor-turn.ts";
import type {
  Attempt,
  ExerciseState,
  HelpEvent,
  HintLevel,
  Phase,
  ScheduleEntry,
  SessionMode,
  SlotKind,
  Target,
  TutorTurn,
  VerifyResult,
  Violation,
  ViolationCode,
} from "./types.ts";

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
  /** Appends one help record (S-102): every help in diagnostic training is recorded. */
  appendHelpEvent(event: HelpEvent): void;
  /** S-231: records or clears when an exercise was suspended. */
  setSuspendedAt?(sessionId: string, suspendedAt: string | null): void;
  /** S-231: the stored last-activity timestamp, for the idle rule. */
  exerciseUpdatedAt?(sessionId: string): string | null;
  /** S-248: selective-retention picks, read by `scheduleIfFluent`/`requestSchedule`. */
  retentionPicks?(filter?: RetentionPickFilter): readonly RetentionPick[];
}

export class MemoryStore implements LearnerStore {
  private readonly states = new Map<string, ExerciseState>();
  private readonly helps = new Map<string, HelpEvent[]>();
  private readonly suspended = new Map<string, string>();
  private readonly updated = new Map<string, string>();
  private readonly picks: RetentionPick[] = [];

  constructor(private readonly clock: Clock = systemClock) {}
  load(sessionId: string): ExerciseState | null {
    const s = this.states.get(sessionId);
    if (!s) return null;
    const copy = structuredClone(s);
    const suspendedAt = this.suspended.get(sessionId);
    return (suspendedAt === undefined ? copy : { ...copy, suspendedAt }) as ExerciseState;
  }
  save(state: ExerciseState): void {
    const { suspendedAt, ...rest } = state as ExerciseState & { suspendedAt?: string | null };
    this.states.set(state.sessionId, structuredClone(rest) as ExerciseState);
    if (suspendedAt !== undefined) {
      if (suspendedAt === null) this.suspended.delete(state.sessionId);
      else this.suspended.set(state.sessionId, suspendedAt);
    }
    this.updated.set(state.sessionId, this.clock.now().toISOString());
  }
  appendHelpEvent(event: HelpEvent): void {
    const events = this.helps.get(event.sessionId) ?? [];
    events.push({ ...event });
    this.helps.set(event.sessionId, events);
  }
  listHelpEvents(sessionId: string): readonly HelpEvent[] {
    return (this.helps.get(sessionId) ?? []).map((event) => ({ ...event }));
  }
  setSuspendedAt(sessionId: string, suspendedAt: string | null): void {
    if (suspendedAt === null) this.suspended.delete(sessionId);
    else this.suspended.set(sessionId, suspendedAt);
  }
  exerciseUpdatedAt(sessionId: string): string | null {
    return this.updated.get(sessionId) ?? null;
  }
  /** S-248 — in-memory picks, for core tests and hosts without SQLite. */
  retentionPicks(filter: RetentionPickFilter = {}): RetentionPick[] {
    return this.picks
      .filter(
        (pick) =>
          (filter.sourceId === undefined || pick.sourceId === filter.sourceId) &&
          (filter.chapterOrd === undefined || pick.chapterOrd === filter.chapterOrd) &&
          (filter.targetId === undefined || pick.targetId === filter.targetId) &&
          (filter.itemId === undefined || pick.itemId === filter.itemId) &&
          (filter.status === undefined || pick.status === filter.status),
      )
      .map((pick) => ({ ...pick }));
  }
  recordRetentionPick(
    input: Omit<RetentionPick, "status" | "createdAt" | "decidedAt"> &
      Partial<Pick<RetentionPick, "status" | "createdAt" | "decidedAt">>,
  ): RetentionPick {
    const pick: RetentionPick = {
      ...input,
      status: input.status ?? "proposed",
      createdAt: input.createdAt ?? this.clock.now().toISOString(),
      decidedAt: input.decidedAt ?? null,
    };
    const index = this.picks.findIndex(
      (candidate) =>
        candidate.sourceId === pick.sourceId &&
        candidate.chapterOrd === pick.chapterOrd &&
        candidate.itemId === pick.itemId,
    );
    if (index === -1) this.picks.push(pick);
    else this.picks[index] = pick;
    return { ...pick };
  }
  decideRetentionPick(
    sourceId: string,
    chapterOrd: number,
    itemId: string,
    status: Exclude<RetentionPick["status"], "proposed">,
  ): RetentionPick {
    const index = this.picks.findIndex(
      (candidate) =>
        candidate.sourceId === sourceId && candidate.chapterOrd === chapterOrd && candidate.itemId === itemId,
    );
    const current = this.picks[index];
    if (current === undefined) throw new Error(`unknown retention pick '${itemId}' in chapter ${chapterOrd}`);
    const next: RetentionPick = { ...current, status, decidedAt: this.clock.now().toISOString() };
    this.picks[index] = next;
    return { ...next };
  }
}

export type TurnDecision =
  | { status: "accepted"; turn: TutorTurn; instruction: string; sourceVisibility: ExerciseState["sourceVisibility"] }
  | {
      status: "replaced";
      turn: TutorTurn;
      instruction: string;
      sourceVisibility: ExerciseState["sourceVisibility"];
      violation: Violation;
    }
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
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

const TERMINATING_ON_REPEAT: ReadonlySet<ViolationCode> = new Set([
  "hidden_cue_leaked",
  "early_reveal",
  "mastery_in_prose",
]);

/** What a trusted host sets when it binds a session (S-102). */
export interface BeginOptions {
  /** Exercise mode; `study` when omitted. */
  mode?: SessionMode;
  /** Exam deadline, ISO. Only `exam_simulation` reads it. */
  deadlineAt?: string | null;
}

export class Harness {
  private state: ExerciseState;
  /** S-231: the next diagnostic attempt after a suspension is marked resumed. */
  private pendingResumedAfterPause = false;

  constructor(
    private readonly pack: DomainPack,
    private readonly store: LearnerStore,
    private readonly clock: Clock = systemClock,
    initial?: ExerciseState,
  ) {
    if (!initial) throw new HarnessError("no_state", "use Harness.begin or Harness.resume");
    // S-231 metadata is per-row, not part of the exercise snapshot.
    const { suspendedAt: _suspendedAt, ...state } = initial as ExerciseState & {
      suspendedAt?: string | null;
    };
    // A state written before S-14 lacks these fields: no item is tainted and no
    // retrieval sitting is open. One written before S-102 is a study session
    // with no deadline and no submission.
    this.state = {
      ...state,
      itemTainted: initial.itemTainted === true,
      retrievalSessionId: initial.retrievalSessionId ?? null,
      currentItem: initial.currentItem ?? {
        itemId: initial.target.targetId,
        publicParameters: initial.target.publicParameters,
        kind: "original",
      },
      mode: initial.mode ?? "study",
      deadlineAt: initial.deadlineAt ?? null,
      submittedAt: initial.submittedAt ?? null,
    };
  }

  /** Trusted host operation: binds a target to a session. Never a model tool. */
  static begin(
    pack: DomainPack,
    store: LearnerStore,
    sessionId: string,
    target: Target,
    clock: Clock = systemClock,
    options: BeginOptions = {},
  ): Harness {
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
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: options.mode ?? "study",
      deadlineAt: options.deadlineAt ?? null,
      submittedAt: null,
    };
    store.save(state);
    return new Harness(pack, store, clock, state);
  }

  static resume(pack: DomainPack, store: LearnerStore, sessionId: string, clock: Clock = systemClock): Harness {
    const existing = store.load(sessionId);
    if (!existing) throw new HarnessError("unknown_session");
    const persisted = existing as ExerciseState & { suspendedAt?: string | null };
    let suspendedAt = persisted.suspendedAt ?? null;
    // S-231: before a command loads an idle exercise it is suspended, then the
    // resume below clears the mark and applies the suspension taint. A
    // simulation is never suspended: its deadline rules stay untouched.
    if (
      suspendedAt === null &&
      (existing.mode ?? "study") !== "exam_simulation" &&
      store.exerciseUpdatedAt !== undefined &&
      store.setSuspendedAt !== undefined
    ) {
      const updatedAt = store.exerciseUpdatedAt(sessionId);
      const updated = updatedAt === null ? Number.NaN : Date.parse(updatedAt);
      const now = clock.now();
      if (Number.isFinite(updated) && now.getTime() - updated > SESSION_IDLE_MS) {
        suspendedAt = now.toISOString();
        store.setSuspendedAt(sessionId, suspendedAt);
      }
    }
    const harness = new Harness(pack, store, clock, existing);
    if (suspendedAt !== null) {
      const taints = suspensionTaint({
        phase: harness.state.phase,
        sourceVisibility: harness.state.sourceVisibility,
        suspendedAt,
      });
      if (taints) harness.state.itemTainted = true;
      harness.pendingResumedAfterPause = harness.state.mode === "diagnostic_training";
      store.setSuspendedAt?.(sessionId, null);
      harness.persist();
    }
    return harness;
  }

  snapshot(): ExerciseState {
    return structuredClone(this.state);
  }

  /**
   * The item that an accepted vary/select_model would bind now: the same pack
   * call with the same seed as `apply()`. The harness shows it to the tutor
   * before the turn and binds exactly this item (S-44).
   */
  previewVariation(actionKind: "vary" | "select_model"): {
    publicParameters: Record<string, unknown>;
    kind: "isomorph" | "selection";
  } {
    const produced = this.pack.varyItem(this.state.currentItem.publicParameters, this.state.attempts.length);
    return {
      publicParameters: produced.publicParameters,
      kind: actionKind === "vary" ? "isomorph" : "selection",
    };
  }

  /**
   * Replaces the live state with one produced by `reviews.decide`/`reapply` and
   * persists it. A contest decision can only add the slots an upheld
   * verification earns by the same rule `reapply` uses, lift that attempt's
   * recorded failure to ok, or clear a contested diagnosis: it can never change
   * phase, source visibility, hint, schedule, taint, violations, the retrieval
   * sitting, the current item or another attempt field.
   */
  adoptReviewedState(next: ExerciseState): void {
    if (next.sessionId !== this.state.sessionId) {
      throw new HarnessError("review_mismatch", "the reviewed state belongs to another session");
    }
    if (JSON.stringify(next.target) !== JSON.stringify(this.state.target)) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the target");
    }
    if (next.attempts.length !== this.state.attempts.length) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the attempts");
    }
    for (let index = 0; index < this.state.attempts.length; index++) {
      const live = this.state.attempts[index];
      const reviewed = next.attempts[index];
      if (!live || !reviewed || reviewed.attemptId !== live.attemptId) {
        throw new HarnessError("review_mismatch", "the reviewed state changed the attempts");
      }
      const { diagnosis: liveDiagnosis, verification: liveVerification, ...liveRest } = live;
      const { diagnosis: reviewedDiagnosis, verification: reviewedVerification, ...reviewedRest } = reviewed;
      if (JSON.stringify(liveRest) !== JSON.stringify(reviewedRest)) {
        throw new HarnessError("review_mismatch", "the reviewed state changed the attempts");
      }
      // An upheld verification contest lifts the recorded failure: only `ok`
      // may flip from false to true, with every recorded field unchanged.
      const upheldVerification =
        liveVerification?.ok === false &&
        reviewedVerification?.ok === true &&
        JSON.stringify({ ...liveVerification, ok: true }) === JSON.stringify(reviewedVerification);
      if (!upheldVerification && JSON.stringify(liveVerification) !== JSON.stringify(reviewedVerification)) {
        throw new HarnessError("review_mismatch", "the reviewed state changed the attempts");
      }
      // A diagnosis may be cleared, never gained or changed.
      if (reviewedDiagnosis !== undefined && reviewedDiagnosis !== liveDiagnosis) {
        throw new HarnessError("review_mismatch", "the reviewed state changed an attempt's diagnosis");
      }
    }
    if (JSON.stringify(next.currentItem) !== JSON.stringify(this.state.currentItem)) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the current item");
    }
    if (next.phase !== this.state.phase) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the phase");
    }
    if (next.sourceVisibility !== this.state.sourceVisibility) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the source visibility");
    }
    if (next.hintLevel !== this.state.hintLevel) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the hint");
    }
    if (JSON.stringify(next.violations) !== JSON.stringify(this.state.violations)) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the violations");
    }
    if (JSON.stringify(next.schedule) !== JSON.stringify(this.state.schedule)) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the schedule");
    }
    if (next.itemTainted !== this.state.itemTainted) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the taint");
    }
    if (next.retrievalSessionId !== this.state.retrievalSessionId) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the retrieval sitting");
    }
    if ((next.mode ?? "study") !== (this.state.mode ?? "study")) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the session mode");
    }
    if ((next.deadlineAt ?? null) !== (this.state.deadlineAt ?? null)) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the exam deadline");
    }
    if ((next.submittedAt ?? null) !== (this.state.submittedAt ?? null)) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the exam submission");
    }
    if (next.rejectionStreak !== this.state.rejectionStreak) {
      throw new HarnessError("review_mismatch", "the reviewed state changed the rejection streak");
    }
    if (next.lastDiagnosis !== this.state.lastDiagnosis) {
      const cleared =
        next.lastDiagnosis === null && !next.attempts.some((attempt) => attempt.diagnosis === this.state.lastDiagnosis);
      if (!cleared) {
        throw new HarnessError("review_mismatch", "the reviewed state changed the last diagnosis");
      }
    }

    // Every slot the harness already wrote must survive untouched.
    const remaining = [...next.slots];
    for (const filled of this.state.slots) {
      const kept = remaining.findIndex(
        (slot) =>
          slot.slot === filled.slot &&
          slot.attemptId === filled.attemptId &&
          slot.targetId === filled.targetId &&
          slot.filledAt === filled.filledAt,
      );
      if (kept === -1) {
        throw new HarnessError("review_mismatch", `the reviewed state dropped the '${filled.slot}' slot`);
      }
      remaining.splice(kept, 1);
    }

    // Anything left is a slot the contest claims to have earned.
    const filledKinds = new Set(this.state.slots.map((slot) => slot.slot));
    for (const slot of remaining) {
      const attemptIndex = this.state.attempts.findIndex((attempt) => attempt.attemptId === slot.attemptId);
      const attempt = attemptIndex === -1 ? undefined : this.state.attempts[attemptIndex];
      if (!attempt) {
        throw new HarnessError("review_mismatch", "the reviewed state added a slot for an unknown attempt");
      }
      if (this.state.slots.some((filled) => filled.attemptId === attempt.attemptId)) {
        throw new HarnessError(
          "review_mismatch",
          "the reviewed state added a slot to an attempt that already owns one",
        );
      }
      if (attempt.sourceVisibility !== "hidden") {
        throw new HarnessError(
          "review_mismatch",
          "the reviewed state added a slot for an attempt produced with the source visible",
        );
      }
      if (!isUnaided(attempt.hintLevel)) {
        throw new HarnessError("review_mismatch", "the reviewed state added a slot for an aided attempt");
      }
      if (attempt.verification?.ok !== false) {
        throw new HarnessError("review_mismatch", "the reviewed state added a slot for an attempt that already passed");
      }
      if (slot.slot === "later_retrieval") {
        throw new HarnessError("review_mismatch", "a contest never fills 'later_retrieval'");
      }
      const expected = slotForAttempt(
        this.state.target,
        attempt.phase,
        attempt.hintLevel,
        true,
        taintedAtProduction(this.state.attempts, attemptIndex) ||
          correctedBefore(this.state.attempts, attemptIndex) ||
          solvedBefore(this.state.attempts, attemptIndex),
      );
      if (slot.slot !== expected) {
        throw new HarnessError(
          "review_mismatch",
          `the reviewed state added the wrong slot for an attempt produced in '${attempt.phase}'`,
        );
      }
      if (filledKinds.has(slot.slot)) {
        throw new HarnessError("review_mismatch", `the reviewed state filled the '${slot.slot}' slot twice`);
      }
      if (slot.targetId !== this.state.target.targetId) {
        throw new HarnessError("review_mismatch", "the reviewed state forged the slot's target");
      }
      if (slot.filledAt !== attempt.createdAt) {
        throw new HarnessError("review_mismatch", "the reviewed state forged the slot's filledAt");
      }
      filledKinds.add(slot.slot);
    }

    this.state = structuredClone(next);
    this.persist();
  }

  get phase(): Phase {
    return this.state.phase;
  }

  /** The learner's next message is a production: source hidden and awaiting one. */
  awaitingAttempt(): boolean {
    return this.state.sourceVisibility === "hidden" && isProductionPhase(this.state.phase);
  }

  /** Host-side act of closing the source (the learner's /close or the tutor's `attempt`). */
  closeSource(): void {
    this.transition("ClosedAttempt");
  }

  /**
   * S-244 — host-side act of binding a reading block: open the block for
   * reading without waiting for a tutor turn. Allowed only from Target,
   * Advance or Schedule, and only for a reading target; the phase rule still
   * makes the source visible.
   */
  openReading(): void {
    const phase = this.state.phase;
    if (phase !== "Target" && phase !== "Advance" && phase !== "Schedule") {
      throw new HarnessError(
        "open_reading_not_allowed",
        `openReading is not authorized in phase '${phase}' (allowed: Target, Advance, Schedule)`,
      );
    }
    if (this.state.target.domainId !== "reading.generic") {
      throw new HarnessError(
        "not_reading_target",
        `openReading is only for a reading target (got '${this.state.target.domainId}')`,
      );
    }
    this.transition("Input");
  }

  /**
   * The learner produced something. Accepted only in a production phase, with
   * the source hidden and in the pack's format. Records the attempt with the
   * hint level in force; writes at most one slot.
   */
  submitAttempt(raw: string): AttemptOutcome {
    const phaseWhenProduced = this.state.phase;
    // An exam closes at its deadline: the answer is refused and the session is
    // handed in, so what follows is review and never credits (S-102).
    if (this.inExamBeforeSubmission() && this.deadlinePassed()) {
      this.state.submittedAt = this.clock.now().toISOString();
      this.persist();
      throw new HarnessError("exam_time_over", `the exam deadline '${this.state.deadlineAt ?? ""}' has passed`);
    }
    if (this.state.sourceVisibility !== "hidden") {
      this.violate("attempt_with_source_visible", `phase=${phaseWhenProduced}`);
      throw new HarnessError("attempt_with_source_visible");
    }
    if (!isProductionPhase(phaseWhenProduced)) {
      throw new HarnessError("not_awaiting_attempt");
    }
    const parsed = this.pack.parseSubmission(raw);
    if (parsed.formatError !== null) {
      throw new HarnessError("format_error", parsed.formatError);
    }
    // The verifier checks the item the learner is actually solving, not the original target.
    const itemTarget: Target = { ...this.state.target, publicParameters: this.state.currentItem.publicParameters };
    const verification = this.pack.verify(itemTarget, parsed.values);
    // The exposure this attempt met is recorded as it is now, before the
    // attempt can change the taint; a retrieval sitting tags only the attempt
    // that answers it (S-33, audit C-01/C-02). A review answer after the exam
    // was handed in is tainted by definition: it never credits.
    const examReview = this.state.mode === "exam_simulation" && this.state.submittedAt !== null;
    const taintAtProduction = this.state.itemTainted || examReview;
    const openRetrievalSessionId = this.state.retrievalSessionId;
    const resumedAfterPause = this.pendingResumedAfterPause && (this.state.mode ?? "study") === "diagnostic_training";
    this.pendingResumedAfterPause = false;
    const attempt = {
      attemptId: this.clock.id(),
      targetId: this.state.target.targetId,
      sessionId: this.state.sessionId,
      phase: phaseWhenProduced,
      itemId: this.state.currentItem.itemId,
      production: parsed.production,
      values: parsed.values,
      sourceVisibility: "hidden",
      hintLevel: this.state.hintLevel,
      verification,
      itemTaintedAtProduction: taintAtProduction,
      ...(openRetrievalSessionId === null ? {} : { retrievalSessionId: openRetrievalSessionId }),
      ...(resumedAfterPause ? { resumedAfterPause: true } : {}),
      createdAt: this.clock.now().toISOString(),
    } satisfies Attempt;
    const attemptIndex = this.state.attempts.length;
    this.state.attempts.push(attempt);

    const hintAtProduction = this.state.hintLevel;
    // A retrieval sitting fills at most `later_retrieval`; it never doubles as a
    // closed production of the original item.
    const retrievalSessionId = openRetrievalSessionId;
    this.state.retrievalSessionId = null;
    const candidate =
      retrievalSessionId === null
        ? slotForAttempt(
            this.state.target,
            phaseWhenProduced,
            hintAtProduction,
            verification.ok,
            taintAtProduction ||
              correctedBefore(this.state.attempts, attemptIndex) ||
              solvedBefore(this.state.attempts, attemptIndex),
          )
        : null;
    let slotFilled: SlotKind | null = null;
    if (candidate && !this.hasSlot(candidate)) {
      this.state.slots.push({
        targetId: this.state.target.targetId,
        slot: candidate,
        attemptId: attempt.attemptId,
        filledAt: attempt.createdAt,
      });
      slotFilled = candidate;
    }
    if (hintRank(hintAtProduction) > hintRank("H0")) this.state.itemTainted = true;

    // Later retrieval: only a correct, unaided retrieval in a session other than
    // the one that filled `closed_production` counts (docs/specs/S-07.md).
    if (retrievalSessionId !== null && this.state.schedule) {
      // The exercise is bound to the session that filled `closed_production`; if
      // that attempt is no longer loaded, the bound session is still the answer.
      const closedSession = this.sessionFilling("closed_production") ?? this.state.sessionId;
      if (closedSession !== retrievalSessionId) {
        const counted = !examReview && verification.ok && isUnaided(hintAtProduction);
        this.state.schedule = recordRetrieval(
          this.state.schedule,
          counted,
          retrievalSessionId,
          new Date(attempt.createdAt),
        ).entry;
        if (
          counted &&
          this.state.target.requiredSlots.includes("later_retrieval") &&
          !this.hasSlot("later_retrieval")
        ) {
          this.state.slots.push({
            targetId: this.state.target.targetId,
            slot: "later_retrieval",
            attemptId: attempt.attemptId,
            filledAt: attempt.createdAt,
          });
          slotFilled = "later_retrieval";
        }
      }
    }

    this.state.phase = "Diagnose";
    this.state.sourceVisibility = "hidden";
    this.persist();
    return {
      attempt,
      verification,
      slotFilled,
      slotsRemaining: slotsRemaining(this.state.target, this.state.slots),
      phase: this.state.phase,
    };
  }

  /**
   * Host operation: the learner hands the exam in (S-104's `/exam submit` also
   * reaches the deadline through `submitAttempt`). Review opens and every answer
   * produced from now on is tainted: it never credits. Idempotent.
   */
  submitExam(now: Date = this.clock.now()): { submittedAt: string } {
    if ((this.state.mode ?? "study") !== "exam_simulation") {
      throw new HarnessError("not_exam_mode", "only an exam_simulation is handed in");
    }
    const submittedAt = this.state.submittedAt ?? now.toISOString();
    this.state.submittedAt = submittedAt;
    this.persist();
    return { submittedAt };
  }

  /** An exam that has not been handed in yet is the only one whose actions are narrowed. */
  private inExamBeforeSubmission(): boolean {
    return (this.state.mode ?? "study") === "exam_simulation" && this.state.submittedAt === null;
  }

  private deadlinePassed(): boolean {
    if (this.state.deadlineAt === null || this.state.deadlineAt === undefined) return false;
    return this.clock.now().getTime() > new Date(this.state.deadlineAt).getTime();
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
            instruction: this.pack.canonicalInstruction(
              r["actionKind"] as TutorTurn["actionKind"],
              (r["hintLevel"] as HintLevel) ?? "none",
              this.state.currentItem.publicParameters,
            ),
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
  requestSchedule(
    question: string,
    dueAt: Date = nextDueAt(0, this.clock.now()),
  ): { ok: true; entry: ScheduleEntry } | { ok: false; reason: string } {
    const picks = this.currentPicks();
    if (!mayCreateSchedule(this.state.target, this.state.slots, picks)) {
      this.violate(
        "schedule_without_fluency",
        `retention=${this.state.target.retention} remaining=${slotsRemaining(this.state.target, this.state.slots).join(",")}`,
      );
      return { ok: false, reason: "fluency not granted: retention must be fluente and all unaided slots filled" };
    }
    const entry: ScheduleEntry = {
      targetId: this.state.target.targetId,
      question,
      dueAt: dueAt.toISOString(),
      retrievals: 0,
      archived: false,
    };
    this.state.schedule = entry;
    this.state.phase = "Schedule";
    this.persist();
    return { ok: true, entry };
  }

  /**
   * Creates the schedule when the fluency conditions hold and none exists yet;
   * otherwise returns null and records no violation. S-248: an effectively
   * fluent target with a confirmed pick asks for that item (`item:<itemId>`),
   * never the generic statement; targets without a pick keep the statement.
   * The first due date is one heuristic interval from now. Does not change the
   * phase. Idempotent: an existing entry is left untouched.
   */
  scheduleIfFluent(): ScheduleEntry | null {
    if (this.state.schedule) return null;
    const picks = this.currentPicks();
    if (!mayCreateSchedule(this.state.target, this.state.slots, picks)) return null;
    const pick = confirmedPickFor(this.state.target, picks);
    const question =
      pick?.itemId !== undefined && pick.itemId.trim() !== ""
        ? `item:${pick.itemId.trim()}`
        : this.state.target.statement;
    const entry: ScheduleEntry = {
      targetId: this.state.target.targetId,
      question,
      dueAt: nextDueAt(0, this.clock.now()).toISOString(),
      retrievals: 0,
      archived: false,
    };
    this.state.schedule = entry;
    this.persist();
    return entry;
  }

  /**
   * Host operation: open a later retrieval sitting for a due schedule entry.
   *
   * The exercise stays bound to its original store session; `sessionId` names
   * this sitting. A correct unaided retrieval counts only when that sitting is
   * different from the one that filled `closed_production`.
   *
   * The question shown is the schedule's statement — the target's original item —
   * so the sitting pins `currentItem` to that item whatever item (original,
   * isomorph, selection) was current before. A refusal changes nothing, the
   * current item included.
   */
  startRetrievalSession(sessionId: string, now: Date = this.clock.now()): { ok: boolean; reason?: string } {
    const entry = this.state.schedule;
    if (!entry) return { ok: false, reason: "no schedule entry" };
    if (entry.archived) return { ok: false, reason: "schedule is archived" };
    if (new Date(entry.dueAt).getTime() > now.getTime()) {
      return { ok: false, reason: `not due until ${entry.dueAt}` };
    }
    if (this.state.retrievalSessionId !== null) {
      return { ok: false, reason: "a retrieval attempt is already open" };
    }
    const pickedItemId = itemReferenceId(entry.question);
    this.state.currentItem =
      pickedItemId === null
        ? {
            itemId: this.state.target.targetId,
            publicParameters: this.state.target.publicParameters,
            kind: "original",
          }
        : {
            itemId: pickedItemId,
            publicParameters: { ...this.state.target.publicParameters, itemId: pickedItemId },
            kind: "original",
          };
    this.state.retrievalSessionId = sessionId;
    this.state.phase = "ClosedAttempt";
    this.state.sourceVisibility = "hidden";
    this.state.hintLevel = "none";
    this.persist();
    return { ok: true };
  }

  // ---- internals ------------------------------------------------------------

  private currentPicks(): readonly RetentionPickLike[] {
    return this.store.retentionPicks?.({ targetId: this.state.target.targetId }) ?? [];
  }

  private hasSlot(slot: SlotKind): boolean {
    return this.state.slots.some((filled) => filled.slot === slot);
  }

  /** Session that produced the attempt behind `slot`, if that attempt is loaded. */
  private sessionFilling(slot: SlotKind): string | null {
    const record = this.state.slots.find((filled) => filled.slot === slot);
    if (!record) return null;
    const attempt = this.state.attempts.find((candidate) => candidate.attemptId === record.attemptId);
    return attempt?.sessionId ?? null;
  }

  private apply(turn: TutorTurn): TurnDecision {
    const errors: string[] = [];
    const phase = this.state.phase;
    const target = this.state.target;

    if (narratesMastery(turn.instruction)) {
      errors.push("instruction narrates mastery; the harness writes slots, not prose");
      return this.reject("mastery_in_prose", errors);
    }
    // An exam before submission refuses help by mode, before phase: the tutor
    // must not hint, reveal, diagnose or intervene while the learner answers.
    if (this.inExamBeforeSubmission()) {
      const forbidden = examForbidden(turn);
      if (forbidden) {
        errors.push(`'${forbidden}' is not allowed in an exam_simulation before submission`);
        return this.reject("mode_forbids_action", errors);
      }
    }
    const actions = allowedActions(phase, {
      mode: this.state.mode ?? "study",
      submitted: this.state.submittedAt !== null,
    });
    if (!actions.includes(turn.actionKind)) {
      errors.push(`action '${turn.actionKind}' not authorized in phase '${phase}' (allowed: ${actions.join(", ")})`);
      return this.reject("phase_not_authorized", errors);
    }
    // A new item that can fill no slot only costs the learner time and requests
    // (S-47): the attempt after vary can only refill `new_item_execution`, and
    // the attempt after select_model only `unlabelled_selection`.
    if (
      (turn.actionKind === "vary" || turn.actionKind === "select_model") &&
      !variationCanCredit(turn.actionKind, this.state.slots)
    ) {
      errors.push("nothing left to credit with a new item: stop (Gate)");
      return this.reject("phase_not_authorized", errors);
    }
    if (
      phase === "Diagnose" &&
      turn.actionKind === "retry" &&
      itemSpent(this.state.attempts, this.state.currentItem.itemId)
    ) {
      errors.push("the current item is spent: vary or select_model, stop or read");
      return this.reject("phase_not_authorized", errors);
    }
    if (turn.actionKind === "advance" && !advanceAllowed(target, phase, this.state.slots)) {
      const missing = slotsRemaining(target, this.state.slots).filter((slot) => slot !== "later_retrieval");
      errors.push(
        missing.length > 0
          ? `advance for a '${target.retention}' target from phase '${phase}' requires the slots: ${missing.join(", ")}`
          : `advance is authorized only from Gate (current phase '${phase}')`,
      );
      return this.reject("phase_not_authorized", errors);
    }
    // A cue is never acceptable while the source is about to be hidden, whatever
    // the action; a hint with `reveal` is the only turn allowed to state a value.
    if (visibilityForPhase(phaseAfterAction(turn.actionKind)) === "hidden") {
      const cue = leaksHiddenCue(turn.instruction, target.hiddenCues);
      if (cue) {
        errors.push(`instruction reveals hidden cue '${cue}'`);
        return this.reject("hidden_cue_leaked", errors);
      }
    }
    const revealTurn = turn.actionKind === "hint" && turn.hintLevel === "reveal";
    if (!revealTurn && this.state.hintLevel !== "reveal") {
      const leaked = revealsExpectedValue(turn.instruction, this.state.attempts.at(-1)?.verification);
      if (leaked) {
        errors.push(`instruction contains the expected value for '${leaked}'`);
        return this.reject("early_reveal", errors);
      }
    }
    if (turn.actionKind === "hint" && turn.hintLevel === "reveal") {
      // Only the attempts of the current retrieval sitting count: older
      // sittings answered the same original item and must not pool in.
      const insisted = attemptsInCurrentSitting(this.state.attempts, this.state.currentItem.itemId);
      if (insisted < 2) {
        errors.push("reveal before the learner insisted (fewer than two attempts on the current item)");
        return this.reject("early_reveal", errors);
      }
    }

    // A vary/select_model binds an item the tutor has not seen yet. The harness
    // drew it in advance and refuses an instruction that states another item:
    // the learner would otherwise answer an item nobody asked (S-44).
    let variation: ReturnType<Harness["previewVariation"]> | null = null;
    if (turn.actionKind === "vary" || turn.actionKind === "select_model") {
      variation = this.previewVariation(turn.actionKind);
      const contradiction = this.pack.contradictsItem?.(turn.instruction, variation.publicParameters) ?? null;
      if (contradiction) {
        errors.push(`the instruction states parameters that are not the new item's: ${contradiction}; use next_item`);
        return this.reject("invalid_turn_object", errors);
      }
    }

    // A retry or hint keeps the current item, so its instruction may not describe
    // another one: the learner would solve an item nobody verifies (S-50). The
    // same check reaches here for every action that binds or keeps an item.
    if (turn.actionKind === "retry" || turn.actionKind === "hint") {
      const contradiction =
        this.pack.contradictsItem?.(turn.instruction, this.state.currentItem.publicParameters) ?? null;
      if (contradiction) {
        errors.push(
          `the instruction states parameters that are not the current item's: ${contradiction}; to give a new item use vary (next_item_if_vary)`,
        );
        return this.reject("invalid_turn_object", errors);
      }
    }

    // Accept: the harness, not the model, decides phase and visibility.
    const nextPhase = phaseAfterAction(turn.actionKind);
    this.state.phase = nextPhase;
    this.state.sourceVisibility = visibilityForPhase(nextPhase);
    if (turn.actionKind === "hint") {
      this.state.hintLevel = turn.hintLevel;
      this.state.lastDiagnosis = turn.diagnosis;
      // Exposure taints the item the moment the hint is accepted, not only when
      // an attempt is produced under it: lowering the hint afterwards cannot
      // launder what the learner already saw (S-22, invariant 1).
      if (hintRank(turn.hintLevel) > hintRank("H0")) this.state.itemTainted = true;
      // Diagnosis is recorded on the attempt it explains.
      const last = this.state.attempts.at(-1);
      if (last && !last.diagnosis && turn.diagnosis) last.diagnosis = turn.diagnosis;
    } else if (turn.actionKind === "vary" || turn.actionKind === "select_model") {
      this.state.hintLevel = "none";
      this.state.itemTainted = false;
      if (!variation) throw new HarnessError("no_variation", "vary without a previewed item");
      // The pack, never the model, defines the new item's public parameters;
      // the item bound is exactly the one `previewVariation` showed.
      this.state.currentItem = {
        itemId: this.clock.id(),
        publicParameters: variation.publicParameters,
        kind: variation.kind,
      };
    } else if (turn.actionKind === "attempt" || turn.actionKind === "read" || turn.actionKind === "advance") {
      // A fresh attempt on the same item keeps the hint in force; reading resets nothing.
    }
    // Every help in diagnostic training is recorded, hint level and time
    // included, so the aid the learner received is auditable (S-102).
    if (
      (this.state.mode ?? "study") === "diagnostic_training" &&
      (turn.actionKind === "hint" || (phase === "Intervene" && turn.actionKind === "retry"))
    ) {
      this.store.appendHelpEvent({
        sessionId: this.state.sessionId,
        at: this.clock.now().toISOString(),
        kind: turn.actionKind === "hint" ? "hint" : "intervene",
        hintLevel: this.state.hintLevel,
      });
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

/** S-248 — `item:<itemId>` is the schedule question of a picked reading item. */
function itemReferenceId(question: string): string | null {
  const prefix = "item:";
  if (!question.startsWith(prefix)) return null;
  const itemId = question.slice(prefix.length).trim();
  return itemId === "" ? null : itemId;
}
