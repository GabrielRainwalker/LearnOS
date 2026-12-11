/**
 * S-127 runtime — `/bank build` and `/concurso from-edital`.
 *
 * The command, the SQLite stores and the S-127 orchestration are real; Pi is a
 * small fake that records the handler and the model is scripted. The prova and
 * the gabarito are plain-text fixtures, so the test never needs a real PDF or
 * Poppler while still exercising the same stages and the same parser.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PROVA = [
  "QUESTÃO 1",
  "Qual é a lei de Bragg?",
  "A) n λ = 2 d sen θ",
  "B) d = n λ sen θ",
  "C) n λ = d sen θ",
  "D) d = 2 n λ sen θ",
  "E) n d = 2 λ sen θ",
  "",
  "QUESTÃO 2",
  "Qual é o espaçamento interplanar?",
  "A) d = a / √(h² + k² + l²)",
  "B) d = a √(h² + k² + l²)",
  "C) d = 2 a / (h + k + l)",
  "D) d = a / (h + k + l)",
  "E) d = 2 a √(h + k + l)",
].join("\n");

const DRAFTS = [
  {
    number: 1,
    discursive: false,
    page: 1,
    statement: "Qual é a lei de Bragg?",
    options: ["n λ = 2 d sen θ", "d = n λ sen θ", "n λ = d sen θ", "d = 2 n λ sen θ", "n d = 2 λ sen θ"],
    items: [],
    needsFigure: false,
    key: "E",
  },
  {
    number: 2,
    discursive: false,
    page: 1,
    statement: "Qual é o espaçamento interplanar?",
    options: [
      "d = a / √(h² + k² + l²)",
      "d = a √(h² + k² + l²)",
      "d = 2 a / (h + k + l)",
      "d = a / (h + k + l)",
      "d = 2 a √(h + k + l)",
    ],
    items: [],
    needsFigure: false,
    key: "E",
  },
];

/**
 * S-193 — a gabarito saved on Windows carries CRLF. The parser normalizes the
 * line endings, so the keys are the same pairs on every platform.
 */
const GABARITO = "1 C\r\n2 A\r\n";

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
  paths: { learnerDb: string; evidenceDb: string; figuresDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  exploring: null;
  refreshUi(ctx: unknown): void;
}

interface LaneModule {
  registerSourcesCommands?(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
  confirmations: number;
}

interface StubModel {
  ctx: unknown;
  readonly calls: number;
  setResponses(responses: readonly string[]): void;
}

function captureUi(model: unknown, registry: unknown): CapturedUi {
  const notifications: string[] = [];
  const ui = {
    notifications,
    confirmations: 0,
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
        confirm: async () => {
          ui.confirmations += 1;
          return true;
        },
      },
      modelRegistry: registry,
    },
  };
  return ui;
}

