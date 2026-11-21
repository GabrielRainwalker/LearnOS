/**
 * S-71 — the prerequisite tree, pure.
 *
 * `buildMap` reads only `deps` (S-62) for the shape and the marks it is given
 * for the labels; `renderMap` is the only formatter. "Met" is not decided here:
 * the caller passes `objectiveMet` (S-64) results, and S-72 will pass `gap`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildMap, type MapMark, type MapNode, renderMap } from "../../src/core/map.ts";
import type { Target, TargetRelation } from "../../src/core/types.ts";

function target(
  targetId: string,
  options: { deps?: string[]; relations?: TargetRelation[]; statement?: string } = {},
): Target {
  return {
    targetId,
    statement: options.statement ?? `Alvo ${targetId}`,
    domainId: "test.pack",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
    ...(options.deps ? { deps: options.deps } : {}),
    ...(options.relations ? { relations: options.relations } : {}),
  };
}

function marks(entries: Record<string, MapMark>): Map<string, MapMark> {
  return new Map(Object.entries(entries));
}

function ids(nodes: readonly MapNode[]): string[] {
  return nodes.map((node) => node.targetId);
}

describe("S-71 — prerequisite tree", () => {
  it("builds roots from targets without deps and nests dependants under each prerequisite", () => {
    const a = target("a");
    const b = target("b", { deps: ["a"] });
    const c = target("c", { deps: ["a"] });
    const d = target("d", { deps: ["b"] });
    const e = target("e", { deps: ["b", "c"] });

    const roots = buildMap([a, b, c, d, e], marks({}));

    assert.deepEqual(ids(roots), ["a"], "only the target without a dependency is a root");
    const nodeA = roots[0];
    assert.ok(nodeA);
    assert.deepEqual(ids(nodeA.children), ["b", "c"], "both dependants of a are children of a");

    const nodeB = nodeA.children[0];
    assert.ok(nodeB);
    assert.deepEqual(ids(nodeB.children), ["d", "e"], "b nests its direct dependants");

    const nodeC = nodeA.children[1];
    assert.ok(nodeC);
    assert.deepEqual(ids(nodeC.children), ["e"], "a target with two prerequisites appears under both");

    // The array order is the tie-breaker: a course passes its targets in course
    // order, so reversing it reverses the siblings, never the nesting.
    const reversed = buildMap([c, b, a], marks({}));
    assert.deepEqual(ids(reversed), ["a"]);
    const reversedA = reversed[0];
    assert.ok(reversedA);
    assert.deepEqual(ids(reversedA.children), ["c", "b"], "input order breaks ties");

    // A dependency outside the selection does not pull a target out of the roots.
    const partial = buildMap([b, d], marks({}));
    assert.deepEqual(ids(partial), ["b"], "a target whose dependencies are outside the selection is a root");
    const partialB = partial[0];
    assert.ok(partialB);
    assert.deepEqual(ids(partialB.children), ["d"]);
    assert.equal(partialB.mark, "open", "a missing mark never invents mastery");
    assert.deepEqual(partialB.also, []);
  });

  it("renders marks and deepening/application relations on the node line", () => {
    const a = target("a", { statement: "Calcular a" });
    const b = target("b", {
      statement: "Calcular b",
      deps: ["a"],
      relations: [
        { kind: "deepening", target: "c" },
        { kind: "application", target: "a" },
      ],
    });
    const c = target("c", { statement: "Calcular c" });

    const tree = renderMap(buildMap([a, b, c], marks({ a: "met", b: "gap", c: "open" })));

    assert.equal(
      tree,
      ["✓ a · Calcular a", "  ⚠ b · Calcular b (aprofunda: c) (aplica: a)", "· c · Calcular c"].join("\n"),
      "two spaces per level, marks first, relations last",
    );
  });
});
