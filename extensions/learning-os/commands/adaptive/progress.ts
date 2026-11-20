/** `/progress`: recurring diagnoses per skill, as revisable hypotheses (S-70). */
import { recurring } from "../../../../src/core/recurrence.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const PROGRESS_COMMAND = "progress";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("progress", {
    description: "Mostrar os diagnósticos recorrentes por habilidade, como hipóteses — /progress",
    handler: async (_args, ctx) => {
      const recurrences = recurring(rt.store.closedAttemptsForRecurrence());
      if (recurrences.length === 0) {
        ctx.ui.notify("nenhum padrão de erro recorrente", "info");
        return;
      }
      const lines = recurrences.map(
        (entry) =>
          `${entry.skill} · ${entry.diagnosis} · ${entry.attempts.length} tentativas em ${entry.sessions} sessões (hipótese)`,
      );
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
