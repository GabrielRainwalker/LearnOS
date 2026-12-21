/** `/retrieve`: open the due retrieval with the source closed. */
import { Harness } from "../../../src/core/controller.ts";
import { getPack } from "../../../src/packs/registry.ts";
import { notice, technical } from "../notice.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.retrieve, {
    description: "Abrir a recuperação vencida da agenda (fonte fechada; a próxima mensagem é a tentativa).",
    handler: async (_args, ctx) => {
      suspendIdleExercise(rt, ctx);
      const now = new Date();
      const due = rt.store.due(now);
      if (due.length === 0) {
        ctx.ui.notify("Nenhuma recuperação vencida.", "info");
        return;
      }
      const next = due[0];
      if (!next) return;
      const pack = getPack(next.target.domainId);
      const harness = Harness.resume(pack, rt.store, next.sessionId);
      const started = harness.startRetrievalSession(`r-${Date.now().toString(36)}`, now);
      if (!started.ok) {
        ctx.ui.notify(
          notice("Não consegui abrir a recuperação.", technical(started.reason ?? "motivo desconhecido")),
          "error",
        );
        return;
      }
      rt.session = { harness, target: next.target };
      rt.refreshUi(ctx);
      const extra = due.length > 1 ? ` Há ${due.length - 1} outra(s) recuperação(ões) vencida(s).` : "";
      ctx.ui.notify("Recuperação aberta com a fonte fechada.", "info");
      // S-51: show the question and start nothing. `sendUserMessage` triggers an
      // agent run, and in ClosedAttempt the only authorized action is `stop`, so
      // a real tutor turn would end the sitting before the learner answered.
      // `sendMessage(..., { triggerTurn: false })` appends a displayed custom
      // message: no `input` event, no model request, no turn.
      rt.pi.sendMessage(
        {
          customType: "learning-os-retrieval",
          content: `Recuperação (fonte fechada): ${next.entry.question}\nResponda sem consultar a fonte.${extra}`,
          display: true,
        },
        { triggerTurn: false },
      );
    },
  });
}
