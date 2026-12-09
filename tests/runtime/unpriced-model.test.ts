/**
 * S-182 — an unpriced model is never silently free.
 *
 * The reading command is the path that produced the 2026-12-09 report: two
 * helper calls on `moonshot/kimi-k3`, US$ 0,00 shown, while the provider billed
 * them. Without price metadata the ledger keeps the tokens and stores
 * `costUsd: null`; the command warns once per session and refuses `--max-usd`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

/**
 * Pi is optional in this workspace, so the extension is loaded through a
 * computed URL: the test never needs Pi's types, only the module at runtime
 * (its Pi imports are type-only and erased).
 */
const READING_GENERATE_URL = new URL("../../extensions/learning-os/reading-generate.ts", import.meta.url).href;

interface ReadingGenerateModule {
  runReadingItems(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
}

async function loadReadingGenerate(): Promise<ReadingGenerateModule> {
  return (await import(READING_GENERATE_URL)) as ReadingGenerateModule;
}

const { runReadingItems } = await loadReadingGenerate();

const SOURCE = "callister-4-5";
const BLOCK_TEXT = "A clorofila capta a luz e a fotossíntese converte luz em energia química.";

interface StubUi {
  setStatus(): void;
  setWidget(): void;
  notify(message: string, level?: string): void;
  confirm(): Promise<boolean>;
}

interface StubContext {
  hasUI: boolean;
  cwd: string;
  model: { provider: string; id: string; api: string; name: string };
  ui: StubUi;
  modelRegistry: {
    find(provider: string, id: string): unknown;
    complete(model: unknown, request: { messages: readonly { content: unknown }[] }): Promise<unknown>;
  };
}

interface StubModel {
  ctx: StubContext;
  readonly prompts: string[];
  readonly notifications: string[];
  setGeneration(response: string): void;
  setSolutions(responses: readonly string[]): void;
}

/** A model with no `cost` metadata, as Moonshot was in the real run. */
function unpricedStub(): StubModel {
  let generation = '{"items":[]}';
  let solutions: string[] = [];
  let solutionIndex = 0;
  const prompts: string[] = [];
  const notifications: string[] = [];

  const model = {
    provider: "moonshot",
    id: "kimi-k3",
    api: "stub-unpriced",
    name: "Kimi K3 sem preço",
  };

  const ctx: StubContext = {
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
    setGeneration(response: string): void {
      generation = response;
    },
    setSolutions(responses: readonly string[]): void {
      solutions = [...responses];
      solutionIndex = 0;
    },
  };
}

interface HarnessRuntime {
  evidence: SqliteEvidenceStore;
  store: SqliteLearnerStore;
}

interface Harness {
  rt: HarnessRuntime;
  store: SqliteLearnerStore;
  stub: StubModel;
}

function generated(items: readonly unknown[]): string {
  return JSON.stringify({ items });
}

function solved(answer: string): string {
  return JSON.stringify({ answer });
}

function shortItem(prompt: string, answer: string): unknown {
  return {
    kind: "short",
    category: "reconhecer",
    prompt,
    key: { kind: "short", answer },
    citations: [{ blockId: "p1-1", quote: "A clorofila capta a luz" }],
  };
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-unpriced-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = unpricedStub();

  const rt = {
    pi: {},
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
  } as unknown as HarnessRuntime;

  evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:callister",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Callister",
    pages: 30,
  });
  evidence.addBlocks(SOURCE, [
    { blockId: "p1-1", locator: "p. 1, §1", verbatim: BLOCK_TEXT, extractionConfidence: "high" },
  ]);
  evidence.setChapters(SOURCE, [{ ord: 1, title: "Imperfeições", startPage: 1, endPage: 10, origin: "manual" }]);

  try {
    await run({ rt, store, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function runItems(harness: Harness, extra: readonly string[]): Promise<void> {
  return runReadingItems(harness.rt, harness.stub.ctx, ["callister-4-5", "--chapter", "1", ...extra]);
}

describe("S-182 — unpriced models", () => {
  it("an unpriced model records null cost and warns once per session", async () => {
    await withHarness(async ({ rt, store, stub }) => {
      stub.setGeneration(
        generated([
          shortItem("Qual pigmento capta a luz?", "clorofila"),
          shortItem("Que processo converte luz em energia química?", "fotossíntese"),
        ]),
      );
      stub.setSolutions([solved("clorofila"), solved("fotossíntese")]);

      await runItems({ rt, store, stub }, ["--n", "2"]);
      const first = store.usageTotals({}, "UTC");
      assert.equal(first.requests, 3, "one generation call and one solve per item");
      assert.equal(first.costUsd, 0, "no priced call was made");
      assert.equal(first.unpricedRequests, 3, "every row carries tokens with costUsd: null");

      const warnings = stub.notifications.filter((message) => message.includes("não tem preço configurado"));
      assert.equal(warnings.length, 1, "the session warns once about the model");
      assert.match(warnings[0] ?? "", /modelo moonshot\/kimi-k3/);
      assert.match(warnings[0] ?? "", /orçamento não está contando o gasto/);
      assert.doesNotMatch(stub.notifications.join("\n"), /US\$ 0,00/, "the report is not a silent zero");

      // A second run in the same session does not repeat the warning.
      await runItems({ rt, store, stub }, ["--n", "2"]);
      assert.equal(
        stub.notifications.filter((message) => message.includes("não tem preço configurado")).length,
        1,
        "the warning is per session and model, not per call",
      );
    });
  });

  it("--max-usd refuses an unpriced model", async () => {
    await withHarness(async ({ rt, store, stub }) => {
      stub.setGeneration(generated([shortItem("Qual pigmento capta a luz?", "clorofila")]));
      stub.setSolutions([solved("clorofila")]);

      await runItems({ rt, store, stub }, ["--n", "1", "--max-usd", "1"]);

      assert.equal(stub.prompts.length, 0, "the command refuses before any paid call");
      assert.equal(store.usageTotals({}, "UTC").requests, 0);
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).length, 0);

      const notice = stub.notifications.at(-1) ?? "";
      assert.match(notice, /não tem preço configurado/);
      assert.match(notice, /--max-usd não pode ser aplicado/);
    });
  });
});
