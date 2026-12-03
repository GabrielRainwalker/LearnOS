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

/** S-169 — the relation kinds the map may hold. Prerequisites join `deps`. */
export type ConceptRelationKind = "prerequisite" | "deepening" | "application";

/** S-169 — a relation is proposed until the learner decides. Only approved rows count. */
export type ConceptRelationStatus = "proposed" | "approved" | "rejected";

/**
 * S-169 — one suggested relation between two catalog targets. `from` is the
 * prerequisite (or the source of the deepening/application) and `to` is the
 * dependent target, exactly like a `deps` entry points from prerequisite to
 * dependant. A quote is kept only when it is verbatim text of the source.
 */
export interface ConceptRelation {
  relationId: string;
  from: string;
  to: string;
  kind: ConceptRelationKind;
  justification: string;
  quote?: string;
  locator?: unknown;
  sourceId?: string;
  status: ConceptRelationStatus;
}

export interface MapNode {
  targetId: string;
  statement: string;
  mark: MapMark;
  children: MapNode[];
  also: { kind: "deepening" | "application"; target: string }[];
}

/**
 * S-169 — would adding `from` as a prerequisite of `to` create a cycle?
 *
 * The relation is read like a `deps` entry: `from` must be studied first, so it
 * becomes one of `to`'s dependencies. A cycle exists when `to` is already in
 * the dependency closure of `from` (or when both ends are the same target).
 */
export function wouldCycle(deps: ReadonlyMap<string, readonly string[]>, from: string, to: string): boolean {
  if (from === to) return true;

  const queue = [from];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    if (current === to) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    queue.push(...(deps.get(current) ?? []));
  }
  return false;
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
