/**
 * S-112/S-200 — Percursos: targets by discipline, courses and the stored phase
 * routes, read-only.
 *
 * S-226 — the view also groups what the learner can follow as course cards or
 * material paths: real catalog targets go through `learnerTargets` (no demo
 * fixtures, no front matter), each card carries its progress, next target and
 * expanded target lines with plain marks; demo cards stay in `examples` until
 * the area's "Mostrar exemplos" switch turns them on.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { blockingGaps, type Gap, openGaps } from "../../src/core/gaps.ts";
import { objectiveMet } from "../../src/core/policy.ts";
import { PHASES, parseRouting } from "../../src/core/routing.ts";
import type { Course, SlotKind, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";

import type {
  CourseLine,
  CourseRouteLine,
  DisciplineGroup,
  DisciplinesView,
  TargetLine,
  ViewAction,
  ViewMark,
} from "./index.ts";
import { disciplineLabel, isDemoTarget, learnerTargets } from "./learner-filter.ts";
import { filledSlots, gapEvents, recurrences } from "./progresso.ts";
import type { ViewBuilder } from "./registry.ts";

type Row = Record<string, SQLOutputValue>;

const MARK_GLYPH: Record<ViewMark, string> = {
  met: "✓",
  open: "·",
  gap: "⚠",
};

export interface DisciplineSource {
  sourceId: string;
  title: string;
}

export type PercursosMark = "met" | "open" | "blocked";

export interface PercursosTargetLine {
  targetId: string;
  statement: string;
  discipline: string | null;
  retention: Target["retention"];
  mark: PercursosMark;
  /** "cumprido" | "em andamento" | "bloqueado por <prerequisite>". */
  markLabel: string;
  /** The missing prerequisite statement when the target is blocked. */
  blockedBy: string | null;
  glyph: string;
  actions: ViewAction[];
}

export interface PercursosNextTarget {
  targetId: string;
  statement: string;
  mark: PercursosMark;
}

export interface PercursosCard {
  courseId: string;
  title: string;
  discipline: string;
  rawDiscipline: string;
  demo: boolean;
  materialPath: boolean;
  met: number;
  total: number;
  nextTarget: PercursosNextTarget | null;
  targets: PercursosTargetLine[];
  actions: ViewAction[];
}

/** S-226 — the disciplines view plus the learner cards the area paints. */
export interface PercursosView extends DisciplinesView {
  cards: PercursosCard[];
  examples: PercursosCard[];
  sources: DisciplineSource[];
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function readSources(evidence: DatabaseSync | null): DisciplineSource[] {
  if (evidence === null || !hasTable(evidence, "sources")) return [];
  const rows = evidence.prepare("SELECT source_id, title FROM sources ORDER BY source_id").all() as Row[];
  return rows.map((row) => ({
    sourceId: String(row["source_id"]),
    title: typeof row["title"] === "string" ? row["title"] : String(row["source_id"]),
  }));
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

/** First prerequisite in the `deps` closure that is not met or carries a gap. */
function missingPrerequisite(
  target: Target,
  byId: ReadonlyMap<string, Target>,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
): Target | null {
  const seen = new Set<string>([target.targetId]);
  const queue = [...(target.deps ?? [])];
  while (queue.length > 0) {
    const depId = queue.shift();
    if (depId === undefined || seen.has(depId)) continue;
    seen.add(depId);
    const dependency = byId.get(depId);
    if (dependency === undefined) continue;
    const slots = filled.get(dependency.targetId) ?? [];
    const met = objectiveMet(
      dependency,
      slots.map((slot) => ({ slot })),
    );
    const hasGap = gaps.some((gap) => dependency.skills?.includes(gap.skill) ?? false);
    if (!met || hasGap) return dependency;
    queue.push(...(dependency.deps ?? []));
  }
  return null;
}

function percursosTargetLine(
  target: Target,
  byId: ReadonlyMap<string, Target>,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
): PercursosTargetLine {
  const rawDiscipline = target.discipline ?? null;
  const slots = filled.get(target.targetId) ?? [];
  const complete = objectiveMet(
    target,
    slots.map((slot) => ({ slot })),
  );
  let mark: PercursosMark = complete ? "met" : "open";
  let blockedBy: string | null = null;
  if (!complete) {
    const missing = missingPrerequisite(target, byId, filled, gaps);
    if (missing !== null) {
      mark = "blocked";
      blockedBy = missing.statement;
    }
  }
  const markLabel =
    mark === "met" ? "cumprido" : mark === "blocked" ? `bloqueado por ${blockedBy ?? ""}`.trim() : "em andamento";
  const glyph = mark === "met" ? "✓" : mark === "blocked" ? "⚠" : "·";
  return {
    targetId: target.targetId,
    statement: target.statement,
    discipline: rawDiscipline,
    retention: target.retention,
    mark,
    markLabel,
    blockedBy,
    glyph,
    actions: [{ label: "estudar", command: `/study ${target.targetId}` }],
  };
}

function pathIdOf(targets: readonly Target[]): string {
  for (const target of targets) {
    const publicSource = target.publicParameters?.["sourceId"];
    if (typeof publicSource === "string" && publicSource.trim() !== "") return publicSource.trim();
    const sourceId = target.sourceIds?.find((entry) => entry.trim() !== "");
    if (sourceId !== undefined) return sourceId.trim();
    if (typeof target.discipline === "string" && target.discipline.trim() !== "") return target.discipline.trim();
  }
  return targets[0]?.targetId ?? "";
}

function cardFor(
  courseId: string,
  rawTitle: string,
  rawDiscipline: string,
  rawTargets: readonly Target[],
  byId: ReadonlyMap<string, Target>,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
  sources: readonly DisciplineSource[],
  options: { demo: boolean; materialPath: boolean; actions?: readonly ViewAction[] },
): PercursosCard {
  const lines = rawTargets.map((target) => percursosTargetLine(target, byId, filled, gaps));
  const met = lines.filter((line) => line.mark === "met").length;
  const nextLine = lines.find((line) => line.mark === "open") ?? lines.find((line) => line.mark === "blocked") ?? null;
  const discipline = disciplineLabel(rawDiscipline, sources);
  const titleSource = rawTitle.trim().length > 0 ? rawTitle : rawDiscipline;
  const title = disciplineLabel(titleSource, sources);
  return {
    courseId,
    title,
    discipline,
    rawDiscipline,
    demo: options.demo,
    materialPath: options.materialPath,
    met,
    total: lines.length,
    nextTarget:
      nextLine === null ? null : { targetId: nextLine.targetId, statement: nextLine.statement, mark: nextLine.mark },
    targets: lines,
    actions:
      options.actions === undefined
        ? []
        : options.actions.map((action) => ({ label: action.label, command: action.command })),
  };
}

function groupByDiscipline(targets: readonly Target[]): { rawDiscipline: string; targets: Target[] }[] {
  const groups = new Map<string, Target[]>();
  for (const target of targets) {
    const rawDiscipline = target.discipline ?? "—";
    const list = groups.get(rawDiscipline) ?? [];
    list.push(target);
    groups.set(rawDiscipline, list);
  }
  return [...groups].map(([rawDiscipline, entries]) => ({ rawDiscipline, targets: entries }));
}

function buildCards(
  catalog: CatalogSet,
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
  sources: readonly DisciplineSource[],
): { cards: PercursosCard[]; examples: PercursosCard[] } {
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));
  const cards: PercursosCard[] = [];
  const examples: PercursosCard[] = [];
  const courseTargetIds = new Set(catalog.courses.flatMap((course) => course.targets));

