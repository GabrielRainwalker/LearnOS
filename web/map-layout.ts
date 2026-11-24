/**
 * S-114 — pure layered layout of the prerequisite tree (S-71).
 *
 * The input is exactly `buildMap`'s output, so the drawing can never disagree
 * with `/map` in the TUI. A target that appears under two prerequisites becomes
 * one node; the tree edges become arrows. Layers come from the longest
 * prerequisite path, and the order inside a layer follows course order (the
 * order the tree is walked). Deepening and application relations become dashed
 * edges to targets that are also in the selection.
 *
 * Pure: no DOM, no clock, no I/O. The same input always gives the same output.
 */
import type { MapMark, MapNode } from "../src/core/map.ts";

/** Horizontal distance between two columns of the same layer. */
export const MAP_COLUMN_WIDTH = 240;
/** Vertical distance between two layers: a dependant always sits below its prerequisites. */
export const MAP_LAYER_HEIGHT = 140;

export type MapEdgeKind = "prerequisite" | "deepening" | "application";

export interface PlacedMapNode {
  targetId: string;
  x: number;
  y: number;
  mark: MapMark;
}

export interface MapEdge {
  from: string;
  to: string;
  kind: MapEdgeKind;
}

export interface MapLayout {
  nodes: PlacedMapNode[];
  edges: MapEdge[];
}

interface ParentEdge {
  from: string;
  to: string;
}

/**
 * Lays the tree out top-down: roots on `y = 0`, each prerequisite edge one
 * layer down. A target is placed at the deepest layer any of its prerequisite
 * paths reaches, so it is always below every prerequisite.
 */
export function layoutMap(nodes: readonly MapNode[]): MapLayout {
  const order = new Map<string, number>();
  const marks = new Map<string, MapMark>();
  const relations = new Map<string, MapNode["also"]>();
  const prerequisiteEdges: ParentEdge[] = [];
  const seenEdges = new Set<string>();

  // Pre-order walk = course order: roots first, siblings in array order.
  const visit = (node: MapNode): void => {
    if (!order.has(node.targetId)) {
      order.set(node.targetId, order.size);
      marks.set(node.targetId, node.mark);
      relations.set(node.targetId, node.also);
    }
    for (const child of node.children) {
      const key = `${node.targetId}\u0000${child.targetId}`;
      if (!seenEdges.has(key)) {
        seenEdges.add(key);
        prerequisiteEdges.push({ from: node.targetId, to: child.targetId });
      }
      visit(child);
    }
  };
  for (const node of nodes) visit(node);

  const layers = layerOf(order.keys(), prerequisiteEdges);

  const sortedIds = [...order.keys()].sort((left, right) => {
    const byLayer = (layers.get(left) ?? 0) - (layers.get(right) ?? 0);
    return byLayer !== 0 ? byLayer : (order.get(left) ?? 0) - (order.get(right) ?? 0);
  });
  const nextColumn = new Map<number, number>();
  const placed: PlacedMapNode[] = sortedIds.map((targetId) => {
    const layer = layers.get(targetId) ?? 0;
    const column = nextColumn.get(layer) ?? 0;
    nextColumn.set(layer, column + 1);
    return {
      targetId,
      x: column * MAP_COLUMN_WIDTH,
      y: layer * MAP_LAYER_HEIGHT,
      mark: marks.get(targetId) ?? "open",
    };
  });

  const edges: MapEdge[] = prerequisiteEdges.map((edge) => ({ ...edge, kind: "prerequisite" }));
  const seenRelations = new Set<string>();
  for (const targetId of order.keys()) {
    for (const relation of relations.get(targetId) ?? []) {
      if (!order.has(relation.target)) continue;
      const key = `${relation.kind}\u0000${targetId}\u0000${relation.target}`;
      if (seenRelations.has(key)) continue;
      seenRelations.add(key);
      edges.push({ from: targetId, to: relation.target, kind: relation.kind });
    }
  }

  return { nodes: placed, edges };
}

/**
 * Kahn's algorithm over the unique prerequisite edges: a target with no parent
 * opens layer 0, every other target one layer below the deepest parent. A node
 * left outside the topological order (a cycle the catalog refuses) stays on
 * layer 0 instead of hanging the layout.
 */
function layerOf(targetIds: Iterable<string>, edges: readonly ParentEdge[]): Map<string, number> {
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const targetId of targetIds) {
    indegree.set(targetId, 0);
    children.set(targetId, []);
  }
  for (const edge of edges) {
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    children.get(edge.from)?.push(edge.to);
  }

  const layers = new Map<string, number>();
  const queue = [...indegree].filter(([, degree]) => degree === 0).map(([targetId]) => targetId);
  for (const targetId of queue) layers.set(targetId, 0);

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (current === undefined) continue;
    const depth = layers.get(current) ?? 0;
    for (const child of children.get(current) ?? []) {
      layers.set(child, Math.max(layers.get(child) ?? 0, depth + 1));
      const remaining = (indegree.get(child) ?? 0) - 1;
      indegree.set(child, remaining);
      if (remaining === 0) queue.push(child);
    }
  }
  return layers;
}
