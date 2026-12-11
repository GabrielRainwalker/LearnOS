/**
 * S-58 runtime — `/note` appends to the learner's Markdown notebook.
 *
 * The first test drives the real Pi runtime with the scripted model: a closed
 * attempt is resumed from SQLite, `/note` writes the file and the model is
 * never asked anything (a command is not an attempt: the `input` hook never
 * sees it).
 *
 * The second test uses the small fake host, as the S-56/S-57 runtime tests do,
 * so the active profile's notes folder is observable.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { after, before, describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { notebookFile } from "../../src/state/notebook.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";
import { createStubModel, loadPiRuntime, openLearningOsSession } from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: { phase: string }; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface NoteModule {
  register(runtime: FakeRuntime): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
  switchProfile(runtime: FakeRuntime, profile: string): { created: boolean };
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

function exercise(sessionId: string): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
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
  };
}

function seedLearner(path: string, state: ExerciseState): void {
  const store = new SqliteLearnerStore(path);
  try {
    store.save(state);
  } finally {
    store.close();
  }
}

function readAttemptCount(path: string): number {
  const store = new SqliteLearnerStore(path);
  try {
    const sessionId = store.listSessions()[0]?.sessionId;
    assert.ok(sessionId, "the learner state is on disk");
    const state = store.load(sessionId);
    assert.ok(state, "the learner state loads");
    return state.attempts.length;
  } finally {
    store.close();
  }
}

function captureUi(): CapturedUi {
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

async function loadNoteCommand(): Promise<NoteModule> {
  const url = new URL("../../extensions/learning-os/commands/data/note.ts", import.meta.url).href;
  return (await import(url)) as NoteModule;
}

const savedProfileDir = process.env["LEARNING_OS_PROFILE_DIR"];

before(() => {
  delete process.env["LEARNING_OS_PROFILE_DIR"];
});

after(() => {
  if (savedProfileDir === undefined) delete process.env["LEARNING_OS_PROFILE_DIR"];
  else process.env["LEARNING_OS_PROFILE_DIR"] = savedProfileDir;
});

describe("S-58 runtime — /note", () => {
  it("/note during a closed attempt writes the file, records no attempt and makes no model request", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s58-closed-"));
    seedLearner(join(dataDir, "learner.sqlite"), exercise("s-notebook"));
    const stateBefore = readAttemptCount(join(dataDir, "learner.sqlite"));

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      // A closed attempt is loaded from SQLite; no model run starts.
      await session.prompt("/study-resume");
      await session.prompt("/note refazer a conta com calma, conferir o d_hkl");

      assert.equal(stub.calls, 0, "/note asked the model nothing");

      const file = notebookFile(join(dataDir, "notes"), new Date());
      assert.equal(existsSync(file), true, "the day's notebook was created");
      const content = readFileSync(file, "utf8");
      assert.match(content, /^# Caderno — \d{4}-\d{2}-\d{2}\n/, "the file has the day's header");
      assert.match(
        content,
        /^## \d{2}:\d{2} — ponder-bragg-2theta \(ClosedAttempt\)$/m,
        "the entry names the target and the phase",
      );
      assert.ok(content.includes("refazer a conta com calma, conferir o d_hkl"), "the note text is in the file");

      assert.equal(
        readAttemptCount(join(dataDir, "learner.sqlite")),
        stateBefore,
        "the note is not recorded as an attempt",
      );
    } finally {
      session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("/note writes into the active profile's notes folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-s58-profile-"));
    const stores = await loadStores();
    const paths = stores.resolveDataPaths({ LEARNING_OS_DATA_DIR: dir });
    const handles = stores.openStores(paths);

    const commands = new Map<string, CommandDefinition>();
    const rt: FakeRuntime = {
      pi: {
        registerCommand(name, definition) {
          commands.set(name, definition);
        },
      },
      paths,
      store: handles.store,
      evidence: handles.evidence,
      session: null,
      refreshUi: () => {},
    };

    const noteModule = await loadNoteCommand();
    noteModule.register(rt);
    const note = commands.get("note");
    assert.ok(note, "/note is registered in the data lane");

    try {
      const ui = captureUi();
      assert.equal(rt.paths.notesDir, join(dir, "profiles", "default", "notes"));

      await note.handler("comprar café e revisar a lei de Bragg", ui.ctx);
      const firstFile = notebookFile(rt.paths.notesDir, new Date());
      assert.equal(existsSync(firstFile), true, "the note lands in the default profile's notes folder");
      assert.ok(readFileSync(firstFile, "utf8").includes("comprar café e revisar a lei de Bragg"));
      // S-193 — the notification carries the platform separator; compare in `/`.
      assert.match((ui.notifications.at(-1) ?? "").replaceAll(sep, "/"), /^anotado em .*notes\/\d{4}-\d{2}-\d{2}\.md$/);
      const defaultContent = readFileSync(firstFile, "utf8");

      await note.handler("", ui.ctx);
      const summary = ui.notifications.at(-1) ?? "";
      assert.ok(summary.includes(firstFile), "the summary names today's file");
      assert.match(summary, /1 entrada\b/, "the summary counts the entries");

      const switched = stores.switchProfile(rt, "ana");
      assert.equal(switched.created, true);
      assert.equal(rt.paths.notesDir, join(dir, "profiles", "ana", "notes"));
      rt.refreshUi(ui.ctx);

      await note.handler("nota da ana", ui.ctx);
      const anaFile = notebookFile(rt.paths.notesDir, new Date());
      assert.equal(existsSync(anaFile), true, "the note follows the active profile");
      assert.ok(readFileSync(anaFile, "utf8").includes("nota da ana"));
      assert.equal(readFileSync(firstFile, "utf8"), defaultContent, "the other profile's notebook is untouched");
    } finally {
      try {
        rt.store.close();
      } catch {
        // A profile switch may already have closed the previous store.
      }
      try {
        rt.evidence.close();
      } catch {
        // Same.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
