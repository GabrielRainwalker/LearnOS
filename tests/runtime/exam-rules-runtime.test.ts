/**
 * S-152 runtime — `/concurso rules propose|confirm|show` and the ruled report.
 *
 * The Pi host is the small fake the other runtime tests use; the harness,
 * SQLite, the sources lane and the adaptive lane are the real modules. The
 * helper is scripted, so the test asserts the exact JSON it receives, that a
 * proposal is a draft, that an edital quote must exist verbatim in the imported
 * edital, that only confirmed rules reach a simulation report and that the
 * budget refusal happens before any model call.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import type { Harness } from "../../src/core/controller.ts";
import { type ExamProfile, readExamParameters } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PROFILE: ExamProfile = {
  profileId: "concurso-rules",
  title: "Concurso — regras 2026",
  board: "CEBRASPE",
  year: 2026,
  durationMinutes: 60,
  optionsPerQuestion: 5,
  sections: [{ id: "objetivas", label: "Objetivas", kind: "multiple_choice", count: 2, skills: ["redes"] }],
  knowledge: [{ skill: "redes", label: "Redes" }],
};

const OPTIONS = ["A", "B", "C", "D", "E"];

const BANK: QuestionBankInput = {
  bankId: "concurso-rules-bank",
  origin: "official",
  board: "CEBRASPE",
  year: 2026,
  profileId: PROFILE.profileId,
  notice: { title: "Edital de regras", sourceId: "edital-rules" },
  questions: [
    {
      questionId: "q-rules-1",
      statement: "Questão 1.",
      kind: "multiple_choice",
      options: OPTIONS,
      key: "A",
      skills: ["redes"],
    },
    {
      questionId: "q-rules-2",
      statement: "Questão 2.",
      kind: "multiple_choice",
      options: OPTIONS,
      key: "B",
      skills: ["redes"],
    },
  ],
};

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
  paths: { figuresDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface LaneModule {
  registerSourcesCommands(rt: FakeRuntime): void;
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface StubHelper {
  readonly calls: number;
  readonly ctx: unknown;
  readonly notifications: string[];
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

/** A helper model that returns one scripted JSON reply; every call is counted. */
function stubHelper(text: string): StubHelper {
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "rules",
    api: "stub-rules",
    name: "Stub rules helper",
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
        return model;
      },
      async complete() {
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

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
    ui: CapturedUi;
  }) => Promise<void>,
): Promise<void> {
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s152-"));
  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  evidence.addProfile(PROFILE);
  evidence.addBank(BANK);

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
    paths: { figuresDir },
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<LaneModule>("commands/sources/index.ts")).registerSourcesCommands(rt);
  (await loadModule<LaneModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  const ui = captureUi();

  try {
    await run({ rt, commands, handlers, ui });
  } finally {
    store.close();
    evidence.close();
    rmSync(figuresDir, { recursive: true, force: true });
  }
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

/** Starts the profile exam, answers every question with A and submits it. */
async function runProfileExam(context: {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  ui: CapturedUi;
}): Promise<string> {
  const { rt, commands, handlers, ui } = context;
  await command(commands, "exam").handler(`--profile ${PROFILE.profileId}`, ui.ctx);

  const session = rt.session;
  assert.ok(session, "the profile started a simulation");
  const parameters = readExamParameters(session.target.publicParameters);
  assert.ok(parameters);
  const questionIds = parameters.questionIds ?? [];
  assert.equal(questionIds.length, 2);

  for (let index = 0; index < questionIds.length; index++) {
    // q-rules-1 has key A (correct) and q-rules-2 has key B (wrong).
    assert.equal(await submitText(handlers, "A", ui.ctx), "[resposta registrada]");
  }
  await command(commands, "exam").handler("submit", ui.ctx);
  return ui.notifications.at(-1) ?? "";
}

describe("S-152 runtime — exam rules", () => {
  it("propose stores drafts with origin and confirm promotes them", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const helper = stubHelper(
        JSON.stringify([
          {
            key: "wrongPenalty",
            value: 1,
            origin: { kind: "learner", ref: "você disse: uma errada anula uma certa" },
          },
          {
            key: "sectionWeights",
            value: { objetivas: 2 },
            origin: { kind: "past_exam", ref: "CEBRASPE 2024" },
          },
        ]),
      );

      await command(commands, "concurso").handler(
        "rules propose concurso-rules uma errada anula uma certa",
        helper.ctx,
      );
      assert.equal(helper.calls, 1, "one helper completion");

      const drafts = rt.evidence.listExamRules(PROFILE.profileId);
      assert.equal(drafts.length, 2, "both proposals were stored");
      const penalty = drafts.find((rule) => rule.key === "wrongPenalty");
      assert.ok(penalty);
      assert.equal(penalty.status, "draft", "a proposal always starts as a draft");
      assert.equal(penalty.confirmedAt, null);
      assert.deepEqual(penalty.origin, { kind: "learner", ref: "você disse: uma errada anula uma certa" });
      assert.equal(penalty.value, 1);
      assert.match(helper.notifications.at(-1) ?? "", /rascunho/);

      await command(commands, "concurso").handler("rules confirm concurso-rules", helper.ctx);
      const confirmed = rt.evidence.listExamRules(PROFILE.profileId);
      assert.equal(confirmed.length, 2);
      for (const rule of confirmed) {
        assert.equal(rule.status, "confirmed", `${rule.key} was confirmed`);
        assert.ok(rule.confirmedAt, `${rule.key} carries the confirmation moment`);
      }
      assert.deepEqual(
        confirmed.find((rule) => rule.key === "sectionWeights")?.origin,
        { kind: "past_exam", ref: "CEBRASPE 2024" },
        "confirmation keeps the origin",
      );
      assert.match(helper.notifications.at(-1) ?? "", /confirmada/);
    });
  });

  it("an edital rule whose quote is not in the edital is dropped", async () => {
    await withRuntime(async ({ rt, commands }) => {
      rt.evidence.addSource({
        sourceId: "edital-rules",
        hash: "hash-edital-recursos",
        role: "primary",
        authority: 1,
        lineage: "independent",
        title: "Edital de regras",
      });
      rt.evidence.addBlocks("edital-rules", [
        {
          blockId: "b1",
          locator: "item 4.1",
          verbatim: "A prova terá 40 questões objetivas de múltipla escolha.",
          extractionConfidence: "high",
        },
      ]);

      const helper = stubHelper(
        JSON.stringify([
          {
            key: "optionsPerQuestion",
            value: 5,
            origin: { kind: "edital", ref: "A prova terá 40 questões objetivas de múltipla escolha." },
          },
          {
            key: "wrongPenalty",
            value: 1,
            origin: { kind: "edital", ref: "Uma resposta errada anula uma resposta certa." },
          },
        ]),
      );

      await command(commands, "concurso").handler("rules propose concurso-rules", helper.ctx);

      const stored = rt.evidence.listExamRules(PROFILE.profileId);
      assert.deepEqual(
        stored.map((rule) => rule.key),
        ["optionsPerQuestion"],
        "only the quoted rule was stored",
      );
      assert.equal(stored[0]?.origin.kind, "edital");
      assert.equal(stored[0]?.value, 5);
      assert.match(helper.notifications.at(-1) ?? "", /não confirmada pela fonte/);
      assert.match(helper.notifications.at(-1) ?? "", /wrongPenalty/);
    });
  });

  it("draft rules never affect a simulation report", async () => {
    await withRuntime(async (context) => {
      const { rt, commands } = context;
      const helper = stubHelper(
        JSON.stringify([{ key: "wrongPenalty", value: 1, origin: { kind: "learner", ref: "você disse" } }]),
      );
      await command(commands, "concurso").handler("rules propose concurso-rules desconto", helper.ctx);
      assert.equal(rt.evidence.listExamRules(PROFILE.profileId, { status: "draft" }).length, 1);

      const draftReport = await runProfileExam(context);
      assert.match(draftReport, /Acertos: 1\/2 respondidas/, "the report is today's report");
      assert.equal(/ponderada/.test(draftReport), false, "a draft rule never reaches the report");
      assert.equal(/Nota formativa, não oficial/.test(draftReport), false);

      await command(commands, "concurso").handler("rules confirm concurso-rules", helper.ctx);
      const confirmedReport = await runProfileExam(context);
      assert.match(confirmedReport, /Acertos: 1\/2 respondidas/, "the raw count is unchanged");
      assert.match(confirmedReport, /Nota formativa, não oficial/, "the report marks the score formative");
      assert.match(confirmedReport, /ponderada: 0\/2/, "one wrong cancels the one right answer");
      assert.ok(helper.notifications.some((message) => message.includes("confirmada")));
    });
  });

  it("the proposal is refused when the budget is exhausted", async () => {
    await withRuntime(async ({ rt, commands }) => {
      rt.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: null,
        task: "tutor_turn",
        provider: "stub",
        model: "rules",
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: DEFAULT_LIMITS.sessionUsd,
      });

      const helper = stubHelper(
        JSON.stringify([{ key: "wrongPenalty", value: 1, origin: { kind: "learner", ref: "você disse" } }]),
      );
      await command(commands, "concurso").handler("rules propose concurso-rules", helper.ctx);

      assert.equal(helper.calls, 0, "a refused call never reaches the model");
      assert.deepEqual(rt.evidence.listExamRules(PROFILE.profileId), [], "no draft was stored");
      assert.match(helper.notifications.at(-1) ?? "", /orçamento da sessão esgotado/);
      assert.match(helper.notifications.at(-1) ?? "", /nenhuma regra foi proposta/);
    });
  });
});
