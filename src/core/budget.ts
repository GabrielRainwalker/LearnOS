/**
 * S-80 — the budget rule, pure.
 *
 * Limits are USD for one study session and one calendar month. A zero limit
 * disables that period: no amount may ever refuse a call through it.
 *
 * The spent amounts come from the model-usage ledger (S-78). An unpriced
 * request contributes zero there, so it is reported by `/usage` but never
 * blocks a call here.
 */

/** The learner's editable limits, in USD. `0` means no limit for the period. */
export interface BudgetLimits {
  sessionUsd: number;
  monthUsd: number;
}

/** US$ 0,50 per study session and US$ 10 per month (decision E2). */
export const DEFAULT_LIMITS: BudgetLimits = { sessionUsd: 0.5, monthUsd: 10 };

export type BudgetDecision =
  | { allowed: true; warn: null | "session_80" | "month_80" }
  | { allowed: false; period: "session" | "month"; spentUsd: number; limitUsd: number };

export type BudgetEventKind = "refused" | "warned" | "limits_changed";

export type BudgetPeriod = "session" | "month";

/** One append-only audit row: a refusal, a warning or a limit change. */
export interface BudgetEvent {
  at: string;
  kind: BudgetEventKind;
  period: BudgetPeriod;
  spentUsd: number | null;
  limitUsd: number | null;
  detail: string | null;
}

/** Spent ≥ limit → refuse; spent ≥ 80 % → allowed with a warning. */
const WARN_RATIO = 0.8;

/**
 * Spent ≥ limit → refuse. Spent ≥ 80 % → allowed with a warning. Unpriced
 * requests count as 0 and are reported, never block: they are absent from the
 * `spent` amounts by construction.
 *
 * Session is the tighter, immediate period, so it is decided before the month.
 */
export function decide(limits: BudgetLimits, spent: { sessionUsd: number; monthUsd: number }): BudgetDecision {
  if (exceeded(limits.sessionUsd, spent.sessionUsd)) {
    return { allowed: false, period: "session", spentUsd: spent.sessionUsd, limitUsd: limits.sessionUsd };
  }
  if (exceeded(limits.monthUsd, spent.monthUsd)) {
    return { allowed: false, period: "month", spentUsd: spent.monthUsd, limitUsd: limits.monthUsd };
  }
  if (near(limits.sessionUsd, spent.sessionUsd)) return { allowed: true, warn: "session_80" };
  if (near(limits.monthUsd, spent.monthUsd)) return { allowed: true, warn: "month_80" };
  return { allowed: true, warn: null };
}

function exceeded(limitUsd: number, spentUsd: number): boolean {
  return limitUsd > 0 && spentUsd >= limitUsd;
}

function near(limitUsd: number, spentUsd: number): boolean {
  return limitUsd > 0 && spentUsd >= limitUsd * WARN_RATIO;
}

/** `US$ 0,12`: the learner's decimal comma, always two places. */
export function formatUsd(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

/** A limit: `10` stays whole, `0,50` keeps its cents. */
export function formatLimit(value: number): string {
  return Number.isInteger(value) ? String(value) : formatUsd(value);
}
