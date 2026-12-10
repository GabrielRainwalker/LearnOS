/**
 * S-195 — a failed model call says why.
 *
 * Pi's `complete()` returns the failure as a message, not as a rejected
 * promise. These tests drive the real `/library items` command with a scripted
 * model and prove that an error, a cut, an empty answer and invalid JSON are
 * told apart instead of all becoming "resposta ilegível do helper".
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const HELPER_URL = new URL("../../extensions/learning-os/helper-call.ts", import.meta.url).href;
const READING_URL = new URL("../../extensions/learning-os/reading-generate.ts", import.meta.url).href;

interface HelperModule {
  messageOutcome(message: unknown): { kind: string; text?: string; reason?: string };
  answerExcerpt(text: string, limit?: number): string;
}

interface ReadingModule {
  runReadingItems(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
}

const helper = (await import(HELPER_URL)) as HelperModule;
const reading = (await import(READING_URL)) as ReadingModule;

const SOURCE = "livro";
const BLOCK_TEXT = "A clorofila capta a luz e a fotossíntese converte luz em energia química.";

interface Reply {
  text?: string;
  stopReason?: string;
  errorMessage?: string;
}

interface Scripted {
  ctx: unknown;
  readonly prompts: string[];
  readonly notifications: string[];
  readonly requests: Record<string, unknown>[];
  readonly statuses: (string | undefined)[];
  readonly calls: number;
  responder: (prompt: string, call: number) => Reply | Promise<Reply>;
}

interface Model {
  provider: string;
  id: string;
  api: string;
  name: string;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

function scripted(model: Model): Scripted {
  let responder: (prompt: string, call: number) => Reply | Promise<Reply> = () => ({ text: '{"items":[]}' });
  const prompts: string[] = [];
  const notifications: string[] = [];
  const requests: Record<string, unknown>[] = [];
  const statuses: (string | undefined)[] = [];
  let calls = 0;

  const ctx = {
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
      confirm: async () => true,
    },
    modelRegistry: {
      find(provider: string, id: string) {
        return provider === model.provider && id === model.id ? model : undefined;
      },
      async complete(_model: unknown, request: Record<string, unknown>) {
        requests.push(request);
        const prompt = (request["messages"] as { content: unknown }[])
          .map((message) => (typeof message.content === "string" ? message.content : ""))
          .join("\n");
        prompts.push(prompt);
        const reply = await responder(prompt, calls);
        calls += 1;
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
            ...(hasPrice(model) ? { cost: { total: 0.01 } } : {}),
          },
          stopReason: reply.stopReason ?? "stop",
          ...(reply.errorMessage === undefined ? {} : { errorMessage: reply.errorMessage }),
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
    statuses,
    get calls() {
      return calls;
    },
    get responder() {
      return responder;
    },
    set responder(next: (prompt: string, call: number) => Reply | Promise<Reply>) {
      responder = next;
    },
  };
}

function hasPrice(model: Model): boolean {
  return model.cost !== undefined;
}

interface Harness {
  rt: unknown;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  stub: Scripted;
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

async function withHarness(run: (harness: Harness) => Promise<void>, model = pricedModel()): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s195-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = scripted(model);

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
    { blockId: "p1-1", locator: "p. 1, §1", verbatim: BLOCK_TEXT, extractionConfidence: "high" },
  ]);
  evidence.setChapters(SOURCE, [{ ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" }]);

  try {
    await run({ rt, store, evidence, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function runItems(harness: Harness, extra: readonly string[] = []): Promise<void> {
  return reading.runReadingItems(harness.rt, harness.stub.ctx, [SOURCE, "--chapter", "1", ...extra]);
}

function validItem(): string {
  return JSON.stringify({
    items: [
      {
        kind: "short",
        category: "reconhecer",
        prompt: "Qual pigmento capta a luz?",
        key: { kind: "short", answer: "clorofila" },
        citations: [{ blockId: "p1-1", quote: "A clorofila capta a luz" }],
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

function planSlots(prompt: string): number {
  return [...prompt.matchAll(/^\d+\. categoria/gmu)].length;
}

let dataDir = "";

before(() => {
  dataDir = mkdtempSync(join(tmpdir(), "learning-os-s195-data-"));
  process.env["LEARNING_OS_DATA_DIR"] = dataDir;
});

after(() => {
  delete process.env["LEARNING_OS_DATA_DIR"];
  rmSync(dataDir, { recursive: true, force: true });
});

describe("S-195 — a failed model call says why", () => {
  it("a provider error becomes a refusal with the provider message and nothing is counted as invalid", async () => {
    await withHarness(async (harness) => {
      const { stub } = harness;
      stub.responder = () => ({
        stopReason: "error",
        errorMessage: "429 Too Many Requests: quota exceeded for this model",
      });

      await runItems(harness, ["--n", "1"]);

      const notice = stub.notifications.join("\n");
      assert.match(notice, /a chamada ao modelo falhou: 429 Too Many Requests/);
      assert.doesNotMatch(notice, /resposta ilegível do helper/);
      assert.doesNotMatch(notice, /invalid: 1/);
    });
  });

  it("an api key inside the error message is masked", () => {
    const outcome = helper.messageOutcome({
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: "401 unauthorized for sk-live-abc123XYZ and Bearer token-value-987",
    });

    assert.equal(outcome.kind, "refused");
    const reason = outcome.reason ?? "";
    assert.match(reason, /a chamada ao modelo falhou: 401 unauthorized/);
    assert.doesNotMatch(reason, /sk-live-abc123XYZ/);
    assert.doesNotMatch(reason, /token-value-987/);
    assert.match(reason, /sk-\*\*\*/);
    assert.match(reason, /Bearer \*\*\*/);
  });

  it("a cut generation is retried once with more tokens and fewer items", async () => {
    await withHarness(async (harness) => {
      const { stub, evidence } = harness;
      let generation = 0;
      stub.responder = (prompt) => {
        if (isSolvePrompt(prompt)) return { text: solved("clorofila") };
        generation += 1;
        if (generation === 1) return { text: '{"items":[', stopReason: "length" };
        return { text: validItem() };
      };

      await runItems(harness, ["--n", "2"]);

      const generationRequests = stub.requests.filter((_request, index) => !isSolvePrompt(stub.prompts[index] ?? ""));
      assert.equal(generationRequests.length, 2, "one cut call and one retry");
      assert.equal(generationRequests[0]?.["maxTokens"], 2_048);
      assert.equal(generationRequests[1]?.["maxTokens"], 4_096);
      assert.ok(planSlots(stub.prompts[0] ?? "") > planSlots(stub.prompts[1] ?? ""), "the retry asks for fewer items");
      assert.equal(evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).length, 1);
    });
  });

  it("a cut that persists refuses with the token-limit message", async () => {
    await withHarness(async (harness) => {
      const { stub } = harness;
      stub.responder = () => ({ text: '{"items":[', stopReason: "length" });

      await runItems(harness, ["--n", "2"]);

      const notice = stub.notifications.join("\n");
      assert.match(
        notice,
        /a resposta do modelo foi cortada \(limite de tokens\); tente --n menor ou um capítulo menor/,
      );
      assert.doesNotMatch(notice, /resposta ilegível do helper/);
    });
  });

  it("an empty answer refuses with o modelo respondeu vazio", async () => {
    await withHarness(async (harness) => {
      const { stub } = harness;
      stub.responder = () => ({ text: "", stopReason: "stop" });

      await runItems(harness);

      const notice = stub.notifications.join("\n");
      assert.match(notice, /o modelo respondeu vazio/);
      assert.doesNotMatch(notice, /resposta ilegível do helper/);
    });
  });

  it("invalid JSON reports the first 120 chars of the answer", async () => {
    await withHarness(async (harness) => {
      const { stub } = harness;
      const answer = `isto não é JSON ${"x".repeat(200)}`;
      stub.responder = () => ({ text: answer, stopReason: "stop" });

      await runItems(harness);

      const notice = stub.notifications.join("\n");
      assert.match(notice, /invalid: 1/);
      assert.match(notice, /resposta: isto não é JSON/);
      assert.match(
        notice,
        new RegExp(`resposta: ${helper.answerExcerpt(answer).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`),
      );
      assert.ok(helper.answerExcerpt(answer).length <= 121);
    });
  });

  it("an unpriced model reports custo desconhecido, not US$ 0,00, with the model id", async () => {
    const model: Model = { ...pricedModel(), id: "sem-preco" };
    delete model.cost;
    await withHarness(async (harness) => {
      const { stub } = harness;
      stub.responder = (prompt) => {
        if (isSolvePrompt(prompt)) return { text: solved("clorofila") };
        return { text: validItem() };
      };

      await runItems(harness, ["--n", "1"]);

      const notice = stub.notifications.at(-1) ?? "";
      assert.match(notice, /custo desconhecido \(modelo sem preço em models\.json\)/);
      assert.match(notice, /modelo stub\/sem-preco/);
      assert.doesNotMatch(notice, /US\$ 0,00/);
    }, model);
  });

  it("a chapter larger than 60% of the context window is generated in page windows", async () => {
    await withHarness(
      async (harness) => {
        const { rt, stub, evidence } = harness;
        evidence.addBlocks(
          SOURCE,
          Array.from({ length: 39 }, (_value, index) => ({
            blockId: `p${index + 2}-1`,
            locator: `p. ${index + 2}, §1`,
            verbatim: `${BLOCK_TEXT} ${"texto ".repeat(80)}${index + 2}`,
            extractionConfidence: "high" as const,
          })),
        );
        evidence.setChapters(SOURCE, [
          { ord: 1, title: "Capítulo longo", startPage: 1, endPage: 40, origin: "manual" },
        ]);
        stub.responder = (prompt) => {
          if (isSolvePrompt(prompt)) return { text: solved("clorofila") };
          return { text: '{"items":[]}' };
        };

        await reading.runReadingItems(rt, stub.ctx, [SOURCE, "--chapter", "1", "--n", "3"]);

        const generationPrompts = stub.prompts.filter((prompt) => !isSolvePrompt(prompt));
        assert.equal(generationPrompts.length, 3, "40 pages become three windows of at most 15 pages");
        assert.match(stub.notifications.join("\n"), /em 3 partes/);
        assert.ok(
          stub.statuses.some((status) => typeof status === "string" && status.includes("parte 2 de 3")),
          "the progress line names the part",
        );
        assert.doesNotMatch(generationPrompts[0] ?? "", /página 16/, "the first window stops at page 15");
        assert.match(generationPrompts[1] ?? "", /página 16/, "the second window starts at page 16");
      },
      { ...pricedModel(), contextWindow: 2_000 },
    );
  });
});
