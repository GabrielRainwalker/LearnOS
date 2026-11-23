/**
 * `/coverage` (S-97): compare the catalog (repository + profile overlay) with
 * the imported corpus.
 *
 * It prints four lists of ids in pt-BR: targets without sources, sourceIds that
 * were never imported, skills no sourced target exercises and imported sources
 * no target references. There is no web search and no model call (decision
 * G3), and no source text is shown, so the command is allowed in every phase.
 */
import type { Course, Target } from "../../../../src/core/types.ts";
import { type CoverageReport, coverage } from "../../../../src/ingestion/coverage.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const COVERAGE_COMMAND = "coverage";

const USAGE = "Uso: /coverage [--course <id>]";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("coverage", {
    description: "Compara o catálogo com o corpus importado e lista as lacunas de cobertura: /coverage [--course <id>]",
    handler: async (args, ctx) => {
      const requested = parseCoverageArgs(args ?? "");
      if (requested.error !== null) {
        ctx.ui.notify(`Learning_OS: ${requested.error}\n${USAGE}`, "error");
        return;
      }

      try {
        const catalog = loadCatalogSet(rt.paths.catalogDir);
        // With --course, the target side is the course; the imported corpus
        // stays whole, so `unusedSources` means "unused by this course".
        const selection = selectTargets(catalog.targets, catalog.courses, requested.courseId);
        if (selection.error !== null) {
          ctx.ui.notify(`Learning_OS: ${selection.error}`, "error");
          return;
        }

        const sources = rt.evidence.listSources().map((source) => ({
          sourceId: source.sourceId,
          blocks: rt.evidence.listBlocks(source.sourceId).length,
        }));
        ctx.ui.notify(formatCoverageReport(coverage({ targets: selection.targets }, sources), selection.label), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

interface CoverageArgs {
  courseId: string | null;
  error: string | null;
}

function parseCoverageArgs(args: string): CoverageArgs {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  let courseId: string | null = null;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "--course") {
      const value = tokens[index + 1];
      if (value === undefined || value.startsWith("--")) {
        return { courseId: null, error: "informe o percurso: /coverage --course <id>." };
      }
      courseId = value;
      index += 1;
      continue;
    }
    return { courseId: null, error: `opção desconhecida '${token ?? ""}'; use /coverage [--course <id>].` };
  }

  return { courseId, error: null };
}

interface Selection {
  targets: readonly Target[];
  label: string | null;
  error: string | null;
}

/** Without `--course`, the whole catalog; with it, only the course's targets. */
function selectTargets(targets: readonly Target[], courses: readonly Course[], courseId: string | null): Selection {
  if (courseId === null) return { targets, label: null, error: null };

  const course = courses.find((candidate) => candidate.courseId === courseId);
  if (course === undefined) {
    return { targets: [], label: null, error: `percurso '${courseId}' não existe.\n${courseList(courses)}` };
  }

  const byId = new Map(targets.map((target) => [target.targetId, target]));
  return {
    targets: course.targets
      .map((targetId) => byId.get(targetId))
      .filter((target): target is Target => target !== undefined),
    label: `percurso '${course.courseId}'`,
    error: null,
  };
}

function courseList(courses: readonly Course[]): string {
  if (courses.length === 0) return "Learning_OS: não há percursos no catálogo.";
  return `Learning_OS: escolha um percurso com /coverage --course <id>:\n${courses
    .map((course) => `  ${course.courseId} · ${course.title} (${course.discipline})`)
    .join("\n")}`;
}

/** The four lists, one per line, with `nenhum`/`nenhuma` for an empty list. */
export function formatCoverageReport(report: CoverageReport, label: string | null): string {
  const heading =
    label === null ? "Learning_OS: cobertura do catálogo" : `Learning_OS: cobertura do catálogo — ${label}`;
  const missing = report.missingSources.map((pair) => `${pair.targetId} → ${pair.sourceId}`);
  return [
    heading,
    `Alvos sem fontes: ${list(report.targetsWithoutSources, "nenhum")}`,
    `Fontes não importadas: ${list(missing, "nenhuma")}`,
    `Habilidades sem cobertura: ${list(report.uncoveredSkills, "nenhuma")}`,
    `Fontes importadas sem uso: ${list(report.unusedSources, "nenhuma")}`,
  ].join("\n");
}

function list(values: readonly string[], empty: string): string {
  return values.length > 0 ? values.join(", ") : empty;
}
