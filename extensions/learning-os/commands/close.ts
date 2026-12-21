/** `/close`: hide the source and open a closed attempt. */
import { action, notice } from "../notice.ts";
import type { LearningOsRuntime } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.close, {
    description: "Close the source and open a closed attempt (fecha a fonte; a próxima mensagem é a tentativa).",
    handler: async (_args, ctx) => {
      if (!rt.session) {
        return ctx.ui.notify(notice("Sem alvo ativo.", action("Iniciar um estudo", "/study")), "error");
      }
      rt.session.harness.closeSource();
      rt.refreshUi(ctx);
      ctx.ui.notify("Fonte fechada. Escreva sua tentativa no formato do alvo.", "info");
    },
  });
}
