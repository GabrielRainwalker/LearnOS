/**
 * `/backup` — create, list, verify and restore the learner's two databases.
 *
 * All learner-facing text is pt-BR. A restore is refused while an exercise is
 * loaded in this Pi session: the stores must be closed before the files are
 * replaced (Windows cannot replace an open database) and reopening mid-exercise
 * would mix two states. Reopen goes through `stores.ts`, the single place that
 * knows the file names.
 */
import { dirname, join } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  type BackupRecord,
  backupFile,
  listBackups,
  restoreBackup,
  rotateBackups,
  verifyBackup,
} from "../../../../src/state/backup.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";
import { closeStores, openStores } from "../../stores.ts";

const REFUSED_WHILE_STUDYING = notice(
  "Reinicie o Pi e restaure antes de estudar.",
  action("Voltar a estudar", "/study"),
);
const USAGE = usage("/backup | /backup list | /backup verify <id> | /backup restore <id>");

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("backup", {
    description: "Backup dos bancos: criar, listar, verificar ou restaurar.",
    handler: async (args, ctx) => {
      const parsed = parseArgs(args ?? "");
      const backupsDir = join(dirname(rt.paths.learnerDb), "backups");

      try {
        switch (parsed.action) {
          case "create":
            create(rt, backupsDir, ctx);
            return;
          case "list":
            list(backupsDir, ctx);
            return;
          case "verify":
            verify(backupsDir, parsed.id, ctx);
            return;
          case "restore":
            restore(rt, backupsDir, parsed.id, ctx);
            return;
          default:
            ctx.ui.notify(USAGE, "info");
        }
      } catch (error) {
        ctx.ui.notify(notice("Não consegui executar o backup.", technical(messageOf(error))), "error");
      }
    },
  });
}

type BackupAction = "create" | "list" | "verify" | "restore" | "usage";

function parseArgs(args: string): { action: BackupAction; id: string } {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return { action: "create", id: "" };

  const [verb, id, ...rest] = tokens;
  if (verb === "list" && tokens.length === 1) return { action: "list", id: "" };
  if ((verb === "verify" || verb === "restore") && id && rest.length === 0) {
    return { action: verb, id };
  }
  return { action: "usage", id: "" };
}

function create(rt: LearningOsRuntime, backupsDir: string, ctx: ExtensionContext): void {
  const now = new Date();
  const records = [
    backupFile(rt.paths.learnerDb, "learner", backupsDir, "manual", now),
    backupFile(rt.paths.evidenceDb, "evidence", backupsDir, "manual", now),
  ];
  rotateBackups(backupsDir);
  ctx.ui.notify(`Backup: ${records.map((record) => `${record.backupId} (${record.bytes} bytes)`).join("; ")}.`, "info");
}

function list(backupsDir: string, ctx: ExtensionContext): void {
  const records = listBackups(backupsDir);
  if (records.length === 0) {
    ctx.ui.notify("Nenhum backup.", "info");
    return;
  }
  const lines = records.map(
    (record) => `${record.backupId} — ${record.kind}, ${record.bytes} bytes, ${record.createdAt}, ${record.reason}`,
  );
  ctx.ui.notify(`Backups:\n${lines.join("\n")}`, "info");
}

function verify(backupsDir: string, backupId: string, ctx: ExtensionContext): void {
  const record = find(backupsDir, backupId, ctx);
  if (!record) return;

  const problems = verifyBackup(record);
  if (problems.length === 0) {
    ctx.ui.notify(`Backup ${record.backupId}: verificado.`, "info");
    return;
  }
  ctx.ui.notify(`Backup ${record.backupId} com problemas: ${problems.join("; ")}`, "error");
}

function restore(rt: LearningOsRuntime, backupsDir: string, backupId: string, ctx: ExtensionContext): void {
  if (rt.session) {
    ctx.ui.notify(REFUSED_WHILE_STUDYING, "error");
    return;
  }

  const record = find(backupsDir, backupId, ctx);
  if (!record) return;

  const targetPath = record.kind === "learner" ? rt.paths.learnerDb : rt.paths.evidenceDb;

  // The stores hold open handles; close them before replacing files and always
  // reopen them, so a failed restore leaves the extension usable.
  closeStores(rt);
  let preRestore: BackupRecord | null = null;
  let failure: string | null = null;
  try {
    preRestore = restoreBackup(record, targetPath, backupsDir);
  } catch (error) {
    failure = messageOf(error);
  }

  try {
    const stores = openStores(rt.paths);
    rt.store = stores.store;
    rt.evidence = stores.evidence;
  } catch (error) {
    ctx.ui.notify(notice("Não consegui reabrir os bancos.", technical(messageOf(error))), "error");
    return;
  }
  rt.refreshUi(ctx);

  if (failure) {
    ctx.ui.notify(notice("Não consegui restaurar o backup.", technical(failure)), "error");
  } else if (preRestore) {
    ctx.ui.notify(`Backup ${record.backupId} restaurado. Backup pré-restauração: ${preRestore.backupId}.`, "info");
  }
}

function find(backupsDir: string, backupId: string, ctx: ExtensionContext): BackupRecord | undefined {
  const record = listBackups(backupsDir).find((candidate) => candidate.backupId === backupId);
  if (!record) {
    ctx.ui.notify(notice("Não encontrei esse backup.", technical(`backup: ${backupId}`)), "error");
  }
  return record;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
