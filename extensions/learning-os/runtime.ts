/**
 * The shared state of one loaded extension instance.
 *
 * Modules receive this object instead of closing over `index.ts` locals, so a
 * later spec can swap the data paths (S-57 profiles) and every command, tool
 * and hook sees the change. Read `session`, `store` and `evidence` at call
 * time; never capture a copy.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

/**
 * The files the extension opens. Mutable on purpose: profiles (S-57) swap it.
 * `profileLocked` is true when `LEARNING_OS_PROFILE_DIR` pins the directory (or
 * legacy adoption failed): `/profile` may list but not switch.
 */
export interface DataPaths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

/** The exercise open in this extension instance. */
export interface ActiveSession {
  harness: Harness;
  target: Target;
}

export interface LearningOsRuntime {
  readonly pi: ExtensionAPI;
  paths: DataPaths; // mutable on purpose: profiles (S-57) swap it
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: ActiveSession | null;
  refreshUi(ctx: ExtensionContext): void;
}
