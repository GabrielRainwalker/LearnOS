/**
 * S-122 runtime — the recorded letter, and `/exam regrade`.
 *
 * The fake host is the same shape the other runtime tests use; the harness,
 * SQLite stores, the hooks, the adaptive lane and the rubric helper are real.
 * Only the model is scripted. The letter echo never reaches the tutor, and a
 * regrade only updates the stored result of a submitted simulation.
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

const DISCURSIVE_ANSWER = "O pico alarga porque o cristalito tem tamanho finito.";

const MC_BANK: QuestionBankInput = {
  bankId: "objetiva-122",
  origin: "official",
  board: "CEBRASPE",
  year: 2026,
  questions: [
    {
      questionId: "q-mc",
      statement: "Qual é o espaçamento interplanar de (111)?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm", "0,1500 nm", "0,1200 nm", "0,1000 nm"],
      key: "C",
      skills: ["dhkl-cubic"],
    },
  ],
};

const BANK: QuestionBankInput = {
  bankId: "concurso-122",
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
      skills: ["writing"],
    },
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

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface StubHelper {
  readonly calls: number;
  readonly requests: unknown[];
  readonly ctx: unknown;
  readonly notifications: string[];
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function stubRubric(text = JSON.stringify(SCORES)): StubHelper {
  const requests: unknown[] = [];
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "rubric",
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
        return candidateProvider === "stub" && candidateModel === "rubric" ? model : undefined;
      },
      async complete(_model: unknown, context: unknown) {
        calls += 1;
        requests.push(structuredClone(context));
        return {
          role: "assistant",
          api: model.api,
          provider: "stub",
          model: "rubric",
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
    requests,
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
  const dir = mkdtempSync(join(tmpdir(), "learnos-exam-regrade-"));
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
  rt.evidence.addBank(MC_BANK);
  rt.evidence.addBank(BANK);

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

describe("S-122 runtime — recorded letter and regrade", () => {
  it("the learner sees the recorded letter but the tutor receives only the marker", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubRubric();
      await command(commands, "exam").handler("objetiva-122 --n 1 --min 30", helper.ctx);

      const session = attachedSession(rt);
      const transformed = await submitText(handlers, "c)", helper.ctx);
      assert.equal(transformed, "[resposta registrada]", "the tutor receives exactly the marker");
      assert.equal(transformed?.includes("c)"), false, "the raw answer never reaches the tutor");
      assert.equal(transformed?.includes("C"), false, "the recorded letter never reaches the tutor");

      const echo = helper.notifications.find((message) => message.includes("resposta registrada"));
      assert.ok(echo, "the learner sees the answer was recorded");
      assert.match(echo, /\[resposta registrada: C\]/, "the learner sees the normalized letter");

      const attempt = session.harness.snapshot().attempts[0];
      assert.equal(attempt?.production, "c)", "the raw answer stays in the attempt for scoring");

      await command(commands, "exam").handler("submit", helper.ctx);
      const summary = rt.store.listExamResults()[0];
      assert.ok(summary);
      const stored = rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.items[0]?.answer, "C", "the stored result keeps the recorded letter");
    });
  });

  it("/exam regrade grades pending discursive items and updates the stored result", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const helper = stubRubric();
      await command(commands, "exam").handler(`concurso-122 --kind discursiva --n 1 --min 30`, helper.ctx);
      assert.equal(await submitText(handlers, DISCURSIVE_ANSWER, helper.ctx), "[resposta registrada]");

      // Without helper.rubric and with no current model the answer stays pending.
      await command(commands, "exam").handler("submit", helper.ctx);
      const summary = rt.store.listExamResults()[0];
      assert.ok(summary);
      let stored = rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.pending, 1, "the answer is pending at submission");
      assert.equal(stored.items[0]?.outcome, "pending");
      assert.equal(helper.calls, 0, "no model was called yet");

      await command(commands, "rubric").handler("--model stub/rubric", helper.ctx);
      await command(commands, "exam").handler("regrade last", helper.ctx);

      stored = rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(helper.calls, 1, "regrade makes one rubric call");
      assert.equal(stored.pending, 0, "the stored result no longer has pending items");
      const graded = stored.items.find((item) => item.questionId === "q-disc");
      assert.equal(graded?.outcome, "graded");
      assert.equal(graded?.rubricScore, 3);
      assert.equal(graded?.rubricMax, 3);
      assert.equal(stored.reportText.includes("pendente"), true, "the original report text is untouched");

      await command(commands, "exam").handler("report last", helper.ctx);
      assert.match(helper.notifications.at(-1) ?? "", /Rubrica: q-disc — 3\/3/, "the report shows the new grade");
    });
  });

  it("/exam regrade is refused during an active simulation", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubRubric();
      await command(commands, "exam").handler("concurso-122 --kind discursiva --n 1 --min 30", helper.ctx);

      await command(commands, "exam").handler("regrade last", helper.ctx);

      assert.match(helper.notifications.at(-1) ?? "", /simulado em andamento/i);
      assert.equal(helper.calls, 0, "no rubric call while the simulation runs");
      assert.deepEqual(rt.store.listExamResults(), [], "no result was regraded");
    });
  });
});
