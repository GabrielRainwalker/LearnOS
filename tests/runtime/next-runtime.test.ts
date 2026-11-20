/**
 * S-63 runtime — `/next` walks the chosen course and `/study` lists targets by
 * discipline.
 *
 * The Pi host is a small fake that records the command handlers (as in the
 * S-57 runtime test); the target selection, the SQLite store, the commands and
 * `Harness` are real. Slots reach the store through the same `save` the harness
 * uses, so `filledSlotsByTarget` reads what a finished study would have written.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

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

type HookHandler = (event: unknown, ctx: unknown) => Promise<void> | void;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface CourseModule {
  registerCourseCommands(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const COURSE_ID = "crystallography-cubic-bragg";
const FIRST_TARGET = "ponder-bragg-2theta";
const SECOND_TARGET = "aluminium-bragg-200";
const THIRD_TARGET = "nickel-bragg-220";

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
}

/** A profile overlay that adds one course, so `/next` can be driven into `blocked`. */
function writeCourseOverlay(dir: string, courseId: string, targets: readonly string[]): void {
  mkdirSync(join(dir, "catalog"), { recursive: true });
  writeFileSync(
    join(dir, "catalog", "test-course.json"),
    JSON.stringify({
      packId: "crystallography.cubic-bragg",
      version: "1.0.0",
      targets: [],
      courses: [{ courseId, title: "Percurso de teste", discipline: "Cristalografia", targets }],
    }),
    "utf8",
  );
}

