/**
 * S-164 — moving one profile's progress between two computers (ADR-018 §1).
 *
 * A bundle is the two SQLite databases copied with `VACUUM INTO` plus a
 * manifest. Import replaces both files instead of merging attempt logs, because
 * merging could fill a mastery slot outside invariant 1. The change clocks from
 * S-163 tell the two sides apart: `sync.json` keeps the clocks of the last
 * export or import, and `decideImport` compares both sides with that base.
 *
 * No Pi imports: the command layer and the tests use this directly.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type BackupRecord, backupFile, verifyBackup } from "./backup.ts";
import { readClock } from "./change-clock.ts";
import { type DatabaseKind, openDatabase } from "./db.ts";

/** One value per database; the same shape as `SyncManifest["clock"]`. */
export interface SyncClock {
  learner: number;
  evidence: number;
}

/** `manifest.json` inside a bundle. Extra keys are ignored by readers. */
export interface SyncManifest {
  format: 1;
  profile: string;
  deviceId: string;
  deviceName: string;
  exportedAt: string;
  clock: { learner: number; evidence: number };
  base: { learner: number; evidence: number } | null;
  sha256: { learner: string; evidence: string };
}

export type SyncDecision =
  | { kind: "import" }
  | { kind: "nothing_new" }
  | { kind: "local_newer" }
  | { kind: "conflict"; local: { learner: number; evidence: number }; remote: { learner: number; evidence: number } }
  | { kind: "foreign_profile" };

/** `sync.json`, in the data folder and outside both databases. */
export interface SyncState {
  deviceId: string;
  deviceName: string;
  base: SyncClock | null;
}

/** The files a sync reads and replaces; a subset of `ProfilePaths`. */
export interface SyncPaths {
  dataDir: string;
  profile: string;
  learnerDb: string;
  evidenceDb: string;
  backupsDir: string;
}

export interface Bundle {
  /** `<folder>/learning-os-sync/<profile>/` */
  directory: string;
  manifest: SyncManifest;
}

export interface ExportOptions extends SyncPaths {
  folder: string;
  now?: Date;
}

export interface ExportResult {
  directory: string;
  manifest: SyncManifest;
}

export interface PreparedImport {
  bundle: Bundle;
  decision: SyncDecision;
  localClock: SyncClock;
  state: SyncState;
}

export interface ImportOptions {
  /** `--keep remote`: apply even when both sides changed. */
  force?: boolean;
  now?: Date;
}

export interface ImportResult extends PreparedImport {
  applied: boolean;
}

/** A side as the conflict message shows it. */
export interface SideSummary {
  attempts: number;
  lastActivity: string | null;
}

const SYNC_DIR = "learning-os-sync";
const LEARNER_FILE = "learner.db";
const EVIDENCE_FILE = "evidence.db";
const MANIFEST_FILE = "manifest.json";
const STATE_FILE = "sync.json";

/**
 * The decision table of ADR-018 §1. A side changed when its clock differs from
 * the base; `null` is a device that never synced, so it is compared with the
 * migration baseline instead. Both sides changed is a conflict, never a merge.
 */
export function decideImport(
  local: { clock: SyncManifest["clock"]; base: SyncManifest["base"]; profile: string },
  remote: SyncManifest,
): SyncDecision {
  if (local.profile !== remote.profile) return { kind: "foreign_profile" };

  // The local side knows the base both computers shared after the last sync.
  // A device that never synced has no base, so both clocks are compared with
  // the migration baseline instead. The manifest's own base is kept for
  // traceability; it is not the common base when the local side is behind.
  const commonBase = local.base ?? migrationBaseline();
  const localChanged = clockChanged(local.clock, commonBase);
  const remoteChanged = clockChanged(remote.clock, commonBase);

  if (localChanged && remoteChanged) {
    return { kind: "conflict", local: clockOf(local.clock), remote: clockOf(remote.clock) };
  }
  if (remoteChanged) return { kind: "import" };
  if (localChanged) return { kind: "local_newer" };
  return { kind: "nothing_new" };
}

/** `<dataDir>/sync.json`; the file lives outside both databases. */
export function syncStatePath(dataDir: string): string {
  return join(resolve(dataDir), STATE_FILE);
}

/**
 * Reads `sync.json`, creating it with a fresh device id on first use. A file
 * that cannot be understood throws instead of silently dropping the base.
 */
