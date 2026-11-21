/**
 * S-80 — the pre-call budget check.
 *
 * The gate reads the S-78 ledger for the current study session and the
 * learner's month, decides with `src/core/budget.ts`, and appends the audit
 * event. It is called before any paid call: the tutor's `input` hook today,
 * the classification helper later (S-84).
 *
 * A warning is logged once per session and period; a refusal is logged every
 * time a call is refused. The pedagogical state is never touched here.
 */
import {
  type BudgetDecision,
  type BudgetLimits,
  type BudgetPeriod,
  decide,
  formatLimit,
  formatUsd,
} from "../../src/core/budget.ts";
import { learnerTimeZone, monthKey, type UsageRecord } from "../../src/core/usage.ts";
import type { LearningOsRuntime } from "./runtime.ts";

/** Warnings already logged, per runtime and `session:period`. */
const warned = new WeakMap<LearningOsRuntime, Set<string>>();

export interface BudgetStatus {
  limits: BudgetLimits;
  spent: { sessionUsd: number; monthUsd: number };
  decision: BudgetDecision;
  unpricedRequests: number;
}

/**
 * Reads the ledger and decides, without appending anything. `/budget` and the
 * widget use it; only `checkBudget` writes the audit log.
 */
export function budgetStatus(rt: LearningOsRuntime, now: Date = new Date()): BudgetStatus {
  const timeZone = learnerTimeZone();
  const at = now.toISOString();
  const sessionId = rt.session?.harness.snapshot().sessionId;
  // The exercise session is the session period. Outside `/study` the ledger has
  // no session id (S-78 records `null`), so the profile's rows are the Pi
  // session's rows.
  const sessionTotals = rt.store.usageTotals(sessionId === undefined ? {} : { sessionId }, timeZone);
  const monthTotals = rt.store.usageTotals({ month: monthKey(at, timeZone) }, timeZone);
  const spent = { sessionUsd: sessionTotals.costUsd, monthUsd: monthTotals.costUsd };
  const limits = rt.store.getBudgetLimits();

  return {
    limits,
    spent,
    decision: decide(limits, spent),
    unpricedRequests: sessionTotals.unpricedRequests + monthTotals.unpricedRequests,
  };
}

/**
 * The pre-call gate. On refusal the event is appended before the caller stops;
 * on an 80 % warning the event is appended once per session and period.
 */
export function checkBudget(rt: LearningOsRuntime, task: UsageRecord["task"]): BudgetDecision {
  const status = budgetStatus(rt);

  if (!status.decision.allowed) {
    const { period, spentUsd, limitUsd } = status.decision;
    rt.store.appendBudgetEvent({
      at: new Date().toISOString(),
      kind: "refused",
      period,
      spentUsd,
      limitUsd,
      detail: detailOf(task, status.unpricedRequests),
    });
    return status.decision;
  }

  if (status.decision.warn !== null) {
    warnOnce(rt, status, task);
  }
  return status.decision;
}

/** The learner-facing refusal line; the caller chooses how to show it. */
export function refusalNotice(decision: BudgetDecision): string {
  if (decision.allowed) return "";
  const period = decision.period === "session" ? "da sessão" : "do mês";
  return (
    `orçamento ${period} esgotado: US$ ${formatUsd(decision.spentUsd)} ` +
    `de US$ ${formatLimit(decision.limitUsd)} — /budget para ver ou ajustar`
  );
}

function warnOnce(rt: LearningOsRuntime, status: BudgetStatus, task: UsageRecord["task"]): void {
  if (!status.decision.allowed || status.decision.warn === null) return;
  const period: BudgetPeriod = status.decision.warn === "session_80" ? "session" : "month";
  const key = `${rt.session?.harness.snapshot().sessionId ?? "no-exercise"}:${period}`;
  const seen = warned.get(rt) ?? new Set<string>();
  if (seen.has(key)) return;
  seen.add(key);
  warned.set(rt, seen);

  rt.store.appendBudgetEvent({
    at: new Date().toISOString(),
    kind: "warned",
    period,
    spentUsd: period === "session" ? status.spent.sessionUsd : status.spent.monthUsd,
    limitUsd: period === "session" ? status.limits.sessionUsd : status.limits.monthUsd,
    detail: detailOf(task, status.unpricedRequests),
  });
}

function detailOf(task: UsageRecord["task"], unpricedRequests: number): string {
  return `task=${task}; unpriced=${unpricedRequests}`;
}
