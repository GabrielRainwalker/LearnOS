/**
 * S-183 — a chapter that keeps items but has no target yet says why.
 *
 * A category becomes a target only with two active items (`chapterTargets`), so
 * a run that keeps one item per category still leaves the chapter without
 * targets. The items report and `/study --chapter` must show each category
 * against that threshold instead of a generic "no targets" message.
 *
 * The command, the SQLite stores and the S-139 pipeline are real; Pi is a small
 * fake and the model is scripted, as in the S-139 runtime test.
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
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s183-"));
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

function addSource(rt: FakeRuntime): void {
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
  ]);
  rt.evidence.setChapters(SOURCE, [{ ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" }]);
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

describe("S-183 — the chapter report explains a missing target", () => {
  it("the report shows each category against the two-item threshold", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);
      stub.setGeneration(
        generated([
          shortItem("Qual pigmento capta a luz?", "clorofila", "reconhecer"),
          shortItem("Que pigmento usar num experimento de luz azul?", "clorofila", "aplicar"),
          shortItem("Ligue pigmento e comprimento de onda.", "clorofila", "relacionar"),
        ]),
      );
      stub.setSolutions([solved("clorofila"), solved("clorofila"), solved("clorofila")]);

      await command(commands, "library").handler("items livro --chapter 1 --n 3", stub.ctx);

      const report = stub.notifications.at(-1) ?? "";
      assert.match(report, /3 item\(ns\) mantido\(s\)/, "every item of the run was kept");
      assert.match(
        report,
        /reconhecer 1\/2 · aplicar 1\/2 · relacionar 1\/2/,
        "each category is shown against the two-item threshold",
      );
      assert.match(report, /faltam itens para virar alvo; rode de novo para completar/);

      assert.equal(
        existsSync(join(rt.paths.catalogDir, "livro.reading.generic.json")),
        false,
        "one item per category does not create a target yet",
      );
      assert.equal(
        loadCatalogSet(rt.paths.catalogDir).targets.filter((target) => target.domainId === "reading.generic").length,
        0,
      );
    });
  });

  it("/study --chapter without targets shows the same breakdown", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);
      rt.evidence.addReadingItems([
        {
          itemId: "livro-cap1-reconhecer-1",
          sourceId: SOURCE,
          chapterOrd: 1,
          kind: "short",
          category: "reconhecer",
          prompt: "Qual pigmento capta a luz?",
          key: { kind: "short", answer: "clorofila" },
          citations: [{ blockId: "p1-1", quote: "A clorofila capta a luz" }],
          origin: "ai",
        },
        {
          itemId: "livro-cap1-aplicar-1",
          sourceId: SOURCE,
          chapterOrd: 1,
          kind: "short",
          category: "aplicar",
          prompt: "Que pigmento usar num experimento de luz azul?",
          key: { kind: "short", answer: "clorofila" },
          citations: [{ blockId: "p1-1", quote: "A clorofila capta a luz" }],
          origin: "ai",
        },
        {
          itemId: "livro-cap1-relacionar-1",
          sourceId: SOURCE,
          chapterOrd: 1,
          kind: "short",
          category: "relacionar",
          prompt: "Ligue pigmento e comprimento de onda.",
          key: { kind: "short", answer: "clorofila" },
          citations: [{ blockId: "p1-1", quote: "A clorofila capta a luz" }],
          origin: "ai",
        },
      ]);

      await command(commands, "study").handler("livro --chapter 1", stub.ctx);

      assert.equal(rt.session, null, "no session is started without a target");
      const notice = stub.notifications.at(-1) ?? "";
      assert.match(notice, /reconhecer 1\/2 · aplicar 1\/2 · relacionar 1\/2/, "the same per-category breakdown");
      assert.match(notice, /faltam itens para virar alvo; rode de novo para completar/);
      assert.match(notice, /\/library items livro --chapter 1/, "it still points at the generator");
    });
  });

  it("the default run asks for nine items", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);
      stub.setGeneration(generated([]));

      await command(commands, "library").handler("items livro --chapter 1", stub.ctx);

      const planned = stub.notifications.find((message) => message.includes("vou gerar"));
      assert.match(planned ?? "", /vou gerar 9 item\(ns\)/, "one default run asks for nine items");
      assert.ok(stub.prompts.length > 0, "the generation prompt was sent");
      assert.match(stub.prompts[0] ?? "", /\n9\. categoria /, "the prompt plans all nine items");
    });
  });
});
