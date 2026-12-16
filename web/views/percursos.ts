/**
 * S-112/S-200 — Percursos: targets by discipline, courses and the stored phase
 * routes, read-only.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { blockingGaps, type Gap, openGaps } from "../../src/core/gaps.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import { PHASES, parseRouting } from "../../src/core/routing.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";

import type { CourseLine, CourseRouteLine, DisciplineGroup, DisciplinesView, TargetLine, ViewMark } from "./index.ts";
import { filledSlots, gapEvents, recurrences } from "./progresso.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

const MARK_GLYPH: Record<ViewMark, string> = {
  met: "✓",
  open: "·",
  gap: "⚠",
};

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function targetLine(target: Target, mark: ViewMark): TargetLine {
  return {
    targetId: target.targetId,
    statement: target.statement,
    discipline: target.discipline ?? null,
    retention: target.retention,
    mark,
    glyph: MARK_GLYPH[mark],
    actions: [{ label: "estudar", command: `/study ${target.targetId}` }],
  };
}

function marksByTarget(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
): Map<string, ViewMark> {
  const catalog = { targets };
  const marks = new Map<string, ViewMark>();
  for (const target of targets) {
    const own = gaps.some((gap) => target.skills?.includes(gap.skill) ?? false);
    const dependant = blockingGaps(target, catalog, gaps).length > 0;
    if (own || dependant) {
      marks.set(target.targetId, "gap");
      continue;
    }
    const slots = filled.get(target.targetId) ?? [];
    const met = objectiveMet(
      target,
      slots.map((slot) => ({ slot })),
    );
    marks.set(target.targetId, met ? "met" : "open");
  }
  return marks;
}

/**
 * S-200 — the stored phase routes, read-only. `/route set|clear` stays in the
 * terminal (S-197); the area only shows what is already configured.
 */
function routingLines(learner: DatabaseSync | null): CourseRouteLine[] {
  if (learner === null || !hasTable(learner, "settings")) return [];
  const row = learner.prepare("SELECT value FROM settings WHERE key = 'routing'").get() as Row | undefined;
  const value = row?.["value"];
  if (typeof value !== "string" || value.trim() === "") return [];

  let routing: ReturnType<typeof parseRouting>;
  try {
    routing = parseRouting(value);
  } catch {
    return [];
  }
  return PHASES.flatMap((phase) => {
    const route = routing[phase];
    return route === undefined ? [] : [{ phase, model: route.model, thinking: route.thinking ?? null }];
  });
}

export function disciplinesView(catalog: CatalogSet, learner: DatabaseSync | null): DisciplinesView {
  const filled = filledSlots(learner);
  const gaps = openGaps(recurrences(learner), gapEvents(learner));
  const marks = marksByTarget(catalog.targets, filled, gaps);
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));

  const grouped = new Map<string, TargetLine[]>();
  for (const target of catalog.targets) {
    const name = target.discipline ?? "—";
    const lines = grouped.get(name) ?? [];
    lines.push(targetLine(target, marks.get(target.targetId) ?? "open"));
    grouped.set(name, lines);
  }

  const disciplines: DisciplineGroup[] = [...grouped].map(([name, targets]) => ({ name, targets }));
  const courses: CourseLine[] = catalog.courses.map((course) => ({
    courseId: course.courseId,
    title: course.title,
    discipline: course.discipline,
    targets: course.targets
      .map((targetId) => byId.get(targetId))
      .filter((target): target is Target => target !== undefined)
      .map((target) => targetLine(target, marks.get(target.targetId) ?? "open")),
    actions: [{ label: "mapa", command: `/map --course ${course.courseId}` }],
  }));

  return {
    area: "disciplines",
    disciplines,
    courses,
    routes: routingLines(learner),
    actions: [{ label: "próximo", command: "/next" }],
  };
}

export const views: Record<string, ViewBuilder> = {
  disciplines: ({ databases, options, paths }) =>
    disciplinesView(options.catalog ?? loadCatalogSet(paths.catalogDir), databases.learner),
};
