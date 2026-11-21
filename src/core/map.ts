/**
 * The prerequisite tree of a selection of catalog targets (S-71).
 *
 * `deps` is the single source of prerequisites (S-62), so the tree is built
 * from it alone: a target with no dep inside the selection is a root, and a
 * target appears under every prerequisite it names. A target with two
 * prerequisites therefore appears twice, once under each.
 *
 * Marks are supplied by the caller: `met` comes from `objectiveMet` (S-64),
 * `open` is every other target, and `gap` is passed in by S-72. This module
 * only draws; it never decides whether an objective is met.
 *
 * Pure: no Pi, no SQLite, no I/O.
 */
import type { Target } from "./types.ts";

export type MapMark = "met" | "open" | "gap";

export interface MapNode {
  targetId: string;
  statement: string;
  mark: MapMark;
  children: MapNode[];
  also: { kind: "deepening" | "application"; target: string }[];
}

const MARK_GLYPH: Record<MapMark, string> = {
  met: "✓",
  open: "·",
  gap: "⚠",
};

const RELATION_LABEL: Record<"deepening" | "application", string> = {
  deepening: "aprofunda",
  application: "aplica",
};

/**
 * Roots are the targets with no `deps` inside the selection; children are the
 * targets whose `deps` include the parent, so a target with two prerequisites
 * appears under both. The order of `targets` breaks every tie.
 *
 * A mark missing from `marks` is `open`: the tree never invents mastery.
 */
export function buildMap(targets: readonly Target[], marks: ReadonlyMap<string, MapMark>): MapNode[] {
  const selected = new Set(targets.map((target) => target.targetId));

  const build = (target: Target, ancestors: ReadonlySet<string>): MapNode => ({
    targetId: target.targetId,
    statement: target.statement,
    mark: marks.get(target.targetId) ?? "open",
    also: (target.relations ?? []).map((relation) => ({ kind: relation.kind, target: relation.target })),
    children: targets
      .filter((candidate) => candidate.targetId !== target.targetId && (candidate.deps ?? []).includes(target.targetId))
      .filter((candidate) => !ancestors.has(candidate.targetId))
      .map((candidate) => build(candidate, new Set([...ancestors, candidate.targetId]))),
  });

  return targets
    .filter((target) => (target.deps ?? []).every((dep) => dep === target.targetId || !selected.has(dep)))
    .map((target) => build(target, new Set([target.targetId])));
}

/** Two spaces per level; the mark opens the line, relations close it. */
export function renderMap(nodes: readonly MapNode[]): string {
  const lines: string[] = [];

  const visit = (node: MapNode, depth: number): void => {
    const relations = node.also.map((relation) => ` (${RELATION_LABEL[relation.kind]}: ${relation.target})`).join("");
    lines.push(`${"  ".repeat(depth)}${MARK_GLYPH[node.mark]} ${node.targetId} · ${node.statement}${relations}`);
    for (const child of node.children) visit(child, depth + 1);
  };

  for (const node of nodes) visit(node, 0);
  return lines.join("\n");
}
