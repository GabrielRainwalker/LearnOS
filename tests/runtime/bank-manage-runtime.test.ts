/**
 * S-123 runtime — `/bank show`, `/bank remove` and `/bank import --replace`.
 *
 * The real command module and the real SQLite store run behind a small fake Pi
 * (as in the S-57/S-100 runtime tests). The UI records notifications and
 * confirmations; no model is involved in any of these commands.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

interface Paths extends ProfilePaths {
  dataDir: string;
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
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface BankModule {
  register(runtime: FakeRuntime): void;
}

interface Confirmation {
  title: string;
  message: string;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
  confirmations: Confirmation[];
  answer: boolean;
}

const SENTINEL_KEY = "GABARITO-SENTINELA-8271";

const LONG_STATEMENT = `${"ABCDEFGHIJ".repeat(6)}CORTADO-DEPOIS-DOS-60`;
const BANK_FILE = {
  bankId: "enade-2023",
  origin: "official",
  board: "INEP",
  year: 2023,
  notice: { title: "Edital ENADE 2023" },
  rubrics: [
    {
      rubricId: "rub-enade-2023",
      official: false,
      criteria: [
        {
          id: "c1",
          title: "Critério",
          levels: [
            { score: 0, descriptor: "Não atende" },
            { score: 1, descriptor: "Atende" },
          ],
        },
      ],
    },
  ],
  questions: [
    {
      questionId: "enade-q1",
      statement: LONG_STATEMENT,
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm"],
      key: "B",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "enade-q2",
      statement: "Calcule 2θ para Cu Kα e (111).",
      kind: "short_answer",
      key: SENTINEL_KEY,
      skills: ["bragg-law"],
    },
    {
      questionId: "enade-q3",
      statement: "Discuta o alargamento do pico pelo tamanho de cristalito.",
      kind: "discursive",
      rubricId: "rub-enade-2023",
      skills: ["bragg-law"],
    },
  ],
};

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  const confirmations: Confirmation[] = [];
  const captured = {
    notifications,
    confirmations,
    answer: true,
  } as CapturedUi;

  captured.ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async (title: string, message: string): Promise<boolean> => {
        confirmations.push({ title, message });
        return captured.answer;
      },
    },
  };
  return captured;
}

function pathsFor(dir: string): Paths {
  return {
    dataDir: dir,
    dir,
    profile: "default",
    profileLocked: true,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function writeBank(dir: string, file: string, bank: unknown): string {
  const path = join(dir, file);
  writeFileSync(path, JSON.stringify(bank), "utf8");
  return path;
}

async function withBankRuntime(run: (context: BankContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s123-bank-"));
  const learner = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  const commands = new Map<string, CommandDefinition>();
  const ui = captureUi();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
    },
    paths: pathsFor(dir),
    store: learner,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  const bank = await loadModule<BankModule>("commands/sources/bank.ts");
  bank.register(rt);

  try {
    await run({ dir, rt, commands, ui, evidence });
  } finally {
    learner.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

interface BankContext {
  dir: string;
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  ui: CapturedUi;
  evidence: SqliteEvidenceStore;
}

function examTarget(bankId: string): Target {
  return {
    targetId: `exam:${bankId}:1`,
    statement: "Simulado",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "descartar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      bankId,
      seed: 1,
      n: 3,
      allowGenerated: false,
      startedAt: "2026-11-30T10:00:00.000Z",
    },
  };
}

describe("S-123 runtime — /bank management", () => {
  it("/bank show never prints a key", async () => {
    await withBankRuntime(async ({ dir, commands, ui, evidence }) => {
      const path = writeBank(dir, "enade-2023.json", BANK_FILE);
      await command(commands, "bank").handler(`import "${path}"`, ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /importado/);

      await command(commands, "bank").handler("show enade-2023", ui.ctx);
      const shown = ui.notifications.at(-1) ?? "";

      assert.doesNotMatch(shown, new RegExp(SENTINEL_KEY), "the key never reaches the view");
      assert.doesNotMatch(shown, /rub-enade-2023|Critério|Atende/, "rubric descriptors stay stored");
      assert.match(shown, /enade-2023 · origem: oficial · banca: INEP · ano: 2023/);
      assert.match(shown, /edital: Edital ENADE 2023/);
      assert.match(shown, /múltipla escolha: 1/);
      assert.match(shown, /resposta curta: 1/);
      assert.match(shown, /discursiva: 1/);
      assert.match(shown, /sem chave: 1/);
      assert.match(shown, /bragg-law: 2/);
      assert.match(shown, /dhkl-cubic: 1/);
      assert.match(shown, /enade-q1 · múltipla escolha · dhkl-cubic · ABCDEFGHIJ/);
      assert.match(shown, /enade-q2 · resposta curta · bragg-law · Calcule 2θ/);
      assert.doesNotMatch(shown, /CORTADO-DEPOIS-DOS-60/, "only the first 60 characters are shown");

      // The key is still stored and verifiable; only the view hides it.
      assert.deepEqual(evidence.verifyAnswer("enade-q2", SENTINEL_KEY), { ok: true });
    });
  });

  it("/bank remove is refused while a simulation uses the bank", async () => {
    await withBankRuntime(async ({ dir, rt, commands, ui, evidence }) => {
      const path = writeBank(dir, "enade-2023.json", BANK_FILE);
      await command(commands, "bank").handler(`import "${path}"`, ui.ctx);

      const learner = rt.store;
      const target = examTarget("enade-2023");
      const harness = Harness.begin(crystallographyPack, learner, "s123-exam", target, undefined, {
        mode: "exam_simulation",
      });
      rt.session = { harness, target };

      ui.answer = true;
      await command(commands, "bank").handler("remove enade-2023", ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /simulado em andamento/);
      assert.equal(ui.confirmations.length, 0, "the refusal happens before asking");
      assert.notEqual(evidence.getBank("enade-2023"), null, "the bank is still there");

      // Outside a simulation the command asks; a cancelled confirmation keeps it.
      rt.session = null;
      ui.answer = false;
      await command(commands, "bank").handler("remove enade-2023", ui.ctx);
      assert.equal(ui.confirmations.length, 1);
      assert.match(ui.notifications.at(-1) ?? "", /mantido/);
      assert.notEqual(evidence.getBank("enade-2023"), null);

      // Confirming removes the bank and its questions.
      ui.answer = true;
      await command(commands, "bank").handler("remove enade-2023", ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /removido · 3 questões/);
      assert.equal(evidence.getBank("enade-2023"), null);
      assert.deepEqual(evidence.listQuestions("enade-2023"), []);
    });
  });

  it("a duplicate import without --replace explains how to replace", async () => {
    await withBankRuntime(async ({ dir, commands, ui, evidence }) => {
      const original = writeBank(dir, "original.json", BANK_FILE);
      await command(commands, "bank").handler(`import "${original}"`, ui.ctx);
      assert.deepEqual(evidence.verifyAnswer("enade-q2", SENTINEL_KEY), { ok: true });

      await command(commands, "bank").handler(`import "${original}"`, ui.ctx);
      const duplicate = ui.notifications.at(-1) ?? "";
      assert.match(duplicate, /já existe/);
      assert.match(duplicate, /use --replace para substituir/);
      assert.equal(evidence.getBank("enade-2023")?.questionCount, 3, "the duplicate changed nothing");

      // The corrected file replaces the bank, reusing the same bank and question ids.
      const corrected = {
        ...BANK_FILE,
        questions: [
          {
            ...BANK_FILE.questions[0],
            statement: "Enunciado corrigido da questão 1.",
            key: "A",
          },
          BANK_FILE.questions[1],
          BANK_FILE.questions[2],
        ],
      };
      const correctedPath = writeBank(dir, "corrigido.json", corrected);
      await command(commands, "bank").handler(`import "${correctedPath}" --replace`, ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /substituído · 3 questões/);
      assert.equal(evidence.listBanks().length, 1, "no second bank was created");
      assert.equal(evidence.getQuestion("enade-q1")?.statement, "Enunciado corrigido da questão 1.");
      assert.deepEqual(evidence.verifyAnswer("enade-q1", "A"), { ok: true });
      assert.deepEqual(evidence.verifyAnswer("enade-q1", "B"), { ok: false });
      assert.deepEqual(evidence.verifyAnswer("enade-q2", SENTINEL_KEY), { ok: true });
    });
  });
});