/** A stored exercise with the given slots, as `filledSlotsByTarget` reads them. */
function seeded(sessionId: string, target: Target, slots: readonly SlotKind[]): ExerciseState {
  const filledAt = new Date(Date.UTC(2026, 10, 19, 12, 0, 0)).toISOString();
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

async function loadStudy(): Promise<RegisterModule> {
  const url = new URL("../../extensions/learning-os/commands/study.ts", import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

async function loadCourse(): Promise<CourseModule> {
  const url = new URL("../../extensions/learning-os/commands/course/index.ts", import.meta.url).href;
  return (await import(url)) as CourseModule;
}

async function withRuntime(
  run: (context: {
    dir: string;
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    sent: string[];
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-next-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const sent: string[] = [];
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
      sendUserMessage: (text) => {
        sent.push(text);
      },
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  const study = await loadStudy();
  study.register(rt);
  const course = await loadCourse();
  course.registerCourseCommands(rt);

  try {
    await run({ dir, rt, commands, sent });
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

describe("S-63 runtime — /next and /study", () => {
  it("/next --course starts the first target of the course and remembers the course", async () => {
    await withRuntime(async ({ rt, commands, sent }) => {
      const ui = captureUi();

      await command(commands, "next").handler(`--course ${COURSE_ID}`, ui.ctx);

      assert.equal(rt.store.getChosenCourse(), COURSE_ID, "the chosen course survives in the store");
      assert.equal(rt.session?.target.targetId, FIRST_TARGET, "the first target of the course starts");
      assert.match(sent.at(-1) ?? "", new RegExp(`Novo alvo ${FIRST_TARGET}`), "it starts exactly like /study");
    });
  });

  it("/next after the objective of the first target is met starts the second", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      // The fluent first target is met once production and the new item are
      // filled; later_retrieval belongs to the schedule (invariant 5).
      rt.store.save(seeded("s-first-met", catalogTarget(FIRST_TARGET), ["closed_production", "new_item_execution"]));

      await command(commands, "next").handler(`--course ${COURSE_ID}`, ui.ctx);

      assert.equal(rt.store.getChosenCourse(), COURSE_ID);
      assert.equal(rt.session?.target.targetId, SECOND_TARGET, "the met first target is skipped and the second starts");
    });
  });

  it("/next without a chosen course lists the courses and asks for --course", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();

      await command(commands, "next").handler("", ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /\/next --course <id>/, "it asks for the course id");
      assert.ok(message.includes(COURSE_ID), "it lists the available courses");
      assert.equal(rt.session, null, "no target starts before a course is chosen");
      assert.equal(rt.store.getChosenCourse(), null, "no course is guessed");
    });
  });

  it("/next --course without an id asks for the course id instead of guessing", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();

      await command(commands, "next").handler("--course", ui.ctx);

      assert.equal(rt.session, null, "no target starts");
      assert.equal(rt.store.getChosenCourse(), null, "no course is guessed");
      assert.match(ui.notifications.at(-1) ?? "", /informe o percurso/, "the missing id is named");
    });
  });

  it("/next blocked names the missing dependency", async () => {
    await withRuntime(async ({ dir, rt, commands }) => {
      writeCourseOverlay(dir, "solo-nickel", [THIRD_TARGET]);
      const ui = captureUi();

      await command(commands, "next").handler("--course solo-nickel", ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /percurso bloqueado/);
      assert.ok(message.includes(THIRD_TARGET), "the waiting target is named");
      assert.ok(message.includes(FIRST_TARGET), "the missing dependency is named");
      assert.equal(rt.session, null, "no ineligible target starts");
      assert.equal(rt.store.getChosenCourse(), "solo-nickel", "the chosen course is still remembered");
    });
  });

  it("/next reports the course done when every target objective is met", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      const met: readonly (readonly [string, SlotKind[]])[] = [
        [FIRST_TARGET, ["closed_production", "new_item_execution"]],
        [SECOND_TARGET, ["closed_production"]],
        [THIRD_TARGET, ["closed_production", "new_item_execution"]],
      ];
      for (const [targetId, slots] of met) rt.store.save(seeded(`s-met-${targetId}`, catalogTarget(targetId), slots));

      await command(commands, "next").handler(`--course ${COURSE_ID}`, ui.ctx);

      assert.match(ui.notifications.at(-1) ?? "", /percurso concluído/);
      assert.equal(rt.session, null, "nothing starts when every target is met");
    });
  });

  it("/next is refused during a closed attempt", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      const target = catalogTarget(FIRST_TARGET);
      const harness = Harness.begin(crystallographyPack, rt.store, "s-closed", target);
      harness.closeSource();
      rt.session = { harness, target };
      const before = harness.snapshot();

      await command(commands, "next").handler(`--course ${COURSE_ID}`, ui.ctx);

      assert.equal(rt.store.getChosenCourse(), null, "the refusal happens before the course is stored");
      assert.ok(rt.session, "the exercise stays open");
      assert.deepEqual(rt.session?.harness.snapshot(), before, "the closed attempt is untouched");
      assert.match(ui.notifications.at(-1) ?? "", /termine ou feche a tentativa/);
    });
  });

  it("/study without arguments lists the targets grouped by discipline", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const ui = captureUi();
      rt.store.save(seeded("s-listed", catalogTarget(FIRST_TARGET), ["closed_production", "new_item_execution"]));

      await command(commands, "study").handler("", ui.ctx);

      const listing = ui.notifications.at(-1) ?? "";
      const lines = listing.split("\n");
      assert.ok(
        listing.includes(`Cristalografia → ${FIRST_TARGET} · `),
        "each row names the discipline and the target",
      );
      assert.ok(listing.includes(`Cristalografia → ${SECOND_TARGET} · `), "every target of the discipline");
      assert.ok(listing.includes("Aritmética → adicao-tres-grupos · "), "the arithmetic pack contributes targets");

      const disciplines = lines.filter((line) => line.includes(" → ")).map((line) => line.split(" → ")[0]);
      assert.ok(disciplines.includes("Cristalografia"));
      assert.ok(
        disciplines.lastIndexOf("Cristalografia") < disciplines.indexOf("Aritmética"),
        "the listing is grouped by discipline, not interleaved",
      );

      const metLine = lines.find((line) => line.includes(`→ ${FIRST_TARGET} · `));
      assert.ok(metLine?.endsWith(" · ✓"), "a met objective is marked");
      const unmarkedLine = lines.find((line) => line.includes(`→ ${SECOND_TARGET} · `));
      assert.ok(unmarkedLine && !unmarkedLine.endsWith("✓"), "an unmet objective has no mark");
    });
  });
});
