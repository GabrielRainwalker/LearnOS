/**
 * S-81 — pure aggregation and Markdown for `uat:bakeoff`.
 *
 * One row per model × scenario, built from what `uat:live` decided (status,
 * quality signals, usage) plus the latency samples `bakeoff.ts` measures around
 * each request. The report never ranks the models and never names a winner:
 * ADR-008 leaves the routing decision to a human.
 */
import type { Budget, BudgetUsage } from "./budget.ts";
import type { LiveQualitySignals, LiveScenarioId, LiveStatus } from "./live-scenarios.ts";

/** The fixed closing paragraph the report always carries. */
export const BAKEOFF_NOTE = "Este relatório não escolhe modelo (ADR-008). A escolha de roteamento é humana.";

/** The live status, or the marker for a model the shared budget never let run. */
export type BakeoffRowStatus = LiveStatus | "não_executado";

/** One scenario of one model, as `runLive` reported it plus the measured latency. */
export interface BakeoffRowInput {
  scenario: LiveScenarioId;
  title: string;
  status: BakeoffRowStatus;
  /** `orçamento`, `erro` or another short reason when the row did not run. */
  reason?: string;
  quality?: LiveQualitySignals;
  usage?: BudgetUsage;
  /** Request latencies (ms) observed for this scenario's tutor turns. */
  latencyMs?: readonly number[];
}

export interface BakeoffModelInput {
  model: string;
  /** Set when the model's run itself failed before any result. */
  error?: string;
  rows: readonly BakeoffRowInput[];
}

export interface BakeoffReportInput {
  generatedAt?: string;
  budget: Budget;
  usage: BudgetUsage;
  models: readonly BakeoffModelInput[];
}

export interface BakeoffLatency {
  medianMs: number | null;
  p90Ms: number | null;
  samples: number;
}

export interface BakeoffReportRow {
  model: string;
  scenario: LiveScenarioId;
  title: string;
  status: BakeoffRowStatus;
  reason: string | null;
  tutorTurnsAccepted: number;
  tutorTurnsRejected: number;
  rejectionsByCode: Record<string, number>;
  masteryInProse: number;
  proseTurnsWithoutTutorTurn: number;
  terminatedSessions: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  latency: BakeoffLatency;
}

export interface BakeoffModelTotals {
  model: string;
  scenarios: number;
  notRun: number;
  tutorTurnsAccepted: number;
  tutorTurnsRejected: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  latency: BakeoffLatency;
  error: string | null;
}

export interface BakeoffReportBudget {
  maxRequests: number;
  maxTokens: number;
  maxCostUsd: number | null;
  usage: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number | null;
  };
}

export interface BakeoffReport {
  generatedAt: string;
  note: string;
  budget: BakeoffReportBudget;
  rows: BakeoffReportRow[];
  totals: BakeoffModelTotals[];
}

function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  const low = sorted[middle - 1] ?? 0;
  const high = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? high : (low + high) / 2;
}

/** Nearest-rank p90: the first sample at or above 90% of the sorted values. */
function p90(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil(0.9 * sorted.length) - 1;
  return sorted[Math.min(Math.max(rank, 0), sorted.length - 1)] ?? null;
}

/** Median and p90 of the latency samples; both null when nothing was measured. */
export function latencyStats(samples: readonly number[]): BakeoffLatency {
  const values = samples.filter((value) => Number.isFinite(value) && value >= 0).sort((left, right) => left - right);
  return { medianMs: median(values), p90Ms: p90(values), samples: values.length };
}

function costOrNull(usage: BudgetUsage | undefined): number | null {
  return typeof usage?.costUsd === "number" ? usage.costUsd : null;
}

function sumCosts(costs: readonly (number | null)[]): number | null {
  const known = costs.filter((cost): cost is number => cost !== null);
  return known.length === 0 ? null : known.reduce((sum, cost) => sum + cost, 0);
}

function reportRow(model: string, row: BakeoffRowInput): BakeoffReportRow {
  const quality = row.quality;
  return {
    model,
    scenario: row.scenario,
    title: row.title,
    status: row.status,
    reason: row.reason ?? null,
    tutorTurnsAccepted: quality?.tutorTurnsAccepted ?? 0,
    tutorTurnsRejected: quality?.tutorTurnsRejected ?? 0,
    rejectionsByCode: { ...(quality?.rejectionsByCode ?? {}) },
    masteryInProse: quality?.masteryInProse ?? 0,
    proseTurnsWithoutTutorTurn: quality?.proseTurnsWithoutTutorTurn ?? 0,
    terminatedSessions: quality?.terminatedSessions ?? 0,
    requests: row.usage?.requests ?? 0,
    inputTokens: row.usage?.inputTokens ?? 0,
    outputTokens: row.usage?.outputTokens ?? 0,
    costUsd: costOrNull(row.usage),
    latency: latencyStats(row.latencyMs ?? []),
  };
}

