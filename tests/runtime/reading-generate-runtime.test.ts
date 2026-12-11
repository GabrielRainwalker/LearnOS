/**
 * S-139 runtime — `/library items <fonte> --chapter n`.
 *
 * The command, the SQLite stores and the S-139 pipeline are real; Pi is a small
 * fake that records the handler and the model is scripted. Generation and
 * independent-solve prompts have separate queues, so a test decides exactly
 * which item the solver rejects.
 *
 * The chapter text goes only to those helper completions; the fake runtime also
 * records every `sendUserMessage`, which is how the tutor would receive text.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SOURCE = "livro";
const SOURCE_TITLE = "Biologia Geral";
const BLOCK_TEXT = "A clorofila capta a luz e a fotossíntese converte luz em energia química.";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
  };
  paths: {
    learnerDb: string;
    evidenceDb: string;
    sourcesDir: string;
    figuresDir: string;
    catalogDir: string;
  };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(ctx: unknown): void;
}

interface StubModel {
  ctx: unknown;
  readonly prompts: string[];
  readonly notifications: string[];
  readonly sent: string[];
  setGeneration(response: string): void;
  setSolutions(responses: readonly string[]): void;
}

function stubModel(): StubModel {
  let generation = '{"items":[]}';
  let solutions: string[] = [];
  let solutionIndex = 0;
  const prompts: string[] = [];
  const notifications: string[] = [];
  const sent: string[] = [];

  const model = {
    provider: "stub",
    id: "reading",
    api: "stub-reading",
    name: "Stub reading helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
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
    modelRegistry: {
      find(provider: string, id: string) {
        return provider === model.provider && id === model.id ? model : undefined;
      },
      async complete(_model: unknown, request: { messages: readonly { content: unknown }[] }) {
        const prompt = request.messages
          .map((message) => (typeof message.content === "string" ? message.content : ""))
          .join("\n");
        prompts.push(prompt);
        const response = prompt.includes("Resolva o item de leitura")
          ? (solutions[Math.min(solutionIndex++, solutions.length - 1)] ?? '{"answer":""}')
          : generation;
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
    },
  };

  return {
    ctx,
    prompts,
    notifications,
    sent,
    setGeneration(response: string): void {
      generation = response;
    },
    setSolutions(responses: readonly string[]): void {
      solutions = [...responses];
      solutionIndex = 0;
    },
  };
}

async function loadModule(path: string): Promise<{ register(rt: unknown): void }> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as { register(rt: unknown): void };
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition>; stub: StubModel }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s139-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = stubModel();
  const commands = new Map<string, CommandDefinition>();

  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage(text: string) {
        stub.sent.push(text);
      },
    },
    paths: {
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      catalogDir: join(dir, "catalog"),
    },
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  await (await loadModule("commands/sources/library.ts")).register(rt);
  await (await loadModule("commands/study.ts")).register(rt);

  try {
    await run({ rt, commands, stub });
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

function addSource(rt: FakeRuntime, chapters = true): void {
  rt.evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: SOURCE_TITLE,
    pages: 30,
  });
  rt.evidence.addBlocks(SOURCE, [
    { blockId: "p1-1", locator: "p. 1, §1", verbatim: BLOCK_TEXT, extractionConfidence: "high" },
    {
      blockId: "p2-1",
      locator: "p. 2, §1",
      verbatim: "A glicose é produzida no ciclo de Calvin.",
      extractionConfidence: "high",
    },
    {
      blockId: "p11-1",
      locator: "p. 11, §1",
      verbatim: "A membrana do cloroplasto organiza as reações.",
      extractionConfidence: "high",
    },
  ]);
  if (chapters) {
    rt.evidence.setChapters(SOURCE, [
      { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" },
      { ord: 2, title: "Cloroplastos", startPage: 11, endPage: 20, origin: "manual" },
    ]);
  }
}

function shortItem(prompt: string, answer: string, category: string): unknown {
  return {
    kind: "short",
    category,
    prompt,
    key: { kind: "short", answer },
    citations: [{ blockId: "p1-1", quote: "A clorofila capta a luz" }],
  };
}

function generated(items: readonly unknown[]): string {
  return JSON.stringify({ items });
}

function solved(answer: string): string {
  return JSON.stringify({ answer });
}

describe("S-139 runtime — /library items", () => {
  it("items failing the independent solve are discarded and reported", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);
      stub.setGeneration(
        generated([
          shortItem("Qual pigmento capta a luz?", "clorofila", "reconhecer"),
          shortItem("Que processo converte luz em energia química?", "fotossíntese", "reconhecer"),
        ]),
      );
      stub.setSolutions([solved("nenhum"), solved("fotossíntese")]);

      await command(commands, "library").handler("items livro --chapter 1 --n 2", stub.ctx);

      const stored = rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 });
      assert.equal(stored.length, 1, "only the item the solver agreed with is stored");
      assert.equal(stored[0]?.prompt, "Que processo converte luz em energia química?");
      assert.equal(stored[0]?.key.answer, "fotossíntese");

      const notice = stub.notifications.at(-1) ?? "";
      assert.match(notice, /solver_disagreed/, "the report names the solver disagreement");
      assert.match(notice, /Qual pigmento capta a luz\?/, "the report lists the discarded item");
    });
  });

  it("kept items are stored and the chapter targets appear in /study listing", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);
      stub.setGeneration(
        generated([
          shortItem("Qual pigmento capta a luz?", "clorofila", "reconhecer"),
          shortItem("Onde ocorre a fotossíntese?", "cloroplasto", "reconhecer"),
          shortItem("Que pigmento usar num experimento de luz azul?", "clorofila", "aplicar"),
          shortItem("Como prever a taxa de fotossíntese com pouca luz?", "glicose", "aplicar"),
          shortItem("Ligue pigmento e comprimento de onda.", "clorofila", "relacionar"),
          shortItem("Ligue a estrutura interna e a organização das reações.", "membrana", "relacionar"),
        ]),
      );
      stub.setSolutions([
        solved("clorofila"),
        solved("cloroplasto"),
        solved("clorofila"),
        solved("glicose"),
        solved("clorofila"),
        solved("membrana"),
      ]);

      await command(commands, "library").handler("items livro --chapter 1 --n 6", stub.ctx);

      const stored = rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 });
      assert.equal(stored.length, 6);
      assert.deepEqual(
        stored.map((item) => item.itemId),
        [
          "livro-cap1-aplicar-1",
          "livro-cap1-aplicar-2",
          "livro-cap1-reconhecer-1",
          "livro-cap1-reconhecer-2",
          "livro-cap1-relacionar-1",
          "livro-cap1-relacionar-2",
        ],
      );

      assert.equal(existsSync(join(rt.paths.catalogDir, "livro.reading.generic.json")), true);
      const catalog = loadCatalogSet(rt.paths.catalogDir);
      const targets = catalog.targets.filter((target) => target.domainId === "reading.generic");
      assert.deepEqual(
        targets.map((target) => target.targetId),
        ["livro-cap1-reconhecer", "livro-cap1-aplicar", "livro-cap1-relacionar"],
      );
      assert.equal(targets[0]?.publicParameters["itemId"], "livro-cap1-reconhecer-1");

      await command(commands, "study").handler("", stub.ctx);
      const listing = stub.notifications.at(-1) ?? "";
      assert.match(listing, /livro-cap1-reconhecer/);
      assert.match(listing, /livro-cap1-aplicar/);
      assert.match(listing, /livro-cap1-relacionar/);
      assert.match(listing, /Biologia Geral/);
    });
  });

  it("the tutor's context never receives the chapter text or the keys during generation", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      const sentinel = "SENTINELA_CLOROFILA";
      addSource(rt);
      stub.setGeneration(generated([shortItem("Qual pigmento capta a luz?", sentinel, "reconhecer")]));
      stub.setSolutions([solved(sentinel)]);

      await command(commands, "library").handler("items livro --chapter 1 --n 1", stub.ctx);

      assert.equal(rt.session, null, "generation never starts a tutor session");
      assert.equal(
        stub.sent.some((message) => message.includes(BLOCK_TEXT)),
        false,
        "the chapter text is not sent to the tutor",
      );
      assert.deepEqual(stub.sent, [], "no message reaches the tutor's context");
      for (const prompt of stub.prompts) {
        assert.equal(prompt.includes(sentinel), false, "the key never reaches any helper prompt");
      }
      assert.ok(
        stub.prompts.some((prompt) => prompt.includes(BLOCK_TEXT)),
        "the chapter text does reach the generation helper as quoted data",
      );
    });
  });

  it("without chapters the command explains /library chapters", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt, false);

      await command(commands, "library").handler("items livro --chapter 1", stub.ctx);

      assert.equal(stub.prompts.length, 0, "no model call is made");
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE }).length, 0);
      assert.match(stub.notifications.at(-1) ?? "", /\/library chapters/);
    });
  });
});
