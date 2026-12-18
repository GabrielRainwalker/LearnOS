/**
 * S-247 runtime — `/library prepare <fonte>`: questions for every main chapter
 * without items, with an estimate before any call, coverage top-up per 6-page
 * span, resume, cancellation and the S-80 budget gate.
 *
 * The command, the SQLite stores and the S-139 pipeline are real; Pi is a small
 * fake and the model is scripted. No real model call is made.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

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
    dataDir: string;
    learnerDb: string;
    evidenceDb: string;
    sourcesDir: string;
    figuresDir: string;
    catalogDir: string;
    profileLocked: boolean;
  };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(ctx: unknown): void;
}

interface Reply {
  text?: string;
  stopReason?: string;
  errorMessage?: string;
}

interface StubModel {
  ctx: unknown;
  readonly prompts: string[];
  readonly notifications: string[];
  readonly statuses: (string | undefined)[];
  readonly events: string[];
  readonly confirmations: string[];
  confirmAnswer: boolean;
  responder: (prompt: string) => Reply;
}

function stubModel(): StubModel {
  const prompts: string[] = [];
  const notifications: string[] = [];
  const statuses: (string | undefined)[] = [];
  const events: string[] = [];
  const confirmations: string[] = [];
  let callCounter = 0;
  const model = {
    provider: "stub",
    id: "reading",
    api: "stub-reading",
    name: "Stub reading helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };

  let responder: (prompt: string) => Reply = (prompt) => {
    if (prompt.includes("Resolva o item de leitura")) {
      return { text: JSON.stringify({ answer: "clorofila" }) };
    }
    const block = /--- bloco (p\d+-\d+) \(página (\d+)\)/u.exec(prompt);
    const blockId = block?.[1] ?? "p1-1";
    callCounter += 1;
    return {
      text: JSON.stringify({
        items: [
          {
            kind: "short",
            category: "reconhecer",
            prompt: `Qual pigmento capta a luz no trecho ${callCounter}?`,
            key: { kind: "short", answer: "clorofila" },
            citations: [{ blockId, quote: "A clorofila capta a luz" }],
          },
        ],
      }),
    };
  };

  const stub: StubModel = {
    ctx: {
      hasUI: true,
      cwd: process.cwd(),
      model,
      signal: undefined,
      ui: {
        setStatus(_key: string, text: string | undefined): void {
          statuses.push(text);
        },
        setWidget: () => {},
        notify(message: string): void {
          notifications.push(message);
        },
        confirm: async (_title: string, message?: string) => {
          events.push("confirm");
          confirmations.push(message ?? "");
          return stub.confirmAnswer;
        },
      },
      modelRegistry: {
        find(provider: string, id: string) {
          return provider === model.provider && id === model.id ? model : undefined;
        },
        async complete(_model: unknown, request: { messages: readonly { content: unknown }[] }) {
          events.push("model");
          const prompt = request.messages
            .map((message) => (typeof message.content === "string" ? message.content : ""))
            .join("\n");
          prompts.push(prompt);
          const reply = stub.responder(prompt);
          return {
            role: "assistant",
            api: model.api,
            provider: model.provider,
            model: model.id,
            content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }],
            usage: {
              input: 100,
              output: 50,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 150,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
            },
            stopReason: reply.stopReason ?? "stop",
            ...(reply.errorMessage === undefined ? {} : { errorMessage: reply.errorMessage }),
            timestamp: Date.now(),
          };
        },
      },
    },
    prompts,
    notifications,
    statuses,
    events,
    confirmations,
    confirmAnswer: true,
    get responder() {
      return responder;
    },
    set responder(next: (prompt: string) => Reply) {
      responder = next;
    },
  };
  return stub;
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition>; stub: StubModel }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s247-"));
  const previousDataDir = process.env["LEARNING_OS_DATA_DIR"];
  process.env["LEARNING_OS_DATA_DIR"] = dir;
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = stubModel();
  const commands = new Map<string, CommandDefinition>();

  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage: () => {},
    },
    paths: {
      dataDir: dir,
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      catalogDir: join(dir, "catalog"),
      profileLocked: false,
    },
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  const libraryUrl = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;
  await ((await import(libraryUrl)) as { register(runtime: unknown): void }).register(rt);

  try {
    await run({ rt, commands, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env["LEARNING_OS_DATA_DIR"];
    else process.env["LEARNING_OS_DATA_DIR"] = previousDataDir;
  }
}

function libraryCommand(commands: Map<string, CommandDefinition>): CommandDefinition {
  const command = commands.get("library");
  assert.ok(command, "/library is registered");
  return command;
}

function addSource(
  rt: FakeRuntime,
  chapters: { ord: number; title: string; startPage: number; endPage: number }[],
  blocks: { page: number }[],
): void {
  rt.evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: SOURCE_TITLE,
    pages: 40,
  });
  rt.evidence.addBlocks(
    SOURCE,
    blocks.map((block) => ({
      blockId: `p${block.page}-1`,
      locator: `p. ${block.page}, §1`,
      verbatim: `${BLOCK_TEXT} Página ${block.page}.`,
      extractionConfidence: "high" as const,
    })),
  );
  rt.evidence.setChapters(
    SOURCE,
    chapters.map((chapter) => ({ ...chapter, origin: "manual" as const })),
  );
}

function isGenerationPrompt(prompt: string): boolean {
  return !prompt.includes("Resolva o item de leitura");
}

function addExistingItem(rt: FakeRuntime, chapterOrd: number, page: number): void {
  rt.evidence.addReadingItems([
    {
      itemId: `${SOURCE}-cap${chapterOrd}-reconhecer-1`,
      sourceId: SOURCE,
      chapterOrd,
      kind: "short",
      category: "reconhecer",
      prompt: `Pergunta já existente do capítulo ${chapterOrd}?`,
      key: { kind: "short", answer: "clorofila" },
      citations: [{ blockId: `p${page}-1`, quote: "A clorofila capta a luz" }],
      origin: "ai",
    },
  ]);
}

describe("S-247 runtime — /library prepare", () => {
  it("prepare asks with the estimate before any call", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(
        rt,
        [
          { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 2 },
          { ord: 2, title: "Cloroplastos", startPage: 3, endPage: 4 },
        ],
        [{ page: 1 }, { page: 3 }],
      );

      await libraryCommand(commands).handler("prepare livro", stub.ctx);

      assert.equal(stub.events[0], "confirm", "the estimate is confirmed before any model call");
      assert.equal(stub.confirmations.length, 1);
      assert.match(stub.confirmations[0] ?? "", /~22 chamadas ao modelo/);
      assert.match(stub.confirmations[0] ?? "", /cerca de US\$ \d+,\d{2}/);
      assert.ok(stub.events.indexOf("model") > stub.events.indexOf("confirm"));
      assert.ok(
        stub.statuses.some(
          (status) => typeof status === "string" && status.startsWith("Preparando o livro: capítulo 1 de 2"),
        ),
        "progress names the chapter being prepared",
      );
      assert.match(stub.notifications.at(-1) ?? "", /Livro pronto: 2 perguntas em 2 capítulos\./);
      assert.match(stub.notifications.at(-1) ?? "", /Detalhes técnicos/);
    });
  });

  it("prepare generates only chapters without items and skips front and back matter", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(
        rt,
        [
          { ord: 1, title: "Contents", startPage: 1, endPage: 1 },
          { ord: 2, title: "A fotossíntese", startPage: 2, endPage: 3 },
          { ord: 3, title: "Cloroplastos", startPage: 4, endPage: 5 },
          { ord: 4, title: "Index", startPage: 6, endPage: 6 },
        ],
        [{ page: 1 }, { page: 2 }, { page: 4 }, { page: 6 }],
      );
      addExistingItem(rt, 3, 4);

      await libraryCommand(commands).handler("prepare livro", stub.ctx);

      const generationPrompts = stub.prompts.filter(isGenerationPrompt);
      assert.equal(generationPrompts.length, 1, "only one chapter had no active items");
      assert.match(generationPrompts[0] ?? "", /A fotossíntese/);
      assert.doesNotMatch(generationPrompts[0] ?? "", /Contents|Index|Cloroplastos/);
      assert.ok(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 2, status: "active" }).length > 0);
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" }).length, 0);
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 3, status: "active" }).length, 1);
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 4, status: "active" }).length, 0);
    });
  });

  it("an uncovered span gets one extra call restricted to its pages", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt, [{ ord: 1, title: "A fotossíntese", startPage: 1, endPage: 12 }], [{ page: 1 }, { page: 7 }]);

      await libraryCommand(commands).handler("prepare livro", stub.ctx);

      const generationPrompts = stub.prompts.filter(isGenerationPrompt);
      assert.equal(generationPrompts.length, 2, "one extra generation call for the uncovered 7-12 span");
      const extra = generationPrompts[1] ?? "";
      assert.match(extra, /p7-1/);
      assert.match(extra, /página 7/);
      assert.doesNotMatch(extra, /p1-1/, "the extra call sees only the span's blocks");
      assert.equal([...extra.matchAll(/^\d+\. categoria/gmu)].length, 1, "the extra call asks for one item");
      const stored = rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" });
      assert.equal(stored.length, 2, "the initial item and the span item are kept");
      assert.ok(stored.some((item) => item.citations.some((citation) => citation.blockId === "p7-1")));
    });
  });

  it("a stopped prepare resumes from the first chapter without items", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(
        rt,
        [
          { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 2 },
          { ord: 2, title: "Cloroplastos", startPage: 3, endPage: 4 },
        ],
        [{ page: 1 }, { page: 3 }],
      );
      const helperUrl = new URL("../../extensions/learning-os/helper-call.ts", import.meta.url).href;
      const helper = (await import(helperUrl)) as { requestHelperCancel(): void };
      let cancelled = false;
      stub.responder = (prompt) => {
        if (prompt.includes("Resolva o item de leitura")) {
          return { text: JSON.stringify({ answer: "clorofila" }) };
        }
        const block = /--- bloco (p\d+-\d+) \(página (\d+)\)/u.exec(prompt);
        const blockId = block?.[1] ?? "p1-1";
        if (!cancelled && prompt.includes("Cloroplastos")) {
          cancelled = true;
          helper.requestHelperCancel();
        }
        return {
          text: JSON.stringify({
            items: [
              {
                kind: "short",
                category: "reconhecer",
                prompt: `Qual pigmento capta a luz em ${blockId}?`,
                key: { kind: "short", answer: "clorofila" },
                citations: [{ blockId, quote: "A clorofila capta a luz" }],
              },
            ],
          }),
        };
      };

      await libraryCommand(commands).handler("prepare livro", stub.ctx);
      const firstChapterCount = rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" }).length;
      assert.ok(firstChapterCount > 0, "chapter 1 finished and is stored");
      assert.equal(
        rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 2, status: "active" }).length,
        0,
        "chapter 2 was stopped",
      );
      assert.match(stub.notifications.join("\n"), /Preparação interrompida/);

      const promptsBeforeResume = stub.prompts.length;
      stub.responder = (prompt) => {
        if (prompt.includes("Resolva o item de leitura")) {
          return { text: JSON.stringify({ answer: "clorofila" }) };
        }
        const block = /--- bloco (p\d+-\d+) \(página (\d+)\)/u.exec(prompt);
        const blockId = block?.[1] ?? "p3-1";
        return {
          text: JSON.stringify({
            items: [
              {
                kind: "short",
                category: "reconhecer",
                prompt: `Qual pigmento capta a luz em ${blockId}?`,
                key: { kind: "short", answer: "clorofila" },
                citations: [{ blockId, quote: "A clorofila capta a luz" }],
              },
            ],
          }),
        };
      };
      await libraryCommand(commands).handler("prepare livro", stub.ctx);

      const resumedPrompts = stub.prompts.slice(promptsBeforeResume);
      assert.ok(resumedPrompts.length > 0, "the resume made calls");
      assert.equal(
        resumedPrompts.some((prompt) => prompt.includes("p1-1")),
        false,
        "the chapter that already has items is not generated again",
      );
      assert.ok(resumedPrompts.some((prompt) => prompt.includes("p3-1")));
      assert.equal(
        rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" }).length,
        firstChapterCount,
      );
      assert.ok(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 2, status: "active" }).length > 0);
    });
  });

  it("the budget gate stops prepare like any generation", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(
        rt,
        [
          { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 2 },
          { ord: 2, title: "Cloroplastos", startPage: 3, endPage: 4 },
        ],
        [{ page: 1 }, { page: 3 }],
      );
      rt.store.setBudgetLimits({ sessionUsd: 0.01, monthUsd: 10 });
      rt.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: null,
        task: "other",
        provider: "stub",
        model: "reading",
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.01,
      });

      await libraryCommand(commands).handler("prepare livro", stub.ctx);

      assert.equal(stub.prompts.length, 0, "no model call starts after the budget is spent");
      assert.match(stub.notifications.join("\n"), /orçamento da sessão esgotado/);
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE, status: "active" }).length, 0);
      assert.ok(rt.store.listBudgetEvents().some((event) => event.kind === "refused"));
    });
  });
});
