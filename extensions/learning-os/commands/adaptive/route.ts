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
import { readRouting, routingLine, writeRouting } from "../../routing.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const ROUTE_COMMAND = "route";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("route", {
    description: "Roteamento por fase: /route, /route set <Fase> <provedor/modelo> [thinking], /route clear [<Fase>]",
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
      usage(ctx);
    },
  });
}

function setRoute(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): void {
  if (tokens.length < 3 || tokens.length > 4) {
    usage(ctx);
    return;
  }

  const phase = phaseOf(tokens[1] ?? "");
  if (phase === null) {
    ctx.ui.notify(`Learning_OS: fase desconhecida '${tokens[1] ?? ""}'.`, "error");
    return;
  }

  const value = tokens[2] ?? "";
  const ref = parseModelId(value);
  if (ref === null) {
    ctx.ui.notify("Learning_OS: use o modelo como <provedor/modelo>.", "error");
    return;
  }
  const model = ctx.modelRegistry.find(ref.provider, ref.modelId);
  if (!model) {
    ctx.ui.notify(`Learning_OS: modelo '${value}' não está no registro do Pi; rota não alterada.`, "error");
    return;
  }

  const thinking = tokens[3];
  if (thinking !== undefined && !isThinkingLevel(thinking)) {
    ctx.ui.notify(`Learning_OS: thinking desconhecido '${thinking}'; use off, minimal, low, medium ou high.`, "error");
    return;
  }

  const routing = readRouting(rt.paths.learnerDb);
  const route: Route = { model: `${ref.provider}/${ref.modelId}`, ...(thinking === undefined ? {} : { thinking }) };
  routing[phase] = route;
  writeRouting(rt.paths.learnerDb, routing);
  rt.refreshUi(ctx);
  ctx.ui.notify(`Learning_OS: rota ${phase} → ${route.model}${route.thinking ? ` (${route.thinking})` : ""}.`, "info");
}

function clearRoute(rt: LearningOsRuntime, ctx: ExtensionContext, tokens: readonly string[]): void {
  if (tokens.length > 2) {
    usage(ctx);
    return;
  }

  const routing = readRouting(rt.paths.learnerDb);
  if (tokens.length === 1) {
    writeRouting(rt.paths.learnerDb, {});
    rt.refreshUi(ctx);
    ctx.ui.notify("Learning_OS: todas as rotas removidas.", "info");
    return;
  }

  const phase = phaseOf(tokens[1] ?? "");
  if (phase === null) {
    ctx.ui.notify(`Learning_OS: fase desconhecida '${tokens[1] ?? ""}'.`, "error");
    return;
  }
  if (routing[phase] === undefined) {
    ctx.ui.notify(`Learning_OS: ${phase} não tinha rota.`, "info");
    return;
  }
  delete routing[phase];
  writeRouting(rt.paths.learnerDb, routing);
  rt.refreshUi(ctx);
  ctx.ui.notify(`Learning_OS: rota de ${phase} removida.`, "info");
}

function show(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const routing = readRouting(rt.paths.learnerDb);
  const lines = ["Roteamento por fase:"];
  for (const phase of PHASES) {
    const route = routing[phase];
    lines.push(`${phase}: ${route === undefined ? "—" : label(route)}`);
  }
  const active = routingLine(rt, ctx);
  if (active !== null) lines.push(active);
  ctx.ui.notify(lines.join("\n"), "info");
}

function label(route: Route): string {
  return `${route.model}${route.thinking === undefined ? "" : ` (${route.thinking})`}`;
}

/** Phase names are matched case-insensitively but stored in their canonical form. */
function phaseOf(value: string): Phase | null {
  const wanted = value.trim().toLowerCase();
  return PHASES.find((phase) => phase.toLowerCase() === wanted) ?? null;
}

function usage(ctx: ExtensionContext): void {
  ctx.ui.notify(
    "Learning_OS: use /route, /route set <Fase> <provedor/modelo> [thinking] ou /route clear [<Fase>].",
    "error",
  );
}
