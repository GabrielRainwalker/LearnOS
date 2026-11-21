/**
 * S-80 runtime — the budget gate, `/budget` and the widget line.
 *
 * The first test drives the real Pi runtime with the stub model counting
 * requests, which is the proof that a refusal stops before the model call. The
 * other tests use a small fake Pi host: the SQLite store, `Harness`, the input
 * hook, the command and the widget are real.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import type { UsageRecord } from "../../src/core/usage.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const FIRST_TARGET = "ponder-bragg-2theta";
const SESSION = "s-budget";
/** A wrong 2θ: a real closed production, verified without a model. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendMessage(message: unknown, options?: unknown): void;
    sendUserMessage(text: string): void;
  };
  paths: { figuresDir: string };
  store: SqliteLearnerStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface HookModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface WidgetModule {
  refreshUi(rt: FakeRuntime, ctx: unknown): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
  widgets: string[][];
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-budget-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
}

function usageRecord(at: string, sessionId: string | null, costUsd: number | null): UsageRecord {
  return {
    at,
    sessionId,
    task: "tutor_turn",
    provider: "stub-provider",
    model: "stub-tutor",
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd,
  };
}

function fakeRuntime(
  store: SqliteLearnerStore,
  figuresDir: string,
  harness?: Harness,
  target?: Target,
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
      sendMessage: () => {},
      sendUserMessage: () => {},
    },
    paths: { figuresDir },
    store,
    session: harness && target ? { harness, target } : null,
    refreshUi: () => {},
  };
  return { rt, handlers, commands };
}

function captureUi(withWidgets = false): CapturedUi {
  const notifications: string[] = [];
  const widgets: string[][] = [];
  return {
    notifications,
    widgets,
    ctx: {
      hasUI: withWidgets,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: (_key: string, lines: string[]) => {
          widgets.push([...lines]);
        },
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadHooks(): Promise<HookModule> {
  const url = new URL("../../extensions/learning-os/hooks.ts", import.meta.url).href;
  return (await import(url)) as HookModule;
}

async function loadAdaptive(): Promise<AdaptiveModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href;
  return (await import(url)) as AdaptiveModule;
}

async function loadWidget(): Promise<WidgetModule> {
  const url = new URL("../../extensions/learning-os/widget.ts", import.meta.url).href;
  return (await import(url)) as WidgetModule;
}

describe("S-80 runtime — budget refusal", () => {
  it("with the session budget spent, the next learner message makes no model request and the refusal is logged", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s80-refuse-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      { dataDir, responses: [{ kind: "text", text: "Qual é a pergunta condutora e qual bloco ler primeiro?" }] },
    );
    const opened = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(opened.errors, []);
      await runAndSettle(opened.session, () => opened.session.prompt(`/study ${FIRST_TARGET}`));

      const seeded = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      let sessionId: string;
      try {
        const sessionIdOrUndefined = seeded.listSessions()[0]?.sessionId;
        assert.ok(sessionIdOrUndefined, "the exercise session is stored");
        sessionId = sessionIdOrUndefined;
        seeded.recordModelUsage(usageRecord(new Date().toISOString(), sessionId, DEFAULT_LIMITS.sessionUsd));
      } finally {
        seeded.close();
      }

      const callsBefore = stub.calls;
      await opened.session.prompt("qual é o próximo passo?");
      await (opened.session as RuntimeSession).waitForIdle();
      assert.equal(stub.calls, callsBefore, "the refused message made no model request");

      const after = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      try {
        const refusal = after
          .listBudgetEvents()
          .filter((event) => event.kind === "refused")
          .at(-1);
        assert.ok(refusal, "the refusal is logged");
        assert.equal(refusal.period, "session");
        assert.equal(refusal.spentUsd, DEFAULT_LIMITS.sessionUsd);
        assert.equal(refusal.limitUsd, DEFAULT_LIMITS.sessionUsd);
        assert.equal(after.load(sessionId)?.attempts.length, 0, "an ordinary message is not an attempt");
      } finally {
        after.close();
      }
    } finally {
      opened.session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("in ClosedAttempt the attempt is still recorded when the budget refuses the tutor", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const target = catalogTarget(FIRST_TARGET);
        const harness = Harness.begin(crystallographyPack, store, SESSION, target);
        harness.closeSource();
        store.recordModelUsage(usageRecord(new Date().toISOString(), SESSION, DEFAULT_LIMITS.sessionUsd));

        const { rt, handlers } = fakeRuntime(store, join(dir, "figures"), harness, target);
        (await loadHooks()).register(rt);
        const input = handlers.get("input");
        assert.ok(input, "the extension registered the input hook");

        const ui = captureUi();
        const result = await input({ type: "input", text: WRONG_ANSWER, source: "interactive" }, ui.ctx);

        assert.deepEqual(result, { action: "handled" }, "the refusal stops the agent run");
        assert.match(ui.notifications.join("\n"), /orçamento da sessão esgotado/);
        assert.match(ui.notifications.join("\n"), /\/budget para ver ou ajustar/);

        const state = store.load(SESSION);
        assert.ok(state, "the exercise is still stored");
        assert.equal(state.attempts.length, 1, "the closed attempt was recorded without a model");
        assert.equal(state.attempts[0]?.production, WRONG_ANSWER);
        assert.deepEqual(state.slots, [], "a refused tutor writes no slot");

        const events = store.listBudgetEvents();
        assert.equal(events.filter((event) => event.kind === "refused").length, 1);
      } finally {
        store.close();
      }
    });
  });

  it("/budget set changes the limits and logs limits_changed", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const { rt, commands } = fakeRuntime(store, join(dir, "figures"));
        (await loadAdaptive()).registerAdaptiveCommands(rt);
        const budget = commands.get("budget");
        assert.ok(budget, "/budget is registered");

        const ui = captureUi();
        await budget.handler("set session 0,75", ui.ctx);
        assert.deepEqual(store.getBudgetLimits(), { sessionUsd: 0.75, monthUsd: DEFAULT_LIMITS.monthUsd });

        await budget.handler("set month 12.5", ui.ctx);
        assert.deepEqual(store.getBudgetLimits(), { sessionUsd: 0.75, monthUsd: 12.5 });

        const changes = store.listBudgetEvents().filter((event) => event.kind === "limits_changed");
        assert.deepEqual(
          changes.map((event) => [event.period, event.limitUsd]),
          [
            ["session", 0.75],
            ["month", 12.5],
          ],
        );

        // An invalid value is refused and changes nothing.
        await budget.handler("set session -1", ui.ctx);
        assert.equal(store.getBudgetLimits().sessionUsd, 0.75);
        assert.equal(store.listBudgetEvents().filter((event) => event.kind === "limits_changed").length, 2);
      } finally {
        store.close();
      }
    });
  });

  it("the widget shows spent and limits", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const target = catalogTarget(FIRST_TARGET);
        const harness = Harness.begin(crystallographyPack, store, SESSION, target);
        const { rt } = fakeRuntime(store, join(dir, "figures"), harness, target);
        const at = new Date().toISOString();
        store.recordModelUsage(usageRecord(at, SESSION, 0.12));
        store.recordModelUsage(usageRecord(at, "s-old", 3.28));

        const ui = captureUi(true);
        const widget = await loadWidget();
        widget.refreshUi(rt, ui.ctx);

        const budgetLine = (): string => ui.widgets.at(-1)?.find((line) => line.startsWith("orçamento:")) ?? "";
        assert.equal(budgetLine(), "orçamento: US$ 0,12 / 0,50 sessão · US$ 3,40 / 10 mês");

        // 80 % of the session limit: allowed, marked with a warning.
        store.recordModelUsage(usageRecord(at, SESSION, 0.28));
        widget.refreshUi(rt, ui.ctx);
        assert.match(budgetLine(), /⚠$/);

        // At the session limit: refused, marked in the widget.
        store.recordModelUsage(usageRecord(at, SESSION, 0.1));
        widget.refreshUi(rt, ui.ctx);
        assert.match(budgetLine(), /⛔$/);
      } finally {
        store.close();
      }
    });
  });
});
