/**
 * S-233 runtime — `/library chapters <fonte> --prune`.
 *
 * The real evidence and learner stores back the command. Prune finds the
 * front/back matter chapters, lists them with their item counts, asks the
 * S-180 confirm, removes only those chapter rows (keeping the remaining `ord`),
 * retires their active reading items and leaves attempts untouched. No model
 * call is made.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import { chapterTargets, type GeneratedItem } from "../../src/ingestion/reading-items.ts";
import { READING_ID } from "../../src/packs/reading/index.ts";
import type { ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore as Store } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { SqliteLearnerStore as LearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { loadView, type MaterialsView } from "../../web/views.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
  };
  paths: ProfilePaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: { snapshot(): ExerciseState; closeSource(): void }; target: Target } | null;
  refreshUi(): void;
}

interface StubHelper {
  readonly calls: number;
  readonly confirms: { title: string; message: string }[];
  readonly notifications: string[];
  readonly ctx: unknown;
}

const SOURCE = "livro";
const SESSION = "s-front-matter";
const ATTEMPT_ID = "a-front-matter-1";

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s233-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function stubHelper(confirms = true): StubHelper {
  const notifications: string[] = [];
  const confirmed: { title: string; message: string }[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "prune",
    api: "stub-prune",
    name: "Stub prune model",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async (title: string, message?: string) => {
        confirmed.push({ title, message: message ?? "" });
        return confirms;
      },
    },
    modelRegistry: {
      find(provider: string, id: string) {
        return provider === model.provider && id === model.id ? model : undefined;
      },
      async complete() {
        calls += 1;
        throw new Error("prune must not call the model");
      },
    },
  };
  return {
    get calls() {
      return calls;
    },
    confirms: confirmed,
    notifications,
    ctx,
  };
}

function openRuntime(dir: string): FakeRuntime {
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);
  return {
    pi: { registerCommand: () => {}, sendUserMessage: () => {} },
    paths,
    store: new LearnerStore(paths.learnerDb),
    evidence: new Store(paths.evidenceDb),
    session: null,
    refreshUi: () => {},
  };
}

async function loadCommand(rt: FakeRuntime, path: string, name: string): Promise<CommandDefinition> {
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (commandName, definition) => {
    commands.set(commandName, definition);
  };
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  const definition = commands.get(name);
  assert.ok(definition, `/${name} was registered`);
  return definition;
}

async function run(rt: FakeRuntime, helper: StubHelper, args: string): Promise<void> {
  const command = await loadCommand(rt, "commands/sources/library.ts", "library");
  await command.handler(args, helper.ctx);
}

function readingItem(itemId: string, chapterOrd: number, prompt: string): ReadingItemInput {
  return {
    itemId,
    sourceId: SOURCE,
    chapterOrd,
    kind: "short",
    category: "reconhecer",
    prompt,
    key: { kind: "short", answer: "resposta" },
    citations: [{ blockId: "b-1", quote: "texto da fonte" }],
    origin: "ai",
  };
}

/** A book with contents/preface, two real chapters and an index. */
function seedBook(rt: FakeRuntime): void {
  rt.evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "An Introduction to Mechanics",
    pages: 120,
  });
  rt.evidence.setChapters(SOURCE, [
    { ord: 1, title: "CONTENTS", startPage: 1, endPage: 6, origin: "outline" },
    { ord: 2, title: "PREFACE", startPage: 7, endPage: 10, origin: "outline" },
    { ord: 3, title: "1 Vectors and kinematics", startPage: 11, endPage: 50, origin: "outline" },
    { ord: 4, title: "2 Newton's laws", startPage: 51, endPage: 110, origin: "outline" },
    { ord: 5, title: "INDEX", startPage: 111, endPage: 120, origin: "outline" },
  ]);
  rt.evidence.addReadingItems([
    readingItem("livro-cap1-reconhecer-1", 1, "Qual é o título do Exemplo 4.18?"),
    readingItem("livro-cap1-reconhecer-2", 1, "Em que página fica o sumário?"),
    readingItem("livro-cap2-reconhecer-1", 2, "O que diz o prefácio?"),
    readingItem("livro-cap3-reconhecer-1", 3, "O que é um vetor?"),
    readingItem("livro-cap5-reconhecer-1", 5, "Qual é a página do índice?"),
  ]);
}

