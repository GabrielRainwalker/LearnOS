/** `/study`: bind a catalog target and start the exercise. */
import { Harness } from "../../../src/core/controller.ts";
import type { Target } from "../../../src/core/types.ts";
import { loadCatalog } from "../../../src/packs/catalog.ts";
import { getPack } from "../../../src/packs/registry.ts";
import type { LearningOsRuntime } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.study, {
    description: "Start a catalog target: /study [targetId] [--pack id] [--retention fluente|consultar|descartar]",
    handler: async (args, ctx) => {
      const { targetId, packId, retention } = parseStudyArgs(args ?? "");
      try {
        const pack = getPack(packId);
        const catalog = loadCatalog(pack.id);

        let chosen: Target | undefined;
        if (targetId) {
          chosen = catalog.targets.find((candidate) => candidate.targetId === targetId);
          if (!chosen) {
            ctx.ui.notify(`Learning_OS: alvo '${targetId}' não existe no catálogo de ${pack.id}.`, "error");
            return;
          }
        } else {
          if (!ctx.hasUI) {
            ctx.ui.notify("Uso: /study <targetId> [--pack id] [--retention fluente]", "error");
            return;
          }
          const labels = catalog.targets.map(
            (candidate) => `${candidate.statement} · ${candidate.retention} · ${candidate.targetId}`,
          );
          const picked = await ctx.ui.select("Alvo de estudo:", labels);
          if (picked === undefined) return;
          const index = labels.indexOf(picked);
          chosen = catalog.targets[index];
          if (!chosen) return;
        }

        // The catalog owns the target and its item; --retention only narrows the
        // slots through the pack's own defaultSlots rule.
        const target: Target =
          retention === null || retention === chosen.retention
            ? chosen
            : { ...chosen, retention, requiredSlots: pack.defaultSlots(retention) };

        const sessionId = `s-${Date.now().toString(36)}`;
        rt.session = { harness: Harness.begin(pack, rt.store, sessionId, target), target };
        rt.refreshUi(ctx);
        rt.pi.sendUserMessage(
          `Novo alvo ${target.targetId} (${target.retention}): ${target.statement}\nPacote: ${pack.label}. Comece pela orientação: qual é a pergunta condutora e qual bloco ler primeiro?`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

function parseStudyArgs(args: string): {
  targetId: string;
  packId: string;
  retention: Target["retention"] | null;
} {
  let packId = "crystallography.cubic-bragg";
  let retention: Target["retention"] | null = null;
  const words: string[] = [];
  const tokens = args.trim().split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t === "--pack" && tokens[i + 1]) packId = tokens[++i] ?? packId;
    else if (t === "--retention" && tokens[i + 1]) {
      const r = tokens[++i];
      if (r === "fluente" || r === "consultar" || r === "descartar") retention = r;
    } else if (t) words.push(t);
  }
  return { targetId: words.join(" "), packId, retention };
}
