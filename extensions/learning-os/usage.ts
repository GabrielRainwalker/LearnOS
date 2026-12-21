/**
 * S-78 — the model-usage listener.
 *
 * Pi fires `turn_end` once per turn with the assistant message. Every assistant
 * message is one ledger row: the tutor's today, the helpers' later (S-84 calls
 * `recordModelUsage` the same way). Recording never throws into Pi: a failure
 * is written to stderr and shown once per session, and the turn goes on.
 */
import type { ExtensionContext, TurnEndEvent } from "@earendil-works/pi-coding-agent";

import { costOf, type UsagePrices } from "../../src/core/usage.ts";
import { notice, technical } from "./notice.ts";
import type { LearningOsRuntime } from "./runtime.ts";

interface TurnMessage {
  role?: string;
  provider?: string;
  model?: string;
  timestamp?: number;
  usage?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    cost?: { total?: number };
  };
}

/** Runtimes already told about a failed write, so the notice is not repeated. */
const notified = new WeakSet<LearningOsRuntime>();

export function register(rt: LearningOsRuntime): void {
  rt.pi.on("turn_end", async (event, ctx) => {
    try {
      recordTurn(rt, event, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Learning_OS: failed to record model usage: ${message}\n`);
      if (!notified.has(rt)) {
        notified.add(rt);
        try {
          ctx.ui.notify(notice("Não consegui registrar o uso do modelo.", technical(message)), "error");
        } catch {
          // The notice is best effort; the failed turn must not be thrown into Pi.
        }
      }
    }
    return undefined;
  });
}

/**
 * One assistant message becomes one row. `sessionId` is the open exercise
 * session; a turn outside `/study` is still recorded, with `sessionId` null.
 */
function recordTurn(rt: LearningOsRuntime, event: TurnEndEvent, ctx: ExtensionContext): void {
  const message = event.message as unknown as TurnMessage;
  if (message.role !== "assistant") return;

  const usage = message.usage ?? {};
  const provider = message.provider ?? "unknown";
  const model = message.model ?? "unknown";
  const at =
    typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
      ? new Date(message.timestamp).toISOString()
      : new Date().toISOString();

  rt.store.recordModelUsage({
    at,
    sessionId: rt.session?.harness.snapshot().sessionId ?? null,
    task: "tutor_turn",
    provider,
    model,
    inputTokens: tokenCount(usage.input),
    outputTokens: tokenCount(usage.output),
    cacheReadTokens: tokenCount(usage.cacheRead),
    cacheWriteTokens: tokenCount(usage.cacheWrite),
    costUsd: costOf(usage, pricesFor(ctx.model, provider, model)),
  });
}

/** The message's own provider/model must match the live model to use its prices. */
function pricesFor(
  model: ExtensionContext["model"] | undefined,
  provider: string,
  modelId: string,
): UsagePrices | undefined {
  if (!model || model.provider !== provider || model.id !== modelId) return undefined;
  return model.cost;
}

function tokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
