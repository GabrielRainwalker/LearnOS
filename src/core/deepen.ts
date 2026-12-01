/**
 * S-160 — what the learner may deepen (ADR-017 §6).
 *
 * A subject opens for a comparative synthesis only when it is already fluent:
 * the same condition the schedule uses (invariant 5), not a second rule. The
 * pure predicate takes the slots the learner store has filled for the target;
 * `src/state` reads them with `filledSlotsByTarget`, the command and the web
 * view both call this function.
 */
import { mayCreateSchedule } from "./policy.ts";
import type { SlotKind, Target } from "./types.ts";

/**
 * True only for `retention: "fluente"` with every non-retrieval slot filled.
 * `later_retrieval` is the schedule's job and is never required here.
 */
export function deepenUnlocked(target: Target, filled: readonly SlotKind[]): boolean {
  return mayCreateSchedule(
    target,
    filled.map((slot) => ({ slot })),
  );
}