export function readSyncState(dataDir: string): SyncState {
  const path = syncStatePath(dataDir);
  if (!existsSync(path)) {
    const state = freshSyncState();
    writeSyncState(dataDir, state);
    return state;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`sync.json inválido em '${path}': ${messageOf(error)}`);
  }

  if (!isRecord(parsed) || typeof parsed["deviceId"] !== "string" || typeof parsed["deviceName"] !== "string") {
    throw new Error(`sync.json inválido em '${path}': faltam deviceId ou deviceName`);
  }
  const base = parsed["base"];
  if (base !== null && !isClock(base)) {
    throw new Error(`sync.json inválido em '${path}': base não é um relógio`);
  }

  return {
    deviceId: parsed["deviceId"],
    deviceName: parsed["deviceName"],
    base: base === null ? null : clockOf(base),
  };
}

/** Writes `sync.json` atomically, creating the data folder when needed. */
export function writeSyncState(dataDir: string, state: SyncState): void {
  const path = syncStatePath(dataDir);
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(path, state);
}

/** Reads both change clocks from a profile's databases (a missing file reads as 0). */
export function readLocalClock(paths: Pick<SyncPaths, "learnerDb" | "evidenceDb">): SyncClock {
  return {
    learner: databaseClock(paths.learnerDb),
    evidence: databaseClock(paths.evidenceDb),
  };
}

/**
 * Copies both databases with `VACUUM INTO` and writes `manifest.json` under
 * `<folder>/learning-os-sync/<profile>/`. The manifest keeps the base the
 * bundle left from; `sync.json` moves to the clocks just exported.
 */
export function exportBundle(options: ExportOptions): ExportResult {
  const folder = resolve(options.folder);
  assertOutsideGit(folder);

  const state = readSyncState(options.dataDir);
  const clock = readLocalClock(options);
  const directory = join(folder, SYNC_DIR, options.profile);
  mkdirSync(directory, { recursive: true });

  const learnerFile = join(directory, LEARNER_FILE);
  const evidenceFile = join(directory, EVIDENCE_FILE);
  vacuumInto(options.learnerDb, learnerFile);
  vacuumInto(options.evidenceDb, evidenceFile);

  const manifest: SyncManifest = {
    format: 1,
    profile: options.profile,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    exportedAt: (options.now ?? new Date()).toISOString(),
    clock,
    base: state.base === null ? null : clockOf(state.base),
    sha256: { learner: sha256Of(learnerFile), evidence: sha256Of(evidenceFile) },
  };
  writeJsonAtomic(join(directory, MANIFEST_FILE), {
    ...manifest,
    contents:
      "learner.db e evidence.db apenas. auth.json, models.json, chaves, PDFs e a pasta notes/ nunca entram no pacote; " +
      "guarde PDFs e notas você mesmo na pasta sincronizada.",
  });

  writeSyncState(options.dataDir, { ...state, base: clockOf(clock) });
  return { directory, manifest };
}

/**
 * The newest valid bundle under `<folder>/learning-os-sync/`, or `null`.
 * Bundles for other profiles are returned so `decideImport` can refuse them.
 */
export function newestBundle(folder: string): Bundle | null {
  const root = join(resolve(folder), SYNC_DIR);
  if (!existsSync(root)) return null;

  let newest: Bundle | null = null;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name);
    const manifestPath = join(directory, MANIFEST_FILE);
    if (!existsSync(manifestPath)) continue;

    let manifest: SyncManifest;
    try {
      manifest = readManifest(manifestPath);
    } catch {
      continue;
    }
    if (newest === null || manifest.exportedAt > newest.manifest.exportedAt) {
      newest = { directory, manifest };
    }
  }
  return newest;
}

/** Reads and validates one `manifest.json`. */
export function readManifest(path: string): SyncManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`manifesto inválido em '${path}': ${messageOf(error)}`);
  }

  if (
    !isRecord(parsed) ||
    parsed["format"] !== 1 ||
    typeof parsed["profile"] !== "string" ||
    typeof parsed["deviceId"] !== "string" ||
    typeof parsed["deviceName"] !== "string" ||
    typeof parsed["exportedAt"] !== "string" ||
    !isClock(parsed["clock"]) ||
    (parsed["base"] !== null && !isClock(parsed["base"])) ||
    !isRecord(parsed["sha256"]) ||
    typeof parsed["sha256"]["learner"] !== "string" ||
    typeof parsed["sha256"]["evidence"] !== "string"
  ) {
    throw new Error(`manifesto inválido em '${path}'`);
  }

  return {
    format: 1,
    profile: parsed["profile"],
    deviceId: parsed["deviceId"],
    deviceName: parsed["deviceName"],
    exportedAt: parsed["exportedAt"],
    clock: clockOf(parsed["clock"]),
    base: parsed["base"] === null ? null : clockOf(parsed["base"]),
    sha256: { learner: parsed["sha256"]["learner"], evidence: parsed["sha256"]["evidence"] },
  };
}

