/**
 * S-129 runtime — `/bank generate`.
 *
 * The command, the SQLite stores and the S-129 pipeline are real; Pi is a small
 * fake that records the handler and the model is scripted. The fake model
 * answers generation prompts and independent-solve prompts from separate
 * queues, so a test controls exactly when the solver disagrees with the key.
 *
 * The reference bank is stored through the evidence store: its keys live in
 * `question_keys`, which `listQuestions` never returns. That is what makes the
 * "reference keys never sent" test meaningful.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { drawProfileExam, drawQuestions, type ExamProfile } from "../../src/core/exam.ts";
import type { QuestionBankInput } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const REFERENCE_STATEMENT =
  "A difração de raios X por um cristal segue a lei de Bragg e permite determinar " +
  "o espaçamento entre os planos atômicos da rede cristalina.";

const REFERENCE_OPTIONS = [
  "A lei de Bragg relaciona o ângulo ao espaçamento.",
  "O espaçamento não depende do ângulo.",
  "A difração só ocorre em líquidos.",
  "O comprimento de onda não importa.",
  "Os índices de Miller são sempre iguais.",
];

const PROFILE: ExamProfile = {
  profileId: "enade-2026",
  title: "ENADE 2026",
  board: "INEP",
  year: 2026,
  durationMinutes: 240,
  optionsPerQuestion: 5,
  sections: [{ id: "obj", label: "Objetivas", kind: "multiple_choice", count: 1 }],
  knowledge: [
    { skill: "bragg", label: "Lei de Bragg" },
    { skill: "dhkl", label: "Espaçamento interplanar" },
  ],
};

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
    sendUserMessage(text: string): void;
  };
  paths: { learnerDb: string; evidenceDb: string; figuresDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(ctx: unknown): void;
}

interface LaneModule {
  registerSourcesCommands?(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface StubModel {
  ctx: unknown;
  readonly calls: number;
  readonly prompts: string[];
  setGenerations(responses: readonly string[]): void;
  setSolutions(responses: readonly string[]): void;
}

function captureUi(model: unknown, registry: unknown): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: true,
      cwd: process.cwd(),
      model,
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
        confirm: async () => true,
      },
      modelRegistry: registry,
    },
  };
}

function stubModel(): StubModel {
  let generations: string[] = [];
  let solutions: string[] = [];
  let generationIndex = 0;
  let solutionIndex = 0;
  let calls = 0;
  const prompts: string[] = [];

  const model = {
    provider: "stub",
    id: "generate",
    api: "stub-generate",
    name: "Stub generate helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const next = (queue: readonly string[], index: number): string =>
    queue.length === 0 ? "" : (queue[Math.min(index, queue.length - 1)] ?? "");

  const registry = {
    find(provider: string, id: string) {
      return provider === model.provider && id === model.id ? model : undefined;
    },
    async complete(_model: unknown, request: { messages: readonly { content: unknown }[] }) {
      const prompt = request.messages
        .map((message) => (typeof message.content === "string" ? message.content : ""))
        .join("\n");
      prompts.push(prompt);
      calls += 1;
      const response = prompt.includes("Resolva a questão")
        ? next(solutions, solutionIndex++)
        : next(generations, generationIndex++);
      return {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [{ type: "text", text: response }],
        usage: {
          input: 100,
          output: 50,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 150,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
    },
  };

  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
    modelRegistry: registry,
  };

  return {
    ctx,
    get calls() {
      return calls;
    },
    prompts,
    setGenerations(responses: readonly string[]): void {
      generations = [...responses];
      generationIndex = 0;
    },
    setSolutions(responses: readonly string[]): void {
      solutions = [...responses];
      solutionIndex = 0;
    },
  };
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    ui: CapturedUi;
    stub: StubModel;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s129-"));
  const learnerDb = join(dir, "learner.sqlite");
  const evidenceDb = join(dir, "evidence.sqlite");
  const store = new SqliteLearnerStore(learnerDb);
  const evidence = new SqliteEvidenceStore(evidenceDb);

  const stub = stubModel();
  const ui = captureUi(
    (stub.ctx as { model?: unknown }).model,
    (stub.ctx as { modelRegistry?: unknown }).modelRegistry,
  );

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
      sendUserMessage: () => {},
    },
    paths: { learnerDb, evidenceDb, figuresDir: join(dir, "figures") },
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  (await loadModule<LaneModule>("commands/sources/index.ts")).registerSourcesCommands?.(rt);

  try {
    await run({ rt, commands, ui, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function addReferenceBank(rt: FakeRuntime, bankId = "enade-ref", profileId?: string): void {
  const bank: QuestionBankInput = {
    bankId,
    origin: "official",
    board: "INEP",
    year: 2025,
    notice: { title: "ENADE 2025" },
    questions: [
      {
        questionId: `${bankId}-q1`,
        statement: REFERENCE_STATEMENT,
        kind: "multiple_choice",
        options: [...REFERENCE_OPTIONS],
        key: "A",
        skills: ["bragg"],
      },
      {
        questionId: `${bankId}-q2`,
        statement: "Considere um cristal cúbico e determine o espaçamento interplanar da família (111).",
        kind: "multiple_choice",
        options: [...REFERENCE_OPTIONS],
        key: "B",
        skills: ["dhkl"],
      },
    ],
  };
  if (profileId !== undefined) bank.profileId = profileId;
  rt.evidence.addBank(bank);
}

function generated(statement: string, key: string): string {
  return JSON.stringify({
    statement,
    options: ["Alternativa um.", "Alternativa dois.", "Alternativa três.", "Alternativa quatro.", "Alternativa cinco."],
    key,
  });
}

function solved(letter: string): string {
  return JSON.stringify({ answer: letter });
}

describe("S-129 runtime — bank generate", () => {
  it("a question whose independent solve disagrees with its key is discarded", async () => {
    await withRuntime(async ({ rt, commands, ui, stub }) => {
      addReferenceBank(rt);
      stub.setGenerations([
        generated("Como varia o ângulo de difração quando o comprimento de onda do feixe é alterado?", "A"),
        generated("Por que o pico de difração se desloca quando a célula unitária sofre deformação?", "A"),
      ]);
      stub.setSolutions([solved("B"), solved("A")]);

      await command(commands, "bank").handler("generate --like enade-ref --n 1 --id gerado-1", ui.ctx);

      assert.ok(rt.evidence.getBank("gerado-1"), "the bank was imported");
      assert.equal(rt.evidence.listQuestions("gerado-1").length, 1, "the disagreeing question was replaced");
      assert.equal(rt.evidence.verifyAnswer("gerado-1-q1", "A").ok, true, "the kept key is the generated one");
      const notice = ui.notifications.at(-1) ?? "";
      assert.match(notice, /discordou/, "the report names the solver disagreement");
      assert.match(notice, /gerado-1/);
    });
  });

  it("a near-copy of a reference question is discarded", async () => {
    await withRuntime(async ({ rt, commands, ui, stub }) => {
      addReferenceBank(rt);
      const reworded =
        "A difração de raios X por um cristal obedece à lei de Bragg e permite determinar " +
        "o espaçamento entre os planos atômicos da rede cristalina.";
      stub.setGenerations([
        generated(reworded, "A"),
        generated("Explique por que a largura do pico medido aumenta quando o cristalito diminui.", "B"),
      ]);
      stub.setSolutions([solved("A"), solved("B")]);

      await command(commands, "bank").handler("generate --like enade-ref --n 1 --id gerado-2", ui.ctx);

      const questions = rt.evidence.listQuestions("gerado-2");
      assert.equal(questions.length, 1, "only the original question was kept");
      assert.notEqual(questions[0]?.statement, reworded, "the near-copy never entered the bank");
      const notice = ui.notifications.at(-1) ?? "";
      assert.match(notice, /parecida/, "the report names the copy check");
    });
  });

  it("the generated bank is ai_generated and never drawn into an official simulation", async () => {
    await withRuntime(async ({ rt, commands, ui, stub }) => {
      rt.evidence.addProfile(PROFILE);
      addReferenceBank(rt, "enade-ref", "enade-2026");
      stub.setGenerations([
        generated("Qual grandeza o ângulo medido em um difratômetro permite calcular?", "A"),
        generated("Como o arranjo atômico de um cristal influencia o padrão de difração observado?", "B"),
      ]);
      stub.setSolutions([solved("A"), solved("B")]);

      await command(commands, "bank").handler("generate --like enade-ref --n 2 --id gerado-ia", ui.ctx);

      const bank = rt.evidence.getBank("gerado-ia");
      assert.ok(bank, "the bank was imported");
      assert.equal(bank.origin, "ai_generated");
      assert.match(bank.notice?.title ?? "", /gerado por IA no estilo de enade-ref/);
      assert.equal(bank.profileId, "enade-2026", "the bank stays linked to the same profile");

      const questions = rt.evidence.listQuestions("gerado-ia");
      assert.equal(questions.length, 2);
      assert.deepEqual(
        drawQuestions(questions, 10, 7, { allowGenerated: false }),
        [],
        "an official draw never takes a generated question",
      );
      assert.equal(drawQuestions(questions, 10, 7, { allowGenerated: true }).length, 2);
      assert.deepEqual(
        drawProfileExam(PROFILE, questions, 7, { allowGenerated: false }).questionIds,
        [],
        "a profile simulation without the named bank draws none of them",
      );
    });
  });

  it("the reference keys are never sent to the generating model", async () => {
    await withRuntime(async ({ rt, commands, ui, stub }) => {
      const SENTINEL_ANSWER = "0,1542 nm";
      rt.evidence.addBank({
        bankId: "referencia",
        origin: "official",
        questions: [
          {
            questionId: "ref-q1",
            statement: "Calcule o comprimento de onda a partir dos dados de difração fornecidos.",
            kind: "short_answer",
            key: SENTINEL_ANSWER,
            skills: ["bragg"],
          },
        ],
      });
      stub.setGenerations([
        generated("Qual grandeza física a lei de Bragg permite calcular a partir do ângulo medido?", "C"),
      ]);
      stub.setSolutions([solved("C")]);

      await command(commands, "bank").handler("generate --like referencia --n 1 --id gerado-3", ui.ctx);

      assert.ok(stub.prompts.length >= 2, "the generator and the independent solver both ran");
      for (const prompt of stub.prompts) {
        assert.equal(prompt.includes(SENTINEL_ANSWER), false, "no reference key reaches any prompt");
      }
    });
  });
});
