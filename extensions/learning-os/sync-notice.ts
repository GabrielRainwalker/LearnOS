/**
 * S-165 — the synced-folder notice at session start and the automatic export
 * at session shutdown.
 *
 * The start check only reads the newest manifest and compares clocks with the
 * base in `sync.json`; it never imports. Importing is always an explicit
 * `/sync import` (or the "Trazer" button on Início). A conflict keeps both
 * sides and only tells the learner which choice to make.
 *
 * A shutdown export failure never blocks closing: it is logged, written to a
 * small marker file beside `sync.json`, and shown once at the next start.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  decideImport,
  exportBundle,
  newestBundle,
  readLocalClock,
  type SyncManifest,
  type SyncPaths,
  summarizeLearnerDatabase,
} from "../../src/state/sync.ts";
import { readSyncSettings, readSyncStateIfPresent, type SyncSettings } from "../../web/config.ts";
import { action, notice, technical } from "./notice.ts";

/** The slice of the runtime this module needs; hooks pass the full one. */
export interface SyncRuntime {
  paths: Pick<SyncPaths, "dataDir" | "profile" | "learnerDb" | "evidenceDb" | "backupsDir">;
}

/** The slice of Pi's UI context this module needs. */
export interface SyncNoticeContext {
  ui: {
    notify(message: string, kind?: "info" | "error"): void;
  };
}

export interface SyncNoticeAction {
  label: string;
  command: string;
}

export interface SyncStartNotice {
  kind: "import" | "conflict";
  deviceName: string;
  exportedAt: string;
  message: string;
  actions: SyncNoticeAction[];
}

export type SyncStartKind =
  | "no_folder"
  | "no_bundle"
  | "nothing_new"
  | "import"
  | "local_newer"
  | "conflict"
  | "foreign_profile"
  | "error";

export interface SyncStartResult {
  kind: SyncStartKind;
  notice: SyncStartNotice | null;
  /** Always false: the start check never replaces a database. */
  imported: false;
  error: string | null;
}

export interface SyncExportResult {
  exported: boolean;
  directory: string | null;
  error: string | null;
}

interface FailedExport {
  at: string;
  message: string;
}

const NOTICE_FILE = "sync-notice.json";

/** `<dataDir>/sync-notice.json`; the pending shutdown-export failure. */
export function syncNoticePath(dataDir: string): string {
  return join(dataDir, NOTICE_FILE);
}

/**
 * Runs at `session_start`: first shows a failure left by the previous shutdown,
 * then reads the newest bundle. `import` raises the "Trazer agora?" notice and
 * `conflict` presents both sides; neither writes a database.
 */
export function checkSyncAtStart(rt: SyncRuntime, ctx: SyncNoticeContext): SyncStartResult {
  // A hook-only fixture may build a partial runtime; there is nothing to check.
  if (!hasSyncPaths(rt)) return { kind: "no_folder", notice: null, imported: false, error: null };

  reportFailedExport(rt.paths.dataDir, ctx);

  const settings = settingsOf(rt.paths.learnerDb);
  if (settings.folder === "") return { kind: "no_folder", notice: null, imported: false, error: null };

  let bundle: ReturnType<typeof newestBundle>;
  let decision: ReturnType<typeof decideImport>;
  try {
    bundle = newestBundle(settings.folder);
    if (bundle === null) return { kind: "no_bundle", notice: null, imported: false, error: null };

    const state = readSyncStateIfPresent(rt.paths.dataDir);
    decision = decideImport(
      { clock: readLocalClock(rt.paths), base: state?.base ?? null, profile: rt.paths.profile },
      bundle.manifest,
    );
  } catch (error) {
    const message = messageOf(error);
    ctx.ui.notify(notice("Não consegui verificar a pasta de sincronização.", technical(message)), "error");
    return { kind: "error", notice: null, imported: false, error: message };
  }

  if (decision.kind === "import") {
    const startNotice = importNotice(bundle.manifest);
    ctx.ui.notify(
      notice(startNotice.message, action("Trazer", "/sync import"), "Agora não: siga sem importar."),
      "info",
    );
    return { kind: "import", notice: startNotice, imported: false, error: null };
  }

  if (decision.kind === "conflict") {
    const notice = conflictNotice(rt, bundle.directory, bundle.manifest);
    ctx.ui.notify(notice.message, "info");
    return { kind: "conflict", notice, imported: false, error: null };
  }

  return { kind: decision.kind, notice: null, imported: false, error: null };
}

/**
 * Runs at `session_shutdown`. With a folder and `autoExport` on, writes the
 * bundle; any failure is recorded for the next start and never stops Pi from
 * closing.
 */
