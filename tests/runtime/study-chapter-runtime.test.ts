/**
 * S-140 runtime — `/study <fonte> --chapter n`.
 *
 * The command, the catalog overlay and the SQLite stores are real; Pi is a
 * small fake that records commands and tools. The chapter targets are the ones
 * S-139 builds, so the test binds exactly the ids the generator writes.
 *
 * The chapter only narrows what `source_read` returns while the source is open;
 * the phase still decides visibility (invariant 3).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import type { Chapter } from "../../src/ingestion/chapters.ts";
import { chapterTargets, type GeneratedItem } from "../../src/ingestion/reading-items.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { READING_ID } from "../../src/packs/reading/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SOURCE = "livro";
const SOURCE_TITLE = "Biologia Geral";
const BLOCK_CHAPTER = "A clorofila capta a luz e converte energia.";
const BLOCK_LATER = "A membrana do cloroplasto organiza as reações.";
const BLOCK_OTHER_CHAPTER = "A glicose é produzida no ciclo de Calvin.";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface ToolDefinition {
  name: string;
  execute(
    id: string,
    params: Record<string, string>,
  ): Promise<{
    content: { type: string; text?: string }[];
    details?: unknown;
  }>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    registerTool(definition: ToolDefinition): void;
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
  session: { harness: { snapshot(): ExerciseState; closeSource(): void }; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface StubContext {
  ctx: unknown;
  readonly notifications: string[];
  readonly sent: string[];
}

function stubContext(): StubContext {
  const notifications: string[] = [];
  const sent: string[] = [];
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async () => true,
    },
  };
  return { ctx, notifications, sent };
}

async function loadModule(path: string): Promise<{ register(rt: unknown): void }> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as { register(rt: unknown): void };
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    tools: Map<string, ToolDefinition>;
    stub: StubContext;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s140-"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const stub = stubContext();
  const commands = new Map<string, CommandDefinition>();
  const tools = new Map<string, ToolDefinition>();

  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      registerTool(definition) {
        tools.set(definition.name, definition);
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

  await (await loadModule("commands/study.ts")).register(rt);
  await (await loadModule("tools/source-read.ts")).register(rt);

  try {
    await run({ rt, commands, tools, stub });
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

function tool(tools: Map<string, ToolDefinition>, name: string): ToolDefinition {
  const definition = tools.get(name);
  assert.ok(definition, `${name} is registered`);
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
    { blockId: "p1-1", locator: "p. 1, §1", verbatim: BLOCK_OTHER_CHAPTER, extractionConfidence: "high" },
    { blockId: "p11-1", locator: "p. 11, §1", verbatim: BLOCK_CHAPTER, extractionConfidence: "high" },
    { blockId: "p19-1", locator: "p. 19, §1", verbatim: BLOCK_LATER, extractionConfidence: "high" },
  ]);
  rt.evidence.setChapters(SOURCE, [
    { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" },
    { ord: 2, title: "Cloroplastos", startPage: 11, endPage: 20, origin: "manual" },
  ]);
}

function chapter(ord: number, title: string, startPage: number, endPage: number): Chapter {
  return { ord, title, startPage, endPage, origin: "manual" };
}

function keptItem(category: GeneratedItem["category"], index: number, citation: string): GeneratedItem {
  return {
    kind: "short",
    category,
    prompt: `Pergunta ${category} ${index}`,
    key: { kind: "short", answer: `resposta ${category}` },
    citations: [{ blockId: "p11-1", quote: citation }],
  };
}

/** Writes the same overlay `/library items` writes (S-139). */
function writeChapterTargets(rt: FakeRuntime, targetChapter: Chapter): Target[] {
  const kept = (["reconhecer", "aplicar", "relacionar"] as const).flatMap((category) => [
    keptItem(category, 1, "A clorofila capta a luz"),
    keptItem(category, 2, "A clorofila capta a luz"),
  ]);
  const targets = chapterTargets(SOURCE, SOURCE_TITLE, targetChapter, kept, []);
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${SOURCE}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, targets),
    "utf8",
  );
  return targets;
}

