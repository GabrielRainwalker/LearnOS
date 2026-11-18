/** `/status`: redraw the learner panel and repeat the status line. */
import type { LearningOsRuntime } from "../runtime.ts";
import { stateLine } from "../widget.ts";
import { COMMANDS } from "./names.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.status, {
    description: "Show the learner panel (NOW / GAP / NEXT / LATER).",
    handler: async (_args, ctx) => {
      rt.refreshUi(ctx);
      ctx.ui.notify(stateLine(rt), "info");
    },
  });
}