/**
 * Finds the newest bundle, verifies both checksums and decides. Nothing is
 * written: a corrupt bundle throws before any backup or swap.
 */
export function prepareImport(paths: SyncPaths, folder: string): PreparedImport {
  assertOutsideGit(folder);
  const bundle = newestBundle(folder);
  if (bundle === null) {
    throw new Error(`nenhum pacote em '${join(resolve(folder), SYNC_DIR)}'`);
  }
  verifyBundle(bundle);

  const state = readSyncState(paths.dataDir);
  const localClock = readLocalClock(paths);
  const decision = decideImport({ clock: localClock, base: state.base, profile: paths.profile }, bundle.manifest);
  return { bundle, decision, localClock, state };
}

/**
 * Applies a verified bundle: `pre-sync` backups of both local databases, then
 * the two files are replaced and `sync.json` takes the remote clocks as base.
 * The caller must have closed the stores.
 */
export function applyImport(paths: SyncPaths, bundle: Bundle, now: Date = new Date()): BackupRecord[] {
  verifyBundle(bundle);

  const backups = [
    backupFile(paths.learnerDb, "learner", paths.backupsDir, "pre-sync", now),
    backupFile(paths.evidenceDb, "evidence", paths.backupsDir, "pre-sync", now),
  ];
  for (const backup of backups) {
    const problems = verifyBackup(backup);
    if (problems.length > 0) {
      throw new Error(`backup pre-sync '${backup.backupId}' falhou: ${problems.join("; ")}`);
    }
  }

  replaceFile(join(bundle.directory, LEARNER_FILE), paths.learnerDb);
  replaceFile(join(bundle.directory, EVIDENCE_FILE), paths.evidenceDb);

  const state = readSyncState(paths.dataDir);
  writeSyncState(paths.dataDir, { ...state, base: clockOf(bundle.manifest.clock) });
  return backups;
}

/**
 * Keeps a bundle's two databases in the local backups before a conflict is
 * resolved with `--keep local`, which overwrites that bundle in the folder.
 */
export function preserveBundle(
  paths: Pick<SyncPaths, "backupsDir">,
  bundle: Bundle,
  now: Date = new Date(),
): BackupRecord[] {
  const records = [
    backupFile(join(bundle.directory, LEARNER_FILE), "learner", paths.backupsDir, "pre-sync", now),
    backupFile(join(bundle.directory, EVIDENCE_FILE), "evidence", paths.backupsDir, "pre-sync", now),
  ];
  for (const record of records) {
    const problems = verifyBackup(record);
    if (problems.length > 0) {
      throw new Error(`backup pre-sync '${record.backupId}' falhou: ${problems.join("; ")}`);
    }
  }
  return records;
}

/** `prepareImport` plus, when the table says so (or `force` overrides a conflict), `applyImport`. */
export function importBundle(paths: SyncPaths, folder: string, options: ImportOptions = {}): ImportResult {
  const prepared = prepareImport(paths, folder);
  const apply =
    prepared.decision.kind === "import" || (options.force === true && prepared.decision.kind === "conflict");
  if (!apply) return { ...prepared, applied: false };

  applyImport(paths, prepared.bundle, options.now ?? new Date());
  return { ...prepared, applied: true };
}

/** Counts attempts and finds the latest one in a learner database (for the conflict message). */
export function summarizeLearnerDatabase(path: string): SideSummary {
  if (!existsSync(path)) return { attempts: 0, lastActivity: null };

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare("SELECT COUNT(*) AS attempts, MAX(created_at) AS last FROM attempts").get();
    return {
      attempts: row === undefined ? 0 : Number(row["attempts"] ?? 0),
      lastActivity: row === undefined || row["last"] === null ? null : String(row["last"]),
    };
  } catch {
    return { attempts: 0, lastActivity: null };
  } finally {
    try {
      db?.close();
    } catch {
      // The summary is best-effort; a closed handle is harmless.
    }
  }
}

