/**
 * S-128 runtime — the builder crops the figure of a `needsFigure` question.
 *
 * The command, SQLite, the real Poppler binaries and the S-124 import are real;
 * only the model is scripted. A tiny PDF is built at test time so the vision
 * call has a rendered page to locate a box on and Poppler has something to crop.
 * The extract helper answers with the draft, the vision helper with the boxes.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

const BANK_ID = "enade-2026";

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
  return ui;
}

function stubModel(responses: readonly string[], options: { priced?: boolean } = {}): StubModel {
  const priced = options.priced ?? true;
  let queue = [...responses];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "build",
    api: "stub-build",
    name: "Stub build helper",
    ...(priced ? { cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } } : {}),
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
          // $0.25 per call, so an unpriced model is $0 and a priced one stops early.
          cost: priced
            ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 }
            : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
  stubOptions: { priced?: boolean } = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s128-"));
  const learnerDb = join(dir, "learner.sqlite");
  const evidenceDb = join(dir, "evidence.sqlite");
  const store = new SqliteLearnerStore(learnerDb);
  const evidence = new SqliteEvidenceStore(evidenceDb);

  const stub = stubModel([], stubOptions);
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

function draft(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    number: 1,
    discursive: false,
    page: 1,
    statement: "Qual e a lei de Bragg?",
    options: ["A", "B", "C", "D", "E"],
    items: [],
    needsFigure: false,
    ...overrides,
  });
}

/** A one-page PDF whose text chunks into `count` questions, one chunk each. */
function writeExam(path: string, count = 1): void {
  const lines = ["Prova de cristalografia"];
  for (let number = 1; number <= count; number++) {
    lines.push(`QUESTAO ${number}`, "Qual e a lei de Bragg?");
  }
  writePdf(path, [lines]);
}

/** The official keys the store needs before it accepts an objective question. */
function writeGabarito(dir: string, count: number): string {
  const path = join(dir, "gabarito.txt");
  const answers = Array.from({ length: count }, (_, index) => `${index + 1} A`);
  writeFileSync(path, answers.join("\n"), "utf8");
  return path;
}

function buildArgs(prova: string, gabarito: string): string {
  return `build --prova "${prova}" --gabarito "${gabarito}" --id ${BANK_ID}`;
}

