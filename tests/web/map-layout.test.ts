/**
 * S-114 — the visual map: a layered layout of the `buildMap` tree (S-71).
 *
 * The layout is pure and deterministic: layers come from the longest
 * prerequisite path, order inside a layer follows course order, and the nodes
 * carry exactly the marks `buildMap` was given. No clock, no I/O, no DOM.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildMap, type MapMark, type MapNode } from "../../src/core/map.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { layoutMap } from "../../web/map-layout.ts";

function target(targetId: string, options: { deps?: string[]; statement?: string } = {}): Target {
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
  };
}

function marks(entries: Record<string, MapMark>): Map<string, MapMark> {
  return new Map(Object.entries(entries));
}

function uniqueNodes(nodes: readonly MapNode[]): Map<string, MapNode> {
  const byId = new Map<string, MapNode>();
  const visit = (node: MapNode): void => {
    if (!byId.has(node.targetId)) byId.set(node.targetId, node);
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return byId;
}

describe("S-114 — visual map layout", () => {
  it("a target is always placed below all its prerequisites", () => {
    const a = target("a");
    const b = target("b", { deps: ["a"] });
    const c = target("c", { deps: ["a"] });
    const d = target("d", { deps: ["b", "c"] });

    const layout = layoutMap(buildMap([a, b, c, d], marks({})));
    const byId = new Map(layout.nodes.map((node) => [node.targetId, node]));

    assert.equal(byId.size, 4, "a target that appears under two prerequisites is drawn once");
    const root = byId.get("a");
    const left = byId.get("b");
    const right = byId.get("c");
    const bottom = byId.get("d");
    assert.ok(root && left && right && bottom, "every target was placed");

    assert.ok(left.x < right.x, "order inside a layer follows course order");
    assert.equal(root.y, 0, "a target without prerequisites opens the first layer");
    assert.equal(left.y, right.y, "siblings of the same prerequisite share a layer");
    assert.ok(bottom.y > left.y && bottom.y > right.y, "the deepest prerequisite path sets the layer");
    assert.ok(bottom.y > root.y);

    const prerequisites = layout.edges.filter((edge) => edge.kind === "prerequisite");
    assert.ok(prerequisites.length >= 4, "every parent-child pair is an edge");
    for (const edge of prerequisites) {
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      assert.ok(from && to, `edge ${edge.from} -> ${edge.to} names placed targets`);
      assert.ok(to.y > from.y, `${edge.to} sits below its prerequisite ${edge.from}`);
    }
  });

  it("the layout is deterministic for the same map", () => {
    const a = target("a");
    const b = target("b", { deps: ["a"] });
    const c = target("c", { deps: ["a"] });
    const d = target("d", { deps: ["b"] });
    const tree = buildMap([a, b, c, d], marks({ a: "met", b: "gap" }));

    assert.deepEqual(layoutMap(tree), layoutMap(tree), "the same tree gives the same coordinates");

    const again = buildMap([a, b, c, d], marks({ a: "met", b: "gap" }));
    assert.deepEqual(layoutMap(again), layoutMap(tree), "the same map built again gives the same layout");
  });

  it("nodes and marks match buildMap for the same course", () => {
    const catalog = loadCatalogSet();
    const course = catalog.courses.find((entry) => entry.courseId === "crystallography-cubic-bragg");
    assert.ok(course, "the crystallography course exists");

    const byId = new Map(catalog.targets.map((entry) => [entry.targetId, entry]));
    const selection = course.targets.flatMap((targetId) => {
      const found = byId.get(targetId);
      return found === undefined ? [] : [found];
    });
    const tree = buildMap(selection, marks({ "ponder-bragg-2theta": "met", "aluminium-bragg-200": "gap" }));
    const layout = layoutMap(tree);
    const expected = uniqueNodes(tree);

    assert.equal(layout.nodes.length, expected.size, "one drawn node per target of the course");
    for (const node of layout.nodes) {
      const source = expected.get(node.targetId);
      assert.ok(source, `${node.targetId} comes from buildMap`);
      assert.equal(node.mark, source.mark, `${node.targetId} keeps the mark buildMap gave it`);
    }
    assert.deepEqual(
      layout.nodes.map((node) => node.targetId).sort(),
      [...expected.keys()].sort(),
      "the drawing has exactly the buildMap targets",
    );

    assert.ok(
      layout.edges.some(
        (edge) => edge.kind === "prerequisite" && edge.from === "ponder-bragg-2theta" && edge.to === "nickel-bragg-220",
      ),
      "the prerequisite edge of the course is drawn",
    );
    assert.ok(
      layout.edges.some(
        (edge) => edge.kind === "application" && edge.from === "nickel-bragg-220" && edge.to === "ponder-bragg-2theta",
      ),
      "the application relation of the course is drawn",
    );
  });
});
