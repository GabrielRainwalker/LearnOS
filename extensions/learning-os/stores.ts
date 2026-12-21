/**
 * The single place that knows the learner's file names.
 *
 * `index.ts` builds the paths once and hands them to the runtime; profiles
 * (S-57) replace `rt.paths` instead of teaching every module a new layout.
 *
 * Resolution:
 *  - `LEARNING_OS_PROFILE_DIR` pins one directory (tests and the UAT harness);
 *    it is the profile directory itself and `/profile` cannot switch.
 *  - Otherwise V2.0 data at the root is adopted into `profiles/default/` once,
 *    then the active profile is opened. A failed adoption keeps the root files
 *    exactly as V2.0 did and leaves a pt-BR warning for `session_start`.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { defaultSourcesDir } from "../../src/ingestion/source-pages.ts";
import { type DataDirEnv, resolveDataDir } from "../../src/state/data-dir.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  activeProfile,
  adoptLegacyData,
  DEFAULT_PROFILE,
  ensureProfile,
  LegacyAdoptionError,
  PROFILE_NAME,
  type ProfilePaths,
  profilePaths,
  setActiveProfile,
} from "../../src/state/profiles.ts";
import { notice, technical } from "./notice.ts";
import type { DataPaths, LearningOsRuntime } from "./runtime.ts";

/** Latest adoption problem; the data lane's `session_start` shows it once. */
let startupNotice: string | null = null;

/** The pending pt-BR warning, consumed once. */
export function takeStartupNotice(): string | null {
  const notice = startupNotice;
  startupNotice = null;
  return notice;
}

/** Resolves the profile directory, the active profile, and the V2.0 migration. */
export function resolveDataPaths(env: DataDirEnv = process.env): DataPaths {
  const dataDir = resolveDataDir(env);
  const pinned = env["LEARNING_OS_PROFILE_DIR"]?.trim();
  startupNotice = null;

  if (pinned) {
    // The escape hatch: the given directory is the profile directory itself.
    // Its subfolders are created by whoever needs them, so a missing notes/ or
    // catalog/ stays missing (S-58 / S-63 read that as "no overlay").
    return toDataPaths(dataDir, pathsIn(resolve(pinned), activeProfile(dataDir)), true);
  }

  try {
    adoptLegacyData(dataDir);
  } catch (error) {
    if (!(error instanceof LegacyAdoptionError)) throw error;
    startupNotice = notice(
      "Não consegui mover os dados da versão anterior para o perfil novo; os arquivos continuam na raiz. " +
        "Faça um backup antes de estudar.",
      technical(`perfil: ${DEFAULT_PROFILE} · ${error.message}`),
    );
    return legacyRootPaths(dataDir, env);
  }

  const profile = activeProfile(dataDir);
  const layout = profilePaths(dataDir, profile);
  ensureProfile(layout);
  return toDataPaths(dataDir, layout, false);
}

/** One profile's layout, ready for `openStores`. */
function toDataPaths(dataDir: string, layout: ProfilePaths, profileLocked: boolean): DataPaths {
  return {
    dataDir,
    profile: layout.profile,
    dir: layout.dir,
    learnerDb: layout.learnerDb,
    evidenceDb: layout.evidenceDb,
    sourcesDir: layout.sourcesDir,
    figuresDir: layout.figuresDir,
    notesDir: layout.notesDir,
    backupsDir: layout.backupsDir,
    catalogDir: layout.catalogDir,
    profileLocked,
  };
}

/** The escape hatch's layout: same file names, provided directory. */
function pathsIn(dir: string, profile: string): ProfilePaths {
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

/** V2.0's layout, unchanged, used only when adoption failed. */
function legacyRootPaths(dataDir: string, env: DataDirEnv): DataPaths {
  return {
    dataDir,
    profile: DEFAULT_PROFILE,
    dir: dataDir,
    learnerDb: join(dataDir, "learner.sqlite"),
    evidenceDb: join(dataDir, "evidence.sqlite"),
    sourcesDir: defaultSourcesDir(env),
    figuresDir: join(dataDir, "figures"),
    notesDir: join(dataDir, "notes"),
    backupsDir: join(dataDir, "backups"),
    catalogDir: join(dataDir, "catalog"),
    profileLocked: true,
  };
}

export interface Stores {
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
}

/** Open both stores at the given paths. */
export function openStores(paths: DataPaths): Stores {
  return {
    store: new SqliteLearnerStore(paths.learnerDb),
    evidence: new SqliteEvidenceStore(paths.evidenceDb),
  };
}

/** Close both stores; safe to call when the extension unloads. */
export function closeStores(rt: LearningOsRuntime): void {
  rt.store.close();
  rt.evidence.close();
}

export interface SwitchProfileResult {
  /** True when the profile directory did not exist before the switch. */
  created: boolean;
}

/**
 * Closes the current stores and opens `profile`, dropping the in-memory
 * exercise (its state is already in SQLite). Writes `active-profile` only after
 * the new stores are open, so a broken profile leaves the old one usable.
 */
export function switchProfile(rt: LearningOsRuntime, profile: string): SwitchProfileResult {
  if (!PROFILE_NAME.test(profile)) {
    throw new Error(`nome de perfil inválido: '${profile}' (letras minúsculas, números e hífen, até 32)`);
  }
  if (rt.paths.profileLocked) {
    throw new Error("a troca de perfil está desativada neste modo");
  }

  const dataDir = rt.paths.dataDir;
  const layout = profilePaths(dataDir, profile);
  const created = !existsSync(layout.dir);
  const previous = rt.paths;

  closeStores(rt);
  rt.session = null;
  ensureProfile(layout);

  const next = toDataPaths(dataDir, layout, false);
  let stores: Stores;
  try {
    stores = openStores(next);
  } catch (error) {
    // Keep the extension usable: reopen the profile that was active.
    try {
      const reopened = openStores(previous);
      rt.store = reopened.store;
      rt.evidence = reopened.evidence;
    } catch {
      // The stores stay closed; the command reports the failure.
    }
    throw new Error(`não foi possível abrir o perfil '${profile}': ${messageOf(error)}`);
  }

  rt.paths = next;
  rt.store = stores.store;
  rt.evidence = stores.evidence;
  setActiveProfile(dataDir, profile);
  return { created };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