function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("S-128 runtime — figures in the bank build", () => {
  it("a needsFigure question gets a cropped figure linked in the imported bank", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      const prova = join(dir, "prova.pdf");
      writeExam(prova);
      const gabarito = writeGabarito(dir, 1);
      stub.setResponses([
        draft({ needsFigure: true }),
        JSON.stringify({ boxes: [{ x: 100, y: 500, w: 400, h: 300 }] }),
      ]);

      await command(commands, "bank").handler(buildArgs(prova, gabarito), ui.ctx);

      const bank = rt.evidence.getBank(BANK_ID);
      assert.ok(bank, "the bank was imported");
      const figures = rt.evidence.questionFigures(`${BANK_ID}-q1`);
      assert.equal(figures.length, 1, "the question is linked to its crop");

      const bankPath = join(dir, `${BANK_ID}.json`);
      const written = JSON.parse(readFileSync(bankPath, "utf8")) as {
        questions: { figures?: { file: string; caption?: string; page?: number }[] }[];
      };
      const entry = written.questions[0]?.figures?.[0];
      assert.ok(entry, "the bank JSON references the figure relatively");
      assert.equal(entry.file, `${BANK_ID}-fig/q01-1.png`);
      assert.equal(entry.page, 1);
      assert.equal(entry.caption, "Figura da questão 1");

      const cropPath = join(dir, entry.file);
      assert.ok(existsSync(cropPath), "the crop was written next to the prova");
      const crop = pngSize(cropPath);
      // The box is 400x300 at 110 dpi; the crop is rendered at 150 dpi.
      assert.ok(Math.abs(crop.width - 545) <= 1, `crop width ${crop.width}`);
      assert.ok(Math.abs(crop.height - 409) <= 1, `crop height ${crop.height}`);
      assert.ok(crop.width < 1275 && crop.height < 1650, "the crop is smaller than the whole page");

      const asset = rt.evidence.getAsset(figures[0]?.assetId ?? "");
      assert.ok(asset, "the crop is registered as an asset");
      assert.ok(existsSync(join(rt.paths.figuresDir, asset.file)), "the import copied the crop into the profile");
      assert.equal(asset.locator, "p. 1");
    });
  });

  it("when no box is found the whole page is attached and a problem is reported", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      const prova = join(dir, "prova.pdf");
      writeExam(prova);
      const gabarito = writeGabarito(dir, 1);
      stub.setResponses([draft({ needsFigure: true }), JSON.stringify({ boxes: [] })]);

      await command(commands, "bank").handler(buildArgs(prova, gabarito), ui.ctx);

      const figures = rt.evidence.questionFigures(`${BANK_ID}-q1`);
      assert.equal(figures.length, 1, "the whole page stands in for the missing figure");
      const bankPath = join(dir, `${BANK_ID}.json`);
      const written = JSON.parse(readFileSync(bankPath, "utf8")) as {
        questions: { figures?: { file: string; caption?: string }[] }[];
      };
      const entry = written.questions[0]?.figures?.[0];
      assert.ok(entry);
      assert.equal(entry.caption, "Figura da questão 1");
      const page = pngSize(join(dir, entry.file));
      assert.deepEqual(page, { width: 1275, height: 1650 }, "the fallback is the 150 dpi page");

      const report = ui.notifications.join("\n");
      assert.match(report, /página inteira/i, "the report explains the fallback");
      assert.match(report, new RegExp(`${BANK_ID}-q1`), "the problem names the question");
    });
  });

  it("questions without needsFigure trigger no vision call", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      const prova = join(dir, "prova.pdf");
      writeExam(prova, 2);
      const gabarito = writeGabarito(dir, 2);
      stub.setResponses([draft({ number: 1 }), draft({ number: 2 })]);

      await command(commands, "bank").handler(buildArgs(prova, gabarito), ui.ctx);

      assert.equal(stub.calls, 2, "only the two structure calls, no vision call");
      assert.ok(rt.evidence.getBank(BANK_ID));
      assert.equal(rt.evidence.questionFigures(`${BANK_ID}-q1`).length, 0);
      assert.equal(rt.evidence.questionFigures(`${BANK_ID}-q2`).length, 0);
      assert.equal(existsSync(join(dir, `${BANK_ID}-fig`)), false, "no figure folder is created");
    });
  });

  it("without --max-usd the build stops at US$ 2", async () => {
    await withRuntime(async ({ rt, commands, ui, stub, dir }) => {
      // The S-80 gate would stop at its default US$ 0.50 session limit first;
      // this test is about the builder's own default cap.
      rt.store.setBudgetLimits({ sessionUsd: 50, monthUsd: 50 });
      const prova = join(dir, "prova.pdf");
      writeExam(prova, 9);
      const gabarito = writeGabarito(dir, 9);
      stub.setResponses(Array.from({ length: 9 }, (_, index) => draft({ number: index + 1 })));

      await command(commands, "bank").handler(buildArgs(prova, gabarito), ui.ctx);

      assert.equal(stub.calls, 8, "the ninth paid call never started: US$ 2.00 were already spent");
      assert.equal(rt.evidence.getBank(BANK_ID), null, "nothing was imported");
      assert.match(ui.notifications.join("\n"), /limite US\$ 2\.00/, "the confirmation shows the default cap");

      const saved = JSON.parse(readFileSync(join(dir, `.${BANK_ID}.draft.json`), "utf8")) as {
        stage: string;
        drafts: unknown[];
      };
      assert.equal(saved.stage, "structure");
      assert.equal(saved.drafts.length, 8);
    });
  });

  it("a model without a price says the limit cannot be applied", async () => {
    await withRuntime(
      async ({ rt, commands, ui, stub, dir }) => {
        const prova = join(dir, "prova.pdf");
        writeExam(prova, 2);
        const gabarito = writeGabarito(dir, 2);
        stub.setResponses([draft({ number: 1 }), draft({ number: 2 })]);

        await command(commands, "bank").handler(buildArgs(prova, gabarito), ui.ctx);

        assert.ok(rt.evidence.getBank(BANK_ID), "an unpriced model counts as zero cost and never stops the build");
        assert.match(ui.notifications.join("\n"), /modelo sem preço: o limite não pode ser aplicado/);
      },
      { priced: false },
    );
  });
});
