/** `/usage`: the model-call ledger for the session, today and the month (S-78). */
import { dayKey, learnerTimeZone, monthKey, type UsageTotals } from "../../../../src/core/usage.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const USAGE_COMMAND = "usage";

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("usage", {
    description: "Mostrar o uso do modelo: sessão, hoje e mês — /usage",
    handler: async (_args, ctx) => {
      const timeZone = learnerTimeZone();
      const now = new Date().toISOString();
      const today = dayKey(now, timeZone);
      const month = monthKey(now, timeZone);
      const sessionId = rt.session?.harness.snapshot().sessionId ?? null;

      const lines = [
        "Uso do modelo:",
        sessionId === null
          ? "sessão: nenhuma ativa"
          : `sessão (${sessionId}): ${summary(rt.store.usageTotals({ sessionId }, timeZone))}`,
        `hoje (${today}): ${summary(rt.store.usageTotals({ day: today }, timeZone))}`,
        `mês (${month}): ${summary(rt.store.usageTotals({ month }, timeZone))}`,
      ];
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}

function summary(totals: UsageTotals): string {
  const tokens = totals.inputTokens + totals.outputTokens;
  return [
    plural(totals.requests, "requisição", "requisições"),
    `${tokens} tokens (${totals.inputTokens} entrada, ${totals.outputTokens} saída)`,
    usd(totals.costUsd),
    plural(totals.unpricedRequests, "sem preço", "sem preço"),
  ].join(" · ");
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function usd(value: number): string {
  return `US$ ${value.toFixed(2).replace(".", ",")}`;
}
