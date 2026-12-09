/**
 * S-78 — pure cost accounting for the model-call ledger.
 *
 * A record is what the store keeps per assistant message; the totals are what
 * `/usage` prints. Costs are USD and model prices are USD per million tokens,
 * the unit Pi uses in `model.cost`.
 */

/** One assistant message, as the ledger stores it. */
export interface UsageRecord {
  at: string;
  sessionId: string | null;
  task: "tutor_turn" | "classify" | "synthesize" | "vision" | "web_search" | "other";
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** `null` when neither the message nor the model carries prices. */
  costUsd: number | null;
}

/** The token counts of an assistant message (Pi's `usage`). */
export interface UsageTokens {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: { total?: number };
}

/** Pi's per-million-token model prices (`model.cost`). */
export interface UsagePrices {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** The rows to add up. Every field narrows the selection; absent means all. */
export interface UsageTotalsQuery {
  sessionId?: string;
  /** Local day, `YYYY-MM-DD`. */
  day?: string;
  /** Local month, `YYYY-MM`. */
  month?: string;
}

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedRequests: number;
}

const TOKENS_PER_PRICE_UNIT = 1_000_000;

/**
 * True when at least one per-million rate is known. A model without any rate
 * is unpriced: its calls carry tokens and `costUsd: null`, never a silent zero.
 */
export function hasPrices(prices?: UsagePrices): boolean {
  if (!prices) return false;
  return [prices.input, prices.output, prices.cacheRead, prices.cacheWrite].some((rate) => rate !== undefined);
}

/**
 * Message cost when present; otherwise tokens × model prices (USD per million
 * tokens); otherwise `null`. A model with no rate at all is unpriced, not free,
 * so its own reported total is ignored: Pi sends `total: 0` for an unknown model.
 */
export function costOf(usage: UsageTokens, prices?: UsagePrices): number | null {
  if (!prices || !hasPrices(prices)) return null;
  if (usage.cost?.total !== undefined) return usage.cost.total;

  return (
    ((usage.input ?? 0) * (prices.input ?? 0) +
      (usage.output ?? 0) * (prices.output ?? 0) +
      (usage.cacheRead ?? 0) * (prices.cacheRead ?? 0) +
      (usage.cacheWrite ?? 0) * (prices.cacheWrite ?? 0)) /
    TOKENS_PER_PRICE_UNIT
  );
}

/** `YYYY-MM-DD` in the learner's zone, not UTC. */
export function dayKey(at: string, timeZone: string): string {
  const parts = dateParts(at, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** `YYYY-MM` in the learner's zone, not UTC. */
export function monthKey(at: string, timeZone: string): string {
  const parts = dateParts(at, timeZone);
  return `${parts.year}-${parts.month}`;
}

/**
 * `LEARNING_OS_TZ` when set (tests and learners who want a fixed zone), then
 * the system zone, then UTC.
 */
export function learnerTimeZone(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env["LEARNING_OS_TZ"]?.trim();
  if (configured) return configured;
  const system = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return system && system.length > 0 ? system : "UTC";
}

interface DateParts {
  year: string;
  month: string;
  day: string;
}

function dateParts(at: string, timeZone: string): DateParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = new Map(formatter.formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return {
    year: parts.get("year") ?? "0000",
    month: parts.get("month") ?? "00",
    day: parts.get("day") ?? "00",
  };
}
