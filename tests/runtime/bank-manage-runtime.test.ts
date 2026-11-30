/**
 * S-123 runtime — `/bank show`, `/bank remove` and `/bank import --replace`.
 *
 * The command, the SQLite stores and the exam harness are real; Pi is a small
 * fake that records the handler, as in the other command runtime tests. The
 * show view never prints a key, removal is refused while a simulation uses the
 * bank, and a duplicate import explains the `--replace` flag.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { examSimulationPack } from "../../src/packs/exam-simulation.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SENTINEL_ANSWER = "GABARITO-SENTINELA-8271";
const REPLACED_ANSWER = "GABARITO-CORRIGIDO-4502";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
}

interface Module {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
  confirmations: number;
  confirmAnswer: boolean;
}

const BANK_FILE: QuestionBankInput = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  notice: { title: "Edital 1/2024", sourceId: "edital-2024" },
  questions: [
    {
      questionId: "q-mc",
      statement: "Qual é o espaçamento interplanar de (111) para a = 0,3615 nm?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm"],
      key: "B",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-short",
      statement: "Calcule 2θ para Cu Kα e (111).",
      kind: "short_answer",
      key: SENTINEL_ANSWER,
      skills: ["bragg-law"],
    },
  ],
};

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s123-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function captureUi(): CapturedUi {
  const ui = {
    notifications: [] as string[],
    confirmations: 0,
    confirmAnswer: true,
  };
  return {
    ...ui,
    get notifications() {
      return ui.notifications;
    },
    get confirmations() {
      return ui.confirmations;
    },
    set confirmAnswer(value: boolean) {
      ui.confirmAnswer = value;
    },
    get confirmAnswer() {
      return ui.confirmAnswer;
    },
    ctx: {
      hasUI: true,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          ui.notifications.push(message);
        },
        confirm: async () => {
          ui.confirmations += 1;
          return ui.confirmAnswer;
        },
      },
    },
  };
}

function writeBankFile(dir: string, name: string, bank: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(bank), "utf8");
  return path;
}

async function commandsFor(rt: FakeRuntime): Promise<Map<string, CommandDefinition>> {
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (name, definition) => {
    commands.set(name, definition);
  };
  const url = new URL("../../extensions/learning-os/commands/sources/bank.ts", import.meta.url).href;
  const module = (await import(url)) as Module;
  module.register(rt);
  return commands;
}

async function runCommand(commands: Map<string, CommandDefinition>, ui: CapturedUi, args: string): Promise<void> {
  const command = commands.get("bank");
  assert.ok(command, "the /bank command was registered");
  await command.handler(args, ui.ctx);
}

function lastMessage(ui: CapturedUi): string {
  return ui.notifications.at(-1) ?? "";
}

/** A running exam of `bankId`, as `/exam` binds it (S-104, S-121). */
function bindExam(learner: SqliteLearnerStore, bankId: string): { harness: Harness; target: Target } {
  const startedAt = new Date().toISOString();
  const target: Target = {
    targetId: `exam:${bankId}:9231`,
    statement: `Simulado oficial · ${bankId}`,
    domainId: examSimulationPack.id,
    domainVersion: examSimulationPack.version,
    retention: "descartar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      bankId,
      seed: 9231,
      n: 2,
      allowGenerated: false,
      startedAt,
    },
  };
  const harness = Harness.begin(examSimulationPack, learner, "exam-s123", target, undefined, {
    mode: "exam_simulation",
    deadlineAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  return { harness, target };
}

describe("S-123 runtime — /bank management", () => {
  it("/bank show never prints a key", async () => {
    await withTempDir(async (dir) => {
      const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
      try {
        const rt: FakeRuntime = { pi: { registerCommand: () => {} }, evidence, session: null };
        const commands = await commandsFor(rt);
        const path = writeBankFile(dir, "banco-oficial.json", BANK_FILE);

        const ui = captureUi();
        await runCommand(commands, ui, `import "${path}"`);
        assert.match(lastMessage(ui), /banco 'concurso-2024' importado/);

        await runCommand(commands, ui, "show concurso-2024");
        const message = lastMessage(ui);
        assert.equal(message.includes(SENTINEL_ANSWER), false, "the key is never printed");
        assert.match(message, /concurso-2024 · origem: oficial · banca: CEBRASPE · ano: 2024 · 2 questões/);
        assert.match(message, /edital: Edital 1\/2024/);
        assert.match(message, /Por tipo: múltipla escolha: 1 · resposta curta: 1/);
        assert.match(message, /Por habilidade: bragg-law: 1 · dhkl-cubic: 1/);
        assert.ok(
          message.includes("q-short · resposta curta · bragg-law · Calcule 2θ para Cu Kα e (111)."),
          "each question is one line: id, kind, skills and the first 60 characters",
        );
        assert.ok(message.includes("q-mc · múltipla escolha · dhkl-cubic · "));

        await runCommand(commands, ui, "show banco-inexistente");
        assert.match(lastMessage(ui), /banco 'banco-inexistente' não existe/);
      } finally {
        evidence.close();
      }
    });
  });

  it("/bank remove is refused while a simulation uses the bank", async () => {
    await withTempDir(async (dir) => {
      const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
      const learner = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const rt: FakeRuntime = { pi: { registerCommand: () => {} }, evidence, session: null };
        const commands = await commandsFor(rt);
        const path = writeBankFile(dir, "banco-oficial.json", BANK_FILE);
        const ui = captureUi();
        await runCommand(commands, ui, `import "${path}"`);

        rt.session = bindExam(learner, "concurso-2024");
        await runCommand(commands, ui, "remove concurso-2024");

        assert.match(lastMessage(ui), /simulado em andamento/);
        assert.equal(ui.confirmations, 0, "the confirmation is never reached");
        assert.notEqual(evidence.getBank("concurso-2024"), null, "the bank stays");

        // Another bank of the same profile is not blocked by this simulation.
        const { notice: _notice, ...bankWithoutNotice } = BANK_FILE;
        evidence.addBank({
          ...bankWithoutNotice,
          bankId: "outro-banco",
          questions: bankWithoutNotice.questions.map((question) => ({
            ...question,
            questionId: `outro-${question.questionId}`,
          })),
        });
        ui.confirmAnswer = true;
        await runCommand(commands, ui, "remove outro-banco");
        assert.equal(ui.confirmations, 1, "removal of an unrelated bank asks for confirmation");
        assert.match(lastMessage(ui), /banco 'outro-banco' removido · 2 questões/);
        assert.equal(evidence.getBank("outro-banco"), null);
      } finally {
        learner.close();
        evidence.close();
      }
    });
  });

  it("a duplicate import without --replace explains how to replace", async () => {
    await withTempDir(async (dir) => {
      const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
      try {
        const rt: FakeRuntime = { pi: { registerCommand: () => {} }, evidence, session: null };
        const commands = await commandsFor(rt);
        const path = writeBankFile(dir, "banco-oficial.json", BANK_FILE);
        const ui = captureUi();

        await runCommand(commands, ui, `import "${path}"`);
        assert.match(lastMessage(ui), /importado/);

        await runCommand(commands, ui, `import "${path}"`);
        assert.match(lastMessage(ui), /banco recusado/);
        assert.ok(
          lastMessage(ui).includes("use --replace para substituir"),
          "the duplicate error names the replacement flag",
        );
        assert.equal(evidence.getBank("concurso-2024")?.questionCount, 2, "the old bank is untouched");

        const shortQuestion = BANK_FILE.questions[1];
        assert.ok(shortQuestion, "the bank has a short-answer question");
        const corrected: QuestionBankInput = {
          ...BANK_FILE,
          questions: [
            {
              ...shortQuestion,
              statement: "Calcule 2θ corrigido para Cu Kα e (111).",
              key: REPLACED_ANSWER,
            },
          ],
        };
        const correctedPath = writeBankFile(dir, "banco-corrigido.json", corrected);
        await runCommand(commands, ui, `import "${correctedPath}" --replace`);
        assert.match(lastMessage(ui), /banco 'concurso-2024' substituído/);
        assert.equal(evidence.getBank("concurso-2024")?.questionCount, 1);
        assert.deepEqual(evidence.verifyAnswer("q-short", REPLACED_ANSWER), { ok: true });
        assert.equal(lastMessage(ui).includes(SENTINEL_ANSWER), false);
      } finally {
        evidence.close();
      }
    });
  });
});
