/**
 * Reviews of verification results and diagnoses (S-08).
 *
 * A contest is the learner's challenge to a judgment the harness made. The
 * harness records the contest, its justification, the decision and the
 * rationale; the tutor never adjudicates and cannot declare a judgment
 * incontestable. Pure in-memory logic: persistence is injected through
 * `ContestStore`.
 *
 * An upheld verification contest makes the contested attempt count again for
 * slot assignment. Only that attempt is reconsidered: the other slots already
 * written by the harness are untouched, and an attempt produced under a hint
 * above H0 (or with the source visible) still fills nothing.
 */
import { type Clock, systemClock } from "./controller.ts";
import { correctedBefore, isUnaided, slotForAttempt, solvedBefore, taintedAtProduction } from "./policy.ts";
import type { ExerciseState } from "./types.ts";

export type ContestKind = "verification" | "diagnosis";

export type ContestOutcome = "pending" | "upheld" | "rejected";

/** Outcomes a host may record. A contest is born `pending`. */
export type ContestDecision = Exclude<ContestOutcome, "pending">;

export interface Contest {
  contestId: string;
  sessionId: string;
  /** The single attempt whose judgment is contested. */
  attemptId: string;
  kind: ContestKind;
  justification: string;
  outcome: ContestOutcome;
  rationale: string | null;
  openedAt: string;
  decidedAt: string | null;
}

/** Persistence contract for the append-only contest history. */
export interface ContestStore {
  saveContest(contest: Contest): void;
  getContest(contestId: string): Contest | null;
  listContests(sessionId: string): Contest[];
}

export class ContestError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "ContestError";
  }
}

/**
 * Opens a contest against one attempt. The contest starts pending: the
 * decision is a host action, never the tutor's. Stored immediately so the
 * learner's justification survives a restart even before adjudication.
 */
export function openContest(
  attemptId: string,
  kind: ContestKind,
  justification: string,
  state: ExerciseState,
  store: ContestStore,
  clock: Clock = systemClock,
): Contest {
  const text = justification.trim();
  if (!text) {
    throw new ContestError("contest_without_justification", "a contest needs the learner's justification");
  }
  const attempt = state.attempts.find((candidate) => candidate.attemptId === attemptId);
  if (!attempt) {
    throw new ContestError("unknown_attempt", `no attempt '${attemptId}' in session '${state.sessionId}'`);
  }
  if (kind === "verification" && (!attempt.verification || attempt.verification.ok)) {
    throw new ContestError("nothing_to_contest", "the attempt has no failed verification to contest");
  }
  if (kind === "diagnosis" && !attempt.diagnosis) {
    throw new ContestError("nothing_to_contest", "the attempt has no recorded diagnosis to contest");
  }

  const contest: Contest = {
    contestId: clock.id(),
    sessionId: state.sessionId,
    attemptId,
    kind,
    justification: text,
    outcome: "pending",
    rationale: null,
    openedAt: clock.now().toISOString(),
    decidedAt: null,
  };
  store.saveContest(contest);
  return contest;
}

/**
 * Records the host's decision on a pending contest and applies it to `state`.
 * An upheld contest re-evaluates the contested attempt only; a rejected one
 * leaves the pedagogical state byte-for-byte equal, but the history keeps the
 * rationale.
 */
export function decide(
  contestId: string,
  outcome: ContestDecision,
  rationale: string,
  state: ExerciseState,
  store: ContestStore,
  clock: Clock = systemClock,
): { contest: Contest; state: ExerciseState } {
  const existing = store.getContest(contestId);
  if (!existing) {
    throw new ContestError("unknown_contest", `no contest '${contestId}'`);
  }
  if (existing.sessionId !== state.sessionId) {
    throw new ContestError("session_mismatch", `contest '${contestId}' belongs to another session`);
  }
  if (existing.outcome !== "pending") {
    throw new ContestError("already_decided", `contest '${contestId}' was already ${existing.outcome}`);
  }
  const text = rationale.trim();
  if (!text) {
    throw new ContestError("decision_without_rationale", "a decision needs a rationale");
  }

  const decided: Contest = {
    ...existing,
    outcome,
    rationale: text,
    decidedAt: clock.now().toISOString(),
  };
  store.saveContest(decided);
  return { contest: decided, state: reapply(state, [decided]) };
}

/**
 * Re-runs slot assignment for the attempts named by upheld contests.
 *
 * The contested verification was recorded as failed, so the attempt never had
 * a chance to fill its slot. Upholding the contest restores that chance, using
 * the same rules as `Harness.submitAttempt`: the source must have been hidden,
 * the hint must be unaided, the attempt must not already own a slot, its item
 * must not have been corrected before it was produced, and the slot must be
 * the one its phase earns (later retrieval excepted). Upholding it also lifts
 * the recorded failure — the earlier attempt no longer failed — so later
 * attempts on the same item are not corrections (S-39). Upheld diagnosis
 * contests clear the contested diagnosis without touching slots.
 */
export function reapply(state: ExerciseState, contests: readonly Contest[] = []): ExerciseState {
  const next = structuredClone(state);
  const upheld = contests.filter((contest) => contest.outcome === "upheld");
  const upheldVerifications = new Set(
    upheld.filter((contest) => contest.kind === "verification").map((contest) => contest.attemptId),
  );
  const upheldDiagnoses = new Set(
    upheld.filter((contest) => contest.kind === "diagnosis").map((contest) => contest.attemptId),
  );

  let diagnosisCleared = false;
  for (const attempt of next.attempts) {
    if (upheldDiagnoses.has(attempt.attemptId)) {
      delete attempt.diagnosis;
      diagnosisCleared = true;
    }
  }
  if (
    diagnosisCleared &&
    next.lastDiagnosis !== null &&
    !next.attempts.some((attempt) => attempt.diagnosis === next.lastDiagnosis)
  ) {
    next.lastDiagnosis = null;
  }

  for (const [index, attempt] of next.attempts.entries()) {
    if (!upheldVerifications.has(attempt.attemptId)) continue;
    // Only a failed verification can be overturned; a passing one already had
    // its chance when the harness recorded the attempt.
    if (attempt.verification?.ok !== false) continue;

    // The contest upheld the production: the recorded verification is no longer
    // a failure, so later attempts on the item are not correcting it (S-39).
    attempt.verification = { ...attempt.verification, ok: true };

    if (next.slots.some((slot) => slot.attemptId === attempt.attemptId)) continue;
    if (attempt.sourceVisibility !== "hidden" || !isUnaided(attempt.hintLevel)) continue;

    // The attempt is judged exactly as it was produced: its own phase, its own
    // hint, and the item's taint at that moment. The taint recorded at
    // production wins; only an attempt written before migration 4 falls back to
    // inferring it from earlier attempts' hints.
    const tainted = taintedAtProduction(next.attempts, index);
    const slot = slotForAttempt(
      next.target,
      attempt.phase,
      attempt.hintLevel,
      true,
      tainted || correctedBefore(next.attempts, index) || solvedBefore(next.attempts, index),
    );
    // A retrieval sitting is a distinct act: upholding its failed verification
    // never manufactures the later-retrieval slot.
    if (!slot || slot === "later_retrieval") continue;
    if (next.slots.some((filled) => filled.slot === slot)) continue;
    next.slots.push({
      targetId: next.target.targetId,
      slot,
      attemptId: attempt.attemptId,
      filledAt: attempt.createdAt,
    });
  }

  return next;
}
