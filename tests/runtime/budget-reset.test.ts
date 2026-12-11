/**
 * S-148 runtime — `/budget reset` and the persistence of edited limits.
 *
 * The command module is registered against the real SQLite store and a small
 * fake Pi host, so the notification text and the `limits_changed` audit row are
 * observable while the settings are written for real.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  store: SqliteLearnerStore;
  refreshUi(ctx: unknown): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface BudgetModule {
  register(rt: FakeRuntime): void;
}

async function loadBudget(): Promise<BudgetModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/budget.ts", import.meta.url).href;
  return (await import(url)) as BudgetModule;
}

function fakeRuntime(store: SqliteLearnerStore): {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
} {
  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    store,
    refreshUi: () => {},
  };
  return { rt, commands };
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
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

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-budget-reset-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("S-148 — /budget reset", () => {
  it("/budget reset restores the default limits and records limits_changed", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        store.setBudgetLimits({ sessionUsd: 0.75, monthUsd: 12.5 });
        const { rt, commands } = fakeRuntime(store);
        (await loadBudget()).register(rt);
        const budget = commands.get("budget");
        assert.ok(budget, "/budget is registered");

        const ui = captureUi();
        await budget.handler("reset", ui.ctx);

        assert.deepEqual(store.getBudgetLimits(), DEFAULT_LIMITS, "both periods are back to the shipped limits");

        const changes = store.listBudgetEvents().filter((event) => event.kind === "limits_changed");
        assert.equal(changes.length, 1, "one limits_changed event records the reset");
        assert.equal(changes[0]?.limitUsd, DEFAULT_LIMITS.sessionUsd);
        assert.match(String(changes[0]?.detail), /0\.75 -> 0\.5/);
        assert.match(String(changes[0]?.detail), /12\.5 -> 10/);

        const text = ui.notifications.join("\n");
        assert.match(text, /0,75/);
        assert.match(text, /0,50/);
        assert.match(text, /12,50/);
        assert.match(text, /10/);
      } finally {
        store.close();
      }
    });
  });

  it("edited limits survive a restart", async () => {
    await withTempDir(async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = new SqliteLearnerStore(path);
      try {
        const { rt, commands } = fakeRuntime(first);
        (await loadBudget()).register(rt);
        const budget = commands.get("budget");
        assert.ok(budget, "/budget is registered");

        const ui = captureUi();
        await budget.handler("set session 0,75", ui.ctx);
        await budget.handler("set month 4.5", ui.ctx);
        assert.deepEqual(first.getBudgetLimits(), { sessionUsd: 0.75, monthUsd: 4.5 });
      } finally {
        first.close();
      }

      const reopened = new SqliteLearnerStore(path);
      try {
        assert.deepEqual(
          reopened.getBudgetLimits(),
          { sessionUsd: 0.75, monthUsd: 4.5 },
          "the limits are read from the same settings rows after reopening",
        );
      } finally {
        reopened.close();
      }
    });
  });
});
