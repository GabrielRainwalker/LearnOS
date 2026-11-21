/**
 * S-78 runtime — the `turn_end` listener and `/usage`.
 *
 * Pi is a small fake that records the event handlers and command definitions;
 * the SQLite store, the cost computation and the command are real. A stub-model
 * turn has Pi's assistant-message shape (`usage.input`, `usage.output`,
 * `usage.cacheRead`, `usage.cacheWrite`, optional `usage.cost.total`).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { dayKey, monthKey } from "../../src/core/usage.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<void> | void;

interface FakeSession {
  harness: { snapshot(): { sessionId: string } };
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
  };
  store: SqliteLearnerStore;
  session: FakeSession | null;
  refreshUi(ctx: unknown): void;
}

interface UsageListenerModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const SESSION = "s-usage";

function withTempDir(run: (path: string) => Promise<void> | void): Promise<void> | void {
  const dir = mkdtempSync(join(tmpdir(), "learnos-usage-runtime-"));
  const path = join(dir, "learner.sqlite");
  let result: Promise<void> | void;
  try {
    result = run(path);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  if (result instanceof Promise) {
    return result.finally(() => rmSync(dir, { recursive: true, force: true }));
  }
  rmSync(dir, { recursive: true, force: true });
  return undefined;
}

function fakeRuntime(
  store: SqliteLearnerStore,
  sessionId: string | null = SESSION,
): {
  rt: FakeRuntime;
  handlers: Map<string, HookHandler>;
  commands: Map<string, CommandDefinition>;
} {
  const handlers = new Map<string, HookHandler>();
  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        handlers.set(event, handler);
      },
    },
    store,
    session: sessionId === null ? null : { harness: { snapshot: () => ({ sessionId }) } },
    refreshUi: () => {},
  };
  return { rt, handlers, commands };
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      model: {
        provider: "stub-provider",
        id: "stub-tutor",
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadUsageListener(): Promise<UsageListenerModule> {
  const url = new URL("../../extensions/learning-os/usage.ts", import.meta.url).href;
  return (await import(url)) as UsageListenerModule;
}

async function loadAdaptive(): Promise<AdaptiveModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href;
  return (await import(url)) as AdaptiveModule;
}

function assistantMessage(input: number, output: number, cacheRead: number, cacheWrite: number, cost?: number) {
  return {
    type: "turn_end",
    message: {
      role: "assistant",
      api: "learning-os-stub",
      provider: "stub-provider",
      model: "stub-tutor",
      content: [],
      usage: {
        input,
        output,
        cacheRead,
        cacheWrite,
        totalTokens: input + output + cacheRead + cacheWrite,
        ...(cost === undefined ? {} : { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } }),
      },
      stopReason: "stop",
      timestamp: Date.parse("2026-11-21T12:00:00.000Z"),
    },
  };
}

describe("S-78 runtime — model usage", () => {
  it("each stub-model turn records one usage row with the turn's tokens", async () => {
    await withTempDir(async (path) => {
      const store = new SqliteLearnerStore(path);
      try {
        const { rt, handlers } = fakeRuntime(store);
        (await loadUsageListener()).register(rt);

        const handler = handlers.get("turn_end");
        assert.ok(handler, "the extension registered the turn_end listener");
        const ui = captureUi();

        // The first message carries its own billed cost.
        await handler(assistantMessage(120, 30, 40, 10, 0.0012), ui.ctx);
        // The second has no cost: the listener uses the live model's prices.
        await handler(assistantMessage(80, 20, 0, 0), ui.ctx);
        // A tool result is not an assistant message and writes nothing.
        await handler({ type: "turn_end", message: { role: "toolResult", usage: { input: 999 } } }, ui.ctx);

        assert.deepEqual(store.usageTotals({ sessionId: SESSION }, "UTC"), {
          requests: 2,
          inputTokens: 200,
          outputTokens: 50,
          costUsd: 0.00132,
          unpricedRequests: 0,
        });
      } finally {
        store.close();
      }

      const raw = new DatabaseSync(path);
      try {
        const rows = raw
          .prepare(
            `SELECT at, session_id, task, provider, model, input_tokens, output_tokens,
                    cache_read_tokens, cache_write_tokens, cost_usd
               FROM model_usage ORDER BY id`,
          )
          .all();
        assert.equal(rows.length, 2, "one row per assistant message");
        const first = rows[0];
        assert.ok(first);
        assert.equal(String(first["at"]), "2026-11-21T12:00:00.000Z");
        assert.equal(String(first["session_id"]), SESSION);
        assert.equal(String(first["task"]), "tutor_turn");
        assert.equal(String(first["provider"]), "stub-provider");
        assert.equal(String(first["model"]), "stub-tutor");
        assert.equal(Number(first["input_tokens"]), 120);
        assert.equal(Number(first["output_tokens"]), 30);
        assert.equal(Number(first["cache_read_tokens"]), 40);
        assert.equal(Number(first["cache_write_tokens"]), 10);
        assert.equal(Number(first["cost_usd"]), 0.0012);
      } finally {
        raw.close();
      }
    });
  });

  it("/usage reports the session and today's totals", async () => {
    await withTempDir(async (path) => {
      const previous = process.env["LEARNING_OS_TZ"];
      process.env["LEARNING_OS_TZ"] = "UTC";
      const store = new SqliteLearnerStore(path);
      try {
        const now = new Date();
        const today = dayKey(now.toISOString(), "UTC");
        const month = monthKey(now.toISOString(), "UTC");
        const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 12, 0, 0));

        store.recordModelUsage({
          at: now.toISOString(),
          sessionId: SESSION,
          task: "tutor_turn",
          provider: "stub-provider",
          model: "stub-tutor",
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.01,
        });
        store.recordModelUsage({
          at: now.toISOString(),
          sessionId: "s-other",
          task: "tutor_turn",
          provider: "stub-provider",
          model: "stub-tutor",
          inputTokens: 50,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: null,
        });
        store.recordModelUsage({
          at: previousMonth.toISOString(),
          sessionId: "s-other",
          task: "tutor_turn",
          provider: "stub-provider",
          model: "stub-tutor",
          inputTokens: 999,
          outputTokens: 999,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 1,
        });

        const { rt, commands } = fakeRuntime(store);
        (await loadAdaptive()).registerAdaptiveCommands(rt);
        const usage = commands.get("usage");
        assert.ok(usage, "/usage is registered");

        const ui = captureUi();
        await usage.handler("", ui.ctx);

        const message = ui.notifications.at(-1) ?? "";
        const lines = message.split("\n");
        assert.equal(lines[0], "Uso do modelo:");
        assert.equal(
          lines[1],
          `sessão (${SESSION}): 1 requisição · 120 tokens (100 entrada, 20 saída) · US$ 0,01 · 0 sem preço`,
        );
        assert.equal(
          lines[2],
          `hoje (${today}): 2 requisições · 180 tokens (150 entrada, 30 saída) · US$ 0,01 · 1 sem preço`,
        );
        assert.equal(
          lines[3],
          `mês (${month}): 2 requisições · 180 tokens (150 entrada, 30 saída) · US$ 0,01 · 1 sem preço`,
        );
      } finally {
        store.close();
        if (previous === undefined) delete process.env["LEARNING_OS_TZ"];
        else process.env["LEARNING_OS_TZ"] = previous;
      }
    });
  });
});
