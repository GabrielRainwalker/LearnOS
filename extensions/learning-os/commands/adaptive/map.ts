/**
 * `/map` (S-71): the prerequisite tree of a course or discipline, in text.
 *
 * It prints catalog statements only, which are not source text, so it is
 * allowed in every phase — including a closed attempt — and never routes
 * through the source visibility gate.
 *
 * Marks are `met` when `objectiveMet` (S-64) holds over
 * `filledSlotsByTarget()` (S-62); `gap` when the target or its `deps` closure
 * touches an open gap (S-72); every other target is `open`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { blockingGaps, type Gap } from "../../../../src/core/gaps.ts";
import { buildMap, type ConceptRelation, type MapMark, renderMap, wouldCycle } from "../../../../src/core/map.ts";
import { objectiveMet } from "../../../../src/core/policy.ts";
import type { Course, SlotKind, Target } from "../../../../src/core/types.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { syncGaps } from "../../gaps-sync.ts";
import { suggestConceptRelations } from "../../relations-suggest.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const MAP_COMMAND = "map";

const LEGEND = "✓ cumprido, · aberto, ⚠ lacuna";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("map", {
    description:
      "Árvore de pré-requisitos e relações: /map [--course <id> | --discipline <nome>], /map suggest [<disciplina>] ou /map relations [approve|reject <id>]",
    handler: async (args, ctx) => {
      const raw = (args ?? "").trim();
      if (isSubcommand(raw, "suggest")) {
        await runSuggest(rt, ctx, raw.slice("suggest".length).trim());
        return;
      }
      if (isSubcommand(raw, "relations")) {
        await runRelations(rt, ctx, raw.slice("relations".length).trim());
        return;
      }
      await runTree(rt, ctx, raw);
    },
  });
}

function isSubcommand(raw: string, name: string): boolean {
  return raw === name || raw.startsWith(`${name} `);
}

/** The S-71 tree: the chosen course or a discipline, with approved prerequisites. */
async function runTree(rt: LearningOsRuntime, ctx: ExtensionContext, args: string): Promise<void> {
  const requested = parseMapArgs(args);
  if (requested.error !== null) {
    ctx.ui.notify(`Learning_OS: ${requested.error}`, "error");
    return;
  }

  try {
    const approved = rt.evidence.listConceptRelations("approved");
    const catalog = loadCatalogSet(rt.paths.catalogDir, approved);
    const marks = marksByTarget(catalog.targets, rt.store.filledSlotsByTarget(), syncGaps(rt));

    if (requested.discipline !== null) {
      const selection = catalog.targets.filter((target) => target.discipline === requested.discipline);
      if (selection.length === 0) {
        ctx.ui.notify(`Learning_OS: a disciplina '${requested.discipline}' não tem alvos no catálogo.`, "info");
        return;
      }
      notifyMap(ctx, `disciplina '${requested.discipline}'`, selection, marks);
      return;
    }

    const courseId = requested.courseId ?? rt.store.getChosenCourse();
    if (courseId === null) {
      ctx.ui.notify(noCourseMessage(catalog.courses), "info");
      return;
    }

    const course = catalog.courses.find((candidate) => candidate.courseId === courseId);
    if (!course) {
      ctx.ui.notify(`Learning_OS: percurso '${courseId}' não existe.\n${noCourseMessage(catalog.courses)}`, "error");
      return;
    }

    if (requested.courseId !== null) rt.store.setChosenCourse(course.courseId);

    const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));
    const selection = course.targets
      .map((targetId) => byId.get(targetId))
      .filter((target): target is Target => target !== undefined);
    notifyMap(ctx, `percurso '${course.courseId}'`, selection, marks);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: ${message}`, "error");
  }
}

/** S-169 — `/map suggest [<disciplina>]`; the helper sees catalog text only. */
async function runSuggest(rt: LearningOsRuntime, ctx: ExtensionContext, args: string): Promise<void> {
  const discipline = args === "" ? undefined : tokenize(args).join(" ");
  const result = await suggestConceptRelations(rt, ctx, discipline);
  ctx.ui.notify(`Learning_OS: ${result.message}`, result.kind === "ok" ? "info" : "error");
}

/**
 * S-169 — `/map relations` lists the suggestions; `approve` and `reject`
 * decide one. Approving a prerequisite that would close a cycle is refused and
 * the row stays proposed.
 */
async function runRelations(rt: LearningOsRuntime, ctx: ExtensionContext, args: string): Promise<void> {
  const tokens = tokenize(args);
  if (tokens.length === 0) {
    notifyRelations(ctx, rt.evidence.listConceptRelations());
    return;
  }

  const [decision, relationId, ...extra] = tokens;
  if ((decision !== "approve" && decision !== "reject") || relationId === undefined || extra.length > 0) {
    ctx.ui.notify("Learning_OS: use /map relations [approve|reject <id>].", "error");
    return;
  }

  const relation = rt.evidence.getConceptRelation(relationId);
  if (relation === null) {
    ctx.ui.notify(`Learning_OS: relação '${relationId}' não existe. Use /map relations para listar.`, "error");
    return;
  }

  if (decision === "reject") {
    const decided = rt.evidence.rejectConceptRelation(relationId);
    ctx.ui.notify(`Learning_OS: relação ${decided.relationId} recusada; ela não será proposta de novo.`, "info");
    return;
  }

  try {
    const approved = rt.evidence.listConceptRelations("approved");
    const catalog = loadCatalogSet(rt.paths.catalogDir, approved);
    const known = new Set(catalog.targets.map((target) => target.targetId));
    if (!known.has(relation.from) || !known.has(relation.to)) {
      ctx.ui.notify("Learning_OS: a relação nomeia um alvo que não existe no catálogo; nada foi aprovado.", "error");
      return;
    }

    const deps = new Map<string, readonly string[]>(
      catalog.targets.map((target) => [target.targetId, target.deps ?? []]),
    );
    if (relation.kind === "prerequisite" && wouldCycle(deps, relation.from, relation.to)) {
      ctx.ui.notify(
        `Learning_OS: relação ${relation.relationId} recusada — '${relation.from}' antes de '${relation.to}' criaria um ciclo.`,
        "error",
      );
      return;
    }

    const decided = rt.evidence.approveConceptRelation(relationId, { deps });
    ctx.ui.notify(`Learning_OS: relação ${decided.relationId} aprovada; os pré-requisitos já contam.`, "info");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: ${message}`, "error");
  }
}

