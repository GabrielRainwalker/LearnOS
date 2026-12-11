/**
 * Verified backups of the learner's two SQLite databases (S-56).
 *
 * A backup is a consistent copy made with `VACUUM INTO` plus a JSON record
 * beside it (`<file>.json`) carrying the SHA-256 of the copy. Verification
 * checks the checksum, opens the copy read-only and runs `PRAGMA
 * integrity_check`. A restore verifies first, keeps a `pre-restore` backup of
 * the file it replaces, and only then swaps the file.
 *
 * No Pi imports: the command layer and the migration runner both use this.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type BackupKind = "learner" | "evidence";

export type BackupReason = "manual" | "pre-migration" | "pre-repair" | "pre-restore" | "pre-profile-move" | "pre-sync";

export interface BackupRecord {
  /** `"<kind>-<UTC yyyymmddThhmmssZ>[-<reason>]"`; a clash gets `-2`, `-3`, … */
  backupId: string;
  kind: BackupKind;
  /** Absolute path of the `.sqlite` copy. */
  file: string;
  sha256: string;
  bytes: number;
  /** ISO timestamp. */
  createdAt: string;
  reason: BackupReason;
}

const REASONS: readonly BackupReason[] = [
  "manual",
  "pre-migration",
  "pre-repair",
  "pre-restore",
  "pre-profile-move",
  "pre-sync",
];

/**
 * Consistent copy with `VACUUM INTO` (works while `db` is open), then writes
 * `<file>.json` with the record.
 */
export function backupDatabase(
  db: DatabaseSync,
  kind: BackupKind,
  backupsDir: string,
  reason: BackupReason,
  now: Date = new Date(),
): BackupRecord {
  const directory = resolve(backupsDir);
  mkdirSync(directory, { recursive: true });

  const { backupId, file } = allocate(directory, kind, reason, now);
  try {
    // `VACUUM INTO` needs a target that does not exist; `allocate` guarantees it.
    db.prepare("VACUUM INTO ?").run(file);
  } catch (error) {
    rmSync(file, { force: true });
    throw new Error(`backup failed for '${file}': ${messageOf(error)}`);
  }

  const record: BackupRecord = {
    backupId,
    kind,
    file,
    sha256: sha256Of(file),
    bytes: statSync(file).size,
    createdAt: now.toISOString(),
    reason,
  };
  writeFileSync(`${file}.json`, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/**
 * Same as `backupDatabase`, from a closed file path (used before moving files
 * in S-57). The source is opened read-only: `VACUUM INTO` does not modify it.
 */
export function backupFile(
  path: string,
  kind: BackupKind,
  backupsDir: string,
  reason: BackupReason,
  now: Date = new Date(),
): BackupRecord {
  const source = resolve(path);
  if (!existsSync(source)) {
    throw new Error(`cannot back up '${source}': file not found`);
  }
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    return backupDatabase(db, kind, backupsDir, reason, now);
  } finally {
    db.close();
  }
}

/** Newest first; records whose `.sqlite` copy is missing are skipped. */
export function listBackups(backupsDir: string): BackupRecord[] {
  const directory = resolve(backupsDir);
  if (!existsSync(directory)) return [];

  const records: BackupRecord[] = [];
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".sqlite.json")) continue;
    const record = readRecord(join(directory, name));
    if (!record) continue;
    if (!existsSync(record.file)) continue;
    records.push(record);
  }

  return records.sort(
    (left, right) => right.createdAt.localeCompare(left.createdAt) || right.backupId.localeCompare(left.backupId),
  );
}

/**
 * Checks that the checksum matches, that the copy opens read-only and that
 * `PRAGMA integrity_check` returns `ok`. Returns the problems found; an empty
 * array means verified.
 */
export function verifyBackup(record: BackupRecord): string[] {
  if (!existsSync(record.file)) {
    return [`missing backup file: ${record.file}`];
  }

  const problems: string[] = [];
  const actual = sha256Of(record.file);
  if (actual !== record.sha256) {
    problems.push(`checksum mismatch: expected ${record.sha256}, got ${actual}`);
  }

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(record.file, { readOnly: true });
    const rows = db.prepare("PRAGMA integrity_check").all();
    const results = rows.map((row) => String(row["integrity_check"] ?? "")).filter((value) => value.length > 0);
    if (results.length !== 1 || results[0] !== "ok") {
      problems.push(`integrity_check: ${results.join("; ") || "no result"}`);
    }
  } catch (error) {
    problems.push(`integrity_check failed: ${messageOf(error)}`);
  } finally {
    try {
      db?.close();
    } catch {
      // A failed open/check may already have closed the handle; the problem is recorded.
    }
  }

  return problems;
}

