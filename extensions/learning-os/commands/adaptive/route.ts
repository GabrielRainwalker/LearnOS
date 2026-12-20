/**
 * S-83 — `/route`: the learner's per-phase model routing.
 *
 *   /route                                      shows the phase table
 *   /route set <Phase> <provider/model> [level] stores one route
 *   /route clear [<Phase>]                      removes one route, or all
 *
 * The model must exist in Pi's registry; an unknown one refuses the change.
 * Nothing in this command chooses a route: the bakeoff report (S-81) informs
 * the learner, who runs `/route set` themselves.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { isThinkingLevel, PHASES, parseModelId, type Route } from "../../../../src/core/routing.ts";
import type { Phase } from "../../../../src/core/types.ts";
import { notice, technical, usage } from "../../notice.ts";
import { readRouting, routingLine, writeRouting } from "../../routing.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const ROUTE_COMMAND = "route";

const PHASE_LABELS: Readonly<Record<Phase, string>> = {
  Target: "objetivo",
  Input: "resposta inicial",
  ClosedAttempt: "tentativa fechada",
  Diagnose: "diagnóstico",
  Intervene: "intervenção",
  Vary: "caso novo",
  ModelSelect: "seleção de modelo",
  Gate: "decisão",
  Schedule: "agenda",
  Advance: "avanço",
  Prerequisite: "pré-requisito",
};

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("route", {
    description: "Roteamento de modelo por etapa da sessão.",
    handler: async (args, ctx) => {
      const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) {
        show(rt, ctx);
        return;
      }

      const sub = tokens[0];
      if (sub === "set") {
        setRoute(rt, ctx, tokens);
        return;
      }
      if (sub === "clear") {
        clearRoute(rt, ctx, tokens);
        return;
      }
      showUsage(ctx);
    },
  });
}

function setRoute(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): void {
  if (tokens.length < 3 || tokens.length > 4) {
    showUsage(ctx);
    return;
  }

  const phase = phaseOf(tokens[1] ?? "");
  if (phase === null) {
    ctx.ui.notify(notice("Não reconheci essa etapa da sessão.", technical(`etapa: ${tokens[1] ?? ""}`)), "error");
    return;
  }

  const value = tokens[2] ?? "";
  const ref = parseModelId(value);
  if (ref === null) {
    ctx.ui.notify("O modelo precisa estar no formato provedor/modelo.", "error");
    return;
  }
  const model = ctx.modelRegistry.find(ref.provider, ref.modelId);
  if (!model) {
    ctx.ui.notify(
      notice("Não encontrei esse modelo no registro do Pi; a rota não foi alterada.", technical(`modelo: ${value}`)),
      "error",
    );
    return;
  }

  const thinking = tokens[3];
  if (thinking !== undefined && !isThinkingLevel(thinking)) {
    ctx.ui.notify(
      notice(
        "Nível de raciocínio desconhecido. Escolha entre off, minimal, low, medium ou high.",
        technical(`thinking: ${thinking}`),
      ),
      "error",
    );
    return;
  }

  const routing = readRouting(rt.paths.learnerDb);
  const route: Route = { model: `${ref.provider}/${ref.modelId}`, ...(thinking === undefined ? {} : { thinking }) };
  routing[phase] = route;
  writeRouting(rt.paths.learnerDb, routing);
  rt.refreshUi(ctx);
  ctx.ui.notify(notice("Rota atualizada.", technical(`etapa: ${phase}; ${label(route)}`)), "info");
}

function clearRoute(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): void {
  if (tokens.length > 2) {
    showUsage(ctx);
    return;
  }

  const routing = readRouting(rt.paths.learnerDb);
  if (tokens.length === 1) {
    writeRouting(rt.paths.learnerDb, {});
    rt.refreshUi(ctx);
    ctx.ui.notify("Todas as rotas removidas.", "info");
    return;
  }

  const phase = phaseOf(tokens[1] ?? "");
  if (phase === null) {
    ctx.ui.notify(notice("Não reconheci essa etapa da sessão.", technical(`etapa: ${tokens[1] ?? ""}`)), "error");
    return;
  }
  if (routing[phase] === undefined) {
    ctx.ui.notify(notice("Essa etapa não tinha rota.", technical(`etapa: ${phase}`)), "info");
    return;
  }
  delete routing[phase];
  writeRouting(rt.paths.learnerDb, routing);
  rt.refreshUi(ctx);
  ctx.ui.notify(notice("A rota dessa etapa foi removida.", technical(`etapa: ${phase}`)), "info");
}

function show(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const routing = readRouting(rt.paths.learnerDb);
  const lines = ["Roteamento por etapa da sessão:"];
  const details: string[] = [];
  for (const phase of PHASES) {
    const route = routing[phase];
    lines.push(`${PHASE_LABELS[phase]}: ${route === undefined ? "sem rota" : "rota definida"}`);
    if (route !== undefined) details.push(technical(`${PHASE_LABELS[phase]} · ${label(route)}`));
  }
  const active = routingLine(rt, ctx);
  if (active !== null) lines.push(active);
  ctx.ui.notify(notice(lines.join("\n"), ...details), "info");
}

function label(route: Route): string {
  return `${route.model}${route.thinking === undefined ? "" : ` (${route.thinking})`}`;
}

/** Phase names are matched case-insensitively but stored in their canonical form. */
function phaseOf(value: string): Phase | null {
  const wanted = value.trim().toLowerCase();
  return PHASES.find((phase) => phase.toLowerCase() === wanted) ?? null;
}

function showUsage(ctx: ExtensionContext): void {
  ctx.ui.notify(usage("/route, /route set <Fase> <provedor/modelo> [thinking] ou /route clear [<Fase>]"), "error");
}
