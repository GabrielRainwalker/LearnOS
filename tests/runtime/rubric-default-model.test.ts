/**
 * S-122 runtime — the rubric helper falls back to the session's current model.
 *
 * With `helper.rubric` unset the helper uses `ctx.model` and the report says so;
 * the budget gate still runs before the call, so a refusal leaves the answer
 * pending with the reason. Only the model is scripted.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Rubric } from "../../src/core/rubric.ts";
import type { Target } from "../../src/core/types.ts";
import { languageEnPack } from "../../src/packs/language-en/index.ts";
import type { QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const ANSWER = "Plants use sunlight to make sugar, I think.";
const DISCURSIVE_ANSWER = "O pico alarga porque o cristalito tem tamanho finito.";

const TARGET: Target = {
  targetId: "en-vocab-science",
  statement: "Dizer em inglês o termo que cada definição descreve, com a fonte fechada.",
  domainId: languageEnPack.id,
  domainVersion: languageEnPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: ["photosynthesis"],
  publicParameters: {
    kind: "vocabulary",
    prompt: "Processo pelo qual as plantas transformam luz em energia química.",
    lang: "pt",
  },
};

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
  ],
};

const SCORES = {
  rubricId: "writing-basic",
  scores: [
    { criterionId: "task", score: 2, justification: "Responde à proposta, mesmo com imprecisão." },
    { criterionId: "organization", score: 1, justification: "Ordem parcial; falta um fecho." },
    { criterionId: "language", score: 2, justification: "Poucos desvios para o nível." },
  ],
};

const BANK: QuestionBankInput = {
  bankId: "concurso-122-default",
  origin: "official",
  board: "CEBRASPE",
  year: 2026,
  notice: { title: "Edital 122/2026", rubricIds: [RUBRIC.rubricId] },
  rubrics: [RUBRIC],
  questions: [
    {
      questionId: "q-disc",
      statement: "Explique o alargamento do pico pelo tamanho de cristalito.",
      kind: "discursive",
      rubricId: RUBRIC.rubricId,
    },
  ],
};

const DISCURSIVE_SCORES = {
  rubricId: "rub-discursiva",
  scores: [{ criterionId: "conteudo", score: 2, justification: "Explica o efeito do tamanho finito." }],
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

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface StubCurrentModel {
  readonly calls: number;
  readonly ctx: unknown;
  readonly notifications: string[];
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

/** A scripted session whose `ctx.model` is the current tutor model. */
function stubCurrentModel(text = JSON.stringify(SCORES)): StubCurrentModel {
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "current",
    api: "stub-rubric",
    name: "Current tutor model",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: {
      find() {
        return undefined;
      },
      async complete(_model: unknown) {
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text }],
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

function attachedRecordedAttempt(rt: FakeRuntime, sessionId: string): Harness {
  const harness = Harness.begin(languageEnPack, rt.store, sessionId, TARGET);
  harness.closeSource();
  harness.submitAttempt(ANSWER);
  rt.session = { harness, target: TARGET };
  return harness;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-rubric-default-"));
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

describe("S-122 runtime — default rubric model", () => {
  it("with helper.rubric unset the current model grades and the report says so", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubCurrentModel();
      const harness = attachedRecordedAttempt(rt, "s122-rubric-default");
      const before = harness.snapshot();

      await command(commands, "rubric").handler("writing-basic", helper.ctx);

      assert.equal(helper.calls, 1, "the current model made the single call");
      const message = helper.notifications.at(-1) ?? "";
      assert.match(message, /nota: 5\/6 \(formativa — não oficial\)/);
      assert.match(message, /modelo: stub\/current/, "the report names the fallback model");
      assert.match(message, /Definir outro modelo: \/rubric --model/, "the report says how to change it");

      const feedback = rt.store.listRubricFeedback();
      assert.equal(feedback.length, 1);
      assert.equal(feedback[0]?.model, "stub/current");
      assert.equal(feedback[0]?.answer, ANSWER);
      assert.deepEqual(harness.snapshot().slots, before.slots, "a grade never fills a slot");
    });
  });

  it("the budget refusal still leaves the item pending with the reason", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubCurrentModel(JSON.stringify(DISCURSIVE_SCORES));
      rt.evidence.addBank(BANK);
      await command(commands, "exam").handler("concurso-122-default --kind discursiva --n 1 --min 30", helper.ctx);
      assert.equal(await submitText(handlers, DISCURSIVE_ANSWER, helper.ctx), "[resposta registrada]");

      const session = rt.session;
      assert.ok(session, "an exam session is attached");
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

      const summary = rt.store.listExamResults()[0];
      assert.ok(summary);
      const stored = rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.pending, 1, "the stored item remains pending");
      assert.equal(stored.items[0]?.outcome, "pending");
      assert.deepEqual(rt.store.listRubricFeedback(), [], "no grade is stored");
    });
  });
});
