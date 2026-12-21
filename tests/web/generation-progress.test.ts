/**
 * S-195 — the web shows that a generation is running.
 *
 * The library area reads the S-181 status line (its source and chapter are part
 * of the label) and turns the clicked button into a disabled "gerando…" with a
 * progress card. The command refuses a second generation of the same chapter
 * before any paid call.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    hidden: false,
    disabled: false,
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

interface LibraryModule {
  renderLibrary(
    view: Record<string, unknown>,
    body: FakeNode,
    onCommand: (command: string) => void,
    options?: { status?: string; onCancel?: () => void },
  ): void;
  generationProgressText(status: string): string | null;
}

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const READING_URL = new URL("../../extensions/learning-os/reading-generate.ts", import.meta.url).href;

let library: LibraryModule;

function installGlobals(): void {
  const globals = globalThis as unknown as { document: unknown; window: unknown };
  globals.document = { createElement: (tag: string) => fakeNode(tag) };
  globals.window = { location: { hash: "#/biblioteca" } };
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function view(): Record<string, unknown> {
  return {
    area: "library",
    closed: false,
    disciplines: [],
    sources: [
      {
        sourceId: "livro-a",
        title: "Mecânica",
        discipline: null,
        chapters: [
          {
            ord: 1,
            title: "Capítulo 1",
            startPage: 1,
            endPage: 20,
            itemCount: 0,
            targetCount: 0,
            targetId: null,
            met: 0,
          },
        ],
        itemCount: 0,
        progress: { met: 0, total: 0 },
        actions: [],
      },
    ],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
  };
}

interface Reply {
  text?: string;
  stopReason?: string;
  errorMessage?: string;
}

interface Stub {
  ctx: unknown;
  notifications: string[];
  prompts: string[];
  responder: (prompt: string) => Reply | Promise<Reply>;
}

function stubModel(): Stub {
  const notifications: string[] = [];
  const prompts: string[] = [];
  let responder: (prompt: string) => Reply | Promise<Reply> = () => ({ text: '{"items":[]}' });
  const model = {
    provider: "stub",
    id: "gpt-test",
    api: "stub-reading",
    name: "Stub",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };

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
        const prompt = (request["messages"] as { content: unknown }[])
          .map((message) => (typeof message.content === "string" ? message.content : ""))
          .join("\n");
        prompts.push(prompt);
        const reply = await responder(prompt);
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }],
          usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.01 } },
          stopReason: reply.stopReason ?? "stop",
          ...(reply.errorMessage === undefined ? {} : { errorMessage: reply.errorMessage }),
          timestamp: Date.now(),
        };
      },
    },
  };

  return {
    ctx,
    notifications,
    prompts,
    get responder() {
      return responder;
    },
    set responder(next: (prompt: string) => Reply | Promise<Reply>) {
      responder = next;
    },
  };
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

interface Harness {
  rt: unknown;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  stub: Stub;
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s195-web-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = stubModel();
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
    sourceId: "livro-a",
    hash: "sha256:livro-a",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Mecânica",
    pages: 20,
  });
  evidence.addBlocks("livro-a", [
    {
      blockId: "p1-1",
      locator: "p. 1, §1",
      verbatim: "A clorofila capta a luz e a fotossíntese converte luz em energia química.",
      extractionConfidence: "high",
    },
  ]);
  evidence.setChapters("livro-a", [{ ord: 1, title: "Capítulo 1", startPage: 1, endPage: 20, origin: "manual" }]);

  try {
    await run({ rt, store, evidence, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

let dataDir = "";

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "learning-os-s195-web-data-"));
  process.env["LEARNING_OS_DATA_DIR"] = dataDir;
  installGlobals();
  library = (await import(LIBRARY_URL)) as LibraryModule;
});

after(() => {
  delete process.env["LEARNING_OS_DATA_DIR"];
  rmSync(dataDir, { recursive: true, force: true });
});

describe("S-195 — generation progress in the web", () => {
  it("a running generation disables its button and shows call n of m with an estimate", () => {
    const body = fakeNode("div");
    const commands: string[] = [];
    let cancelled = 0;
    const status = "gerando itens · livro-a capítulo 1 · chamada 2 de ~5 · 0:12";

    library.renderLibrary(view(), body, (command) => commands.push(command), {
      status,
      onCancel: () => {
        cancelled += 1;
      },
    });

    const busy = allNodes(body).find((node) => node.tag === "button" && node.textContent === "gerando…");
    assert.ok(busy !== undefined, "the chapter button becomes gerando…");
    assert.equal(busy.disabled, true, "the busy button is disabled");
    assert.equal(
      allNodes(body).some((node) => node.tag === "button" && node.textContent === "Gerar perguntas"),
      false,
      "the usual button is gone while it runs",
    );

    const text = textOf(body);
    assert.match(text, /chamada 2 de ~5/);
    assert.match(text, /0:12/);
    assert.match(text, /~?\d+ min restantes/);
    assert.equal(library.generationProgressText(status), "chamada 2 de ~5 · 0:12 · ~1 min restantes");

    const cancel = allNodes(body).find((node) => node.tag === "button" && node.textContent === "cancelar");
    assert.ok(cancel !== undefined, "the card offers cancelar");
    cancel.dispatch("click");
    assert.equal(cancelled, 1, "cancel uses the S-181 cancel");
    assert.deepEqual(commands, [], "the card sends no command of its own");
  });

  it("a second generation of the same chapter is refused while one runs", async () => {
    await withHarness(async ({ rt, stub }) => {
      const gate: { release?: (reply: Reply) => void } = {};
      const started = new Promise<void>((resolve) => {
        stub.responder = (prompt) => {
          if (prompt.includes("Resolva o item de leitura")) return { text: JSON.stringify({ answer: "clorofila" }) };
          resolve();
          return new Promise<Reply>((done) => {
            gate.release = done;
          });
        };
      });
      const reading = (await import(READING_URL)) as {
        runReadingItems(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
      };

      const first = reading.runReadingItems(rt, stub.ctx, ["livro-a", "--chapter", "1", "--n", "1"]);
      await started;
      await reading.runReadingItems(rt, stub.ctx, ["livro-a", "--chapter", "1", "--n", "1"]);

      assert.equal(
        stub.notifications.some((message) =>
          message.includes("Já estou gerando perguntas do capítulo 1; aguarde ou cancele"),
        ),
        true,
      );
      assert.equal(stub.prompts.length, 1, "the second call never reaches the model");

      assert.ok(gate.release !== undefined);
      gate.release({ text: '{"items":[]}' });
      await first;
    });
  });

  it("the report names the model actually called", async () => {
    await withHarness(async ({ rt, stub }) => {
      stub.responder = (prompt) => {
        if (prompt.includes("Resolva o item de leitura")) return { text: JSON.stringify({ answer: "clorofila" }) };
        return { text: validItem() };
      };
      const reading = (await import(READING_URL)) as {
        runReadingItems(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
      };

      await reading.runReadingItems(rt, stub.ctx, ["livro-a", "--chapter", "1", "--n", "1"]);

      const report = stub.notifications.at(-1) ?? "";
      assert.match(report, /modelo stub\/gpt-test/);
    });
  });
});
