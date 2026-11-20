/** `/study`: bind a catalog target and start the exercise; list targets by discipline. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Harness } from "../../../src/core/controller.ts";
import { blockingGaps } from "../../../src/core/gaps.ts";
import { objectiveMet } from "../../../src/core/policy.ts";
import type { Target } from "../../../src/core/types.ts";
import { loadCatalogSet } from "../../../src/packs/catalog.ts";
import { getPack } from "../../../src/packs/registry.ts";
import { blockedReason, syncGaps } from "../gaps-sync.ts";
import type { LearningOsRuntime } from "../runtime.ts";
import { COMMANDS } from "./names.ts";

const DEFAULT_PACK_ID = "crystallography.cubic-bragg";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand(COMMANDS.study, {
    description: "Start a catalog target: /study [targetId] [--pack id] [--retention fluente|consultar|descartar]",
    handler: async (args, ctx) => {
      const { targetId, packId, retention } = parseStudyArgs(args ?? "");
      try {
        if (!targetId) {
          listTargets(rt, ctx);
          return;
        }

        const catalog = loadCatalogSet(rt.paths.catalogDir);
        const pack = getPack(packId ?? DEFAULT_PACK_ID);
        const chosen = catalog.targets.find(
          (candidate) => candidate.targetId === targetId && (packId === null || candidate.domainId === pack.id),
        );
        if (!chosen) {
          ctx.ui.notify(`Learning_OS: alvo '${targetId}' não existe no catálogo de ${pack.id}.`, "error");
          return;
        }

        // S-72: a confirmed gap in the deps closure refuses the target before
        // anything is created. The target where the gap was found stays free.
        const gaps = syncGaps(rt);
        const blocking = blockingGaps(chosen, catalog, gaps);
        const gap = blocking[0];
        if (gap) {
          ctx.ui.notify(`Learning_OS: alvo bloqueado: ${blockedReason(gap, catalog)} ou use /remediate.`, "error");
          return;
        }

        startTarget(rt, ctx, chosen, retention);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

/**
 * Starts a catalog target for `/study <targetId>` and `/next` — one routine, so
 * the course command never copies the start behaviour. `--retention` only
 * narrows the slots through the pack's own `defaultSlots` rule.
 */
export function startTarget(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  chosen: Target,
  retention: Target["retention"] | null = null,
): void {
  const pack = getPack(chosen.domainId);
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
}

/** Lists every catalog target grouped by discipline, marking a met objective. */
function listTargets(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const { targets } = loadCatalogSet(rt.paths.catalogDir);
  const filled = rt.store.filledSlotsByTarget();

  const byDiscipline = new Map<string, Target[]>();
  for (const target of targets) {
    const discipline = target.discipline ?? "Sem disciplina";
    const group = byDiscipline.get(discipline) ?? [];
    group.push(target);
    byDiscipline.set(discipline, group);
  }

  const rows = [...byDiscipline.entries()].flatMap(([discipline, group]) =>
    group.map((target) => {
      const slots = filled.get(target.targetId) ?? [];
      const met = objectiveMet(
        target,
        slots.map((slot) => ({ slot })),
      );
      return `${discipline} → ${target.targetId} · ${target.statement}${met ? " · ✓" : ""}`;
    }),
  );

  ctx.ui.notify(`Learning_OS: alvos por disciplina (✓ = objetivo cumprido)\n${rows.join("\n")}`, "info");
}

function parseStudyArgs(args: string): {
  targetId: string;
  packId: string | null;
  retention: Target["retention"] | null;
} {
  let packId: string | null = null;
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
