/**
 * S-99 — `/rubric <rubricId>`: formative feedback on the last written answer.
 *
 * The command only prints the helper's validated report. It never records an
 * attempt, fills a slot or touches a diagnosis; `/rubric --model <p/m>` stores
 * the `helper.rubric` setting like the other helpers.
 */

import { gradeWrittenAnswer, writeRubricModel } from "../../rubric-helper.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const RUBRIC_COMMAND = "rubric";

const USAGE = "Uso: /rubric <rubrica> | /rubric --model <provedor/modelo>.";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("rubric", {
    description:
      "Avaliação formativa da sua última resposta escrita por um helper, com rubrica — nunca preenche slot. " +
      "/rubric <rubrica> | /rubric --model <provedor/modelo>.",
    handler: async (args, ctx) => {
      const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) {
        ctx.ui.notify(USAGE, "info");
        return;
      }

      if (tokens[0] === "--model") {
        const value = tokens[1];
        if (tokens.length !== 2 || value === undefined) {
          ctx.ui.notify("Uso: /rubric --model <provedor/modelo>", "error");
          return;
        }
        writeRubricModel(rt.paths.learnerDb, value);
        ctx.ui.notify(`modelo de rubrica: ${value} (setting helper.rubric).`, "info");
        return;
      }

      const rubricId = tokens[0];
      if (tokens.length !== 1 || rubricId === undefined) {
        ctx.ui.notify(USAGE, "error");
        return;
      }

      const result = await gradeWrittenAnswer(rt, ctx, rubricId);
      ctx.ui.notify(
        result.kind === "ok" ? result.message : `Learning_OS: ${result.message}`,
        result.kind === "ok" ? "info" : "error",
      );
    },
  });
}
