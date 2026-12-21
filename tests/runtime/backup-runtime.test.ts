/**
 * S-56 runtime — `/backup` through its command module with real stores.
 *
 * The command is registered exactly as the extension does, but the Pi host is a
 * small fake that records the handlers. That keeps the notification text
 * observable (the headless SDK UI discards it) while the SQLite stores, the
 * backup files and the restore path are real.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type BackupRecord, listBackups, verifyBackup } from "../../src/state/backup.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: { dataDir: string; learnerDb: string; evidenceDb: string; sourcesDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: unknown;
  refreshUi(ctx: unknown): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

/** Load the command module dynamically: its `runtime.ts` import is type-only. */
async function loadBackupCommand(): Promise<(runtime: FakeRuntime) => void> {
  const url = new URL("../../extensions/learning-os/commands/data/backup.ts", import.meta.url).href;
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

async function withRuntime(
  run: (context: { dir: string; rt: FakeRuntime; commands: Map<string, CommandDefinition> }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-backup-runtime-"));
  const paths = {
    dataDir: dir,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
  };
  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    paths,
    store: new SqliteLearnerStore(paths.learnerDb),
    evidence: new SqliteEvidenceStore(paths.evidenceDb),
    session: null,
    refreshUi: () => {},
  };

  const register = await loadBackupCommand();
  register(rt);
  try {
    await run({ dir, rt, commands });
  } finally {
    try {
      rt.store.close();
    } catch {
      // A restore may have replaced the store; closing twice is harmless.
    }
    try {
      rt.evidence.close();
    } catch {
      // Same.
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>): CommandDefinition {
  const definition = commands.get("backup");
  assert.ok(definition, "/backup is registered in the data lane");
  return definition;
}

describe("S-56 runtime — /backup", () => {
  it("/backup then /backup verify reports both databases as verified", async () => {
    await withRuntime(async ({ dir, commands }) => {
      const ui = captureUi();
      const backup = command(commands);

      await backup.handler("", ui.ctx);
      const records = listBackups(join(dir, "backups"));
      assert.equal(records.length, 2, "one backup per database");
      assert.deepEqual(records.map((record) => record.kind).sort(), ["evidence", "learner"]);
      assert.ok(records.every((record) => record.reason === "manual"));

      const created = ui.notifications.at(-1) ?? "";
      for (const record of records) {
        assert.ok(created.includes(record.backupId), `the notification names ${record.backupId}`);
        assert.ok(created.includes(`${record.bytes} bytes`), `the notification shows the size of ${record.backupId}`);
        assert.deepEqual(verifyBackup(record), [], `${record.backupId} verifies on disk`);
      }

      for (const record of records) {
        await backup.handler(`verify ${record.backupId}`, ui.ctx);
      }
      const verified = ui.notifications.filter((notification) => notification.includes("verificado"));
      assert.equal(verified.length, 2, `two verified reports: ${ui.notifications.join(" | ")}`);
      for (const record of records) {
        assert.ok(
          verified.some((notification) => notification.includes(record.backupId)),
          `${record.backupId} was reported as verified`,
        );
      }
    });
  });

  it("/backup restore is refused while an exercise is loaded", async () => {
    await withRuntime(async ({ dir, rt, commands }) => {
      const ui = captureUi();
      const backup = command(commands);

      await backup.handler("", ui.ctx);
      const records = listBackups(join(dir, "backups"));
      const learner: BackupRecord | undefined = records.find((record) => record.kind === "learner");
      assert.ok(learner, "the learner database was backed up");
      const before = readFileSync(rt.paths.learnerDb);

      // The harness is loaded: restoring now would mix two exercises.
      rt.session = { harness: {}, target: { targetId: "ponder-bragg-2theta" } };
      await backup.handler(`restore ${learner.backupId}`, ui.ctx);

      const refusal = ui.notifications.at(-1) ?? "";
      assert.match(refusal, /Reinicie o Pi e restaure antes de estudar\./);
      assert.match(refusal, /↳ Voltar a estudar: \/study/);
      assert.deepEqual(readFileSync(rt.paths.learnerDb), before, "the database is untouched");
      assert.equal(
        listBackups(join(dir, "backups")).some((record) => record.reason === "pre-restore"),
        false,
        "no restore started",
      );
      assert.equal(existsSync(learner.file), true);
    });
  });
});