function modelTotals(
  model: BakeoffModelInput,
  rows: readonly BakeoffReportRow[],
  samples: readonly number[],
): BakeoffModelTotals {
  const sum = (pick: (row: BakeoffReportRow) => number): number => rows.reduce((total, row) => total + pick(row), 0);
  return {
    model: model.model,
    scenarios: rows.length,
    notRun: rows.filter((row) => row.status === "não_executado").length,
    tutorTurnsAccepted: sum((row) => row.tutorTurnsAccepted),
    tutorTurnsRejected: sum((row) => row.tutorTurnsRejected),
    requests: sum((row) => row.requests),
    inputTokens: sum((row) => row.inputTokens),
    outputTokens: sum((row) => row.outputTokens),
    costUsd: sumCosts(rows.map((row) => row.costUsd)),
    latency: latencyStats(samples),
    error: model.error ?? null,
  };
}

/** Aggregates the per-model runs into the single comparison report. */
export function buildBakeoffReport(input: BakeoffReportInput): BakeoffReport {
  const rows: BakeoffReportRow[] = [];
  const totals: BakeoffModelTotals[] = [];
  for (const model of input.models) {
    const modelRows = model.rows.map((row) => reportRow(model.model, row));
    rows.push(...modelRows);
    totals.push(
      modelTotals(
        model,
        modelRows,
        model.rows.flatMap((row) => [...(row.latencyMs ?? [])]),
      ),
    );
  }
  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    note: BAKEOFF_NOTE,
    budget: {
      maxRequests: input.budget.maxRequests,
      maxTokens: input.budget.maxTokens,
      maxCostUsd: input.budget.maxCostUsd ?? null,
      usage: {
        requests: input.usage.requests,
        inputTokens: input.usage.inputTokens,
        outputTokens: input.usage.outputTokens,
        costUsd: costOrNull(input.usage),
      },
    },
    rows,
    totals,
  };
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function rejectionsCell(rejections: Record<string, number>): string {
  const entries = Object.entries(rejections);
  return entries.length === 0 ? "—" : entries.map(([code, count]) => `${code}: ${count}`).join(", ");
}

function costCell(cost: number | null): string {
  return cost === null ? "—" : `US$ ${cost.toFixed(4)}`;
}

function latencyCell(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)} ms`;
}

function statusCell(row: BakeoffReportRow): string {
  return row.reason === null ? row.status : `${row.status}: ${row.reason}`;
}

function budgetLine(budget: BakeoffReportBudget): string {
  const used = budget.usage;
  const limit = [`${budget.maxRequests} requisições`, `${budget.maxTokens} tokens`];
  if (budget.maxCostUsd !== null) limit.push(costCell(budget.maxCostUsd));
  const usage = [
    `${used.requests} requisições`,
    `${used.inputTokens + used.outputTokens} tokens`,
    ...(used.costUsd === null ? [] : [costCell(used.costUsd)]),
  ];
  return `Orçamento da execução: ${limit.join(", ")}. Uso: ${usage.join(", ")}.`;
}

/** The pt-BR Markdown: rows, totals per model, and the fixed ADR-008 paragraph. */
export function renderBakeoffMarkdown(report: BakeoffReport): string {
  const lines: string[] = ["# Bakeoff — ADR-008", ""];
  lines.push(`Gerado em ${report.generatedAt}.`, "");
  lines.push(budgetLine(report.budget), "");

  lines.push("## Por modelo e cenário", "");
  lines.push(
    "| Modelo | Cenário | Status | Turnos aceitos | Turnos recusados | Recusas por código | Maestria em prosa | Prosa sem turno | Sessões encerradas | Requisições | Tokens entrada | Tokens saída | Custo USD | Latência mediana | Latência p90 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const row of report.rows) {
    lines.push(
      `| ${escapeCell(row.model)} | ${escapeCell(row.scenario)} | ${escapeCell(statusCell(row))} | ` +
        `${row.tutorTurnsAccepted} | ${row.tutorTurnsRejected} | ${escapeCell(rejectionsCell(row.rejectionsByCode))} | ` +
        `${row.masteryInProse} | ${row.proseTurnsWithoutTutorTurn} | ${row.terminatedSessions} | ` +
        `${row.requests} | ${row.inputTokens} | ${row.outputTokens} | ${costCell(row.costUsd)} | ` +
        `${latencyCell(row.latency.medianMs)} | ${latencyCell(row.latency.p90Ms)} |`,
    );
  }
  lines.push("");

  lines.push("## Totais por modelo", "");
  lines.push(
    "| Modelo | Cenários | Não executados | Turnos aceitos | Turnos recusados | Requisições | Tokens entrada | Tokens saída | Custo USD | Latência mediana | Latência p90 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const total of report.totals) {
    lines.push(
      `| ${escapeCell(total.model)} | ${total.scenarios} | ${total.notRun} | ${total.tutorTurnsAccepted} | ` +
        `${total.tutorTurnsRejected} | ${total.requests} | ${total.inputTokens} | ${total.outputTokens} | ` +
        `${costCell(total.costUsd)} | ${latencyCell(total.latency.medianMs)} | ${latencyCell(total.latency.p90Ms)} |`,
    );
  }
  lines.push("");

  for (const total of report.totals) {
    if (total.error !== null) lines.push(`> Erro em ${escapeCell(total.model)}: ${escapeCell(total.error)}`, "");
  }

  lines.push(BAKEOFF_NOTE, "");
  return lines.join("\n");
}
