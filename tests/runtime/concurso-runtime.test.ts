/**
 * S-125 runtime — `/concurso` stores an exam profile and `/exam --profile`
 * composes one simulation in the official format.
 *
 * The fake host is the same shape the other runtime tests use; the harness,
 * SQLite, the sources lane and the adaptive lane are the real modules. The
 * profile is read from a JSON file exactly as `/concurso add` does it.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import { readExamParameters } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PROFILE = {
  profileId: "enade-comp-2026",
  title: "ENADE 2026 — Engenharia de Computação",
  board: "INEP/ENADE",
  year: 2026,
  durationMinutes: 240,
  optionsPerQuestion: 5,
  sections: [
    {
      id: "fg",
      label: "Formação Geral — objetivas",
      kind: "multiple_choice",
      count: 2,
      skills: ["fg_formacao_geral"],
    },
    { id: "ce-obj", label: "Componente Específico — objetivas", kind: "multiple_choice", count: 2 },
    { id: "ce-disc", label: "Componente Específico — discursiva", kind: "discursive", count: 1 },
  ],
  knowledge: [
    { skill: "fg_formacao_geral", label: "Formação Geral" },
    { skill: "ce_redes", label: "Redes de computadores" },
    { skill: "ce_banco_dados", label: "Banco de dados" },
  ],
  scoringNotes: "Nota final = 80% objetivas + 20% discursiva.",
};

const OPTIONS = ["A", "B", "C", "D", "E"];

const FG_BANK: QuestionBankInput = {
  bankId: "enade-fg",
  origin: "official",
  board: "INEP/ENADE",
  year: 2026,
  questions: [
    {
      questionId: "q-fg-1",
      statement: "Questão de formação geral 1.",
      kind: "multiple_choice",
      options: OPTIONS,
      key: "A",
      skills: ["fg_formacao_geral"],
    },
    {
      questionId: "q-fg-2",
      statement: "Questão de formação geral 2.",
      kind: "multiple_choice",
      options: OPTIONS,
      key: "B",
      skills: ["fg_formacao_geral"],
    },
  ],
};

const CE_BANK: QuestionBankInput = {
  bankId: "enade-ce",
  origin: "official",
  board: "INEP/ENADE",
  year: 2026,
  questions: [
    {
      questionId: "q-ce-1",
      statement: "Questão específica 1.",
      kind: "multiple_choice",
      options: OPTIONS,
      key: "A",
      skills: ["ce_redes"],
    },
    {
      questionId: "q-ce-2",
      statement: "Questão específica 2.",
      kind: "multiple_choice",
      options: OPTIONS,
      key: "B",
      skills: ["ce_banco_dados"],
    },
    {
      questionId: "q-disc",
      statement: "Discuta o impacto das redes distribuídas.",
      kind: "discursive",
      rubricId: "rub-disc",
      skills: ["ce_redes"],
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
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface LaneModule {
  registerSourcesCommands?(rt: FakeRuntime): void;
  registerAdaptiveCommands?(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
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
    profilePath: string;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s125-"));
  const figuresDir = join(dir, "figures");
  const profilePath = join(dir, "enade-comp-2026.json");
  writeFileSync(profilePath, JSON.stringify(PROFILE), "utf8");

  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  evidence.addBank(FG_BANK);
  evidence.addBank(CE_BANK);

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
    exploring: null,
    refreshUi: () => {},
  };

  (await loadModule<LaneModule>("commands/sources/index.ts")).registerSourcesCommands?.(rt);
  (await loadModule<LaneModule>("commands/adaptive/index.ts")).registerAdaptiveCommands?.(rt);
  const ui = captureUi();

  try {
    await run({ rt, commands, handlers, ui, profilePath });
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

async function addAndLink(
  commands: Map<string, CommandDefinition>,
  ui: CapturedUi,
  profilePath: string,
): Promise<void> {
  await command(commands, "concurso").handler(`add "${profilePath}"`, ui.ctx);
  await command(commands, "concurso").handler("link enade-comp-2026 enade-fg", ui.ctx);
  await command(commands, "concurso").handler("link enade-comp-2026 enade-ce", ui.ctx);
}

describe("S-125 runtime — exam profiles", () => {
  it("/concurso add then /concurso show lists sections and linked banks", async () => {
    await withRuntime(async ({ rt, commands, ui, profilePath }) => {
      await command(commands, "concurso").handler(`add "${profilePath}"`, ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /enade-comp-2026/);

      await command(commands, "concurso").handler("link enade-comp-2026 enade-fg", ui.ctx);
      await command(commands, "concurso").handler("link enade-comp-2026 enade-ce", ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /enade-ce/);

      await command(commands, "concurso").handler("show enade-comp-2026", ui.ctx);
      const shown = ui.notifications.at(-1) ?? "";
      assert.match(shown, /Formação Geral — objetivas/);
      assert.match(shown, /Componente Específico — objetivas/);
      assert.match(shown, /Componente Específico — discursiva/);
      assert.match(shown, /240 min/);
      assert.match(shown, /enade-fg/);
      assert.match(shown, /enade-ce/);
      assert.match(shown, /Redes de computadores/, "knowledge objects appear with their labels");

      assert.equal(rt.evidence.getProfile("enade-comp-2026")?.title, PROFILE.title);
      assert.deepEqual(
        rt.evidence
          .listBanks()
          .filter((bank) => bank.profileId === "enade-comp-2026")
          .map((bank) => bank.bankId)
          .sort(),
        ["enade-ce", "enade-fg"],
      );
    });
  });

  it("/exam --profile starts a simulation in the profile's format and time", async () => {
    await withRuntime(async ({ rt, commands, handlers, ui, profilePath }) => {
      await addAndLink(commands, ui, profilePath);
      await command(commands, "exam").handler("--profile enade-comp-2026", ui.ctx);

      const session = rt.session;
      assert.ok(session, "the profile started a simulation");
      const snapshot = session.harness.snapshot();
      assert.equal(snapshot.mode, "exam_simulation");
      assert.ok(snapshot.deadlineAt, "the profile duration became the deadline");

      const parameters = readExamParameters(session.target.publicParameters);
      assert.ok(parameters);
      assert.equal(parameters.profileId, "enade-comp-2026");
      assert.equal(parameters.n, 5, "2 FG + 2 CE objective + 1 discursive");
      assert.equal(parameters.questionIds?.length, 5);
      assert.equal(parameters.allowGenerated, false);

      const elapsed = Date.parse(snapshot.deadlineAt ?? "") - Date.parse(parameters.startedAt);
      assert.equal(Math.round(elapsed / 60_000), 240, "the official time is 240 minutes");
      assert.match(session.target.statement, /ENADE 2026 — Engenharia de Computação/);
      assert.match(session.target.statement, /240 min/);

      const started = ui.notifications.find((message) => message.includes("enade-comp-2026"));
      assert.ok(started, "the start notification names the profile");

      const questionIds = parameters.questionIds ?? [];
      for (const questionId of questionIds) {
        const question = rt.evidence.getQuestion(questionId);
        assert.ok(question);
        const section: string | undefined = parameters.sections?.[questionId];
        assert.ok(section, `question ${questionId} carries its section`);
        if (question.kind === "discursive") assert.equal(section, "ce-disc");
        else if (question.skills?.includes("fg_formacao_geral")) assert.equal(section, "fg");
        else assert.equal(section, "ce-obj");
      }

      for (const questionId of questionIds) {
        const question = rt.evidence.getQuestion(questionId);
        assert.ok(question);
        const answer = question.kind === "multiple_choice" ? "A" : "Resposta discursiva.";
        assert.equal(await submitText(handlers, answer, ui.ctx), "[resposta registrada]");
      }
      await command(commands, "exam").handler("submit", ui.ctx);

      const summary = rt.store.listExamResults()[0];
      assert.ok(summary);
      const stored = rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.profileId, "enade-comp-2026", "the stored result keeps the profile");
      assert.equal(stored.items.length, 5);
      for (const item of stored.items) {
        assert.ok(item.section, `item ${item.questionId} keeps its section`);
      }
    });
  });
});
