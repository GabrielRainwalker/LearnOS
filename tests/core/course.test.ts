/**
 * S-63 — what comes next in a course.
 *
 * `nextTarget` is pure: course order, the target map and the filled slots are
 * the only inputs. "Met" is `objectiveMet` (S-64), so the objective of every
 * dependency is judged exactly like the objective of the candidate.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { nextTarget } from "../../src/core/course.ts";
import type { Course, SlotKind, Target } from "../../src/core/types.ts";

function target(targetId: string, options: { deps?: string[]; slots?: SlotKind[] } = {}): Target {
  return {
    targetId,
    statement: `Alvo ${targetId}`,
    domainId: "test.pack",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: options.slots ?? ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    ...(options.deps ? { deps: options.deps } : {}),
  };
}

function course(...targetIds: string[]): Course {
  return { courseId: "course", title: "Percurso de teste", discipline: "Teste", targets: targetIds };
}

function targetMap(...targets: Target[]): Map<string, Target> {
  return new Map(targets.map((entry) => [entry.targetId, entry]));
}

function filledSlots(slots: Record<string, readonly SlotKind[]>): Map<string, readonly SlotKind[]> {
  return new Map(Object.entries(slots));
}

const CLOSED: readonly SlotKind[] = ["closed_production"];
const CLOSED_AND_NEW: readonly SlotKind[] = ["closed_production", "new_item_execution"];

describe("S-63 — course order and eligibility", () => {
  it("nextTarget follows course order and skips targets whose objective is met", () => {
    const first = target("first", { slots: ["closed_production", "new_item_execution"] });
    const second = target("second");
    const third = target("third");
    // The map is deliberately out of course order: the course decides.
    const set = targetMap(third, second, first);

    assert.deepEqual(nextTarget(course("first", "second", "third"), set, filledSlots({})), {
      kind: "start",
      targetId: "first",
    });

    assert.deepEqual(
      nextTarget(course("first", "second", "third"), set, filledSlots({ first: CLOSED_AND_NEW })),
      { kind: "start", targetId: "second" },
      "the met first target is skipped",
    );

    assert.deepEqual(
      nextTarget(course("first", "second", "third"), set, filledSlots({ first: CLOSED_AND_NEW, second: CLOSED })),
      { kind: "start", targetId: "third" },
      "both met targets are skipped and the next one in course order starts",
    );
  });

  it("a target whose dependency is not met is never chosen", () => {
    const foundation = target("foundation");
    const dependent = target("dependent", { deps: ["foundation"] });
    const set = targetMap(foundation, dependent);

    const blocked = nextTarget(course("dependent"), set, filledSlots({}));
    assert.equal(blocked.kind, "blocked");
    assert.deepEqual(blocked, {
      kind: "blocked",
      waitingOn: [{ targetId: "dependent", missingDeps: ["foundation"] }],
    });
    assert.notEqual(blocked.kind, "start", "the unmet dependency keeps the target out of reach");

    assert.deepEqual(nextTarget(course("dependent"), set, filledSlots({ foundation: CLOSED })), {
      kind: "start",
      targetId: "dependent",
    });

    assert.deepEqual(nextTarget(course("foundation", "dependent"), set, filledSlots({})), {
      kind: "start",
      targetId: "foundation",
    });
  });

  it("course_done when every target is met; blocked lists the missing deps", () => {
    const first = target("first");
    const second = target("second");
    const set = targetMap(first, second);

    assert.deepEqual(nextTarget(course("first", "second"), set, filledSlots({ first: CLOSED, second: CLOSED })), {
      kind: "course_done",
    });

    const foundation = target("foundation");
    const sibling = target("sibling");
    const waiting = target("waiting", { deps: ["foundation", "sibling"] });
    const waitingSet = targetMap(foundation, sibling, waiting);

    assert.deepEqual(
      nextTarget(course("waiting"), waitingSet, filledSlots({ sibling: CLOSED })),
      {
        kind: "blocked",
        waitingOn: [{ targetId: "waiting", missingDeps: ["foundation"] }],
      },
      "only the dependency whose objective is not met is named",
    );

    assert.deepEqual(
      nextTarget(course("waiting"), waitingSet, filledSlots({})),
      {
        kind: "blocked",
        waitingOn: [{ targetId: "waiting", missingDeps: ["foundation", "sibling"] }],
      },
      "every missing dependency is named",
    );

    // A course entry that names no catalog target can never be met, so the
    // course is not done: the empty `missingDeps` marks the absent target.
    assert.deepEqual(
      nextTarget(course("first", "ghost"), targetMap(first), filledSlots({ first: CLOSED })),
      { kind: "blocked", waitingOn: [{ targetId: "ghost", missingDeps: [] }] },
      "course_done requires every target to be present and met",
    );
  });
});
