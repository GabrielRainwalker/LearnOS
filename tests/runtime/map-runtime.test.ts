/**
 * S-71 runtime — `/map` draws the chosen course or a discipline as text.
 *
 * The Pi host is a small fake that records the command handlers (as in the
 * S-57/S-63 runtime tests); the catalog, the SQLite store, the adaptive lane
 * registry and the command module are real. Slots reach the store through the
 * same `save` the harness uses, so `filledSlotsByTarget` reads what a finished
 * study would have written.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const COURSE_ID = "crystallography-cubic-bragg";
const FIRST_TARGET = "ponder-bragg-2theta";
const SECOND_TARGET = "aluminium-bragg-200";
const THIRD_TARGET = "nickel-bragg-220";
const ARITHMETIC_TARGET = "adicao-tres-grupos";

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
}

/** A stored exercise with the given slots, as `filledSlotsByTarget` reads them. */
function seeded(sessionId: string, target: Target, slots: readonly SlotKind[]): ExerciseState {
  const filledAt = new Date(Date.UTC(2026, 10, 20, 12, 0, 0)).toISOString();
  return {
    sessionId,
    target,
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot, index) => ({
      targetId: target.targetId,
      slot,
      attemptId: `attempt-${index}`,
      filledAt,
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
  };
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadStores(): Promise<StoresModule> {
  const url = new URL("../../extensions/learning-os/stores.ts", import.meta.url).href;
  return (await import(url)) as StoresModule;
}

async function loadAdaptive(): Promise<AdaptiveModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href;
  return (await import(url)) as AdaptiveModule;
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition> }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-map-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  const adaptive = await loadAdaptive();
  adaptive.registerAdaptiveCommands(rt);

  try {
    await run({ rt, commands });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

describe("S-71 runtime — /map", () => {
  it("/map shows the chosen course with met targets marked", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      // A fluent target is met once production and the new item are filled;
      // later_retrieval belongs to the schedule (invariant 5).
      rt.store.save(seeded("s-map-met", catalogTarget(FIRST_TARGET), ["closed_production", "new_item_execution"]));
      rt.store.setChosenCourse(COURSE_ID);

      await command(commands, "map").handler("", ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      const lines = message.split("\n");
      assert.ok(message.includes(COURSE_ID), "the chosen course is named");

      const metLine = lines.find((line) => line.includes(FIRST_TARGET));
      assert.ok(metLine?.startsWith("✓ "), "a met target is marked with ✓");

      const openLine = lines.find((line) => line.includes(SECOND_TARGET));
      assert.ok(openLine?.startsWith("· "), "an unmet target is marked with ·");

      const dependantLine = lines.find((line) => line.includes(THIRD_TARGET));
      assert.ok(dependantLine?.startsWith("  "), "a dependant is nested under its prerequisite");
      assert.ok(
        dependantLine?.includes(`(aplica: ${FIRST_TARGET})`),
        "the application relation is rendered on the dependant's line",
      );
    });
  });

  it("/map --discipline lists every target of the discipline", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      rt.store.save(seeded("s-map-discipline", catalogTarget(FIRST_TARGET), ["closed_production"]));

      await command(commands, "map").handler('--discipline "Cristalografia"', ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.ok(message.includes("Cristalografia"), "the discipline is named");
      for (const targetId of [FIRST_TARGET, SECOND_TARGET, THIRD_TARGET]) {
        assert.ok(message.includes(targetId), `${targetId} is listed`);
      }
      assert.ok(!message.includes(ARITHMETIC_TARGET), "targets of another discipline stay out");
    });
  });
});
