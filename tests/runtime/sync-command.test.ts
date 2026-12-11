/**
 * S-164 runtime — `/sync` through its command module with real stores.
 *
 * The Pi host is a small fake that records the handler; the SQLite stores, the
 * bundle files and the backups are real. Each test uses two data folders, as
 * two computers would.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { listBackups } from "../../src/state/backup.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: {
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
  };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: unknown;
  refreshUi(ctx: unknown): void;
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

function exercise(sessionId: string, attemptId: string): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [
      {
        attemptId,
        targetId: target.targetId,
        sessionId,
        phase: "ClosedAttempt",
        itemId: target.targetId,
        production: "d = 0,2087 nm; θ = 21,7°; 2θ = 43,4°",
        values: { dhkl_nm: 0.2087, theta_deg: 21.7, two_theta_deg: 43.4 },
        sourceVisibility: "hidden",
        hintLevel: "none",
        itemTaintedAtProduction: false,
        createdAt: "2026-12-03T09:00:00.000Z",
      },
    ],
    slots: [{ targetId: target.targetId, slot: "closed_production", attemptId, filledAt: "2026-12-03T09:00:00.000Z" }],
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

async function loadSyncCommand(): Promise<(runtime: FakeRuntime) => void> {
  const url = new URL("../../extensions/learning-os/commands/data/sync.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: FakeRuntime): void };
  return module.register;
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

function pathsFor(dataDir: string) {
  return {
    dataDir,
    profile: "default",
    dir: dataDir,
    learnerDb: join(dataDir, "learner.sqlite"),
    evidenceDb: join(dataDir, "evidence.sqlite"),
    sourcesDir: join(dataDir, "sources"),
    figuresDir: join(dataDir, "figures"),
    notesDir: join(dataDir, "notes"),
    backupsDir: join(dataDir, "backups"),
    catalogDir: join(dataDir, "catalog"),
    profileLocked: false,
  };
}

async function openRuntime(dataDir: string): Promise<{ rt: FakeRuntime; commands: Map<string, CommandDefinition> }> {
  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    paths: pathsFor(dataDir),
    store: new SqliteLearnerStore(join(dataDir, "learner.sqlite")),
    evidence: new SqliteEvidenceStore(join(dataDir, "evidence.sqlite")),
    session: null,
    refreshUi: () => {},
  };
  const register = await loadSyncCommand();
  register(rt);
  return { rt, commands };
}

function closeRuntime(rt: FakeRuntime): void {
  try {
    rt.store.close();
  } catch {
    // A command may have replaced the store; closing twice is harmless.
  }
  try {
    rt.evidence.close();
  } catch {
    // Same.
  }
}

function command(commands: Map<string, CommandDefinition>): CommandDefinition {
  const definition = commands.get("sync");
  assert.ok(definition, "/sync is registered in the data lane");
  return definition;
}

function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "learnos-sync-runtime-"));
  return run(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

function preSyncRecords(dataDir: string): Array<{ kind: string; reason: string; file: string }> {
  const directory = join(dataDir, "backups");
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sqlite.json"))
    .map(
      (name) =>
        JSON.parse(readFileSync(join(directory, name), "utf8")) as { kind: string; reason: string; file: string },
    );
}

describe("S-164 runtime — /sync", () => {
  it("export then import on a second data dir carries attempts and slots", async () => {
    await withRoot(async (root) => {
      const first = join(root, "pc");
      const second = join(root, "notebook");
      const folder = join(root, "drive");
      const source = await openRuntime(first);
      try {
        source.rt.store.save(exercise("session-1", "attempt-1"));
        const ui = captureUi();
        await command(source.commands).handler(`export ${folder}`, ui.ctx);
        assert.match(ui.notifications.at(-1) ?? "", /exportado/i);
      } finally {
        closeRuntime(source.rt);
      }

      const destination = await openRuntime(second);
      try {
        const ui = captureUi();
        await command(destination.commands).handler(`import ${folder}`, ui.ctx);
        assert.match(ui.notifications.at(-1) ?? "", /importado/i);

        const state = destination.rt.store.load("session-1");
        assert.ok(state, "the imported session loads");
        assert.equal(state.attempts.length, 1, "the attempt came with the bundle");
        assert.equal(state.attempts[0]?.attemptId, "attempt-1");
        assert.deepEqual(
          state.slots.map((slot) => slot.slot),
          ["closed_production"],
          "the filled slot came with the bundle",
        );
      } finally {
        closeRuntime(destination.rt);
      }
    });
  });

  it("import takes pre-sync backups before swapping", async () => {
    await withRoot(async (root) => {
      const first = join(root, "pc");
      const second = join(root, "notebook");
      const folder = join(root, "drive");
      const source = await openRuntime(first);
      try {
        source.rt.store.save(exercise("session-1", "attempt-1"));
        await command(source.commands).handler(`export ${folder}`, captureUi().ctx);
      } finally {
        closeRuntime(source.rt);
      }

      const destination = await openRuntime(second);
      try {
        const before = readFileSync(destination.rt.paths.learnerDb);
        await command(destination.commands).handler(`import ${folder}`, captureUi().ctx);

        const records = preSyncRecords(second);
        assert.deepEqual(records.map((record) => record.kind).sort(), ["evidence", "learner"]);
        assert.ok(
          records.every((record) => record.reason === "pre-sync"),
          "both backups use the pre-sync reason",
        );
        for (const record of records) {
          assert.ok(existsSync(record.file), `${record.kind} backup exists on disk`);
        }
        const listed = listBackups(join(second, "backups"));
        assert.deepEqual(
          listed.map((record) => record.reason),
          ["pre-sync", "pre-sync"],
          "the S-56 machinery lists both pre-sync backups",
        );
        assert.notDeepEqual(readFileSync(destination.rt.paths.learnerDb), before, "the learner file was swapped");
      } finally {
        closeRuntime(destination.rt);
      }
    });
  });

  it("the bundle never contains auth.json or keys", async () => {
    await withRoot(async (root) => {
      const first = join(root, "pc");
      const folder = join(root, "drive");
      const source = await openRuntime(first);
      try {
        const SENTINELA_FICTICIA = "SENTINELA_FICTICIA_nao_e_uma_chave";
        writeFileSync(join(first, "auth.json"), JSON.stringify({ key: SENTINELA_FICTICIA }));
        writeFileSync(join(first, "models.json"), JSON.stringify({ model: "stub" }));
        mkdirSync(join(first, "notes"), { recursive: true });
        writeFileSync(join(first, "notes", "lembretes.md"), SENTINELA_FICTICIA);
        writeFileSync(join(first, "paper.pdf"), "not really a pdf");

        source.rt.store.save(exercise("session-1", "attempt-1"));
        await command(source.commands).handler(`export ${folder}`, captureUi().ctx);

        const bundle = join(folder, "learning-os-sync", "default");
        assert.deepEqual(readdirSync(bundle).sort(), ["evidence.db", "learner.db", "manifest.json"]);
        for (const name of readdirSync(bundle)) {
          assert.ok(!name.includes("auth"), `${name} is not auth.json`);
          assert.ok(!name.endsWith(".pdf"), `${name} is not a PDF`);
        }
        const manifest = readFileSync(join(bundle, "manifest.json"), "utf8");
        assert.ok(!manifest.includes(SENTINELA_FICTICIA), "the manifest carries no key");
      } finally {
        closeRuntime(source.rt);
      }
    });
  });

  it("a folder inside a git working tree is refused", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".git"));
      const folder = join(root, "drive");
      const source = await openRuntime(join(root, "pc"));
      try {
        const ui = captureUi();
        await command(source.commands).handler(`export ${folder}`, ui.ctx);
        assert.match(ui.notifications.at(-1) ?? "", /Git/i);
        assert.equal(existsSync(join(folder, "learning-os-sync")), false, "no bundle was written");
      } finally {
        closeRuntime(source.rt);
      }
    });
  });
});
