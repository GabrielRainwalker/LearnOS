/**
 * `/profile` — list learner profiles and switch the active one without a
 * restart (S-57).
 *
 * All learner-facing text is pt-BR. A switch closes the current stores, drops
 * the in-memory exercise (its state is already in SQLite, invariant 6), opens
 * the other profile, writes `active-profile` and refreshes the widget. Under
 * `LEARNING_OS_PROFILE_DIR` the directory is pinned: listing works, switching
 * is refused.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { listProfiles, PROFILE_NAME } from "../../../../src/state/profiles.ts";
import { notice, technical } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { switchProfile, takeStartupNotice } from "../../stores.ts";

export function register(rt: LearningOsRuntime): void {
  // A failed V2.0 adoption is surfaced once, when the session starts.
  rt.pi.on("session_start", async (_event, ctx) => {
    const notice = takeStartupNotice();
    if (notice) ctx.ui.notify(notice, "error");
  });

  rt.pi.registerCommand("profile", {
    description: "Perfis de aprendiz: liste os perfis ou troque para outro pelo nome.",
    handler: async (args, ctx) => {
      const requested = (args ?? "").trim();
      if (!requested) {
        list(rt, ctx);
        return;
      }
      if (!PROFILE_NAME.test(requested)) {
        ctx.ui.notify(
          notice(
            "Nome de perfil inválido.",
            "Use letras minúsculas, números e hífen, até 32 caracteres.",
            technical(`perfil pedido: ${requested}`),
          ),
          "error",
        );
        return;
      }

      try {
        const result = switchProfile(rt, requested);
        rt.refreshUi(ctx);
        ctx.ui.notify(
          result.created ? `Perfil '${requested}' criado e ativado.` : `Perfil '${requested}' ativado.`,
          "info",
        );
      } catch (error) {
        ctx.ui.notify(notice("Não consegui trocar de perfil.", technical(messageOf(error))), "error");
      }
    },
  });
}

function list(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const active = rt.paths.profile;
  const profiles = [...new Set([...listProfiles(rt.paths.dataDir), active])].sort();
  const lines = profiles.map((profile) => `${profile === active ? "*" : " "} ${profile}`);
  const suffix = rt.paths.profileLocked ? "\n(troca de perfil desativada neste modo)" : "";
  ctx.ui.notify(`Perfis:\n${lines.join("\n")}${suffix}`, "info");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
