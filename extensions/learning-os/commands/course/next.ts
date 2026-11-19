/** `/next`: start the next eligible target of the chosen course (S-63). */
import { nextTarget } from "../../../../src/core/course.ts";
import type { Course } from "../../../../src/core/types.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { startTarget } from "../study.ts";

export const NEXT_COMMAND = "next";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("next", {
    description: "Iniciar o próximo alvo elegível do percurso escolhido: /next [--course <id>]",
    handler: async (args, ctx) => {
      const requested = parseCourseArg(args ?? "");

      // Leaving a closed attempt is not a shortcut around closure: closure is
      // only undone through the harness, so `/next` refuses to replace it.
      if (rt.session?.harness.phase === "ClosedAttempt") {
        ctx.ui.notify("Learning_OS: termine ou feche a tentativa antes de seguir para outro alvo.", "error");
        return;
      }

      try {
        const catalog = loadCatalogSet(rt.paths.catalogDir);

        let courseId = requested;
        if (courseId === null) {
          const chosen = rt.store.getChosenCourse();
          if (chosen === null) {
            ctx.ui.notify(noCourseMessage(catalog.courses), "info");
            return;
          }
          courseId = chosen;
        }

        const course = catalog.courses.find((candidate) => candidate.courseId === courseId);
        if (!course) {
          ctx.ui.notify(
            `Learning_OS: percurso '${courseId}' não existe.\n${noCourseMessage(catalog.courses)}`,
            "error",
          );
          return;
        }

        if (requested !== null) rt.store.setChosenCourse(course.courseId);

        const targets = new Map(catalog.targets.map((target) => [target.targetId, target]));
        const decision = nextTarget(course, targets, rt.store.filledSlotsByTarget());

        if (decision.kind === "start") {
          const target = targets.get(decision.targetId);
          if (!target) {
            ctx.ui.notify(`Learning_OS: alvo '${decision.targetId}' não existe no catálogo.`, "error");
            return;
          }
          startTarget(rt, ctx, target);
          return;
        }

        if (decision.kind === "course_done") {
          ctx.ui.notify(
            `Learning_OS: percurso concluído — todos os alvos de '${course.courseId}' foram cumpridos.`,
            "info",
          );
          return;
        }

        const waiting = decision.waitingOn
          .map((entry) => `  ${entry.targetId}: faltam ${entry.missingDeps.join(", ")}`)
          .join("\n");
        ctx.ui.notify(`Learning_OS: percurso bloqueado — nenhum alvo elegível agora:\n${waiting}`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

function parseCourseArg(args: string): string | null {
  const tokens = args.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === "--course" && tokens[i + 1]) return tokens[i + 1] ?? null;
  }
  return null;
}

function noCourseMessage(courses: readonly Course[]): string {
  if (courses.length === 0) return "Learning_OS: não há percursos no catálogo.";
  const listing = courses.map((course) => `  ${course.courseId} · ${course.title} (${course.discipline})`).join("\n");
  return `Learning_OS: escolha um percurso com /next --course <id>:\n${listing}`;
}
