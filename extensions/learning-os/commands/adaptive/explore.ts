/**
 * S-82 — `/explore`: free conversation with no exercise active.
 *
 * Exploration is not pedagogical state: it lives in memory only, never in
 * SQLite, and it disappears on restart. `/explore` detaches the loaded exercise
 * (its state is already in SQLite, invariant 6) and `/study-resume` brings it
 * back. /explore stop returns to the guided tutor. It is refused while the
 * source is hidden, so it never becomes a way around closure (decision E4).
 */
import { action, notice } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const EXPLORE_COMMAND = "explore";

/** The in-memory exploration state: when it started and, optionally, the tema. */
export interface Exploration {
  since: string;
  topic?: string;
}

declare module "../../runtime.ts" {
  interface LearningOsRuntime {
    /** S-82: memory only, never pedagogical state. Absent on a fresh runtime. */
    exploring?: Exploration | null;
  }
}

/** True while free exploration is active. */
export function isExploring(rt: LearningOsRuntime): boolean {
  return rt.exploring !== null && rt.exploring !== undefined;
}

/** Ends exploration; an exercise may record attempts again. */
export function endExploration(rt: LearningOsRuntime): void {
  rt.exploring = null;
}

export function register(rt: LearningOsRuntime): void {
  if (rt.exploring === undefined) rt.exploring = null;

  rt.pi.registerCommand("explore", {
    description: "Conversa livre sem exercício ativo, com um tema opcional.",
    handler: async (args, ctx) => {
      const requested = (args ?? "").trim();

      if (requested === "stop") {
        if (!isExploring(rt)) {
          ctx.ui.notify("Você não está no modo exploração.", "info");
          return;
        }
        endExploration(rt);
        rt.refreshUi(ctx);
        ctx.ui.notify(notice("Modo estudo — tutor guiado.", action("Escolher um conteúdo", "/study")), "info");
        return;
      }

      // The same closure rule as /next: leaving a closed attempt is not a
      // shortcut around closure, and a hidden source always means an attempt
      // or a decision still pending.
      if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
        ctx.ui.notify("Ainda há uma tentativa aberta — termine ou feche a tentativa antes de explorar.", "error");
        return;
      }

      const previous = rt.exploring;
      // Detach exactly as /profile would: the exercise stays in SQLite and
      // /study-resume brings it back with its phase, hint and slots.
      rt.session = null;
      rt.exploring = {
        since: previous?.since ?? new Date().toISOString(),
        ...(requested === "" ? {} : { topic: requested }),
      };
      rt.refreshUi(ctx);
      ctx.ui.notify(notice("Modo exploração ativo.", action("Voltar ao tutor guiado", "/explore stop")), "info");
    },
  });
}
