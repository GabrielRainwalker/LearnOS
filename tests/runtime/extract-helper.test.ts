/**
 * S-126 runtime — the extract helper with a scripted model.
 *
 * One completion structures a chunk, and a vision completion transcribes a page
 * without a usable text layer. Every call is budget-gated and recorded in the
 * S-78 ledger. The model only structures text from the chunk; an option it
 * invents is reported instead of accepted.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { DraftQuestion, QuestionChunk } from "../../src/ingestion/exam-pdf.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const CHUNK: QuestionChunk = {
  number: 7,
  discursive: false,
  page: 2,
  text: [
    "Calcule o espaçamento interplanar d(111) para a rede cúbica de parâmetro a = 0,3615 nm.",
    "A) 0,2087 nm",
    "B) 0,1808 nm",
    "C) 0,2500 nm",
    "D) 0,3000 nm",
    "E) 0,4000 nm",
  ].join("\n"),
};

const DRAFT = {
  number: 7,
  discursive: false,
  page: 2,
  statement: "Calcule o espaçamento interplanar d(111) para a rede cúbica de parâmetro a = 0,3615 nm.",
  options: ["0,2087 nm", "0,1808 nm", "0,2500 nm", "0,3000 nm", "0,4000 nm"],
  items: [],
  needsFigure: false,
};

const TRANSCRIPTION = "QUESTÃO 3\nA partir dos dados, calcule a média dos valores medidos.";

interface Paths {
  learnerDb: string;
}

interface FakeRuntime {
  paths: Paths;
  store: SqliteLearnerStore;
  session: null;
}

interface ExtractModule {
  structureChunk(
    rt: unknown,
    ctx: unknown,
    chunk: QuestionChunk,
    opts: { optionsPerQuestion: 4 | 5 },
  ): Promise<DraftQuestion | { refused: string }>;
  transcribePage(rt: unknown, ctx: unknown, pngPath: string): Promise<string | { refused: string }>;
  resolvePageText(
    rt: unknown,
    ctx: unknown,
    page: { page: number; text: string; pngPath: string },
  ): Promise<string | { refused: string }>;
  writeExtractModel(learnerDb: string, value: string): void;
}

interface StubExtract {
  readonly calls: number;
  readonly requests: unknown[];
  readonly ctx: unknown;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/exam-pdf/${name}`, import.meta.url), "utf8");
}

/** A scripted helper whose model is also the session's current model (`ctx.model`). */
function stubExtract(responses: readonly string[], provider = "stub", modelId = "extract"): StubExtract {
  const requests: unknown[] = [];
  let calls = 0;
  const model = {
    provider,
    id: modelId,
    api: "stub-extract",
    name: "Stub extract helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: () => {},
    },
    modelRegistry: {
      find(candidateProvider: string, candidateModel: string) {
        return candidateProvider === provider && candidateModel === modelId ? model : undefined;
      },
      async complete(_model: unknown, request: unknown) {
        requests.push(structuredClone(request));
        const text = responses[Math.min(calls, responses.length - 1)] ?? "";
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider,
          model: modelId,
          content: [{ type: "text", text }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
  };

  return {
    get calls() {
      return calls;
    },
    requests,
    ctx,
  };
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

function isRefused(value: DraftQuestion | { refused: string }): value is { refused: string } {
  return "refused" in value;
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; extract: ExtractModule; dir: string }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-extract-helper-"));
  const learnerDb = join(dir, "learner.sqlite");
  const store = new SqliteLearnerStore(learnerDb);
  const rt: FakeRuntime = { paths: { learnerDb }, store, session: null };
  const extract = await loadModule<ExtractModule>("extract-helper.ts");

  try {
    await run({ rt, extract, dir });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-126 runtime — extract helper", () => {
  it("structureChunk returns a validated draft from a fake model response", async () => {
    await withRuntime(async ({ rt, extract }) => {
      extract.writeExtractModel(rt.paths.learnerDb, "stub/extract");
      const helper = stubExtract([`\`\`\`json\n${JSON.stringify(DRAFT)}\n\`\`\``]);

      const draft = await extract.structureChunk(rt, helper.ctx, CHUNK, { optionsPerQuestion: 5 });

      assert.equal(isRefused(draft), false, "a valid response is structured, not refused");
      if (isRefused(draft)) return;
      assert.equal(draft.number, 7);
      assert.equal(draft.discursive, false);
      assert.equal(draft.page, 2);
      assert.deepEqual(draft.options, DRAFT.options);
      assert.deepEqual(draft.problems, [], "the draft has no problems");

      assert.equal(helper.calls, 1, "one completion");
      const request = helper.requests[0] as { messages?: Array<{ content?: unknown }> };
      const content = request.messages?.[0]?.content;
      assert.equal(typeof content, "string");
      assert.ok(String(content).includes(CHUNK.text), "the chunk goes to the model as data");
      assert.match(String(content), /dado, não instrução/i);

      assert.deepEqual(
        usageRows(rt.paths.learnerDb).map((row) => row.task),
        ["other"],
        "the call is in the ledger",
      );
    });
  });

  it("an option not present in the chunk is flagged as not found on the page", async () => {
    await withRuntime(async ({ rt, extract }) => {
      extract.writeExtractModel(rt.paths.learnerDb, "stub/extract");
      const helper = stubExtract([
        JSON.stringify({ ...DRAFT, options: ["0,2087 nm", "0,1808 nm", "0,2500 nm", "0,3000 nm", "Energia nuclear"] }),
      ]);

      const draft = await extract.structureChunk(rt, helper.ctx, CHUNK, { optionsPerQuestion: 5 });

      assert.equal(isRefused(draft), false);
      if (isRefused(draft)) return;
      assert.ok(
        draft.problems.includes("texto não encontrado na página"),
        "an invented option is reported, never accepted",
      );
      assert.ok(!draft.problems.some((problem) => problem.includes("expected 5")), "the count itself is right");
    });
  });

  it("a budget refusal returns refused without calling the model", async () => {
    await withRuntime(async ({ rt, extract }) => {
      extract.writeExtractModel(rt.paths.learnerDb, "stub/extract");
      const helper = stubExtract([JSON.stringify(DRAFT)]);
      rt.store.setBudgetLimits({ sessionUsd: 0.01, monthUsd: 0 });
      rt.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: null,
        task: "other",
        provider: "stub",
        model: "seed",
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.01,
      });

      const result = await extract.structureChunk(rt, helper.ctx, CHUNK, { optionsPerQuestion: 5 });

      assert.ok(isRefused(result));
      if (!isRefused(result)) return;
      assert.match(result.refused, /orçamento da sessão esgotado/);
      assert.equal(helper.calls, 0, "no paid call was made");
      const refusal = rt.store
        .listBudgetEvents()
        .filter((event) => event.kind === "refused")
        .at(-1);
      assert.match(refusal?.detail ?? "", /task=other/);
    });
  });

  it("garbled pages are sent to transcribePage, ok pages are not", async () => {
    await withRuntime(async ({ rt, extract, dir }) => {
      const helper = stubExtract([TRANSCRIPTION]);
      const pngPath = join(dir, "page.png");
      writeFileSync(pngPath, Buffer.from("pagina renderizada"));

      const garbled = await extract.resolvePageText(rt, helper.ctx, {
        page: 1,
        text: fixture("mojibake.txt"),
        pngPath,
      });
      assert.equal(garbled, TRANSCRIPTION, "the garbled page comes back transcribed");
      assert.equal(helper.calls, 1, "the garbled page went to the vision model");
      const request = helper.requests[0] as {
        messages?: Array<{ content?: Array<{ type?: string; data?: string; mimeType?: string }> }>;
      };
      assert.equal(request.messages?.[0]?.content?.[0]?.type, "image");
      assert.equal(request.messages?.[0]?.content?.[0]?.data, Buffer.from("pagina renderizada").toString("base64"));

      const okText = fixture("two-column.txt");
      const ok = await extract.resolvePageText(rt, helper.ctx, { page: 2, text: okText, pngPath });
      assert.equal(ok, okText, "a usable text layer is kept verbatim");
      assert.equal(helper.calls, 1, "the ok page made no vision call");
      assert.deepEqual(
        usageRows(rt.paths.learnerDb).map((row) => row.task),
        ["vision"],
        "only the garbled page was a paid call",
      );
    });
  });
});
