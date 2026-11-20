/**
 * Remediation (S-73): a derived microlesson and a closed retest.
 *
 * A confirmed gap (S-72) names a skill, not a target. The remediation starts
 * from a catalog target that carries the skill, asks its pack for a fresh item
 * through the same `varyItem` call `vary` uses, and records lineage to both the
 * original target and the gap's supporting attempts. The retest is an ordinary
 * closed execution of that derived target: only its own `closed_production`
 * slot closes the gap, never a slot of the original.
 *
 * Pure: no Pi, no SQLite, no I/O.
 */
import { type DerivedTarget, derivePractice } from "../ingestion/derived-practice.ts";
import type { DomainPack } from "../packs/pack.ts";
import type { CatalogSet, Gap } from "./gaps.ts";
import type { Diagnosis, SlotKind } from "./types.ts";

/** A remediation is open until its retest passes, or is abandoned explicitly. */
export type RemediationStatus = "open" | "passed" | "abandoned";

export interface RemediationPlan {
  remediationId: string;
  skill: string;
  diagnosis: Diagnosis;
  fromTargetId: string;
  derived: DerivedTarget;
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
 * Picks the catalog target carrying `gap.skill` and asks its pack for a new
 * item, wrapped as a `consultar` derived practice with lineage to the original.
 * The item id is `<targetId>-rem-<n>`; when that id (or a later one) is already
 * in `spent`, the sequence advances, so the learner never repeats an item.
 */
export function planRemediation(
  gap: Gap,
  catalog: CatalogSet,
  pack: DomainPack,
  spent: ReadonlySet<string>,
  n: number,
): RemediationPlan {
  const original = catalog.targets.find((target) => target.skills?.includes(gap.skill) ?? false);
  if (!original) throw new Error(`remediation: no catalog target carries skill '${gap.skill}'`);

  let sequence = Number.isInteger(n) && n > 0 ? n : 1;
  let itemId = derivedItemId(original.targetId, sequence);
  while (spent.has(itemId)) {
    sequence += 1;
    itemId = derivedItemId(original.targetId, sequence);
  }

  const varied = pack.varyItem(original.publicParameters, sequence);
  const derived = derivePractice(original, { itemId, publicParameters: varied.publicParameters }, "consultar");

  return {
    remediationId: `rem-${original.targetId}-${sequence}`,
    skill: gap.skill,
    diagnosis: gap.diagnosis,
    fromTargetId: original.targetId,
    derived,
    gapAttemptIds: [...gap.attempts],
  };
}

/**
 * A retest passes when the derived target's `closed_production` slot was
 * filled. Invariant 1 already guarantees the slot was unaided, hidden and not
 * a repeated corrected item; there is no second judgement here.
 */
export function retestPassed(filled: readonly SlotKind[]): boolean {
  return filled.includes("closed_production");
}

function derivedItemId(targetId: string, sequence: number): string {
  return `${targetId}-rem-${sequence}`;
}
