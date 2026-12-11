/**
 * S-196 — a reading item may be about a figure of its chapter.
 *
 * `/library items` gives the generation prompt the chapter's figure list. An
 * item that names one of those figures as `promptFigure` is accepted and the
 * solver receives the image; a figure outside the chapter is discarded as
 * `invalid_figure`. While the source is hidden, only the item's own figure may
 * be exposed (invariant 3).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const READING_URL = new URL("../../extensions/learning-os/reading-generate.ts", import.meta.url).href;

interface ReadingModule {
  runReadingItems(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
  chapterFigureList(assets: readonly unknown[], chapter: unknown): { assetId: string; page: number }[];
  exposedFigureIds(sourceVisible: boolean, figures: readonly { assetId: string }[], promptFigure?: string): string[];
  promptFiguresFromReply(text: string): Map<string, string>;
}

const reading = (await import(READING_URL)) as ReadingModule;

const SOURCE = "livro";
const BLOCK_TEXT = "A clorofila capta a luz e a fotossíntese converte luz em energia química.";
const FIGURE = "livro-fig-1-p2";

interface Model {
  provider: string;
  id: string;
  api: string;
  name: string;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

interface Scripted {
  ctx: unknown;
  readonly prompts: string[];
  readonly notifications: string[];
  readonly requests: Record<string, unknown>[];
  responder: (prompt: string, call: number) => { text?: string; stopReason?: string };
}

function pricedModel(): Model {
  return {
    provider: "stub",
    id: "reading-model",
    api: "stub-reading",
    name: "Stub reading helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };
}

function scripted(model: Model): Scripted {
  const prompts: string[] = [];
  const notifications: string[] = [];
  const requests: Record<string, unknown>[] = [];
  let calls = 0;
  let responder: (prompt: string, call: number) => { text?: string; stopReason?: string } = () => ({
    text: '{"items":[]}',
  });

  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    signal: undefined,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify(message: string): void {
        notifications.push(message);
      },
      confirm: async () => true,
    },
    modelRegistry: {
      find(provider: string, id: string) {
        return provider === model.provider && id === model.id ? model : undefined;
      },
      async complete(_model: unknown, request: Record<string, unknown>) {
        requests.push(request);
        const prompt = (request["messages"] as { content: unknown }[])
          .map((message) => {
            if (typeof message.content === "string") return message.content;
            if (!Array.isArray(message.content)) return "";
            return message.content
              .map((block) =>
                typeof block === "object" && block !== null ? String((block as { text?: unknown }).text ?? "") : "",
              )
              .join("\n");
          })
          .join("\n");
        prompts.push(prompt);
        const reply = responder(prompt, calls);
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }],
          usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, cost: { total: 0.01 } },
          stopReason: reply.stopReason ?? "stop",
          timestamp: Date.now(),
        };
      },
    },
  };

  return {
    ctx,
    prompts,
    notifications,
    requests,
    get responder() {
      return responder;
    },
    set responder(next: (prompt: string, call: number) => { text?: string; stopReason?: string }) {
      responder = next;
    },
  };
}

interface Harness {
  rt: unknown;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  stub: Scripted;
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s196-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = scripted(pricedModel());
  const figuresDir = join(dir, "figures");

  const rt = {
    pi: {},
    paths: {
      dataDir: dir,
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir,
      catalogDir: join(dir, "catalog"),
      profileLocked: false,
    },
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Biologia Geral",
    pages: 40,
  });
  evidence.addBlocks(SOURCE, [
    { blockId: "p2-1", locator: "p. 2, §1", verbatim: BLOCK_TEXT, extractionConfidence: "high" },
  ]);
  evidence.setChapters(SOURCE, [{ ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" }]);
  evidence.addAsset({
    assetId: FIGURE,
    figureClass: "original_source_figure",
    file: `${SOURCE}/fig-1.png`,
    sha256: "sha256:fig-1",
    sourceId: SOURCE,
    locator: "p. 2",
  });
  mkdirSync(join(figuresDir, SOURCE), { recursive: true });
  writeFileSync(join(figuresDir, SOURCE, "fig-1.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  try {
    await run({ rt, store, evidence, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function itemReply(promptFigure: string): string {
  return JSON.stringify({
    items: [
      {
        kind: "short",
        category: "reconhecer",
        prompt: "Qual pigmento capta a luz na figura?",
        promptFigure,
        key: { kind: "short", answer: "clorofila" },
        citations: [{ blockId: "p2-1", quote: "A clorofila capta a luz" }],
      },
    ],
  });
}

function solved(answer: string): string {
  return JSON.stringify({ answer });
}

function isSolvePrompt(prompt: string): boolean {
  return prompt.includes("Resolva o item de leitura");
}

let dataDir = "";

before(() => {
  dataDir = mkdtempSync(join(tmpdir(), "learning-os-s196-data-"));
  process.env["LEARNING_OS_DATA_DIR"] = dataDir;
});

after(() => {
  delete process.env["LEARNING_OS_DATA_DIR"];
  rmSync(dataDir, { recursive: true, force: true });
});

describe("S-196 — reading items cite figures", () => {
  it("an item may cite a chapter figure as promptFigure", async () => {
    await withHarness(async (harness) => {
      const { stub, evidence } = harness;
      stub.responder = (prompt) =>
        isSolvePrompt(prompt) ? { text: solved("clorofila") } : { text: itemReply(FIGURE) };

      await reading.runReadingItems(harness.rt, stub.ctx, [SOURCE, "--chapter", "1", "--n", "1"]);

      const notice = stub.notifications.join("\n");
      assert.match(notice, /1 item\(ns\) mantido/);
      assert.doesNotMatch(notice, /invalid_figure/);
      assert.match(stub.prompts[0] ?? "", new RegExp(FIGURE), "the generation prompt lists the chapter figure");
      assert.equal(evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).length, 1);

      const solve = stub.requests.find((_request, index) => isSolvePrompt(stub.prompts[index] ?? ""));
      const messages = solve?.["messages"];
      const content = Array.isArray(messages) ? (messages as { content: unknown }[])[0]?.content : undefined;
      assert.ok(Array.isArray(content), "the solver receives a content array");
      assert.ok(
        content?.some(
          (block) => typeof block === "object" && block !== null && (block as { type?: unknown }).type === "image",
        ),
        "the solver receives the figure as one image",
      );
      assert.equal(
        reading.promptFiguresFromReply(itemReply(FIGURE)).get("qual pigmento capta a luz na figura?"),
        FIGURE,
      );
    });
  });

  it("an item citing a figure outside the chapter is discarded as invalid_figure", async () => {
    await withHarness(async (harness) => {
      const { stub, evidence } = harness;
      stub.responder = () => ({ text: itemReply("figura-de-outro-capitulo") });

      await reading.runReadingItems(harness.rt, stub.ctx, [SOURCE, "--chapter", "1", "--n", "1"]);

      const notice = stub.notifications.join("\n");
      assert.match(notice, /invalid_figure/);
      assert.match(notice, /figura-de-outro-capitulo/);
      assert.equal(evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).length, 0);
    });
  });

  it("while the source is hidden only the promptFigure is exposed", () => {
    const figures = [{ assetId: FIGURE }, { assetId: "outra-figura" }];

    assert.deepEqual(reading.exposedFigureIds(false, figures, FIGURE), [FIGURE]);
    assert.deepEqual(reading.exposedFigureIds(false, figures, undefined), []);
    assert.deepEqual(reading.exposedFigureIds(true, figures, FIGURE), [FIGURE, "outra-figura"]);
  });
});
