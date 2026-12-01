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
import {
  type ReadingCategory,
  type ReadingKey,
  type ReadingResolver,
  setReadingResolver,
} from "../../src/packs/reading/index.ts";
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

/** The store-backed key resolver `reading.generic` consults (S-138). */
export function readingResolverFor(source: Pick<LearningOsRuntime, "evidence">): ReadingResolver {
  return {
    key(itemId: string): ReadingKey | null {
      const item = source.evidence.readingItem(itemId);
      return item !== null && item.status === "active" ? item.key : null;
    },
    pool(sourceId: string, chapterOrd: number, category: ReadingCategory): readonly string[] {
      return source.evidence
        .readingItems({ sourceId, chapterOrd, status: "active" })
        .filter((item) => item.category === category)
        .map((item) => item.itemId);
    },
    prompt(itemId: string): { text: string; options?: string[] } | null {
      const item = source.evidence.readingItem(itemId);
      if (item === null || item.status !== "active") return null;
      return item.options === undefined ? { text: item.prompt } : { text: item.prompt, options: item.options };
    },
  };
}

/**
 * S-138 — installs the store-backed resolver once the stores are open. The
 * runtime is read at call time, so a profile switch (S-57) reaches the new
 * evidence store without reinstalling anything.
 */
export function installReadingResolver(runtime: Pick<LearningOsRuntime, "evidence">): void {
  setReadingResolver(readingResolverFor(runtime));
}
