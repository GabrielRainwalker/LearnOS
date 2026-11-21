/**
 * S-82 — `/explore`: free conversation with no exercise active.
 *
 * Exploration is not pedagogical state: it lives in memory only, never in
 * SQLite, and it disappears on restart. `/explore` detaches the loaded exercise
 * (its state is already in SQLite, invariant 6) and `/study-resume` brings it
 * back. It is refused while the source is hidden, so it never becomes a way
 * around closure (decision E4).
 */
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
    description: "Conversa livre sem exercício ativo: /explore [tema]. Use /explore stop para voltar ao tutor guiado.",
    handler: async (args, ctx) => {
      const requested = (args ?? "").trim();

      if (requested === "stop") {
        if (!isExploring(rt)) {
          ctx.ui.notify("Learning_OS: você não está no modo exploração.", "info");
          return;
        }
        endExploration(rt);
        rt.refreshUi(ctx);
        ctx.ui.notify("Learning_OS: modo estudo — tutor guiado. Use /study para um alvo.", "info");
        return;
      }

      // The same closure rule as /next: leaving a closed attempt is not a
      // shortcut around closure, and a hidden source always means an attempt
      // or a decision still pending.
      if (rt.session && rt.session.harness.snapshot().sourceVisibility === "hidden") {
        ctx.ui.notify("Learning_OS: termine ou feche a tentativa antes de explorar.", "error");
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
      ctx.ui.notify("Learning_OS: modo exploração — /explore stop para voltar.", "info");
    },
  });
}
