/**
 * One directory per learner profile (S-57).
 *
 * Layout: `<dataDir>/profiles/<name>/` carries both SQLite databases and the
 * learner's folders. `<dataDir>/active-profile` names the profile the extension
 * opens at load. V2.0 kept both databases at the root of the data directory;
 * `adoptLegacyData` moves them into `profiles/default/` only after a verified
 * `pre-profile-move` backup of each database.
 *
 * No Pi imports: the command layer and the tests use this directly.
 */
import { createHash } from "node:crypto";
import {
  cpSync,
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { type BackupKind, type BackupRecord, backupFile, verifyBackup } from "./backup.ts";

export const DEFAULT_PROFILE = "default";
export const PROFILE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** One line under `<dataDir>`; missing or invalid falls back to `default`. */
export const ACTIVE_PROFILE_FILE = "active-profile";

export interface ProfilePaths {
  profile: string;
  dir: string;
  /** `<dir>/learner.sqlite` */
  learnerDb: string;
  /** `<dir>/evidence.sqlite` */
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
}

export interface LegacyAdoption {
  /** Names moved from the data-directory root into `profiles/default/`. */
  moved: string[];
  backups: BackupRecord[];
}

/** The V2.0 data could not be adopted; nothing was moved. */
export class LegacyAdoptionError extends Error {
  constructor(
    message: string,
    readonly problems: readonly string[] = [],
  ) {
    super(message);
    this.name = "LegacyAdoptionError";
  }
}

/** Paths of one profile; throws on an invalid name so a caller cannot invent a folder. */
export function profilePaths(dataDir: string, profile: string): ProfilePaths {
  assertProfileName(profile);
  const dir = join(dataDir, "profiles", profile);
  return {
    profile,
    dir,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
  };
}

/** Existing profile directories, sorted; an unreadable or missing root means none. */
export function listProfiles(dataDir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(join(dataDir, "profiles"), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && PROFILE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** `<dataDir>/active-profile` (one line); missing or invalid → `default`. */
export function activeProfile(dataDir: string): string {
  try {
    const name = readFileSync(join(dataDir, ACTIVE_PROFILE_FILE), "utf8").trim();
    return PROFILE_NAME.test(name) ? name : DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function setActiveProfile(dataDir: string, profile: string): void {
  assertProfileName(profile);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, ACTIVE_PROFILE_FILE), `${profile}\n`, "utf8");
}

/** Creates the profile directory and its subfolders; idempotent. */
export function ensureProfile(paths: ProfilePaths): void {
  for (const dir of [
    paths.dir,
    paths.sourcesDir,
    paths.figuresDir,
    paths.notesDir,
    paths.backupsDir,
    paths.catalogDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

/**
 * If the root holds V2.0 data and `profiles/default/` has no databases yet,
 * backs up each database into `<dataDir>/backups/` with reason
 * `pre-profile-move`, verifies every backup, and only then renames the files
 * (and `sources/`) into the default profile. A backup or verification problem
 * throws `LegacyAdoptionError` before anything moves.
 */
export function adoptLegacyData(dataDir: string, now: Date = new Date()): LegacyAdoption {
  const target = profilePaths(dataDir, DEFAULT_PROFILE);
  if (hasDatabases(target.dir)) return { moved: [], backups: [] };

  const items = legacyItems(dataDir);
  if (items.length === 0) return { moved: [], backups: [] };

  const backupsDir = join(dataDir, "backups");
  const backups: BackupRecord[] = [];
  const problems: string[] = [];
  for (const item of items) {
    if (item.kind === undefined) continue;
    try {
      const record = backupFile(join(dataDir, item.name), item.kind, backupsDir, "pre-profile-move", now);
      backups.push(record);
      const verified = verifyBackup(record);
      if (verified.length > 0) problems.push(`${record.backupId}: ${verified.join("; ")}`);
    } catch (error) {
      problems.push(`${item.name}: ${messageOf(error)}`);
    }
  }

  if (problems.length > 0) {
    throw new LegacyAdoptionError(
      `backup of the V2.0 data failed; nothing was moved: ${problems.join("; ")}`,
      problems,
    );
  }

  mkdirSync(target.dir, { recursive: true });
  const moved: string[] = [];
  for (const item of items) {
    const from = join(dataDir, item.name);
    const to = join(target.dir, item.name);
    // A folder that already exists in the profile is already adopted (or was
    // created empty); never overwrite learner data.
    if (existsSync(to)) continue;
    try {
      moveEntry(from, to);
      moved.push(item.name);
    } catch (error) {
      throw new LegacyAdoptionError(`could not move '${item.name}' into the default profile: ${messageOf(error)}`, [
        messageOf(error),
      ]);
    }
  }

  return { moved, backups };
}

const LEGACY_ITEMS: readonly { name: string; kind?: BackupKind }[] = [
  { name: "learner.sqlite", kind: "learner" },
  { name: "evidence.sqlite", kind: "evidence" },
  { name: "sources" },
];

function legacyItems(dataDir: string): readonly { name: string; kind?: BackupKind }[] {
  return LEGACY_ITEMS.filter((item) => existsSync(join(dataDir, item.name)));
}

function hasDatabases(dir: string): boolean {
  return existsSync(join(dir, "learner.sqlite")) || existsSync(join(dir, "evidence.sqlite"));
}

/**
 * Renames inside the data directory. Across devices `renameSync` throws EXDEV:
 * copy, verify the copy, then delete the source — the backup above still came
 * first, so a failed copy leaves the original untouched.
 */
function moveEntry(source: string, target: string): void {
  try {
    renameSync(source, target);
    return;
  } catch (error) {
    if (errorCode(error) !== "EXDEV") throw error;
  }

  try {
    copyEntry(source, target);
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
  rmSync(source, { recursive: true, force: true });
}

function copyEntry(source: string, target: string): void {
  const directory = statSync(source).isDirectory();
  cpSync(source, target, { recursive: directory, errorOnExist: true, force: false });
  if (!existsSync(target)) throw new Error(`copy of '${source}' produced no target`);
  if (directory) return;
  if (sha256Of(source) !== sha256Of(target)) {
    throw new Error(`copy of '${source}' does not match the source`);
  }
}

function assertProfileName(profile: string): void {
  if (!PROFILE_NAME.test(profile)) {
    throw new Error(`invalid profile name: '${profile}' (use lowercase letters, digits and hyphens, up to 32)`);
  }
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