function seedAttemptOnFrontMatter(rt: FakeRuntime): void {
  const target: Target = {
    targetId: "livro-cap1-reconhecer",
    statement: "Reconhecer os conceitos do capítulo 1: CONTENTS",
    domainId: "reading.generic",
    domainVersion: "1",
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE,
      chapterOrd: 1,
      category: "reconhecer",
      itemId: "livro-cap1-reconhecer-1",
    },
  };
  const attempt: Attempt = {
    attemptId: ATTEMPT_ID,
    targetId: target.targetId,
    sessionId: SESSION,
    phase: "ClosedAttempt",
    itemId: "livro-cap1-reconhecer-1",
    production: "exemplo 4.18",
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    createdAt: "2026-12-01T12:00:00.000Z",
  };
  const state: ExerciseState = {
    sessionId: SESSION,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: "livro-cap1-reconhecer-1",
      publicParameters: target.publicParameters,
      kind: "original",
    },
    attempts: [attempt],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
  };
  rt.store.save(state);
}

/** Writes the S-139 overlay for what remains of chapter 3 after the prune. */
function seedChapter3Target(rt: FakeRuntime): void {
  const chapter = rt.evidence.chapters(SOURCE).find((candidate) => candidate.ord === 3);
  assert.ok(chapter, "chapter 3 exists before the prune");
  const kept: GeneratedItem[] = [1, 2].map((index) => ({
    kind: "short",
    category: "reconhecer",
    prompt: `O que é um vetor (${index})?`,
    key: { kind: "short", answer: "resposta" },
    citations: [{ blockId: "b-1", quote: "texto da fonte" }],
  }));
  const targets = chapterTargets(SOURCE, "An Introduction to Mechanics", chapter, kept, []);
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${SOURCE}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, targets),
    "utf8",
  );
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

function withBook(
  run: (context: { rt: FakeRuntime; helper: StubHelper }) => Promise<void>,
  confirms = true,
): Promise<void> {
  return withTempDir(async (dir) => {
    const rt = openRuntime(dir);
    const helper = stubHelper(confirms);
    try {
      seedBook(rt);
      await run({ rt, helper });
    } finally {
      rt.store.close();
      rt.evidence.close();
    }
  });
}