function stubModel(responses: readonly string[]): StubModel {
  let queue = [...responses];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "build",
    api: "stub-build",
    name: "Stub build helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
  };
  const registry = {
    find(provider: string, id: string) {
      return provider === model.provider && id === model.id ? model : undefined;
    },
    async complete() {
      const text = queue[Math.min(calls, queue.length - 1)] ?? "";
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
          // $0.25 per call: a small --max-usd stops after one paid completion.
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
    },
  };
  (ctx as { modelRegistry?: unknown }).modelRegistry = registry;
  return {
    ctx,
    get calls() {
      return calls;
    },
    setResponses(next: readonly string[]): void {
      queue = [...next];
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
    dir: string;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s127-"));
  const learnerDb = join(dir, "learner.sqlite");
  const evidenceDb = join(dir, "evidence.sqlite");
  const store = new SqliteLearnerStore(learnerDb);
  const evidence = new SqliteEvidenceStore(evidenceDb);

  const stub = stubModel([]);
  const ui = captureUi(
    (stub.ctx as { model?: unknown }).model,
    (stub.ctx as { modelRegistry?: unknown }).modelRegistry,
  );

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
    paths: { learnerDb, evidenceDb, figuresDir: join(dir, "figures") },
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  (await loadModule<LaneModule>("commands/sources/index.ts")).registerSourcesCommands?.(rt);

  try {
    await run({ rt, commands, ui, stub, dir });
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

function writeProva(dir: string, name = "prova-2026.txt", text = PROVA): string {
  const path = join(dir, name);
  writeFileSync(path, text, "utf8");
  return path;
}

function draftResponses(): string[] {
  return DRAFTS.map((draft) => JSON.stringify(draft));
}

describe("S-127 runtime — bank build", () => {
  it("/bank build imports a bank whose keys come only from the gabarito", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      const prova = writeProva(dir);
      const gabarito = join(dir, "gabarito.txt");
      writeFileSync(gabarito, GABARITO, "utf8");
      stub.setResponses(draftResponses());

      await command(commands, "bank").handler(
        `build --prova "${prova}" --gabarito "${gabarito}" --id prova-2026 --board INEP --year 2026`,
        ui.ctx,
      );

      const bank = rt.evidence.getBank("prova-2026");
      assert.ok(bank, "the bank was imported");
      assert.equal(bank.origin, "official");
      assert.equal(bank.questionCount, 2);
      assert.equal(rt.evidence.verifyAnswer("prova-2026-q1", "C").ok, true, "the key came from the gabarito");
      assert.equal(rt.evidence.verifyAnswer("prova-2026-q1", "E").ok, false, "the model's guess was ignored");
      assert.equal(rt.evidence.verifyAnswer("prova-2026-q2", "A").ok, true);
      assert.ok(existsSync(join(dir, "prova-2026.json")), "the bank file is written next to the prova");
    });
  });

  it("a second run resumes from the saved stage without repeating model calls", async () => {
    await withRuntime(async ({ commands, ui, stub, dir }) => {
      const prova = writeProva(dir);
      const gabarito = join(dir, "gabarito.txt");
      writeFileSync(gabarito, GABARITO, "utf8");
      stub.setResponses(draftResponses());

      const args = `build --prova "${prova}" --gabarito "${gabarito}" --id prova-2026`;
      await command(commands, "bank").handler(args, ui.ctx);
      const afterFirst = stub.calls;
      assert.equal(afterFirst, 2, "one structure call per question");

      await command(commands, "bank").handler(args, ui.ctx);

      assert.equal(stub.calls, afterFirst, "the finished stages are not repeated");
      assert.match(ui.notifications.at(-1) ?? "", /prova-2026/);
    });
  });

  it("reaching --max-usd stops and keeps the draft", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      const prova = writeProva(dir);
      const gabarito = join(dir, "gabarito.txt");
      writeFileSync(gabarito, GABARITO, "utf8");
      stub.setResponses(draftResponses());

      await command(commands, "bank").handler(
        `build --prova "${prova}" --gabarito "${gabarito}" --id prova-2026 --max-usd 0.2`,
        ui.ctx,
      );

      assert.equal(stub.calls, 1, "the second paid call never started");
      assert.equal(rt.evidence.getBank("prova-2026"), null, "nothing was imported");
      const draftPath = join(dir, ".prova-2026.draft.json");
      assert.ok(existsSync(draftPath), "the draft survives the stop");
      const saved = JSON.parse(readFileSync(draftPath, "utf8")) as { stage: string; drafts: unknown[] };
      assert.equal(saved.stage, "structure");
      assert.equal(saved.drafts.length, 1, "the first structured question is kept");
    });
  });

  it("/concurso from-edital drafts, reviews and only then adds the profile", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      const edital = join(dir, "edital.txt");
      writeFileSync(edital, "Edital 2026 — prova com 2 seções e 240 minutos.", "utf8");
      stub.setResponses([
        JSON.stringify({
          fields: {
            title: "ENADE 2026",
            board: "INEP",
            year: 2026,
            durationMinutes: 240,
            // optionsPerQuestion is absent on purpose: accept falls back to 5.
            sections: [
              { id: "fg", label: "Formação Geral", kind: "multiple_choice", count: 2 },
              { id: "disc", label: "Discursiva", kind: "discursive", count: 1 },
            ],
          },
          objects: [
            {
              skill: "fg_formacao_geral",
              label: "Formação Geral",
              quote: "240 minutos",
              page: 1,
            },
          ],
        }),
        JSON.stringify([]),
      ]);

      await command(commands, "concurso").handler(`from-edital "${edital}" --id edital-2026`, ui.ctx);

      assert.equal(rt.evidence.getProfile("edital-2026"), null, "the draft is not a profile yet");
      assert.match(ui.notifications.at(-1) ?? "", /rascunho 'edital-2026'/);
      const draftPath = join(dir, "drafts", "edital-2026.json");
      assert.ok(existsSync(draftPath), "the draft lives beside the PDF");

      await command(commands, "concurso").handler("from-edital review edital-2026", ui.ctx);
      const review = ui.notifications.at(-1) ?? "";
      assert.match(review, /240 minutos/);
      assert.match(review, /página 1/);

      await command(commands, "concurso").handler("from-edital accept edital-2026", ui.ctx);

      const profile = rt.evidence.getProfile("edital-2026");
      assert.ok(profile, "accept added the profile");
      assert.equal(profile.optionsPerQuestion, 5, "the missing field falls back to 5");
      assert.equal(profile.knowledge[0]?.quote, "240 minutos", "the object keeps its edital evidence");
      assert.ok(existsSync(join(dir, "edital-2026.json")), "the profile file is written next to the edital");
      assert.match(ui.notifications.at(-1) ?? "", /edital-2026/);
    });
  });
});
