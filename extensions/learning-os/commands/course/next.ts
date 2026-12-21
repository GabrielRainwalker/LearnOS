/** `/next`: start the next eligible target of the chosen course (S-63). */
import { nextTarget } from "../../../../src/core/course.ts";
import { blockingGaps, type Gap } from "../../../../src/core/gaps.ts";
import type { Course } from "../../../../src/core/types.ts";
import { loadCatalogSet } from "../../../../src/packs/catalog.ts";
import { blockedReason, syncGaps } from "../../gaps-sync.ts";
import { action, notice, technical } from "../../notice.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../../runtime.ts";
import { startTarget } from "../study.ts";

export const NEXT_COMMAND = "next";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("next", {
    description: "Iniciar o próximo objetivo elegível do percurso escolhido.",
    handler: async (args, ctx) => {
      suspendIdleExercise(rt, ctx);
      const requested = parseCourseArg(args ?? "");

      // Leaving a closed attempt is not a shortcut around closure: closure is
      // only undone through the harness, so `/next` refuses to replace it.
      if (rt.session?.harness.phase === "ClosedAttempt") {
        ctx.ui.notify("Para seguir para outro objetivo, termine ou feche a tentativa.", "error");
        return;
      }

      if (requested.error !== null) {
        ctx.ui.notify(notice(requested.error, action("Escolher um percurso", "/next --course <id>")), "error");
        return;
      }

      try {
        const catalog = loadCatalogSet(rt.paths.catalogDir);

        const courseId = requested.courseId ?? rt.store.getChosenCourse();
        if (courseId === null) {
          ctx.ui.notify(noCourseMessage(catalog.courses), "info");
          return;
        }

        const course = catalog.courses.find((candidate) => candidate.courseId === courseId);
        if (!course) {
          ctx.ui.notify(
            notice(
              "Não encontrei esse percurso.",
              technical(`percurso: ${courseId}`),
              noCourseMessage(catalog.courses),
            ),
            "error",
          );
          return;
        }

        if (requested.courseId !== null) rt.store.setChosenCourse(course.courseId);

        const targets = new Map(catalog.targets.map((target) => [target.targetId, target]));
        // S-72: a target whose deps closure carries an open gap is not eligible;
        // every other target keeps following the course order.
        const gaps = syncGaps(rt);
        const blocking = new Map<string, Gap>();
        for (const target of catalog.targets) {
          const found = blockingGaps(target, catalog, gaps);
          const gap = found[0];
          if (gap) blocking.set(target.targetId, gap);
        }

        const blockedInCourse = course.targets
          .filter((targetId) => blocking.has(targetId))
          .map((targetId): { targetId: string; gap: Gap } => {
            const gap = blocking.get(targetId);
            if (!gap) throw new Error(`unreachable: '${targetId}' is not blocked`);
            return { targetId, gap };
          });
        const eligibleCourse: Course = {
          ...course,
          targets: course.targets.filter((targetId) => !blocking.has(targetId)),
        };
        const decision = nextTarget(eligibleCourse, targets, rt.store.filledSlotsByTarget());

        if (decision.kind === "start") {
          const target = targets.get(decision.targetId);
          if (!target) {
            ctx.ui.notify(
              notice("Não encontrei esse objetivo no catálogo.", technical(`objetivo: ${decision.targetId}`)),
              "error",
            );
            return;
          }
          startTarget(rt, ctx, target);
          return;
        }

        if (decision.kind === "course_done" && blockedInCourse.length === 0) {
          ctx.ui.notify(
            notice("Objetivos cumpridos: percurso concluído.", technical(`percurso: ${course.courseId}`)),
            "info",
          );
          return;
        }

        const waiting =
          decision.kind === "blocked"
            ? decision.waitingOn.map((entry) =>
                entry.missingDeps.length === 0
                  ? `  ${entry.targetId}: alvo ausente do catálogo`
                  : `  ${entry.targetId}: faltam ${entry.missingDeps.join(", ")}`,
              )
            : [];
        const blocked = blockedInCourse.map(
          (entry) => `  ${entry.targetId}: alvo bloqueado — ${blockedReason(entry.gap, catalog)}.`,
        );
        ctx.ui.notify(
          notice("Nenhum objetivo elegível agora: percurso bloqueado.", technical([...waiting, ...blocked].join("\n"))),
          "info",
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui iniciar o próximo objetivo.", technical(message)), "error");
      }
    },
  });
}

interface CourseArg {
  /** The id given after `--course`, or null when the flag was not used. */
  courseId: string | null;
  /** Why the flag could not be read; `/next` refuses instead of guessing. */
  error: string | null;
}

function parseCourseArg(args: string): CourseArg {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "--course") continue;
    const value = tokens[i + 1];
    if (value === undefined || value.startsWith("--")) {
      return { courseId: null, error: "informe o percurso com --course <id>." };
    }
    return { courseId: value, error: null };
  }
  return { courseId: null, error: null };
}

function noCourseMessage(courses: readonly Course[]): string {
  if (courses.length === 0) return "Ainda não há percursos no catálogo.";
  return notice(
    "Escolha um percurso para começar.",
    ...courses.map((course) => `  ${course.title} (${course.discipline})`),
    action("Escolher um percurso", "/next --course <id>"),
    ...courses.map((course) => technical(`percurso: ${course.courseId}`)),
  );
}