const RELATION_KIND_LABEL: Record<ConceptRelation["kind"], string> = {
  prerequisite: "pré-requisito",
  deepening: "aprofundamento",
  application: "aplicação",
};

const RELATION_STATUS_LABEL: Record<ConceptRelation["status"], string> = {
  proposed: "pendente",
  approved: "aprovada",
  rejected: "recusada",
};

function notifyRelations(ctx: ExtensionContext, relations: readonly ConceptRelation[]): void {
  if (relations.length === 0) {
    ctx.ui.notify("Learning_OS: nenhuma relação sugerida. Use /map suggest [<disciplina>] para propor.", "info");
    return;
  }
  const lines = relations.map((relation) => {
    const quote = relation.quote === undefined ? WITHOUT_QUOTE_TEXT : `«${relation.quote}»`;
    return (
      `  ${relation.relationId} · ${relation.from} → ${relation.to} · ` +
      `${RELATION_KIND_LABEL[relation.kind]} · ${RELATION_STATUS_LABEL[relation.status]}\n` +
      `    ${relation.justification} · ${quote}`
    );
  });
  ctx.ui.notify(
    `Learning_OS: relações sugeridas\n${lines.join("\n")}\n` +
      "Use /map relations approve <id> ou /map relations reject <id>.",
    "info",
  );
}

const WITHOUT_QUOTE_TEXT = "sem citação";

/** One mark per catalog target: gap, met or open. */
function marksByTarget(
  targets: readonly Target[],
  filled: ReadonlyMap<string, readonly SlotKind[]>,
  gaps: readonly Gap[],
): Map<string, MapMark> {
  const marks = new Map<string, MapMark>();
  for (const target of targets) {
    const own = gaps.some((gap) => target.skills?.includes(gap.skill) ?? false);
    const dependant = blockingGaps(target, { targets }, gaps).length > 0;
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

function notifyMap(
  ctx: ExtensionContext,
  label: string,
  selection: readonly Target[],
  marks: ReadonlyMap<string, MapMark>,
): void {
  const tree = renderMap(buildMap(selection, marks));
  ctx.ui.notify(`Learning_OS: árvore da ${label} (${LEGEND})\n${tree}`, "info");
}

interface MapArgs {
  /** The id given after `--course`, or null when the flag was not used. */
  courseId: string | null;
  /** The discipline given after `--discipline`, or null when unused. */
  discipline: string | null;
  /** Why the flags could not be read; `/map` refuses instead of guessing. */
  error: string | null;
}

/** Splits on whitespace, keeping a quoted discipline name as one value. */
function tokenize(args: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;

  for (const char of args.trim()) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current !== "") tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

function parseMapArgs(args: string): MapArgs {
  const tokens = tokenize(args);
  let courseId: string | null = null;
  let discipline: string | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--course") {
      const value = tokens[i + 1];
      if (value === undefined || value.startsWith("--")) {
        return { courseId: null, discipline: null, error: "informe o percurso: /map --course <id>." };
      }
      courseId = value;
      i += 1;
      continue;
    }
    if (token === "--discipline") {
      const value = tokens[i + 1];
      if (value === undefined || value.startsWith("--")) {
        return { courseId: null, discipline: null, error: "informe a disciplina: /map --discipline <nome>." };
      }
      discipline = value;
      i += 1;
      continue;
    }
    return {
      courseId: null,
      discipline: null,
      error: `opção desconhecida '${token ?? ""}'; use /map [--course <id> | --discipline <nome>].`,
    };
  }

  if (courseId !== null && discipline !== null) {
    return {
      courseId: null,
      discipline: null,
      error: "use apenas um de --course ou --discipline.",
    };
  }

  return { courseId, discipline, error: null };
}

function noCourseMessage(courses: readonly Course[]): string {
  if (courses.length === 0) return "Learning_OS: não há percursos no catálogo.";
  const listing = courses.map((course) => `  ${course.courseId} · ${course.title} (${course.discipline})`).join("\n");
  return `Learning_OS: escolha um percurso com /map --course <id>:\n${listing}`;
}