/**
 * Verifies `record`, backs up the current `targetPath` with reason
 * `"pre-restore"`, then replaces the file. Throws before touching `targetPath`
 * when the backup does not verify. Returns the pre-restore backup.
 */
export function restoreBackup(record: BackupRecord, targetPath: string, backupsDir: string): BackupRecord {
  const problems = verifyBackup(record);
  if (problems.length > 0) {
    throw new Error(`backup '${record.backupId}' failed verification: ${problems.join("; ")}`);
  }

  const target = resolve(targetPath);
  if (!existsSync(target)) {
    throw new Error(`cannot restore '${record.backupId}': '${target}' does not exist`);
  }

  const preRestore = backupFile(target, record.kind, backupsDir, "pre-restore");
  const preProblems = verifyBackup(preRestore);
  if (preProblems.length > 0) {
    throw new Error(
      `pre-restore backup '${preRestore.backupId}' failed verification; '${target}' was not replaced: ${preProblems.join("; ")}`,
    );
  }

  // Copy beside the target first, then rename: a failed copy never leaves a
  // half-written database in place.
  const temporary = join(dirname(target), `.${basename(target)}.restore-${process.pid}-${Date.now()}`);
  try {
    copyFileSync(record.file, temporary);
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new Error(`restore of '${record.backupId}' failed: ${messageOf(error)}`);
  }

  return preRestore;
}

/**
 * Keeps the newest `keep` manual backups per kind (default 10); pre-migration,
 * pre-restore, pre-profile-move and pre-sync backups are never deleted. Returns
 * the paths of the deleted `.sqlite` copies.
 */
export function rotateBackups(backupsDir: string, keep: number = 10): string[] {
  const limit = Number.isFinite(keep) ? Math.max(0, Math.floor(keep)) : 10;
  const byKind = new Map<BackupKind, BackupRecord[]>();

  for (const record of listBackups(backupsDir)) {
    if (record.reason !== "manual") continue;
    const records = byKind.get(record.kind) ?? [];
    records.push(record);
    byKind.set(record.kind, records);
  }

  const deleted: string[] = [];
  for (const records of byKind.values()) {
    for (const record of records.slice(limit)) {
      if (!existsSync(record.file)) continue;
      rmSync(record.file, { force: true });
      rmSync(`${record.file}.json`, { force: true });
      deleted.push(record.file);
    }
  }
  return deleted;
}

/** `20261119T153000Z` — the backup id's UTC stamp. */
function utcStamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

/**
 * Picks a backup id and a target path that do not exist. The timestamp has
 * seconds, so two backups in the same second get `-2`, `-3`, …
 */
function allocate(
  directory: string,
  kind: BackupKind,
  reason: BackupReason,
  now: Date,
): { backupId: string; file: string } {
  const base = `${kind}-${utcStamp(now)}-${reason}`;
  let backupId = base;
  let file = join(directory, `${backupId}.sqlite`);
  for (let suffix = 2; existsSync(file) || existsSync(`${file}.json`); suffix++) {
    backupId = `${base}-${suffix}`;
    file = join(directory, `${backupId}.sqlite`);
  }
  return { backupId, file };
}

function readRecord(path: string): BackupRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<BackupRecord>;
    if (
      typeof parsed.backupId !== "string" ||
      (parsed.kind !== "learner" && parsed.kind !== "evidence") ||
      typeof parsed.file !== "string" ||
      typeof parsed.sha256 !== "string" ||
      typeof parsed.bytes !== "number" ||
      typeof parsed.createdAt !== "string" ||
      !REASONS.includes(parsed.reason as BackupReason)
    ) {
      return null;
    }
    return {
      backupId: parsed.backupId,
      kind: parsed.kind,
      file: parsed.file,
      sha256: parsed.sha256,
      bytes: parsed.bytes,
      createdAt: parsed.createdAt,
      reason: parsed.reason as BackupReason,
    };
  } catch {
    return null;
  }
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