/**
 * Refuses a folder inside a Git working tree (invariant 11). Walks up from the
 * folder, so a subdirectory of a checkout is refused too.
 */
export function assertOutsideGit(folder: string): void {
  const target = resolve(folder);
  for (let directory = target; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ".git"))) {
      throw new Error(
        `a pasta '${target}' está dentro de um repositório Git; os dados do aprendiz nunca entram no Git (invariante 11)`,
      );
    }
    const parent = dirname(directory);
    if (parent === directory) return;
  }
}

function freshSyncState(): SyncState {
  return {
    deviceId: randomUUID(),
    deviceName: safeHostname(),
    base: null,
  };
}

function safeHostname(): string {
  try {
    return hostname();
  } catch {
    return "computador";
  }
}

function clockOf(clock: { learner: number; evidence: number }): SyncClock {
  return { learner: clock.learner, evidence: clock.evidence };
}

/**
 * The clock a database reads right after its migrations and before any learner
 * write: every migration applied after the one that creates `change_clock`
 * inserts one bookkeeping row and advances the clock once. A device that never
 * synced is compared with this baseline, so a fresh database is not mistaken
 * for a side that changed.
 *
 * It is read from a throwaway in-memory database instead of hardcoded: a
 * migration added later (as evidence 0018 was) would otherwise turn every
 * never-synced device into a false conflict.
 */
function migrationBaseline(): SyncClock {
  return {
    learner: freshClock("learner"),
    evidence: freshClock("evidence"),
  };
}

function freshClock(kind: DatabaseKind): number {
  const db = openDatabase(":memory:", kind);
  try {
    return readClock(db);
  } finally {
    db.close();
  }
}

function clockChanged(clock: SyncClock, base: SyncClock): boolean {
  return clock.learner !== base.learner || clock.evidence !== base.evidence;
}

function isClock(value: unknown): value is SyncClock {
  return (
    isRecord(value) &&
    typeof value["learner"] === "number" &&
    Number.isInteger(value["learner"]) &&
    value["learner"] >= 0 &&
    typeof value["evidence"] === "number" &&
    Number.isInteger(value["evidence"]) &&
    value["evidence"] >= 0
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function databaseClock(path: string): number {
  if (!existsSync(path)) return 0;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return readClock(db);
  } finally {
    db.close();
  }
}

/** `VACUUM INTO` a temporary file beside the target, then rename it into place. */
function vacuumInto(source: string, target: string): void {
  if (!existsSync(source)) {
    throw new Error(`banco ausente: '${source}'`);
  }
  const temporary = temporaryPath(target);
  rmSync(temporary, { force: true });
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.prepare("VACUUM INTO ?").run(temporary);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new Error(`cópia de '${source}' falhou: ${messageOf(error)}`);
  } finally {
    db.close();
  }
  rmSync(target, { force: true });
  rmSync(`${target}-wal`, { force: true });
  rmSync(`${target}-shm`, { force: true });
  renameSync(temporary, target);
}

/** Copies beside the target, then replaces it, so a failed copy never leaves a half file. */
function replaceFile(source: string, target: string): void {
  const temporary = temporaryPath(target);
  try {
    copyFileSync(source, temporary);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new Error(`troca de '${target}' falhou: ${messageOf(error)}`);
  }
  rmSync(target, { force: true });
  rmSync(`${target}-wal`, { force: true });
  rmSync(`${target}-shm`, { force: true });
  renameSync(temporary, target);
}

function temporaryPath(target: string): string {
  return join(
    dirname(target),
    `.${basename(target)}.sync-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
}

function verifyBundle(bundle: Bundle): void {
  const files: Array<[string, string]> = [
    [join(bundle.directory, LEARNER_FILE), bundle.manifest.sha256.learner],
    [join(bundle.directory, EVIDENCE_FILE), bundle.manifest.sha256.evidence],
  ];
  for (const [path, expected] of files) {
    if (!existsSync(path)) {
      throw new Error(`pacote incompleto: '${path}' não existe`);
    }
    const actual = sha256Of(path);
    if (actual !== expected) {
      throw new Error(`checksum do pacote não confere em '${path}': esperado ${expected}, obtido ${actual}`);
    }
  }
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function writeJsonAtomic(path: string, value: unknown): void {
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
