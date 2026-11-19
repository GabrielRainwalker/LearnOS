/**
 * Course order and eligibility (S-63).
 *
 * The rule of what comes next is pure: the chosen course is an ordered list of
 * target ids, and a target is eligible when its own objective is not met yet and
 * every dependency's objective is. `objectiveMet` (S-64) is the only notion of
 * "met"; `filledSlotsByTarget` (S-62) is the only source of filled slots.
 * `src/core` imports nothing outside itself.
 */
import { objectiveMet } from "./policy.ts";
import type { Course, SlotKind, Target } from "./types.ts";

export type NextDecision =
  | { kind: "start"; targetId: string }
  | { kind: "course_done" }
  | { kind: "blocked"; waitingOn: { targetId: string; missingDeps: string[] }[] };

/**
 * First target in course order whose objective is not met and whose deps'
 * objectives all are. When no such target exists, `course_done` if every target
 * is present and met, otherwise `blocked` naming each waiting target and its
 * missing deps. An empty `missingDeps` means the course entry names no catalog
 * target (round-trip corruption): it can never be met, so it is never done.
 */
export function nextTarget(
  course: Course,
  targets: ReadonlyMap<string, Target>,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
): NextDecision {
  const waitingOn: { targetId: string; missingDeps: string[] }[] = [];

  for (const targetId of course.targets) {
    const target = targets.get(targetId);
    if (target === undefined) {
      waitingOn.push({ targetId, missingDeps: [] });
      continue;
    }
    if (isMet(target, filled)) continue;

    const missingDeps = (target.deps ?? []).filter((dep) => {
      const dependency = targets.get(dep);
      return dependency === undefined || !isMet(dependency, filled);
    });

    if (missingDeps.length === 0) return { kind: "start", targetId };
    waitingOn.push({ targetId, missingDeps });
  }

  return waitingOn.length === 0 ? { kind: "course_done" } : { kind: "blocked", waitingOn };
}

function isMet(target: Target, filled: ReadonlyMap<string, readonly SlotKind[]>): boolean {
  const slots = filled.get(target.targetId) ?? [];
  return objectiveMet(
    target,
    slots.map((slot) => ({ slot })),
  );
}
