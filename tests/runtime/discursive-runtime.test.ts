/**
 * S-105 runtime — discursive answers are graded by the rubric helper after
 * `/exam submit`.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * SQLite stores, the hooks, the adaptive lane and the rubric helper are real.
 * Only the model is scripted. A grade carries `formativa` unless the rubric came
 * from an official notice, and no grade ever becomes an attempt or a slot.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import type { Rubric } from "../../src/core/rubric.ts";
import type { Target } from "../../src/core/types.ts";
import type { QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const ANSWER = "O pico alarga porque o cristalito tem tamanho finito.";

const RUBRIC: Rubric = {
  rubricId: "rub-discursiva",
  official: false,
  criteria: [
    {
      id: "conteudo",
      title: "Conteúdo",
      levels: [
        { score: 0, descriptor: "Não aborda o tema." },
        { score: 2, descriptor: "Aborda o tema com precisão." },
      ],
    },
    {
      id: "clareza",
      title: "Clareza",
      levels: [
        { score: 0, descriptor: "Confuso." },
        { score: 1, descriptor: "Claro." },
      ],
    },
  ],
};

const SCORES = {
  rubricId: "rub-discursiva",
  scores: [
    { criterionId: "conteudo", score: 2, justification: "Explica o efeito do tamanho finito." },
    { criterionId: "clareza", score: 1, justification: "Frase direta e legível." },
  ],
};

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface StubHelper {
  readonly calls: number;
  readonly ctx: unknown;
  readonly notifications: string[];
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function stubRubric(text = JSON.stringify(SCORES), provider = "stub", modelId = "rubric"): StubHelper {
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider,
    id: modelId,
    api: "stub-rubric",
    name: "Stub rubric helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: {
      find(candidateProvider: string, candidateModel: string) {
        return candidateProvider === provider && candidateModel === modelId ? model : undefined;
      },
      async complete(_model: unknown, context: unknown) {
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider,
          model: modelId,
          content: [{ type: "text", text: typeof text === "string" ? text : JSON.stringify(text) }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
  };

  return {
    get calls() {
      return calls;
    },
    ctx,
    notifications,
  };
}

function bankWith(rubric: Rubric, origin: "official" | "ai_generated" = "official"): QuestionBankInput {
  return {
    bankId: "concurso-105",
    origin,
    board: "CEBRASPE",
    year: 2026,
    notice: { title: "Edital 105/2026", rubricIds: [rubric.rubricId] },
    rubrics: [rubric],
    questions: [
      {
        questionId: "q-disc",
        statement: "Explique o alargamento do pico pelo tamanho de cristalito.",
        kind: "discursive",
        rubricId: rubric.rubricId,
      },
    ],
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

/** Runs every `input` handler in registration order, as Pi chains them. */
async function submitText(handlers: Map<string, HookHandler[]>, text: string, ctx: unknown): Promise<string | null> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return null;
    if (result?.action === "transform") current = result.text ?? current;
  }
  return current;
}

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session;
  assert.ok(session, "an exam session is attached");
  return session;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-discursive-runtime-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  // The index composition order: hooks, then the adaptive lane.
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);

  try {
    await run({ rt, commands, handlers });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Starts a one-question exam on `bankId` with the rubric model configured. */
async function startAndAnswer(
  rt: FakeRuntime,
  commands: Map<string, CommandDefinition>,
  handlers: Map<string, HookHandler[]>,
  helper: StubHelper,
  bank: QuestionBankInput,
): Promise<void> {
  rt.evidence.addBank(bank);
  await command(commands, "rubric").handler("--model stub/rubric", helper.ctx);
  await command(commands, "exam").handler(`${bank.bankId} --n 1 --min 30`, helper.ctx);
  const transformed = await submitText(handlers, ANSWER, helper.ctx);
  assert.equal(transformed, "[resposta registrada]");
}

describe("S-105 runtime — discursive answers in an exam", () => {
  it("a discursive answer graded with a non-official rubric is labelled formativa", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubRubric();
      await startAndAnswer(rt, commands, handlers, helper, bankWith(RUBRIC, "official"));

      await command(commands, "exam").handler("submit", helper.ctx);
      const report = helper.notifications.at(-1) ?? "";
      assert.match(report, /Conteúdo: 2\/2/, "each criterion line is in the report");
      assert.match(report, /Clareza: 1\/1/);
      assert.match(report, /nota: 3\/3 \(formativa — não oficial\)/, "the label is explicit");

      const feedback = rt.store.listRubricFeedback();
      assert.equal(feedback.length, 1, "the grade is stored as rubric feedback");
      assert.equal(feedback[0]?.label, "formativa");
      assert.equal(feedback[0]?.rubricId, "rub-discursiva");
      assert.equal(feedback[0]?.answer, ANSWER);
      assert.equal(helper.calls, 1, "one helper call per discursive answer");
    });
  });

  it("a rubric named by an official notice yields label oficial", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubRubric();
      const official: Rubric = { ...RUBRIC, official: true };
      await startAndAnswer(rt, commands, handlers, helper, bankWith(official, "official"));

      await command(commands, "exam").handler("submit", helper.ctx);
      const report = helper.notifications.at(-1) ?? "";
      assert.match(report, /nota: 3\/3 \(oficial\)/);
      assert.equal(report.includes("formativa"), false);

      const feedback = rt.store.listRubricFeedback();
      assert.equal(feedback.length, 1);
      assert.equal(feedback[0]?.label, "oficial");
    });
  });

  it("no grade fills a slot", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubRubric();
      await startAndAnswer(rt, commands, handlers, helper, bankWith(RUBRIC, "official"));
      const session = attachedSession(rt);
      const before = session.harness.snapshot();

      await command(commands, "exam").handler("submit", helper.ctx);

      const after = session.harness.snapshot();
      assert.deepEqual(after.slots, before.slots, "a grade never fills a slot");
      assert.equal(after.attempts.length, before.attempts.length, "a grade is not an attempt");
      assert.equal(after.lastDiagnosis, before.lastDiagnosis, "a grade changes no diagnosis");
      assert.equal(after.phase, before.phase, "a grade changes no phase");
      assert.equal(after.hintLevel, before.hintLevel);
      assert.equal(rt.store.listRubricFeedback().length, 1, "the grade was recorded as feedback only");
    });
  });

  it("with the budget spent, discursive answers stay pending and the report says so", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubRubric();
      await startAndAnswer(rt, commands, handlers, helper, bankWith(RUBRIC, "official"));

      const session = attachedSession(rt);
      const snapshot = session.harness.snapshot();
      rt.store.setBudgetLimits({ sessionUsd: 0.01, monthUsd: 0 });
      rt.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: snapshot.sessionId,
        task: "other",
        provider: "stub",
        model: "seed",
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.01,
      });

      await command(commands, "exam").handler("submit", helper.ctx);

      const report = helper.notifications.at(-1) ?? "";
      assert.match(report, /pendentes: 1/, "the discursive answer stays pending");
      assert.match(report, /limite de gasto/i, "the report names the budget");
      assert.match(report, /Ver o limite: \/budget/i);
      assert.equal(helper.calls, 0, "no paid call was made");
      assert.deepEqual(rt.store.listRubricFeedback(), [], "no grade is stored");
      assert.deepEqual(session.harness.snapshot().slots, [], "nothing was credited");
    });
  });
});
