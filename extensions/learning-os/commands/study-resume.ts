/** `/study-resume`: reattach the exercise after a restart, from SQLite only. */
import { Harness } from "../../../src/core/controller.ts";
import { getPack } from "../../../src/packs/registry.ts";
import { notice, technical } from "../notice.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.resume, {
    description: "Retomar um exercício após reinício.",
    handler: async (args, ctx) => {
      suspendIdleExercise(rt, ctx);
      const requested = (args ?? "").trim();
      const sessionId = requested || rt.store.listExercises(1)[0]?.sessionId;
      if (!sessionId) {
        ctx.ui.notify("Nenhum exercício para retomar.", "info");
        return;
      }
      const stored = rt.store.load(sessionId);
      if (!stored) {
        ctx.ui.notify(notice("Não encontrei essa sessão.", technical(`sessão: ${sessionId}`)), "error");
        return;
      }
      try {
        const harness = Harness.resume(getPack(stored.target.domainId), rt.store, sessionId);
        rt.session = { harness, target: stored.target };
        rt.refreshUi(ctx);
        ctx.ui.notify(`Exercício ${stored.target.targetId} retomado (fase ${harness.phase}).`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui retomar o exercício.", technical(message)), "error");
      }
    },
  });
}
