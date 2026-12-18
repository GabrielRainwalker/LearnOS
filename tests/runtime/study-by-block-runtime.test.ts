/**
 * S-244 runtime — the read → close → answer → read loop in blocks.
 *
 * The command, the SQLite stores, the harness and the pure block rules are
 * real; Pi is a small fake that records commands and the kickoff messages.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness, MemoryStore } from "../../src/core/controller.ts";
import type { Attempt, ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import type { Chapter } from "../../src/ingestion/chapters.ts";
import { chapterTargets, type GeneratedItem } from "../../src/ingestion/reading-items.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { READING_ID, readingPack } from "../../src/packs/reading/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";
import { loadView, type StudyCurrentView } from "../../web/views.ts";

const SOURCE = "livro";
const SOURCE_TITLE = "Biologia Geral";
const CHAPTER1 = { ord: 1, title: "Célula", startPage: 1, endPage: 16, origin: "manual" as const };
const CHAPTER2 = { ord: 2, title: "Cloroplastos", startPage: 17, endPage: 24, origin: "manual" as const };
const NOW = new Date("2026-12-16T12:00:00.000Z");
const SENTINEL_PROMPT = "PERGUNTA-SENTINELA-8841";
const SENTINEL_ANSWER = "RESPOSTA-SENTINELA-9932";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakePaths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    registerTool(definition: { name: string }): void;
    sendUserMessage(text: string): void;
  };
  paths: FakePaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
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

function addSource(rt: FakeRuntime, sourceId: string, pages: number): void {
  rt.evidence.addSource({
    sourceId,
    hash: `sha256:${sourceId}`,
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: SOURCE_TITLE,
    pages,
  });
}

function readingItem(
  itemId: string,
  chapterOrd: number,
  category: "reconhecer" | "aplicar" | "relacionar",
  answer: string,
  blockIds: readonly string[],
  quote: string,
  sourceId = SOURCE,
): Parameters<SqliteEvidenceStore["addReadingItems"]>[0][number] {
  return {
    itemId,
    sourceId,
    chapterOrd,
    kind: "short",
    category,
    prompt: SENTINEL_PROMPT,
    key: { kind: "short", answer },
    citations: blockIds.map((blockId) => ({ blockId, quote })),
    origin: "ai",
  };
}

function keptItem(category: GeneratedItem["category"], index: number): GeneratedItem {
  return {
    kind: "short",
    category,
    prompt: SENTINEL_PROMPT,
    key: { kind: "short", answer: `${SENTINEL_ANSWER}-${category}-${index}` },
    citations: [{ blockId: "p2-1", quote: "A clorofila capta a luz" }],
  };
}

function seedBook(rt: FakeRuntime): void {
  addSource(rt, SOURCE, 24);
  rt.evidence.addBlocks(SOURCE, [
    {
      blockId: "p2-1",
      locator: "p. 2, §1",
      verbatim: "1.2 Cloroplastos\nA clorofila capta a luz.",
      extractionConfidence: "high",
    },
    { blockId: "p3-1", locator: "p. 3, §1", verbatim: "A membrana organiza as reações.", extractionConfidence: "high" },
    {
      blockId: "p10-1",
      locator: "p. 10, §1",
      verbatim: "A glicose é produzida no ciclo de Calvin.",
      extractionConfidence: "high",
    },
    { blockId: "p11-1", locator: "p. 11, §1", verbatim: "O amido armazena energia.", extractionConfidence: "high" },
    { blockId: "p18-1", locator: "p. 18, §1", verbatim: "A membrana do cloroplasto.", extractionConfidence: "high" },
    { blockId: "p19-1", locator: "p. 19, §1", verbatim: "As reações dependem da luz.", extractionConfidence: "high" },
  ]);
  rt.evidence.setChapters(SOURCE, [CHAPTER1, CHAPTER2]);
  rt.evidence.addReadingItems([
    readingItem("livro-cap1-reconhecer-1", 1, "reconhecer", "clorofila", ["p2-1"], "A clorofila capta a luz"),
    readingItem("livro-cap1-reconhecer-2", 1, "reconhecer", "membrana", ["p3-1"], "A membrana organiza as reações"),
    readingItem("livro-cap1-aplicar-1", 1, "aplicar", "glicose", ["p10-1"], "A glicose é produzida"),
    readingItem("livro-cap1-aplicar-2", 1, "aplicar", "amido", ["p11-1"], "O amido armazena energia"),
    readingItem("livro-cap1-relacionar-1", 1, "relacionar", "luz", ["p3-1", "p10-1"], "A membrana organiza as reações"),
    readingItem("livro-cap1-relacionar-2", 1, "relacionar", "energia", ["p2-1"], "A clorofila capta a luz"),
    readingItem("livro-cap2-reconhecer-1", 2, "reconhecer", "membrana", ["p18-1"], "A membrana do cloroplasto"),
    readingItem("livro-cap2-reconhecer-2", 2, "reconhecer", "luz", ["p19-1"], "As reações dependem da luz"),
  ]);

  const chapter1Kept: GeneratedItem[] = [
    keptItem("reconhecer", 1),
    keptItem("reconhecer", 2),
    keptItem("aplicar", 1),
    keptItem("aplicar", 2),
    keptItem("relacionar", 1),
    keptItem("relacionar", 2),
  ];
  const targets1 = chapterTargets(SOURCE, SOURCE_TITLE, CHAPTER1, chapter1Kept, []);
  const chapter2Kept: GeneratedItem[] = [keptItem("reconhecer", 1), keptItem("reconhecer", 2)];
  const targets2 = chapterTargets(
    SOURCE,
    SOURCE_TITLE,
    CHAPTER2,
    chapter2Kept,
    targets1.map((target) => target.targetId),
  );
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${SOURCE}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, [...targets1, ...targets2]),
    "utf8",
  );
}

function seedReadOnlyBook(rt: FakeRuntime): void {
  addSource(rt, SOURCE, 18);
  const chapter = { ord: 1, title: "Capítulo sem perguntas", startPage: 1, endPage: 18, origin: "manual" as const };
  rt.evidence.setChapters(SOURCE, [chapter]);
  // The chapter already has catalog targets; no active questions exist yet, so
  // the automatic plan splits all 18 pages into three read-only blocks of 6.
  const kept: GeneratedItem[] = [keptItem("reconhecer", 1), keptItem("reconhecer", 2)];
  const targets = chapterTargets(SOURCE, SOURCE_TITLE, chapter, kept, []);
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${SOURCE}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, targets),
    "utf8",
  );
}

function seedRevisionBook(rt: FakeRuntime): void {
  const sourceId = "revisao";
  addSource(rt, sourceId, 16);
  rt.evidence.addBlocks(sourceId, [
    { blockId: "p2-1", locator: "p. 2, §1", verbatim: "A clorofila capta a luz.", extractionConfidence: "high" },
    { blockId: "p3-1", locator: "p. 3, §1", verbatim: "A membrana organiza.", extractionConfidence: "high" },
    { blockId: "p10-1", locator: "p. 10, §1", verbatim: "A glicose aparece.", extractionConfidence: "high" },
    { blockId: "p11-1", locator: "p. 11, §1", verbatim: "O amido fica.", extractionConfidence: "high" },
  ]);
  const chapter = { ord: 1, title: "Revisão", startPage: 1, endPage: 16, origin: "manual" as const };
  rt.evidence.setChapters(sourceId, [chapter]);
  rt.evidence.addReadingItems([
    readingItem(
      "revisao-cap1-reconhecer-1",
      1,
      "reconhecer",
      "clorofila",
      ["p2-1"],
      "A clorofila capta a luz",
      sourceId,
    ),
    readingItem("revisao-cap1-reconhecer-2", 1, "reconhecer", "membrana", ["p3-1"], "A membrana organiza", sourceId),
    readingItem("revisao-cap1-aplicar-1", 1, "aplicar", "glicose", ["p10-1"], "A glicose aparece", sourceId),
    readingItem("revisao-cap1-aplicar-2", 1, "aplicar", "amido", ["p11-1"], "O amido fica", sourceId),
  ]);
  const kept: GeneratedItem[] = [
    keptItem("reconhecer", 1),
    keptItem("reconhecer", 2),
    keptItem("aplicar", 1),
    keptItem("aplicar", 2),
  ];
  const targets = chapterTargets(sourceId, SOURCE_TITLE, chapter, kept, []);
  // Mark reconhecer's production slots as filled, leaving only later_retrieval.
  const reconhecer = targets.find((target) => target.targetId === "revisao-cap1-reconhecer");
  assert.ok(reconhecer);
  rt.store.save(stateWithSlots("seed-revisao-reconhecer", reconhecer, ["closed_production", "new_item_execution"]));
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${sourceId}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, targets),
    "utf8",
  );
}

function stateWithSlots(sessionId: string, target: Target, slots: readonly SlotKind[]): ExerciseState {
  return {
    sessionId,
    target,
    phase: "Gate",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot, index) => ({
      targetId: target.targetId,
      slot,
      attemptId: `seed-${index}`,
      filledAt: "2026-12-15T10:00:00.000Z",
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
}

let attemptSequence = 0;

function recordAttempt(rt: FakeRuntime, itemId: string, ok = true): void {
  attemptSequence += 1;
  const target = loadCatalogSet(rt.paths.catalogDir).targets[0];
  assert.ok(target);
  const attempt: Attempt = {
    attemptId: `a-${attemptSequence}`,
    targetId: target.targetId,
    sessionId: `attempt-session-${attemptSequence}`,
    phase: "ClosedAttempt",
    itemId,
    production: "resposta",
    values: { answer: "resposta" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: ok ? [] : ["answer"] },
    createdAt: NOW.toISOString(),
  };
  const state: ExerciseState = {
    ...stateWithSlots(`attempt-session-${attemptSequence}`, target, []),
    phase: "ClosedAttempt",
    attempts: [attempt],
  };
  rt.store.save(state);
}

function writeHarnessState(rt: FakeRuntime): void {
  assert.ok(rt.session);
  const snapshot = rt.session.harness.snapshot();
  writeFileSync(
    join(rt.paths.dir, ".web-state.json"),
    JSON.stringify({
      phase: snapshot.phase,
      sourceVisibility: snapshot.sourceVisibility,
      sessionId: snapshot.sessionId,
      targetId: snapshot.target.targetId,
      updatedAt: NOW.toISOString(),
    }),
    "utf8",
  );
}

function studyView(rt: FakeRuntime): StudyCurrentView {
  return loadView(rt.paths, "study.current", {
    now: NOW,
    catalog: loadCatalogSet(rt.paths.catalogDir),
  }) as StudyCurrentView;
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; study: CommandDefinition; stub: StubContext }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s244-"));
  const paths: FakePaths = {
    dataDir: dir,
    dir,
    profile: "default",
    profileLocked: true,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
  };
  const store = new SqliteLearnerStore(paths.learnerDb);
  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  const stub = stubContext();
  const rt: FakeRuntime = {
    pi: {
      registerCommand() {},
      registerTool() {},
      sendUserMessage(text: string) {
        stub.sent.push(text);
      },
    },
    paths,
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (name: string, definition: CommandDefinition) => {
    commands.set(name, definition);
  };
  const url = new URL("../../extensions/learning-os/commands/study.ts", import.meta.url).href;
  const module = (await import(url)) as { register(rt: unknown): void };
  module.register(rt);
  const study = commands.get("study");
  assert.ok(study);
  try {
    await run({ rt, study, stub });
  } finally {
    for (const close of [
      () => rt.store.close(),
      () => rt.evidence.close(),
      () => store.close(),
      () => evidence.close(),
    ]) {
      try {
        close();
      } catch {
        // A restart test already closed or replaced one of these handles.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-244 runtime — study by reading block", () => {
  it("study binds the first unfinished block with the source visible and names its pages", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedBook(rt);
      await study.handler("livro", stub.ctx);
      assert.ok(rt.session, stub.notifications.join("\n"));
      const target = rt.session.target;
      assert.equal(target.domainId, READING_ID);
      assert.equal(target.publicParameters["chapterOrd"], 1);
      assert.equal(target.publicParameters["category"], "reconhecer");
      assert.equal(target.publicParameters["itemId"], "livro-cap1-reconhecer-1");
      const block = target.publicParameters["block"] as Record<string, unknown>;
      assert.equal(block["index"], 0);
      assert.equal(block["startPage"], 1);
      assert.equal(block["endPage"], 8);
      assert.equal(block["readOnly"], false);
      assert.deepEqual(block["itemIds"], [
        "livro-cap1-reconhecer-1",
        "livro-cap1-reconhecer-2",
        "livro-cap1-relacionar-2",
      ]);
      const snapshot = rt.session.harness.snapshot();
      assert.equal(snapshot.phase, "Input", "reading opens without a tutor turn");
      assert.equal(snapshot.sourceVisibility, "visible");

      const kickoff = stub.sent.at(-1) ?? "";
      assert.match(kickoff, /Bloco 1 de 2 · páginas 1–8/);
      assert.match(kickoff, /Leia as páginas 1 a 8\./);
      assert.equal(kickoff.includes("livro-cap1-reconhecer"), false, "no target id in the kickoff");
      assert.equal(kickoff.includes("Pacote:"), false, "no Pacote line in the kickoff");
      assert.equal(kickoff.startsWith("\u200B"), true, "the S-250 kickoff marker is present");
      assert.equal(stub.notifications.length, 0);
    });
  });

  it("questions in a block come only from that block's items", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedBook(rt);
      await study.handler("livro", stub.ctx);
      assert.ok(rt.session);
      const block = rt.session.target.publicParameters["block"] as { itemIds: string[] };
      const chapterItems = rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" });
      const blockIds = new Set(block.itemIds);
      const pool = chapterItems
        .filter((item) => item.category === "reconhecer" && blockIds.has(item.itemId))
        .map((item) => item.itemId);
      assert.deepEqual(pool, ["livro-cap1-reconhecer-1", "livro-cap1-reconhecer-2"]);
      assert.equal(
        blockIds.has("livro-cap1-aplicar-1"),
        false,
        "items outside the block never enter its question pool",
      );

      const { setReadingResolver } = await import("../../src/packs/reading/index.ts");
      setReadingResolver({
        key(itemId) {
          const item = rt.evidence.readingItem(itemId);
          return item?.key ?? null;
        },
        pool(sourceId, chapterOrd, category) {
          return rt.evidence
            .readingItems({ sourceId, chapterOrd, status: "active" })
            .filter((item) => item.category === category)
            .map((item) => item.itemId);
        },
        prompt(itemId) {
          const item = rt.evidence.readingItem(itemId);
          return item === null ? null : { text: item.prompt };
        },
      });
      try {
        const varied = readingPack.varyItem(rt.session.target.publicParameters, 0);
        assert.equal(varied.publicParameters["itemId"], "livro-cap1-reconhecer-2");
      } finally {
        setReadingResolver(null);
      }
    });
  });

  it("after a block the next study opens the next block for reading again", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedBook(rt);
      await study.handler("livro", stub.ctx);
      assert.ok(rt.session);
      rt.session.harness.closeSource();
      assert.equal(rt.session.harness.snapshot().sourceVisibility, "hidden");

      for (const itemId of ["livro-cap1-reconhecer-1", "livro-cap1-reconhecer-2", "livro-cap1-relacionar-2"]) {
        recordAttempt(rt, itemId);
      }

      await study.handler("livro", stub.ctx);
      assert.ok(rt.session);
      const block = rt.session.target.publicParameters["block"] as Record<string, unknown>;
      assert.equal(block["index"], 1);
      assert.equal(block["startPage"], 9);
      assert.equal(block["endPage"], 16);
      assert.equal(rt.session.target.publicParameters["category"], "aplicar");
      assert.equal(rt.session.target.publicParameters["itemId"], "livro-cap1-aplicar-1");
      const snapshot = rt.session.harness.snapshot();
      assert.equal(snapshot.phase, "Input", "the next block opens reading again");
      assert.equal(snapshot.sourceVisibility, "visible");
      assert.match(stub.sent.at(-1) ?? "", /Bloco 2 de 2 · páginas 9–16/);
    });
  });

  it("after the last block comes the closing step, then the next chapter", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedBook(rt);
      await study.handler("livro", stub.ctx);
      for (const itemId of ["livro-cap1-reconhecer-1", "livro-cap1-reconhecer-2", "livro-cap1-relacionar-2"]) {
        recordAttempt(rt, itemId);
      }
      await study.handler("livro", stub.ctx);
      for (const itemId of ["livro-cap1-aplicar-1", "livro-cap1-aplicar-2"]) {
        recordAttempt(rt, itemId);
      }

      await study.handler("livro", stub.ctx);
      assert.ok(rt.session);
      assert.equal(rt.session.target.publicParameters["category"], "relacionar");
      assert.equal(rt.session.target.publicParameters["chapterOrd"], 1);
      assert.equal(rt.session.target.publicParameters["itemId"], "livro-cap1-relacionar-1");
      const closing = rt.session.target.publicParameters["block"] as Record<string, unknown>;
      assert.equal(closing["index"], 2);
      assert.deepEqual(closing["itemIds"], ["livro-cap1-relacionar-1"]);
      assert.match(stub.sent.at(-1) ?? "", /Fechamento do capítulo/);

      writeHarnessState(rt);
      const view = studyView(rt);
      assert.ok(view.block);
      assert.equal(view.block.closing, true);
      assert.equal(view.block.count, 2);

      recordAttempt(rt, "livro-cap1-relacionar-1");
      await study.handler("livro", stub.ctx);
      assert.ok(rt.session);
      assert.equal(rt.session.target.publicParameters["chapterOrd"], 2);
      assert.equal(rt.session.target.publicParameters["category"], "reconhecer");
      assert.equal(rt.session.target.publicParameters["itemId"], "livro-cap2-reconhecer-1");
      assert.equal(rt.session.harness.snapshot().phase, "Input");
    });
  });

  it("three read-only blocks in a row are read in order and never repeat", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedReadOnlyBook(rt);
      const seen: Array<{ index: number; startPage: number; endPage: number }> = [];
      for (let turn = 0; turn < 3; turn++) {
        await study.handler("livro", stub.ctx);
        assert.ok(rt.session, stub.notifications.join("\n"));
        const block = rt.session.target.publicParameters["block"] as Record<string, unknown>;
        seen.push({
          index: Number(block["index"]),
          startPage: Number(block["startPage"]),
          endPage: Number(block["endPage"]),
        });
        assert.equal(rt.session.harness.snapshot().phase, "Input");
      }
      assert.deepEqual(seen, [
        { index: 0, startPage: 1, endPage: 6 },
        { index: 1, startPage: 7, endPage: 12 },
        { index: 2, startPage: 13, endPage: 18 },
      ]);
      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.readThroughPage, 12);

      const kickoffs = stub.sent.length;
      await study.handler("livro", stub.ctx);
      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.readThroughPage, 18);
      assert.equal(stub.sent.length, kickoffs, "the finished chapter never repeats a read-only block");
      assert.match(stub.notifications.at(-1) ?? "", /todos os capítulos|concluído/);
    });
  });

  it("read-only progress survives a restart", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedReadOnlyBook(rt);
      await study.handler("livro", stub.ctx);
      await study.handler("livro", stub.ctx);
      assert.ok(rt.session, stub.notifications.join("\n"));
      assert.equal(
        (rt.session.target.publicParameters["block"] as Record<string, unknown>)["index"],
        1,
        "the second read-only block is now bound",
      );
      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.readThroughPage, 6);

      const learnerPath = rt.paths.learnerDb;
      const evidencePath = rt.paths.evidenceDb;
      rt.store.close();
      rt.evidence.close();
      rt.store = new SqliteLearnerStore(learnerPath);
      rt.evidence = new SqliteEvidenceStore(evidencePath);
      rt.session = null;

      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.readThroughPage, 6, "the read mark persisted");
      await study.handler("livro", stub.ctx);
      const session = (rt as FakeRuntime).session;
      assert.ok(session, stub.notifications.join("\n"));
      const block = session.target.publicParameters["block"] as Record<string, unknown>;
      assert.equal(block["index"], 1, "after the restart the loop keeps the read-only block it reached, not block 1");
      assert.equal(block["startPage"], 7);
      assert.equal(block["endPage"], 12);
      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.readThroughPage, 6);

      await study.handler("livro", stub.ctx);
      const nextSession = (rt as FakeRuntime).session;
      assert.ok(nextSession, stub.notifications.join("\n"));
      const next = nextSession.target.publicParameters["block"] as Record<string, unknown>;
      assert.equal(next["index"], 2, "the next study moves past the second block");
      assert.equal(next["startPage"], 13);
      assert.equal(next["endPage"], 18);
      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.readThroughPage, 12);
    });
  });

  it("study.current exposes the block, the block list and the plan origin without prompts or keys", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedBook(rt);
      await study.handler("livro", stub.ctx);
      assert.ok(rt.session);
      writeHarnessState(rt);

      const view = studyView(rt);
      assert.equal(view.area, "study.current");
      assert.deepEqual(view.block, {
        index: 0,
        count: 2,
        startPage: 1,
        endPage: 8,
        title: "1.2 Cloroplastos",
        readOnly: false,
        closing: false,
      });
      assert.deepEqual(view.plan, { origin: "auto", reason: null });
      assert.equal(view.blocks.length, 2);
      assert.deepEqual(view.blocks[0], {
        index: 0,
        startPage: 1,
        endPage: 8,
        title: "1.2 Cloroplastos",
        questions: 3,
        answered: 0,
        correct: 0,
        state: "current",
      });
      assert.equal(view.blocks[1]?.state, "next");
      assert.equal(view.blocks[1]?.questions, 2);
      assert.equal(view.chapter?.startPage, 1, "sourcePages uses the bound block's range");
      assert.equal(view.chapter?.endPage, 8);

      recordAttempt(rt, "livro-cap1-reconhecer-1");
      writeHarnessState(rt);
      const afterOne = studyView(rt);
      assert.equal(afterOne.blocks[0]?.answered, 1);
      assert.equal(afterOne.blocks[0]?.correct, 1);

      const newData = JSON.stringify({ block: view.block, blocks: view.blocks, plan: view.plan });
      assert.equal(newData.includes(SENTINEL_PROMPT), false, "no prompt enters the outline data");
      assert.equal(newData.includes(SENTINEL_ANSWER), false, "no key enters the outline data");
    });
  });

  it("binding a block opens reading through openReading without a tutor turn", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedBook(rt);
      let calls = 0;
      const original = Harness.prototype.openReading;
      Harness.prototype.openReading = function patchedOpenReading(this: Harness): void {
        calls += 1;
        original.call(this);
      };
      try {
        await study.handler("livro", stub.ctx);
      } finally {
        Harness.prototype.openReading = original;
      }
      assert.equal(calls, 1, "openReading is the host operation that opens the block");
      assert.ok(rt.session);
      const snapshot = rt.session.harness.snapshot();
      assert.equal(snapshot.phase, "Input");
      assert.equal(snapshot.sourceVisibility, "visible");
      assert.equal(snapshot.attempts.length, 0, "no tutor turn ran");
    });
  });

  it("openReading is refused outside Target, Advance or Schedule and for non-reading targets", () => {
    const readingTarget: Target = {
      targetId: "livro-cap1-reconhecer",
      statement: "Reconhecer os conceitos do capítulo 1",
      domainId: READING_ID,
      domainVersion: "1.0.0",
      retention: "fluente",
      requiredSlots: readingPack.defaultSlots("fluente"),
      hiddenCues: [],
      publicParameters: {
        sourceId: SOURCE,
        chapterOrd: 1,
        category: "reconhecer",
        itemId: "livro-cap1-reconhecer-1",
      },
    };
    for (const phase of ["Target", "Advance", "Schedule"] as const) {
      const store = new MemoryStore();
      if (phase === "Target") {
        const harness = Harness.begin(readingPack, store, `s-${phase}`, readingTarget);
        harness.openReading();
        assert.equal(harness.snapshot().phase, "Input", `openReading is allowed from ${phase}`);
        assert.equal(harness.snapshot().sourceVisibility, "visible");
      } else {
        const state: ExerciseState = { ...stateWithSlots(`s-${phase}`, readingTarget, []), phase };
        store.save(state);
        const harness = Harness.resume(readingPack, store, `s-${phase}`);
        harness.openReading();
        assert.equal(harness.snapshot().phase, "Input", `openReading is allowed from ${phase}`);
        assert.equal(harness.snapshot().sourceVisibility, "visible");
      }
    }

    for (const phase of [
      "Input",
      "ClosedAttempt",
      "Diagnose",
      "Intervene",
      "Gate",
      "Vary",
      "ModelSelect",
      "Prerequisite",
    ] as const) {
      const store = new MemoryStore();
      const state: ExerciseState = { ...stateWithSlots(`s-${phase}`, readingTarget, []), phase };
      store.save(state);
      const harness = Harness.resume(readingPack, store, `s-${phase}`);
      assert.throws(() => harness.openReading(), /openReading/i, `openReading is refused in ${phase}`);
      assert.equal(harness.snapshot().phase, phase, "a refusal changes nothing");
    }

    const nonReadingTarget: Target = {
      targetId: "ponder-bragg-2theta",
      statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg",
      domainId: crystallographyPack.id,
      domainVersion: crystallographyPack.version,
      retention: "fluente",
      requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
      hiddenCues: [],
      publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
    };
    const store = new MemoryStore();
    const harness = Harness.begin(crystallographyPack, store, "s-non-reading", nonReadingTarget);
    assert.throws(() => harness.openReading(), /reading/i);
    assert.equal(harness.snapshot().phase, "Target");
  });

  it("a target missing only later_retrieval is skipped by the study loop", async () => {
    await withRuntime(async ({ rt, study, stub }) => {
      seedRevisionBook(rt);
      await study.handler("revisao --chapter 1", stub.ctx);
      assert.ok(rt.session, "a session is bound for the next non-review target");
      assert.equal(rt.session.target.targetId, "revisao-cap1-aplicar");
      assert.equal(rt.session.target.publicParameters["category"], "aplicar");
      assert.equal(rt.session.target.publicParameters["itemId"], "revisao-cap1-aplicar-1");
    });
  });
});
