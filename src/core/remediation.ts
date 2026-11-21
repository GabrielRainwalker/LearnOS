/**
 * Remediation (S-73): the stored plan and the retest rule.
 *
 * A confirmed gap (S-72) names a skill, not a target. The remediation starts
 * from a catalog target that carries the skill and its retest is an ordinary
 * closed execution of a derived target: only that derived target's own
 * `closed_production` slot closes the gap, never a slot of the original.
 *
 * Planning the microlesson moved to `src/ingestion/remediation.ts` (S-76): it
 * derives a practice, and `src/core` imports nothing outside itself.
 *
 * Pure: no Pi, no SQLite, no I/O, no import outside `src/core`.
 */
import type { Diagnosis, SlotKind, Target } from "./types.ts";

/** A remediation is open until its retest passes, or is abandoned explicitly. */
export type RemediationStatus = "open" | "passed" | "abandoned";

/**
 * The stored shape of a derived practice: its own identity, its lineage, and
 * the target fields it exercises. `src/ingestion` produces it; core only names
 * what a remediation record keeps.
 */
export interface DerivedRemediationTarget extends Target {
  readonly itemId: string;
  readonly lineage: { readonly from: string };
}

export interface RemediationPlan {
  remediationId: string;
  skill: string;
  diagnosis: Diagnosis;
  fromTargetId: string;
  derived: DerivedRemediationTarget;
  /** The attempts that confirmed the gap (oldest first). */
  gapAttemptIds: string[];
}

/** A stored remediation: the plan plus the session and lifecycle of the retest. */
export interface RemediationRecord extends RemediationPlan {
  sessionId: string;
  status: RemediationStatus;
  openedAt: string;
  closedAt: string | null;
}

/**
 * A retest passes when the derived target's `closed_production` slot was
 * filled. Invariant 1 already guarantees the slot was unaided, hidden and not
 * a repeated corrected item; there is no second judgement here.
 */
export function retestPassed(filled: readonly SlotKind[]): boolean {
  return filled.includes("closed_production");
}
