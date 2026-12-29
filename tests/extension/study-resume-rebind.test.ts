/**
 * S-272 — resuming a legacy reading session binds the chapter's current block.
 *
 * The commands, the SQLite stores and the harness are real; Pi is a small fake
 * that records commands and kickoff messages. The fixture copies the planner's
 * live shape: four blocks of eight pages, the first one current, and a stored
 * target without `publicParameters.block`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import { chapterTargets, type GeneratedItem } from "../../src/ingestion/reading-items.ts";
import { READING_ID, readingPack } from "../../src/packs/reading/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

const SOURCE = "callister-4-5";
const SOURCE_TITLE = "Callister caps 4-5";
const SOURCE_PAGES = 32;
const LEGACY_SESSION = "s-legacy";
const BLOCK_PAGES = [1, 9, 17, 25] as const;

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
  rejectModel: boolean;
}

function stubContext(): StubContext {
  const notifications: string[] = [];
  const sent: string[] = [];
  const stub = {
    notifications,
    sent,
    rejectModel: false,
    ctx: {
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
    },
  };
  return stub;
}

function sourceItems(): Parameters<SqliteEvidenceStore["addReadingItems"]>[0][number][] {
  const items: Parameters<SqliteEvidenceStore["addReadingItems"]>[0][number][] = [];
  let sequence = 0;
  for (const page of BLOCK_PAGES) {
    for (let pair = 0; pair < 2; pair += 1) {
      sequence += 1;
      const itemId = `${SOURCE}-cap1-reconhecer-${sequence}`;
      items.push({
        itemId,
        sourceId: SOURCE,
        chapterOrd: 1,
        kind: "short",
        category: "reconhecer",
        prompt: `Pergunta ${sequence}`,
        key: { kind: "short", answer: `resposta-${sequence}` },
        citations: [{ blockId: `p${page}-1`, quote: "Trecho do bloco." }],
        origin: "ai",
      });
    }
  }
  return items;
}

function seedBook(rt: FakeRuntime): void {
  rt.evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:callister-4-5",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: SOURCE_TITLE,
    pages: SOURCE_PAGES,
  });
  rt.evidence.addBlocks(
    SOURCE,
    BLOCK_PAGES.map((page) => ({
      blockId: `p${page}-1`,
      locator: `p. ${page}, §1`,
      verbatim: `Trecho da página ${page}.`,
      extractionConfidence: "high" as const,
    })),
  );
  rt.evidence.setChapters(SOURCE, [
    { ord: 1, title: "Capítulo 1", startPage: 1, endPage: SOURCE_PAGES, origin: "manual" },
  ]);
  rt.evidence.addReadingItems(sourceItems());

  const kept: GeneratedItem[] = [
    {
      kind: "short",
      category: "reconhecer",
      prompt: "Pergunta 1",
      key: { kind: "short", answer: "resposta-1" },
      citations: [{ blockId: "p1-1", quote: "Trecho do bloco." }],
    },
    {
      kind: "short",
      category: "reconhecer",
      prompt: "Pergunta 2",
      key: { kind: "short", answer: "resposta-2" },
      citations: [{ blockId: "p1-1", quote: "Trecho do bloco." }],
    },
  ];
  const targets = chapterTargets(
    SOURCE,
    SOURCE_TITLE,
    { ord: 1, title: "Capítulo 1", startPage: 1, endPage: SOURCE_PAGES, origin: "manual" },
    kept,
    [],
  );
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${SOURCE}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, targets),
    "utf8",
  );
}

function legacyTarget(block?: Record<string, unknown>): Target {
  return {
    targetId: `${SOURCE}-cap1-reconhecer`,
    statement: "Reconhecer os conceitos do capítulo 1: Capítulo 1",
    domainId: READING_ID,
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production", "new_item_execution"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE,
      chapterOrd: 1,
      category: "reconhecer",
      itemId: `${SOURCE}-cap1-reconhecer-1`,
      ...(block === undefined ? {} : { block }),
    },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE],
  };
}

function saveLegacySession(
  rt: FakeRuntime,
  target: Target,
  sessionId = LEGACY_SESSION,
  slots: ExerciseState["slots"] = [],
): void {
  const harness = Harness.begin(readingPack, rt.store, sessionId, target);
  harness.openReading();
  const state = harness.snapshot();
  state.slots = slots;
  rt.store.save(state);
}

function activePlan(rt: FakeRuntime) {
  return rt.store.activeReadingPlan(SOURCE, 1);
}

function boundBlockOf(target: Target): Record<string, unknown> {
  const block = target.publicParameters["block"];
  assert.ok(block !== null && typeof block === "object" && !Array.isArray(block));
  return block as Record<string, unknown>;
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; resume: CommandDefinition; stub: StubContext }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s272-"));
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
  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      registerTool() {},
      sendUserMessage(text: string) {
        if (stub.rejectModel) throw new Error("429 Too Many Requests: insufficient balance");
        stub.sent.push(text);
      },
    },
    paths,
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  const studyModule = (await import(
    new URL("../../extensions/learning-os/commands/study.ts", import.meta.url).href
  )) as {
    register(rt: unknown): void;
  };
  const resumeModule = (await import(
    new URL("../../extensions/learning-os/commands/study-resume.ts", import.meta.url).href
  )) as { register(rt: unknown): void };
  studyModule.register(rt);
  resumeModule.register(rt);
  const resume = commands.get("study-resume");
  assert.ok(resume);

  try {
    await run({ rt, resume, stub });
  } finally {
    for (const close of [() => store.close(), () => evidence.close()]) {
      try {
        close();
      } catch {
        // Already closed by a restart test.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-272 — /study-resume rebinds a legacy reading session", () => {
  it("resuming a reading session without a block binds the chapter's current block instead", async () => {
    await withRuntime(async ({ rt, resume, stub }) => {
      seedBook(rt);
      saveLegacySession(rt, legacyTarget());

      await resume.handler(LEGACY_SESSION, stub.ctx);

      assert.ok(rt.session, stub.notifications.join("\n"));
      const target = rt.session.target;
      assert.equal(target.domainId, READING_ID);
      const block = boundBlockOf(target);
      assert.equal(block["sourceId"], SOURCE);
      assert.equal(block["chapterOrd"], 1);
      assert.equal(block["index"], 0);
      assert.equal(block["startPage"], 1);
      assert.equal(block["endPage"], 8);
      assert.equal(block["readOnly"], false);
      const snapshot = rt.session.harness.snapshot();
      assert.equal(snapshot.phase, "Input");
      assert.equal(snapshot.sourceVisibility, "visible");
      assert.match(stub.sent.at(-1) ?? "", /Bloco 1 de 4 · páginas 1–8/);
      assert.match(stub.notifications.join("\n"), /Retomando pelo bloco atual deste capítulo\./);

      const plan = activePlan(rt);
      assert.ok(plan);
      assert.equal(plan.origin, "auto");
      assert.deepEqual(
        plan.blocks.map((entry) => [entry.startPage, entry.endPage]),
        [
          [1, 8],
          [9, 16],
          [17, 24],
          [25, 32],
        ],
      );
      assert.notEqual(snapshot.sessionId, LEGACY_SESSION, "the legacy session is not resumed");
    });
  });

  it("the legacy session ends without filling slots or writing evidence", async () => {
    await withRuntime(async ({ rt, resume, stub }) => {
      seedBook(rt);
      const target = legacyTarget();
      const existingSlot = {
        targetId: target.targetId,
        slot: "later_retrieval" as const,
        attemptId: "legacy-attempt",
        filledAt: "2026-12-09T10:00:00.000Z",
      };
      saveLegacySession(rt, target, LEGACY_SESSION, [existingSlot]);
      const before = rt.store.load(LEGACY_SESSION);
      assert.ok(before);
      const evidenceBefore = {
        sources: rt.evidence.listSources?.().length ?? 1,
        items: rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).length,
      };

      await resume.handler(LEGACY_SESSION, stub.ctx);

      const after = rt.store.load(LEGACY_SESSION);
      assert.ok(after);
      assert.deepEqual(after.slots, before.slots, "the legacy session keeps its slots unchanged");
      assert.deepEqual(after.attempts, before.attempts, "the legacy session keeps its attempts");
      assert.equal(after.phase, before.phase, "the legacy row is left as history");
      assert.deepEqual(
        rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).map((item) => item.itemId),
        sourceItems().map((item) => item.itemId),
        "no evidence item is added or changed",
      );
      assert.equal(rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1 }).length, evidenceBefore.items);

      assert.ok(rt.session, stub.notifications.join("\n"));
      assert.notEqual(rt.session.harness.snapshot().sessionId, LEGACY_SESSION);
      assert.equal(boundBlockOf(rt.session.target)["index"], 0);
    });
  });

  it("resuming a session whose block matches the active plan keeps it", async () => {
    await withRuntime(async ({ rt, resume, stub }) => {
      seedBook(rt);
      const plan = rt.store.recordReadingPlan({
        sourceId: SOURCE,
        chapterOrd: 1,
        origin: "auto",
        blocks: [
          { startPage: 1, endPage: 8, title: null, readOnly: false },
          { startPage: 9, endPage: 16, title: null, readOnly: false },
          { startPage: 17, endPage: 24, title: null, readOnly: false },
          { startPage: 25, endPage: 32, title: null, readOnly: false },
        ],
        reason: null,
      });
      const target = legacyTarget({
        sourceId: SOURCE,
        chapterOrd: 1,
        index: 0,
        startPage: 1,
        endPage: 8,
        itemIds: [`${SOURCE}-cap1-reconhecer-1`, `${SOURCE}-cap1-reconhecer-2`],
        readOnly: false,
      });
      saveLegacySession(rt, target, "s-matching");

      await resume.handler("s-matching", stub.ctx);

      assert.ok(rt.session, stub.notifications.join("\n"));
      const snapshot = rt.session.harness.snapshot();
      assert.equal(snapshot.sessionId, "s-matching", "the matching session is resumed as is");
      assert.deepEqual(rt.session.target.publicParameters["block"], target.publicParameters["block"]);
      assert.equal(rt.store.listExercises(10).length, 1, "no new block session is created");
      assert.equal(activePlan(rt)?.version, plan.version);
      assert.equal(stub.sent.length, 0, "no new kickoff is sent");
      assert.match(stub.notifications.at(-1) ?? "", /Exercício .* retomado/);
      assert.equal(stub.notifications.join("\n").includes("Retomando pelo bloco atual"), false);
    });
  });

  it("rebinding works with a provider that rejects every model call", async () => {
    await withRuntime(async ({ rt, resume, stub }) => {
      seedBook(rt);
      saveLegacySession(rt, legacyTarget());
      stub.rejectModel = true;

      await resume.handler(LEGACY_SESSION, stub.ctx);

      assert.ok(rt.session, stub.notifications.join("\n"));
      const block = boundBlockOf(rt.session.target);
      assert.equal(block["index"], 0);
      assert.equal(block["startPage"], 1);
      assert.equal(block["endPage"], 8);
      const snapshot = rt.session.harness.snapshot();
      assert.equal(snapshot.phase, "Input");
      assert.equal(snapshot.sourceVisibility, "visible");
      assert.match(stub.notifications.join("\n"), /Retomando pelo bloco atual deste capítulo\./);
      assert.equal(
        stub.notifications.some((line) => /429|insufficient/i.test(line)),
        false,
        "no raw provider error",
      );
    });
  });
});
