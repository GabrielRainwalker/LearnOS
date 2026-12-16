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
import { SESSION_IDLE_MS } from "../../src/core/policy.ts";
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

/** The suspension metadata a loaded exercise may carry from its row. */
export type SuspendedExerciseState = { suspendedAt?: string | null };

export interface SuspendedExercise {
  sessionId: string;
  title: string;
  suspendedAt: string;
  /** True when the row was already suspended before this check. */
  already: boolean;
}

/**
 * S-231 — suspends the active (newest) exercise when it has had no activity for
 * more than 12 h. Detection is made from the stored row, the mark is written
 * (suspended_at), the loaded session is detached the way `/explore` does, and
 * the web state is republished as having no active exercise. A simulation is
 * never suspended: its deadline rules stay (S-104).
 */
export function suspendIdleExercise(
  rt: LearningOsRuntime,
  ctx?: ExtensionContext,
  now: Date = new Date(),
): SuspendedExercise | null {
  const latest = rt.store.listExercises(1)[0];
  if (!latest || latest.phase === "Advance") return null;
  const stored = rt.store.load(latest.sessionId) as
    | (ReturnType<LearningOsRuntime["store"]["load"]> & SuspendedExerciseState)
    | null;
  if (stored === null) return null;
  if ((stored.mode ?? "study") === "exam_simulation") return null;
  const title = stored.target.statement.trim() || stored.target.targetId;
  const existing = stored.suspendedAt ?? null;
  if (existing !== null) {
    detachSession(rt, latest.sessionId);
    return { sessionId: latest.sessionId, title, suspendedAt: existing, already: true };
  }
  const updated = Date.parse(latest.updatedAt);
  if (!Number.isFinite(updated) || now.getTime() - updated <= SESSION_IDLE_MS) return null;
  const suspendedAt = now.toISOString();
  rt.store.setSuspendedAt?.(latest.sessionId, suspendedAt);
  detachSession(rt, latest.sessionId);
  if (ctx !== undefined) {
    rt.refreshUi(ctx);
    ctx.ui.notify(
      `Learning_OS: a sessão de ${title} estava parada há mais de 12 h e foi suspensa; retome quando quiser.`,
      "info",
    );
  }
  return { sessionId: latest.sessionId, title, suspendedAt, already: false };
}

function detachSession(rt: LearningOsRuntime, sessionId: string): void {
  if (rt.session?.harness.snapshot().sessionId === sessionId) rt.session = null;
}

const SUSPENSION_BEFORE_LOAD_COMMANDS = new Set(["study", "study-resume", "exam", "retrieve", "next", "remediate"]);
const suspensionInstalled = new WeakSet<LearningOsRuntime>();

/**
 * S-231 — every command that loads an exercise first gets the idle check, so
 * an exercise left open for days is suspended before another load can mix its
 * state with the system's closure. Wrapping the registrar lets commands stay
 * untouched while keeping the order: hooks register before every lane.
 */
export function installSuspensionBeforeLoad(rt: LearningOsRuntime): void {
  if (suspensionInstalled.has(rt)) return;
  suspensionInstalled.add(rt);
  const pi = rt.pi as {
    registerCommand?: (
      name: string,
      definition: { description?: string; handler(args: string | undefined, ctx: ExtensionContext): Promise<void> },
    ) => void;
  };
  if (typeof pi.registerCommand !== "function") return;
  const original = pi.registerCommand.bind(rt.pi);
  pi.registerCommand = (name, definition) => {
    if (!SUSPENSION_BEFORE_LOAD_COMMANDS.has(name)) {
      original(name, definition);
      return;
    }
    original(name, {
      ...definition,
      handler: async (args, ctx) => {
        if (name === "study" && (args ?? "").trim() === "") {
          await definition.handler(args, ctx);
          return;
        }
        suspendIdleExercise(rt, ctx);
        await definition.handler(args, ctx);
      },
    });
  };
}
