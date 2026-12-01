/**
 * S-138 runtime — an upheld contest on a reading item retires it (ADR-016 §5).
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * the SQLite stores and the contest command are real. The reading pack resolves
 * keys through the store-backed resolver the extension installs at startup.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import {
  parseSubmission,
  READING_ID,
  READING_VERSION,
  readingPack,
  setReadingResolver,
  varyItem,
} from "../../src/packs/reading/index.ts";
import type { ReadingItemInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendMessage?(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

const SOURCE = "livro-intro";
const SESSION = "s-reading-1";
const ITEM = "r-rec-1";
const OTHER_ITEM = "r-rec-3";

const ITEMS: readonly ReadingItemInput[] = [
  {
    itemId: ITEM,
    sourceId: SOURCE,
    chapterOrd: 1,
    kind: "multiple_choice",
    category: "reconhecer",
    prompt: "Qual processo transforma luz em energia química?",
    options: ["Respiração", "Fotossíntese", "Digestão"],
    key: { kind: "multiple_choice", answer: "Fotossíntese" },
    citations: [{ blockId: "b-1", quote: "A fotossíntese converte luz em energia química." }],
    origin: "ai",
  },
  {
    itemId: OTHER_ITEM,
    sourceId: SOURCE,
    chapterOrd: 1,
    kind: "short",
    category: "reconhecer",
    prompt: "Nomeie o pigmento que capta a luz.",
    key: { kind: "short", answer: "clorofila" },
    citations: [{ blockId: "b-1", quote: "A clorofila capta a luz." }],
    origin: "ai",
  },
];

let tick = 0;
const clock: Clock = { now: () => new Date(Date.UTC(2026, 11, 1, 12, 0, tick++)), id: () => `id-${tick++}` };

function readingTarget(): Target {
  return {
    targetId: `${SOURCE}-cap1-reconhecer`,
    statement: "Responder, com a fonte fechada, ao item do capítulo.",
    domainId: READING_ID,
    domainVersion: READING_VERSION,
    retention: "fluente",
    requiredSlots: readingPack.defaultSlots("fluente"),
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE, chapterOrd: 1, category: "reconhecer", itemId: ITEM },
  };
}

function captureUi(): { notifications: string[]; ctx: unknown } {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadStores(): Promise<StoresModule> {
  const url = new URL("../../extensions/learning-os/stores.ts", import.meta.url).href;
  return (await import(url)) as StoresModule;
}

async function loadContest(): Promise<RegisterModule> {
  const url = new URL("../../extensions/learning-os/commands/contest.ts", import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function answer(harness: Harness, written: string): void {
  const read = harness.acceptTurn({
    phase: "Target",
    actionKind: "read",
    instruction: "Leia o trecho indicado.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(read.status, "accepted");
  const attempt = harness.acceptTurn({
    phase: "Input",
    actionKind: "attempt",
    instruction: "Responda com a fonte fechada.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  assert.equal(attempt.status, "accepted");
  harness.submitAttempt(written);
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition> }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s138-reading-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);
  handles.evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:livro-intro",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Introdução",
    pages: 30,
  });
  handles.evidence.addReadingItems(ITEMS);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendMessage() {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  const contest = await loadContest();
  contest.register(rt);

  try {
    await run({ rt, commands });
  } finally {
    handles.store.close();
    handles.evidence.close();
    setReadingResolver(null);
    rmSync(dir, { recursive: true, force: true });
  }
}

afterEach(() => setReadingResolver(null));

describe("S-138 runtime — an upheld contest retires a reading item", () => {
  it("an upheld contest on a reading item retires it and it is never drawn again", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const target = readingTarget();
      const harness = Harness.begin(readingPack, rt.store, SESSION, target, clock);
      rt.session = { harness, target };

      answer(harness, "a");
      const contested = harness.snapshot().attempts.at(-1);
      assert.ok(contested, "the wrong answer was recorded");
      assert.equal(contested.verification?.ok, false);

      const ui = captureUi();
      await command(commands, "contest").handler("A letra B é a correta.", ui.ctx);
      const contest = rt.store.listContests(SESSION)[0];
      assert.ok(contest, "the contest was recorded");

      assert.equal(rt.evidence.readingItem(ITEM)?.status, "active", "active before the decision");
      await command(commands, "contest-decide").handler(`${contest.contestId} upheld a chave confere.`, ui.ctx);

      assert.equal(rt.store.getContest(contest.contestId)?.outcome, "upheld");
      assert.equal(rt.evidence.readingItem(ITEM)?.status, "retired", "an upheld contest retires the item");
      assert.deepEqual(
        rt.evidence.readingItems({ sourceId: SOURCE, chapterOrd: 1, status: "active" }).map((item) => item.itemId),
        [OTHER_ITEM],
        "the retired item leaves the active pool",
      );

      // The verifier no longer accepts the retired key, and varyItem never draws
      // it again: the chapter's only remaining item is the other one.
      const retiredTarget: Target = { ...target, publicParameters: { ...target.publicParameters, itemId: ITEM } };
      assert.equal(readingPack.verify(retiredTarget, parseSubmission("b").values).ok, false);
      const varied = varyItem(retiredTarget.publicParameters, 0);
      assert.equal(varied.publicParameters["itemId"], OTHER_ITEM);
      assert.notEqual(varied.publicParameters["itemId"], ITEM);

      // A later session on the same chapter draws only the active item.
      const next = Harness.begin(readingPack, rt.store, "s-reading-2", readingTarget(), clock);
      assert.equal(next.snapshot().currentItem.publicParameters["itemId"], ITEM);
      const nextVaried = varyItem(next.snapshot().currentItem.publicParameters, 0);
      assert.equal(nextVaried.publicParameters["itemId"], OTHER_ITEM);
    });
  });
});