describe("S-233 runtime — /library chapters --prune", () => {
  it("prune lists front and back matter chapters with their item counts and asks to confirm", async () => {
    await withBook(async ({ rt, helper }) => {
      await run(rt, helper, `chapters ${SOURCE} --prune`);

      assert.equal(helper.confirms.length, 1, "the learner confirms before anything changes");
      const confirm = helper.confirms[0];
      assert.ok(confirm, "one confirm was shown");
      const text = `${confirm.title}\n${confirm.message}`;
      for (const title of ["CONTENTS", "PREFACE", "INDEX"]) {
        assert.match(text, new RegExp(title), `${title} is listed`);
      }
      assert.match(text, /CONTENTS · 2 perguntas/);
      assert.match(text, /PREFACE · 1 pergunta/);
      assert.match(text, /INDEX · 1 pergunta/);
      assert.match(text, /remover 3 seções de sumário\/índice \(4 perguntas serão aposentadas\)/);
      assert.ok(!text.includes("1 Vectors and kinematics"), "real chapters are not listed");
      assert.ok(!text.includes("2 Newton's laws"));
    });
  });

  it("confirming removes those chapters and retires their items without deleting attempts", async () => {
    await withBook(async ({ rt, helper }) => {
      seedAttemptOnFrontMatter(rt);
      const beforeAttempts = rt.store.load(SESSION)?.attempts;
      assert.equal(beforeAttempts?.length, 1);

      await run(rt, helper, `chapters ${SOURCE} --prune`);

      assert.deepEqual(
        rt.evidence.chapters(SOURCE),
        [
          { ord: 3, title: "1 Vectors and kinematics", startPage: 11, endPage: 50, origin: "outline" },
          { ord: 4, title: "2 Newton's laws", startPage: 51, endPage: 110, origin: "outline" },
        ],
        "only the front/back matter rows are gone and the rest keep their ord",
      );

      for (const itemId of [
        "livro-cap1-reconhecer-1",
        "livro-cap1-reconhecer-2",
        "livro-cap2-reconhecer-1",
        "livro-cap5-reconhecer-1",
      ]) {
        assert.equal(rt.evidence.readingItem(itemId)?.status, "retired", `${itemId} is retired, not deleted`);
      }
      assert.equal(
        rt.evidence.readingItem("livro-cap3-reconhecer-1")?.status,
        "active",
        "a real chapter item stays active",
      );

      const state = rt.store.load(SESSION);
      assert.deepEqual(state?.attempts, beforeAttempts, "attempts and history are untouched");
      assert.equal(rt.store.listSessions()[0]?.targetId, "livro-cap1-reconhecer", "the session remains in history");
    });
  });

  it("a cancelled confirm changes nothing", async () => {
    await withBook(async ({ rt, helper }) => {
      const beforeChapters = rt.evidence.chapters(SOURCE);
      const beforeItems = rt.evidence.readingItems({ sourceId: SOURCE });
      await run(rt, helper, `chapters ${SOURCE} --prune`);

      assert.equal(helper.confirms.length, 1);
      assert.deepEqual(rt.evidence.chapters(SOURCE), beforeChapters, "chapters are unchanged");
      assert.deepEqual(rt.evidence.readingItems({ sourceId: SOURCE }), beforeItems, "items are unchanged");
    }, false);
  });

  it("prune makes no model call", async () => {
    await withBook(async ({ rt, helper }) => {
      await run(rt, helper, `chapters ${SOURCE} --prune`);

      assert.equal(helper.calls, 0, "the prune helper never calls a model");
      assert.deepEqual(usageRows(rt.paths.learnerDb), [], "the usage ledger stays empty");
    });
  });

  it("prune removes chapters and retires their questions in one transaction", async () => {
    await withBook(async ({ rt, helper }) => {
      const beforeChapters = rt.evidence.chapters(SOURCE);
      const beforeItems = rt.evidence.readingItems({ sourceId: SOURCE });
      const db = new DatabaseSync(rt.paths.evidenceDb);
      try {
        db.exec(
          `CREATE TRIGGER fail_retire BEFORE UPDATE OF status ON reading_items
           WHEN NEW.status = 'retired'
           BEGIN
             SELECT RAISE(ABORT, 'forced retirement failure');
           END`,
        );
      } finally {
        db.close();
      }

      await run(rt, helper, `chapters ${SOURCE} --prune`);

      assert.equal(helper.confirms.length, 1, "the prune was confirmed");
      assert.deepEqual(rt.evidence.chapters(SOURCE), beforeChapters, "the chapter delete rolled back");
      assert.deepEqual(rt.evidence.readingItems({ sourceId: SOURCE }), beforeItems, "no question was retired");
    });
  });

  it("after a prune the remaining chapters keep their ord and are still listed and studied", async () => {
    await withBook(async ({ rt, helper }) => {
      seedChapter3Target(rt);
      await run(rt, helper, `chapters ${SOURCE} --prune`);

      assert.deepEqual(
        rt.evidence.chapters(SOURCE).map((chapter) => chapter.ord),
        [3, 4],
        "the remaining chapters keep their ord",
      );

      const view = loadView(rt.paths, "materials") as unknown as MaterialsView;
      const listed = view.sources[0]?.chapters ?? [];
      assert.deepEqual(
        listed.map((chapter) => chapter.ord),
        [3, 4],
        "the Biblioteca list reads the remaining chapters by ord",
      );
      assert.equal(view.sources[0]?.chapterCount, 2);

      const study = await loadCommand(rt, "commands/study.ts", "study");
      await study.handler(`${SOURCE} --chapter 3`, helper.ctx);
      assert.ok(rt.session, "the remaining chapter is still found and studied");
      assert.equal(rt.session.target.targetId, "livro-cap3-reconhecer");
      assert.equal(rt.session.target.publicParameters["chapterOrd"], 3);
    });
  });
});