export function exportSyncAtShutdown(rt: SyncRuntime): SyncExportResult {
  if (!hasSyncPaths(rt)) return { exported: false, directory: null, error: null };

  const settings = settingsOf(rt.paths.learnerDb);
  if (settings.folder === "" || !settings.autoExport) {
    return { exported: false, directory: null, error: null };
  }

  try {
    const result = exportBundle({ ...rt.paths, folder: settings.folder });
    clearFailedExport(rt.paths.dataDir);
    return { exported: true, directory: result.directory, error: null };
  } catch (error) {
    const message = messageOf(error);
    console.error(`Learning_OS: exportação de sync falhou: ${message}`);
    try {
      recordFailedExport(rt.paths.dataDir, message);
    } catch {
      // A marker that cannot be written must not stop the session from closing.
    }
    return { exported: false, directory: null, error: message };
  }
}

/** The exact pt-BR wording the Início notice and the terminal share. */
export function newerProgressText(manifest: Pick<SyncManifest, "deviceName" | "exportedAt">): string {
  return `Há progresso mais novo do ${manifest.deviceName} (${dateLabel(manifest.exportedAt)}). Trazer agora?`;
}

function importNotice(manifest: SyncManifest): SyncStartNotice {
  return {
    kind: "import",
    deviceName: manifest.deviceName,
    exportedAt: manifest.exportedAt,
    message: newerProgressText(manifest),
    actions: [{ label: "Trazer", command: "/sync import" }],
  };
}

function conflictNotice(rt: SyncRuntime, bundleDirectory: string, manifest: SyncManifest): SyncStartNotice {
  const local = summarizeLearnerDatabase(rt.paths.learnerDb);
  const remote = summarizeLearnerDatabase(join(bundleDirectory, "learner.db"));
  const message = [
    "Conflito: este computador e o outro mudaram desde o último sync.",
    `Este: ${local.attempts} tentativas, última atividade ${local.lastActivity ?? "nunca"}.`,
    `Outro (${manifest.deviceName}): ${remote.attempts} tentativas, última atividade ${remote.lastActivity ?? "nunca"}, pacote de ${dateLabel(manifest.exportedAt)}.`,
    "Escolha o que deve valer neste computador.",
  ].join("\n");

  return {
    kind: "conflict",
    deviceName: manifest.deviceName,
    exportedAt: manifest.exportedAt,
    message,
    actions: [
      { label: "Manter este computador", command: "/sync import --keep local" },
      { label: "Trazer o outro computador", command: "/sync import --keep remote" },
    ],
  };
}

function reportFailedExport(dataDir: string, ctx: SyncNoticeContext): void {
  const failed = readFailedExport(dataDir);
  if (failed === null) return;
  ctx.ui.notify(
    notice(
      "Não consegui exportar o progresso da última sessão. Verifique a pasta e tente de novo.",
      action("Exportar agora", "/sync export"),
      technical(failed.message),
    ),
    "error",
  );
  clearFailedExport(dataDir);
}

/** True when the runtime has every path this module reads or writes. */
function hasSyncPaths(rt: SyncRuntime): boolean {
  const paths = rt.paths as Partial<SyncRuntime["paths"]> | undefined;
  return (
    typeof paths?.dataDir === "string" &&
    typeof paths.profile === "string" &&
    typeof paths.learnerDb === "string" &&
    typeof paths.evidenceDb === "string" &&
    typeof paths.backupsDir === "string"
  );
}

function settingsOf(learnerDb: string): SyncSettings {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(learnerDb, { readOnly: true });
    return readSyncSettings(db);
  } catch {
    return { folder: "", autoExport: false };
  } finally {
    try {
      db?.close();
    } catch {
      // A read-only handle that cannot close is harmless.
    }
  }
}

function readFailedExport(dataDir: string): FailedExport | null {
  const path = syncNoticePath(dataDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<FailedExport>;
    if (typeof parsed.message !== "string" || parsed.message.trim() === "") return null;
    return { at: typeof parsed.at === "string" ? parsed.at : "", message: parsed.message };
  } catch {
    return null;
  }
}

function recordFailedExport(dataDir: string, message: string): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(syncNoticePath(dataDir), `${JSON.stringify({ at: new Date().toISOString(), message }, null, 2)}\n`);
}

function clearFailedExport(dataDir: string): void {
  try {
    rmSync(syncNoticePath(dataDir), { force: true });
  } catch {
    // A marker that cannot be removed is harmless; it is overwritten next time.
  }
}

function dateLabel(value: string): string {
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return value;
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(at);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
