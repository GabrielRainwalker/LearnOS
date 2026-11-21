/**
 * `/budget` (S-80): the limits, the spent amounts and the last refusal.
 *
 * `/budget set session <usd>` and `/budget set month <usd>` validate the value
 * (a number ≥ 0; `0` disables the period) and append `limits_changed` to the
 * audit log. The gate itself lives in `budget-gate.ts`.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { formatLimit, formatUsd } from "../../../../src/core/budget.ts";
import { budgetStatus } from "../../budget-gate.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const BUDGET_COMMAND = "budget";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("budget", {
    description: "Ver ou ajustar o orçamento: /budget, /budget set session <usd>, /budget set month <usd>",
    handler: async (args, ctx) => {
      const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) {
        show(rt, ctx);
        return;
      }
      if (tokens[0] !== "set" || tokens.length !== 3) {
        usage(ctx);
        return;
      }

      const period = tokens[1];
      if (period !== "session" && period !== "month") {
        usage(ctx);
        return;
      }
      const value = parseUsd(tokens[2] ?? "");
      if (value === null) {
        ctx.ui.notify("Learning_OS: orçamento inválido; use um número ≥ 0 (0 = sem limite).", "error");
        return;
      }

      const current = rt.store.getBudgetLimits();
      const previous = period === "session" ? current.sessionUsd : current.monthUsd;
      const next = period === "session" ? { ...current, sessionUsd: value } : { ...current, monthUsd: value };
      rt.store.setBudgetLimits(next);
      rt.store.appendBudgetEvent({
        at: new Date().toISOString(),
        kind: "limits_changed",
        period,
        spentUsd: null,
        limitUsd: value,
        detail: `${previous} -> ${value}`,
      });
      rt.refreshUi(ctx);

      const label = period === "session" ? "da sessão" : "do mês";
      const shown = value > 0 ? `US$ ${formatLimit(value)}` : "sem limite";
      ctx.ui.notify(`Learning_OS: orçamento ${label}: ${shown}.`, "info");
    },
  });
}

function show(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const status = budgetStatus(rt);
  const last = rt.store
    .listBudgetEvents()
    .filter((event) => event.kind === "refused")
    .at(-1);

  const lines = [
    "Orçamento:",
    `sessão: US$ ${formatUsd(status.spent.sessionUsd)} de ${limitLabel(status.limits.sessionUsd)}`,
    `mês: US$ ${formatUsd(status.spent.monthUsd)} de ${limitLabel(status.limits.monthUsd)}`,
    last === undefined
      ? "última recusa: nenhuma"
      : `última recusa: ${last.period === "session" ? "sessão" : "mês"} em ${last.at}` +
        ` (US$ ${formatUsd(last.spentUsd ?? 0)} de US$ ${formatUsd(last.limitUsd ?? 0)})`,
  ];
  ctx.ui.notify(lines.join("\n"), "info");
}

function limitLabel(value: number): string {
  return value > 0 ? `US$ ${formatLimit(value)}` : "sem limite";
}

function usage(ctx: ExtensionContext): void {
  ctx.ui.notify("Learning_OS: use /budget set session <usd> ou /budget set month <usd> (0 = sem limite).", "error");
}

/** Accepts `0,75` and `0.75`; anything but a non-negative decimal is refused. */
function parseUsd(raw: string): number | null {
  const normalized = raw.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