/** Marks a target's objective met by storing the slots `objectiveMet` reads. */
function markMet(rt: FakeRuntime, target: Target): void {
  const state: ExerciseState = {
    sessionId: `met-${target.targetId}`,
    target,
    phase: "Gate",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: target.requiredSlots
      .filter((slot) => slot !== "later_retrieval")
      .map((slot, index) => ({
        targetId: target.targetId,
        slot,
        attemptId: `a-${index}`,
        filledAt: "2026-11-30T10:00:00.000Z",
      })),
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
  rt.store.save(state);
}

function chapterTarget(rt: FakeRuntime, targetId: string): Target {
  const target = loadCatalogSet(rt.paths.catalogDir).targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} exists in the overlay`);
  return target;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

describe("S-140 runtime — /study by chapter", () => {
  it("/study <fonte> --chapter 2 binds the chapter's first unmastered target", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);
      writeChapterTargets(rt, chapter(2, "Cloroplastos", 11, 20));
      markMet(rt, chapterTarget(rt, "livro-cap2-reconhecer"));

      await command(commands, "study").handler("livro --chapter 2", stub.ctx);

      assert.ok(rt.session, "the command starts a session");
      assert.equal(rt.session.target.targetId, "livro-cap2-aplicar", "the met category is skipped");
      assert.equal(rt.session.target.publicParameters["chapterOrd"], 2);
      assert.match(stub.sent.at(-1) ?? "", /Bloco 1 de 2 · páginas 11–16/);
      assert.equal((stub.sent.at(-1) ?? "").includes("livro-cap2-aplicar"), false, "no target id in the kickoff");
    });
  });

  it("source_read returns only blocks inside the chapter while the source is open", async () => {
    await withRuntime(async ({ rt, commands, tools, stub }) => {
      addSource(rt);
      writeChapterTargets(rt, chapter(2, "Cloroplastos", 11, 20));
      await command(commands, "study").handler("livro --chapter 2", stub.ctx);

      const inside = await tool(tools, "source_read").execute("call-1", { sourceId: SOURCE, blockId: "p11-1" });
      assert.match(textOf(inside), new RegExp(BLOCK_CHAPTER));

      const last = await tool(tools, "source_read").execute("call-2", { sourceId: SOURCE, blockId: "p19-1" });
      assert.match(textOf(last), new RegExp(BLOCK_LATER));

      const outside = await tool(tools, "source_read").execute("call-3", { sourceId: SOURCE, blockId: "p1-1" });
      assert.match(textOf(outside), /fora do capítulo 2/);
      assert.equal(textOf(outside).includes(BLOCK_OTHER_CHAPTER), false, "a block outside the chapter is not served");
    });
  });

  it("source_read is still refused while the source is closed", async () => {
    await withRuntime(async ({ rt, commands, tools, stub }) => {
      addSource(rt);
      writeChapterTargets(rt, chapter(2, "Cloroplastos", 11, 20));
      await command(commands, "study").handler("livro --chapter 2", stub.ctx);
      assert.ok(rt.session, "the command starts a session");

      rt.session.harness.closeSource();
      assert.equal(rt.session.harness.snapshot().sourceVisibility, "hidden");

      const closed = await tool(tools, "source_read").execute("call-1", { sourceId: SOURCE, blockId: "p11-1" });
      assert.match(textOf(closed), /source is closed/i);
      assert.equal(textOf(closed).includes(BLOCK_CHAPTER), false, "no chapter text is served while closed");
    });
  });

  it("a chapter without targets suggests /library items", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addSource(rt);

      await command(commands, "study").handler("livro --chapter 2", stub.ctx);

      assert.equal(rt.session, null, "no session is started");
      assert.match(stub.notifications.at(-1) ?? "", /\/library items livro --chapter 2/);
    });
  });
});
