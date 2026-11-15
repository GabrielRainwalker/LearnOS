/**
 * S-37 — hard caps for the live UAT.
 *
 * Every model request goes through a Pi `ModelRuntime`, so the budget wraps the
 * runtime's request methods. A request is counted *before* it is sent; the one
 * that would pass `maxRequests`, or the first one after the provider's reported
 * usage reached `maxTokens`, is refused with `BudgetExceeded` and never leaves
 * the process. Cost is computed only when both prices are given.
 */

export interface Budget {
  maxRequests: number;
  maxTokens: number;
  maxCostUsd?: number;
  priceInPerMTok?: number;
  priceOutPerMTok?: number;
}

export interface BudgetUsage {
  readonly requests: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd?: number;
}

export type BudgetLimit = "requests" | "tokens" | "cost";

export class BudgetExceeded extends Error {
  constructor(
    readonly limit: BudgetLimit,
    message?: string,
  ) {
    super(message ?? `UAT budget exceeded: ${limit}`);
    this.name = "BudgetExceeded";
  }
}

/** The runtime methods that start one model request. */
const REQUEST_METHODS: ReadonlySet<string> = new Set([
  "stream",
  "streamSimple",
  "complete",
  "completeSimple",
  "streamDeferred",
  "fetchDeferred",
]);

interface TokenUsage {
  input: number;
  output: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isRecord(value) && typeof value["then"] === "function";
}

/** Reads the provider usage carried by a final assistant message. */
function readTokenUsage(message: unknown): TokenUsage | null {
  if (!isRecord(message)) return null;
  const usage = message["usage"];
  if (!isRecord(usage)) return null;
  const input = finite(usage["input"]);
  const output = finite(usage["output"]);
  if (input === 0 && output === 0) {
    const total = finite(usage["totalTokens"]);
    if (total > 0) return { input: 0, output: total };
  }
  return { input, output };
}

/** Observes `done`/`error` events without delaying or rewriting them. */
function observeEvent(event: unknown, account: (usage: TokenUsage) => void): void {
  if (!isRecord(event)) return;
  const type = event["type"];
  if (type !== "done" && type !== "error") return;
  const message = type === "done" ? event["message"] : event["error"];
  const usage = readTokenUsage(message);
  if (usage) account(usage);
}

/** Patches the stream's `push`/`end` so the final usage is counted, then forwards it untouched. */
function observeStream(stream: unknown, account: (usage: TokenUsage) => void): unknown {
  if (!isRecord(stream)) return stream;
  const push = stream["push"];
  if (typeof push === "function") {
    const original = push.bind(stream);
    try {
      stream["push"] = (event: unknown) => {
        observeEvent(event, account);
        original(event);
      };
    } catch {
      // A frozen stream is returned unchanged; the request itself is still counted.
    }
  }
  const end = stream["end"];
  if (typeof end === "function") {
    const original = end.bind(stream);
    try {
      stream["end"] = (result?: unknown) => {
        const usage = readTokenUsage(result);
        if (usage) account(usage);
        original(result);
      };
    } catch {
      // Same as above.
    }
  }
  return stream;
}

/**
 * Wraps a Pi model runtime so every model request is counted before it is sent.
 * The wrapper is transparent for every other runtime member.
 */
export function withBudget<R extends object>(runtime: R, budget: Budget): R & { readonly usage: BudgetUsage } {
  if (
    budget.maxCostUsd !== undefined &&
    (budget.priceInPerMTok === undefined || budget.priceOutPerMTok === undefined)
  ) {
    throw new Error("withBudget: maxCostUsd needs both priceInPerMTok and priceOutPerMTok");
  }
  const priced = budget.priceInPerMTok !== undefined && budget.priceOutPerMTok !== undefined;
  const priceIn = budget.priceInPerMTok ?? 0;
  const priceOut = budget.priceOutPerMTok ?? 0;
  const counters: { requests: number; inputTokens: number; outputTokens: number; costUsd?: number } = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  if (priced) counters.costUsd = 0;

  let exhausted: BudgetLimit | null = null;

  const cost = (): number =>
    (counters.inputTokens / 1_000_000) * priceIn + (counters.outputTokens / 1_000_000) * priceOut;

  const account = (used: TokenUsage): void => {
    counters.inputTokens += used.input;
    counters.outputTokens += used.output;
    if (priced) counters.costUsd = cost();
    if (counters.inputTokens + counters.outputTokens >= budget.maxTokens) exhausted = "tokens";
    if (priced && budget.maxCostUsd !== undefined && cost() >= budget.maxCostUsd) exhausted = "cost";
  };

  const beforeRequest = (): void => {
    if (counters.requests >= budget.maxRequests) {
      throw new BudgetExceeded("requests", `UAT budget exceeded: ${budget.maxRequests} request(s) already sent`);
    }
    if (exhausted !== null) {
      throw new BudgetExceeded(
        exhausted,
        exhausted === "tokens"
          ? `UAT budget exceeded: ${counters.inputTokens + counters.outputTokens} token(s) used of ${budget.maxTokens}`
          : `UAT budget exceeded: cost ${cost().toFixed(4)} USD reached the limit`,
      );
    }
    counters.requests += 1;
  };

  const observeResult = (result: unknown): unknown => {
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then((message: unknown) => {
        const usage = readTokenUsage(message);
        if (usage) account(usage);
        return message;
      });
    }
    return observeStream(result, account);
  };

  return new Proxy(runtime, {
    get(target, property) {
      if (property === "usage") return counters;
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (typeof property === "string" && REQUEST_METHODS.has(property)) {
        return (...args: unknown[]) => {
          beforeRequest();
          return observeResult(value.apply(target, args));
        };
      }
      return value.bind(target);
    },
  }) as R & { readonly usage: BudgetUsage };
}
