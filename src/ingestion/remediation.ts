/**
 * Remediation planning (S-73), moved out of `src/core` in S-76.
 *
 * The plan derives a practice from an ingested target, so it lives in
 * `src/ingestion`: core imports nothing outside itself, and ingestion may
 * import core and state but never a pack. The caller passes the pack's
 * `varyItem`, bound to the pack, so ingestion never names `DomainPack`.
 */
import type { CatalogSet, Gap } from "../core/gaps.ts";
import type { RemediationPlan } from "../core/remediation.ts";
import { type DerivedTarget, derivePractice } from "./derived-practice.ts";

/**
 * Picks the catalog target carrying `gap.skill` and asks the caller's pack for
 * a new item, wrapped as a `consultar` derived practice with lineage to the
 * original. The item id is `<targetId>-rem-<n>`; when that id (or a later one)
 * is already in `spent`, the sequence advances, so the learner never repeats
 * an item.
 */
export function planRemediation(
  gap: Gap,
  catalog: CatalogSet,
  vary: (
    base: Readonly<Record<string, unknown>>,
    seed: number,
  ) => { publicParameters: Record<string, unknown>; summary: string },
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

  const varied = vary(original.publicParameters, sequence);
  const derived: DerivedTarget = derivePractice(
    original,
    { itemId, publicParameters: varied.publicParameters },
    "consultar",
  );

  return {
    remediationId: `rem-${original.targetId}-${sequence}`,
    skill: gap.skill,
    diagnosis: gap.diagnosis,
    fromTargetId: original.targetId,
    derived,
    gapAttemptIds: [...gap.attempts],
  };
}

function derivedItemId(targetId: string, sequence: number): string {
  return `${targetId}-rem-${sequence}`;
}
