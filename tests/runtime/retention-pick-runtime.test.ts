/**
 * S-248 runtime — `retention_pick` and `/retention decide|tidy` against the
 * real SQLite stores and harness. Pi is a small fake that records tools and
 * commands; no model is called.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { nextDueAt } from "../../src/core/schedule.ts";
import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import type { Chapter } from "../../src/ingestion/chapters.ts";
import { chapterTargetId } from "../../src/ingestion/reading-items.ts";
import { READING_ID } from "../../src/packs/reading/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SOURCE = "livro";
const CHAPTER_1: Chapter = { ord: 1, title: "Introdução", startPage: 1, endPage: 5, origin: "manual" };
const CHAPTER: Chapter = { ord: 2, title: "Estruturas", startPage: 6, endPage: 20, origin: "manual" };

interface ToolResultLike {
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface ToolDefinition {
  name: string;
  execute(
    id: string,
    params: Record<string, unknown>,
    signal?: undefined,
    onUpdate?: undefined,
    ctx?: unknown,
  ): Promise<ToolResultLike>;
}

interface CommandDefinition {
  description?: string;
  getArgumentCompletions?(prefix: string): unknown;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface StubContext {
  ctx: unknown;
  readonly notifications: string[];
  confirmations: { title: string; message: string }[];
  confirmAnswer: boolean;
}

interface FakeRuntime {
  pi: {
    registerTool(definition: ToolDefinition): void;
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
  };
  paths: { dir: string; figuresDir: string; learnerDb: string; catalogDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: { snapshot(): { target: Target } }; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface Fixture {
  rt: FakeRuntime;
  tools: Map<string, ToolDefinition>;
  commands: Map<string, CommandDefinition>;
  stub: StubContext;
}

function stubContext(): StubContext {
  const stub: StubContext = {
    notifications: [],
    confirmations: [],
    confirmAnswer: true,
    ctx: {
      hasUI: true,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          stub.notifications.push(message);
        },
        confirm: async (title: string, message?: string) => {
          stub.confirmations.push({ title, message: message ?? "" });
          return stub.confirmAnswer;
        },
      },
    },
  };
  return stub;
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function chapterTarget(blockIndex: number | null, overrides: Partial<Target> = {}): Target {
  const block =
    blockIndex === null
      ? {}
      : {
          block: {
            sourceId: SOURCE,
            chapterOrd: 2,
            index: blockIndex,
            startPage: 1,
            endPage: 20,
            itemIds: ["a-1"],
            readOnly: false,
          },
        };
  return {
    targetId: chapterTargetId(SOURCE, 2, "reconhecer"),
    statement: "Reconhecer os conceitos do capítulo 2: Estruturas",
    domainId: READING_ID,
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE,
      chapterOrd: 2,
      category: "reconhecer",
      itemId: "a-1",
      ...block,
    },
    discipline: "Biologia Geral",
    sourceIds: [SOURCE],
    ...overrides,
  };
}

function seedBook(evidence: SqliteEvidenceStore, itemIds: readonly string[]): void {
  evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro-248",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Biologia Geral",
    pages: 20,
  });
  evidence.addBlocks(SOURCE, [
    {
      blockId: "p12-1",
      locator: "p. 12, §1",
      verbatim: "A clorofila capta a luz.\nSegunda linha.",
      extractionConfidence: "high",
    },
    { blockId: "p13-1", locator: "p. 13, §1", verbatim: "Linha da página treze.", extractionConfidence: "high" },
  ]);
  evidence.setChapters(SOURCE, [CHAPTER_1, CHAPTER]);
  evidence.addReadingItems(
    itemIds.map((itemId, index) => ({
      itemId,
      sourceId: SOURCE,
      chapterOrd: 2,
      kind: "short" as const,
      category: "reconhecer" as const,
      prompt: `Pergunta ${index + 1} do capítulo?`,
      key: { kind: "short" as const, answer: `resposta-${index + 1}` },
      citations: [{ blockId: index % 2 === 0 ? "p12-1" : "p13-1", quote: "A clorofila capta a luz" }],
      origin: "ai",
    })),
  );
}

function stateFor(target: Target, sessionId: string): ExerciseState {
  return {
    sessionId,
    target,
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: [],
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
}

async function withFixture(
  options: { itemIds?: readonly string[]; target?: Target } = {},
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s248-"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, CommandDefinition>();
  const stub = stubContext();
  const rt: FakeRuntime = {
    pi: {
      registerTool(definition) {
        tools.set(definition.name, definition);
      },
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage() {},
    },
    paths: {
      dir,
      figuresDir: join(dir, "figures"),
      learnerDb: join(dir, "learner.sqlite"),
      catalogDir: join(dir, "catalog"),
    },
    store,
    evidence,
    session: null,
    refreshUi() {},
  };
  const target = options.target ?? chapterTarget(2);
  const items = options.itemIds ?? ["a-1", "a-2", "a-3", "a-4"];
  seedBook(evidence, items);
  store.recordReadingPlan({
    sourceId: SOURCE,
    chapterOrd: 2,
    origin: "auto",
    blocks: [
      { startPage: 1, endPage: 10, title: null, readOnly: false },
      { startPage: 11, endPage: 20, title: null, readOnly: false },
    ],
  });
  rt.session = {
    harness: { snapshot: () => ({ target }) },
    target,
  };
  const toolModule = (await import(
    new URL("../../extensions/learning-os/tools/retention-pick.ts", import.meta.url).href
  )) as {
    register(rt: unknown): void;
  };
  toolModule.register(rt);
  const commandModule = (await import(
    new URL("../../extensions/learning-os/commands/retention.ts", import.meta.url).href
  )) as { register(rt: unknown): void };
  commandModule.register(rt);
  try {
    await run({ rt, tools, commands, stub });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function pick(itemId: string, kind: "central" | "prerequisite" | "repair" = "central") {
  return { itemId, reason: "Definição central do capítulo.", kind };
}

function addRecurringPattern(rt: FakeRuntime, target: Target): void {
  const attempt = (id: string, sessionId: string): Attempt => ({
    attemptId: id,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: "a-1",
    production: "errado",
    values: { answer: "errado" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok: false, fields: [], failedFields: ["answer"] },
    diagnosis: "sem_modelo",
    createdAt: "2026-12-18T10:00:00.000Z",
  });
  for (const [index, sessionId] of ["s-rec-1", "s-rec-2"].entries()) {
    rt.store.save({
      ...stateFor(target, sessionId),
      attempts: [attempt(`att-${index}`, sessionId)],
    });
  }
}

describe("S-248 runtime — retention_pick and retention commands", () => {
  it("retention_pick is refused outside the chapter's closing step", async () => {
    await withFixture({ target: chapterTarget(0) }, async ({ tools }) => {
      const tool = tools.get("retention_pick");
      assert.ok(tool, "retention_pick is registered");
      const result = await tool.execute("call-1", { picks: [pick("a-1")] });
      assert.match(textOf(result), /^REJECTED/i);
      assert.match(textOf(result), /closing step/i);
    });
  });

  it("more than three picks per chapter are refused, four only with a recurring-pattern repair", async () => {
    const four = [pick("a-1"), pick("a-2"), pick("a-3"), pick("a-4")];
    await withFixture({}, async ({ tools }) => {
      const tool = tools.get("retention_pick");
      assert.ok(tool);
      const result = await tool.execute("call-2", { picks: four });
      assert.match(textOf(result), /^REJECTED/i);
      assert.match(textOf(result), /at most 3/i);
    });

    await withFixture({}, async ({ tools }) => {
      const tool = tools.get("retention_pick");
      assert.ok(tool);
      const withRepair = [pick("a-1"), pick("a-2"), pick("a-3"), pick("a-4", "repair")];
      const result = await tool.execute("call-3", { picks: withRepair });
      assert.match(textOf(result), /^REJECTED/i);
      assert.match(textOf(result), /recurring pattern/i);
    });

    const target = chapterTarget(2, { skills: ["skill-recorrente"] });
    await withFixture({ target }, async ({ tools, rt }) => {
      addRecurringPattern(rt, target);
      const tool = tools.get("retention_pick");
      assert.ok(tool);
      const withRepair = [pick("a-1"), pick("a-2"), pick("a-3"), pick("a-4", "repair")];
      const result = await tool.execute("call-4", { picks: withRepair });
      assert.match(textOf(result), /^ACCEPTED/i);
      assert.equal(rt.store.retentionPicks({ sourceId: SOURCE, chapterOrd: 2 }).length, 4);
    });
  });

  it("a pick that would overload a day's reviews is refused with the reason", async () => {
    await withFixture({}, async ({ tools, rt }) => {
      rt.store.setRoutine({
        timeZone: "UTC",
        week: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [day, [{ start: "09:00", end: "09:15" }]])),
      });
      const other: Target = {
        ...chapterTarget(2),
        targetId: "livro-cap2-aplicar",
        publicParameters: { ...chapterTarget(2).publicParameters, category: "aplicar" },
      };
      const saved = stateFor(other, "s-other");
      saved.schedule = {
        targetId: other.targetId,
        question: other.statement,
        dueAt: nextDueAt(0, new Date()).toISOString(),
        retrievals: 0,
        archived: false,
      };
      rt.store.save(saved);

      const tool = tools.get("retention_pick");
      assert.ok(tool);
      const result = await tool.execute("call-5", { picks: [pick("a-1")] });
      assert.match(textOf(result), /^REJECTED/i);
      assert.match(textOf(result), /terço/i);
      assert.match(textOf(result), /rotina/i);
      assert.equal(rt.store.retentionPicks({ sourceId: SOURCE, chapterOrd: 2 }).length, 0);
    });
  });

  it("decide confirms checked picks and declines the others", async () => {
    await withFixture({}, async ({ rt, commands, stub }) => {
      for (const itemId of ["a-1", "a-2"]) {
        rt.store.recordRetentionPick({
          sourceId: SOURCE,
          chapterOrd: 2,
          targetId: chapterTargetId(SOURCE, 2, "reconhecer"),
          itemId,
          pointerPage: 12,
          pointerLine: "A clorofila capta a luz.",
          reason: "Definição central do capítulo.",
          kind: "central",
        });
      }
      const command = commands.get("retention");
      assert.ok(command, "retention command is registered");
      await command.handler("decide livro 2 a-1", stub.ctx);
      const picks = rt.store.retentionPicks({ sourceId: SOURCE, chapterOrd: 2 });
      const first = picks.find((entry) => entry.itemId === "a-1");
      const second = picks.find((entry) => entry.itemId === "a-2");
      assert.equal(first?.status, "confirmed");
      assert.ok(first?.decidedAt);
      assert.equal(second?.status, "declined");
      assert.ok(second?.decidedAt);
      assert.match(stub.notifications.join("\n"), /1 pergunta\(s\) guardada\(s\); 1 recusada\(s\)/);
    });
  });

  it("tidy lists scheduled reading targets without picks and archives only after a yes", async () => {
    await withFixture({}, async ({ rt, commands, stub }) => {
      const target = chapterTarget(2);
      const saved = stateFor(target, "s-tidy");
      saved.phase = "Gate";
      saved.schedule = {
        targetId: target.targetId,
        question: target.statement,
        dueAt: nextDueAt(0, new Date()).toISOString(),
        retrievals: 0,
        archived: false,
      };
      rt.store.save(saved);
      const command = commands.get("retention");
      assert.ok(command);
      const future = new Date("9999-12-31T23:59:59.999Z");

      stub.confirmAnswer = false;
      await command.handler("tidy livro", stub.ctx);
      assert.equal(stub.confirmations.length, 1);
      assert.match(stub.confirmations[0]?.title ?? "", /não revisar mais/i);
      assert.match(stub.confirmations[0]?.message ?? "", /não revisar mais/i);
      assert.match(stub.notifications.join("\n"), /Nada foi arquivado/);
      assert.equal(rt.store.due(future).length, 1, "a no answer archives nothing");

      stub.confirmAnswer = true;
      await command.handler("tidy livro", stub.ctx);
      assert.equal(stub.confirmations.length, 2);
      assert.equal(rt.store.due(future).length, 0, "a yes archives the scheduled target");
      assert.equal(rt.store.load("s-tidy")?.schedule?.archived, true);
    });
  });
});
