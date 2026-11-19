/**
 * The single place that knows the learner's file names.
 *
 * `index.ts` builds the paths once and hands them to the runtime; later specs
 * (S-57 profiles) replace `rt.paths` instead of teaching every module a new
 * layout.
 */
import { join } from "node:path";

import { defaultSourcesDir } from "../../src/ingestion/source-pages.ts";
import { type DataDirEnv, resolveDataDir } from "../../src/state/data-dir.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { DataPaths, LearningOsRuntime } from "./runtime.ts";

/** Today's layout: both databases beside each other, sources under them. */
export function resolveDataPaths(env: DataDirEnv = process.env): DataPaths {
  const dataDir = resolveDataDir(env);
  return {
    dataDir,
    learnerDb: join(dataDir, "learner.sqlite"),
    evidenceDb: join(dataDir, "evidence.sqlite"),
    sourcesDir: defaultSourcesDir(env),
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
