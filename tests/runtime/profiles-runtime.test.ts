/**
 * S-57 runtime — `/profile` switches profiles without restarting Pi.
 *
 * `LEARNING_OS_PROFILE_DIR` is **unset** in this file (and restored afterwards),
 * so the real resolution path runs: adoption of V2.0 data, the active profile,
 * and the profile directories. The Pi host is a small fake that records the
 * command handlers, as in the S-56 runtime test; the stores, SQLite files and
 * `Harness` are real.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { listBackups, verifyBackup } from "../../src/state/backup.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { activeProfile, type ProfilePaths } from "../../src/state/profiles.ts";

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<void> | void;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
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

interface ProfileModule {
  register(runtime: FakeRuntime): void;
}

interface ResumeModule {
  register(runtime: FakeRuntime): void;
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

const savedProfileDir = process.env["LEARNING_OS_PROFILE_DIR"];

before(() => {
  delete process.env["LEARNING_OS_PROFILE_DIR"];
});

after(() => {
  if (savedProfileDir === undefined) delete process.env["LEARNING_OS_PROFILE_DIR"];
  else process.env["LEARNING_OS_PROFILE_DIR"] = savedProfileDir;
});

/** Dynamic imports: the modules' `runtime.ts` import is type-only. */
async function loadStores(): Promise<StoresModule> {
  const url = new URL("../../extensions/learning-os/stores.ts", import.meta.url).href;
  return (await import(url)) as StoresModule;
}

async function loadCommand<T>(name: "profile" | "study-resume"): Promise<T> {
  const path = name === "profile" ? "data/profile.ts" : "study-resume.ts";
  const url = new URL(`../../extensions/learning-os/commands/${path}`, import.meta.url).href;
  return (await import(url)) as T;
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

function seedLearner(path: string, states: readonly ExerciseState[]): void {
  const store = new SqliteLearnerStore(path);
  try {
    for (const state of states) store.save(state);
  } finally {
    store.close();
  }
}

async function withRuntime(
  run: (context: {
    dir: string;
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    stores: StoresModule;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-profiles-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({ LEARNING_OS_DATA_DIR: dir });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
      sendUserMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  const profile = await loadCommand<ProfileModule>("profile");
  profile.register(rt);
  const resume = await loadCommand<ResumeModule>("study-resume");
  resume.register(rt);

  try {
    await run({ dir, rt, commands, stores });
  } finally {
    try {
      rt.store.close();
    } catch {
      // A switch may already have closed the previous store.
    }
    try {
      rt.evidence.close();
    } catch {
      // Same.
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

describe("S-57 runtime — /profile", () => {
  it("/profile switches without restart and the other profile's exercise is not visible", async () => {
    await withRuntime(async ({ dir, rt, commands }) => {
      const ui = captureUi();
      const profile = command(commands, "profile");
      rt.store.save(exercise("s-ana"));

      await profile.handler("ana", ui.ctx);

      assert.equal(rt.paths.profile, "ana");
      assert.equal(rt.paths.learnerDb, join(dir, "profiles", "ana", "learner.sqlite"));
      assert.equal(existsSync(rt.paths.learnerDb), true);
      assert.equal(readFileSync(join(dir, "active-profile"), "utf8").trim(), "ana");
      assert.equal(rt.session, null, "the in-memory exercise is dropped");
      assert.equal(rt.store.listExercises(1).length, 0, "ana's profile does not see the default exercise");
      assert.match(ui.notifications.at(-1) ?? "", /criado e ativado/);

      const defaultLearner = join(dir, "profiles", "default", "learner.sqlite");
      const stillThere = new SqliteLearnerStore(defaultLearner);
      try {
        assert.deepEqual(
          stillThere.listExercises(1).map((summary) => summary.sessionId),
          ["s-ana"],
          "the default profile kept its exercise on disk",
        );
      } finally {
        stillThere.close();
      }

      await profile.handler("", ui.ctx);
      const listing = ui.notifications.at(-1) ?? "";
      assert.match(listing, /\* ana/, "the active profile is marked");
      assert.match(listing, /\n {2}default/, "the other profile is listed");

      await profile.handler("default", ui.ctx);
      assert.equal(rt.paths.profile, "default");
      assert.deepEqual(
        rt.store.listExercises(1).map((summary) => summary.sessionId),
        ["s-ana"],
        "coming back shows the default exercise again",
      );
      assert.match(ui.notifications.at(-1) ?? "", /ativado/);
    });
  });

  it("switching away during a closed attempt and back restores it with /study-resume", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      const profile = command(commands, "profile");
      const resume = command(commands, "study-resume");

      const harness = Harness.begin(crystallographyPack, rt.store, "s-closed", target);
      harness.closeSource();
      rt.session = { harness, target };
      const before = harness.snapshot();
      assert.equal(before.phase, "ClosedAttempt");
      assert.equal(before.sourceVisibility, "hidden");

      await profile.handler("outro", ui.ctx);
      const afterLeave = rt.session;
      assert.equal(afterLeave, null);
      assert.equal(activeProfile(rt.paths.dataDir), "outro");

      await profile.handler("default", ui.ctx);
      const afterReturn = rt.session;
      assert.equal(afterReturn, null, "the exercise is opened only by /study-resume");

      await resume.handler("", ui.ctx);
      assert.ok(rt.session, "/study-resume reattaches the exercise");
      assert.deepEqual(rt.session?.harness.snapshot(), before, "the closed attempt returns exactly");
      assert.match(ui.notifications.at(-1) ?? "", /retomado \(fase ClosedAttempt\)/);
    });
  });

  it("the extension loads on a V2.0 data dir and the learner's exercise is in the default profile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-profiles-legacy-"));
    try {
      const original = exercise("s-legacy");
      seedLearner(join(dir, "learner.sqlite"), [original]);
      new SqliteEvidenceStore(join(dir, "evidence.sqlite")).close();
      mkdirSync(join(dir, "sources", "bragg"), { recursive: true });
      writeFileSync(join(dir, "sources", "bragg", "blocks.json"), "{}\n", "utf8");

      const stores = await loadStores();
      const paths = stores.resolveDataPaths({ LEARNING_OS_DATA_DIR: dir });

      assert.equal(paths.profile, "default");
      assert.equal(paths.learnerDb, join(dir, "profiles", "default", "learner.sqlite"));
      assert.equal(paths.evidenceDb, join(dir, "profiles", "default", "evidence.sqlite"));
      assert.equal(paths.sourcesDir, join(dir, "profiles", "default", "sources"));
      assert.equal(activeProfile(dir), "default");
      assert.equal(existsSync(join(dir, "learner.sqlite")), false, "the V2.0 root database moved");
      assert.equal(existsSync(paths.sourcesDir), true);

      const store = new SqliteLearnerStore(paths.learnerDb);
      try {
        assert.deepEqual(
          store.listSessions().map((summary) => summary.sessionId),
          ["s-legacy"],
          "the learner's exercise is in the default profile",
        );
      } finally {
        store.close();
      }

      const backups = listBackups(join(dir, "backups"));
      assert.equal(backups.length, 2, "both databases have a pre-profile-move backup");
      for (const record of backups) {
        assert.equal(record.reason, "pre-profile-move");
        assert.deepEqual(verifyBackup(record), [], `${record.backupId} verifies`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
