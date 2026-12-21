/**
 * S-165 runtime — the start-of-session notice and the shutdown export.
 *
 * The stores, bundles and settings rows are real. The Pi host is replaced by a
 * tiny context that records notifications; the start check must never swap a
 * database, and a failed export must never stop the session from closing.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { SyncNoticeContext, SyncRuntime } from "../../extensions/learning-os/sync-notice.ts";
import { checkSyncAtStart, exportSyncAtShutdown, syncNoticePath } from "../../extensions/learning-os/sync-notice.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { exportBundle, newestBundle, readLocalClock, writeSyncState } from "../../src/state/sync.ts";
import { saveSyncSettings } from "../../web/config.ts";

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

interface RuntimeFixture extends SyncRuntime {
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
}

interface CapturedUi {
  notifications: string[];
  ctx: SyncNoticeContext;
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      ui: {
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

function openRuntime(dataDir: string): RuntimeFixture {
  const layout = profilePaths(dataDir, "default");
  ensureProfile(layout);
  new SqliteLearnerStore(layout.learnerDb).close();
  new SqliteEvidenceStore(layout.evidenceDb).close();
  return {
    paths: {
      dataDir,
      profile: layout.profile,
      learnerDb: layout.learnerDb,
      evidenceDb: layout.evidenceDb,
      backupsDir: layout.backupsDir,
    },
    store: new SqliteLearnerStore(layout.learnerDb),
    evidence: new SqliteEvidenceStore(layout.evidenceDb),
  };
}

function settingsDb(runtime: RuntimeFixture): DatabaseSync {
  return new DatabaseSync(runtime.paths.learnerDb);
}

function configureSync(runtime: RuntimeFixture, settings: { folder: string; autoExport: boolean }): void {
  const db = settingsDb(runtime);
  try {
    saveSyncSettings(db, settings);
  } finally {
    db.close();
  }
}

function attemptCount(runtime: RuntimeFixture): number {
  const db = new DatabaseSync(runtime.paths.learnerDb, { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM attempts").get() as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  } finally {
    db.close();
  }
}

function close(runtime: RuntimeFixture): void {
  try {
    runtime.store.close();
  } catch {
    // A test may already have closed it.
  }
  try {
    runtime.evidence.close();
  } catch {
    // Same.
  }
}

async function withRoot(run: (root: string) => void): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "learnos-sync-notice-"));
  try {
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("S-165 — synced folder notice", () => {
  it("a newer bundle from the other device raises the notice and imports nothing", async () => {
    await withRoot((root) => {
      const folder = join(root, "drive");
      const pc = openRuntime(join(root, "pc"));
      try {
        pc.store.save(exercise("session-1", "attempt-1"));
        writeSyncState(pc.paths.dataDir, {
          deviceId: "device-pc",
          deviceName: "PC do Gabriel",
          base: null,
        });
        exportBundle({ ...pc.paths, folder });
      } finally {
        close(pc);
      }

      const notebook = openRuntime(join(root, "notebook"));
      try {
        configureSync(notebook, { folder, autoExport: false });
        // The laptop synced once before: saving the sync settings changes the
        // learner clock, so the base is the clock right after that save.
        writeSyncState(notebook.paths.dataDir, {
          deviceId: "device-notebook",
          deviceName: "Notebook",
          base: readLocalClock(notebook.paths),
        });
        const before = attemptCount(notebook);
        const ui = captureUi();

        const result = checkSyncAtStart(notebook, ui.ctx);

        assert.equal(result.kind, "import");
        assert.equal(result.imported, false, "the start check never imports");
        assert.match(result.notice?.message ?? "", /Há progresso mais novo do PC do Gabriel/);
        assert.match(result.notice?.message ?? "", /Trazer agora\?/);
        assert.deepEqual(result.notice?.actions, [{ label: "Trazer", command: "/sync import" }]);
        assert.match(ui.notifications.join("\n"), /Trazer: \/sync import/);
        assert.equal(attemptCount(notebook), before, "no attempt was imported");
        assert.equal(notebook.store.load("session-1"), null, "the other session is not in this store");
      } finally {
        close(notebook);
      }
    });
  });

  it("autoExport writes a bundle at shutdown", async () => {
    await withRoot((root) => {
      const folder = join(root, "drive");
      const pc = openRuntime(join(root, "pc"));
      try {
        pc.store.save(exercise("session-1", "attempt-1"));
        configureSync(pc, { folder, autoExport: true });

        const result = exportSyncAtShutdown(pc);

        assert.equal(result.exported, true, result.error ?? "the bundle was written");
        assert.equal(result.error, null);
        assert.ok(existsSync(join(folder, "learning-os-sync", "default", "manifest.json")));
        const bundle = newestBundle(folder);
        assert.ok(bundle, "the bundle is readable");
        assert.equal(bundle.manifest.profile, "default");
        assert.ok(bundle.manifest.clock.learner > 0, "the exported learner clock is not the baseline");
      } finally {
        close(pc);
      }
    });
  });

  it("a failed shutdown export is reported at the next start", async () => {
    await withRoot((root) => {
      mkdirSync(join(root, ".git"));
      const folder = join(root, "drive");
      const pc = openRuntime(join(root, "pc"));
      try {
        configureSync(pc, { folder, autoExport: true });

        const shutdown = exportSyncAtShutdown(pc);
        assert.equal(shutdown.exported, false);
        assert.match(shutdown.error ?? "", /Git/i);
        assert.ok(existsSync(syncNoticePath(pc.paths.dataDir)), "the failure is kept for the next start");

        const firstStart = captureUi();
        const result = checkSyncAtStart(pc, firstStart.ctx);
        assert.equal(result.kind, "no_bundle");
        assert.match(firstStart.notifications.join("\n"), /Não consegui exportar o progresso da última sessão/);
        assert.match(firstStart.notifications.join("\n"), /Git/i);
        assert.equal(existsSync(syncNoticePath(pc.paths.dataDir)), false, "the failure is shown only once");

        const secondStart = captureUi();
        checkSyncAtStart(pc, secondStart.ctx);
        assert.deepEqual(secondStart.notifications, []);
      } finally {
        close(pc);
      }
    });
  });
});