  for (const course of catalog.courses) {
    const rawTargets = course.targets
      .map((targetId) => byId.get(targetId))
      .filter((target): target is Target => target !== undefined);
    const learner = learnerTargets(rawTargets);
    const allDemo = rawTargets.length > 0 && rawTargets.every((target) => isDemoTarget(target.targetId));
    const actions: ViewAction[] = [{ label: "mapa", command: `/map --course ${course.courseId}` }];
    if (allDemo) {
      examples.push(
        cardFor(course.courseId, course.title, course.discipline, rawTargets, byId, filled, gaps, sources, {
          demo: true,
          materialPath: false,
          actions,
        }),
      );
      continue;
    }
    if (rawTargets.length > 0 && learner.length === 0) continue;
    cards.push(
      cardFor(course.courseId, course.title, course.discipline, learner, byId, filled, gaps, sources, {
        demo: false,
        materialPath: false,
        actions,
      }),
    );
  }

  const uncoursed = learnerTargets(catalog.targets).filter((target) => !courseTargetIds.has(target.targetId));
  for (const group of groupByDiscipline(uncoursed)) {
    const title = group.rawDiscipline === "—" ? "Outros" : disciplineLabel(group.rawDiscipline, sources);
    cards.push(
      cardFor(pathIdOf(group.targets), title, group.rawDiscipline, group.targets, byId, filled, gaps, sources, {
        demo: false,
        materialPath: true,
      }),
    );
  }

  const demoUncoursed = catalog.targets.filter(
    (target) => !courseTargetIds.has(target.targetId) && isDemoTarget(target.targetId),
  );
  for (const group of groupByDiscipline(demoUncoursed)) {
    const title = group.rawDiscipline === "—" ? "Outros" : disciplineLabel(group.rawDiscipline, sources);
    examples.push(
      cardFor(pathIdOf(group.targets), title, group.rawDiscipline, group.targets, byId, filled, gaps, sources, {
        demo: true,
        materialPath: true,
      }),
    );
  }

  return { cards, examples };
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

export function disciplinesView(
  catalog: CatalogSet,
  learner: DatabaseSync | null,
  sources: readonly DisciplineSource[] = [],
): PercursosView {
  const filled = filledSlots(learner);
  const gaps = openGaps(recurrences(learner), gapEvents(learner));
  const marks = marksByTarget(catalog.targets, filled, gaps);
  const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));

  const grouped = new Map<string, TargetLine[]>();
  for (const target of catalog.targets) {
    const name =
      target.discipline === undefined || target.discipline === null ? "—" : disciplineLabel(target.discipline, sources);
    const lines = grouped.get(name) ?? [];
    lines.push(targetLine(target, marks.get(target.targetId) ?? "open"));
    grouped.set(name, lines);
  }

  const disciplines: DisciplineGroup[] = [...grouped].map(([name, targets]) => ({ name, targets }));
  const courses: CourseLine[] = catalog.courses.map((course: Course) => ({
    courseId: course.courseId,
    title: disciplineLabel(course.title, sources),
    discipline: disciplineLabel(course.discipline, sources),
    targets: course.targets
      .map((targetId) => byId.get(targetId))
      .filter((target): target is Target => target !== undefined)
      .map((target) => targetLine(target, marks.get(target.targetId) ?? "open")),
    actions: [{ label: "mapa", command: `/map --course ${course.courseId}` }],
  }));
  const { cards, examples } = buildCards(catalog, filled, gaps, sources);

  return {
    area: "disciplines",
    disciplines,
    courses,
    cards,
    examples,
    sources: [...sources],
    routes: routingLines(learner),
    actions: [{ label: "próximo", command: "/next" }],
  };
}

export const views: Record<string, ViewBuilder> = {
  disciplines: ({ databases, options, paths }) =>
    disciplinesView(
      options.catalog ?? loadCatalogSet(paths.catalogDir),
      databases.learner,
      readSources(databases.evidence),
    ),
};
