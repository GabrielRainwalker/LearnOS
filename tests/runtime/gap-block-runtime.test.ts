/**
 * S-72 runtime — a confirmed gap blocks only the dependants, and the opening is
 * logged once with its supporting attempts.
 *
 * The Pi host is a small fake that records the command handlers (as in the
 * S-63/S-70 runtime tests); the catalog, the SQLite store and the commands are
 * real. The two sessions that confirm the gap are seeded through the store,
 * exactly as `next-runtime.test.ts` seeds slots.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Harness } from "../../src/core/controller.ts";
import type { Gap, GapEvent } from "../../src/core/gaps.ts";
import type { Diagnosis, ExerciseState, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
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
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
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

interface GapsSyncModule {
  syncGaps(rt: FakeRuntime, now?: Date): Gap[];
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const FIRST_TARGET = "ponder-bragg-2theta";
const SECOND_TARGET = "aluminium-bragg-200";
const DEPENDANT_TARGET = "nickel-bragg-220";

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
}

/** One stored session with one closed, unaided attempt and its diagnosis. */
function seededAttempt(
  sessionId: string,
  target: Target,
  attemptId: string,
  diagnosis: Diagnosis,
  at: string,
): ExerciseState {
  return {
    sessionId,
    target,
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [
      {
        attemptId,
        targetId: target.targetId,
        sessionId,
        phase: "ClosedAttempt",
        itemId: target.targetId,
        production: "resposta com a fonte fechada",
        values: {},
        sourceVisibility: "hidden",
        hintLevel: "none",
        diagnosis,
        itemTaintedAtProduction: false,
        createdAt: at,
      },
    ],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
  };
}

function writeCourseOverlay(dir: string, fileName: string, courseId: string, targets: readonly string[]): void {
  mkdirSync(join(dir, "catalog"), { recursive: true });
  writeFileSync(
    join(dir, "catalog", fileName),
    JSON.stringify({
      packId: "crystallography.cubic-bragg",
      version: "1.0.0",
      targets: [],
      courses: [{ courseId, title: "Percurso de teste", discipline: "Cristalografia", targets }],
    }),
    "utf8",
  );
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

async function loadGapsSync(): Promise<GapsSyncModule> {
  const url = new URL("../../extensions/learning-os/gaps-sync.ts", import.meta.url).href;
  return (await import(url)) as GapsSyncModule;
}

async function withRuntime(
  run: (context: {
    dir: string;
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    sent: string[];
    gapsSync: GapsSyncModule;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-gap-runtime-"));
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
      sendUserMessage(text) {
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
  const gapsSync = await loadGapsSync();

  try {
    await run({ dir, rt, commands, sent, gapsSync });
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

describe("S-72 runtime — confirmed gap block", () => {
  it("after the second qualifying attempt in a second session, the dependant target is refused with the reason", async () => {
    await withRuntime(async ({ rt, commands, gapsSync }) => {
      const ui = captureUi();
      const source = catalogTarget(FIRST_TARGET);

      rt.store.save(seededAttempt("s-gap-1", source, "a-1", "sem_modelo", "2026-11-19T10:00:00.000Z"));
      assert.deepEqual(gapsSync.syncGaps(rt), [], "one attempt is only a hypothesis");

      rt.store.save(seededAttempt("s-gap-2", source, "a-2", "sem_modelo", "2026-11-19T11:00:00.000Z"));
      const gaps = gapsSync.syncGaps(rt);
      assert.ok(gaps.length > 0, "the second session confirms the gap");

      const exercisesBefore = rt.store.listSessions().length;
      await command(commands, "study").handler(DEPENDANT_TARGET, ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /alvo bloqueado/);
      assert.match(message, /falta consolidar/);
      assert.match(message, /\(sem_modelo, 2 tentativas em 2 sessões\)/);
      assert.ok(
        (source.skills ?? []).some((skill) => message.includes(skill)),
        "the message names the skill whose gap blocks the target",
      );
      assert.ok(message.includes(FIRST_TARGET), "the message names the target that carries the skill");
      assert.equal(rt.session, null, "nothing starts");
      assert.equal(rt.store.listSessions().length, exercisesBefore, "no session or attempt is created");
    });
  });

  it("the target where the gap was found and unrelated targets still start", async () => {
    await withRuntime(async ({ rt, commands, sent, gapsSync }) => {
      const source = catalogTarget(FIRST_TARGET);
      rt.store.save(seededAttempt("s-free-1", source, "a-1", "sem_acesso", "2026-11-19T10:00:00.000Z"));
      rt.store.save(seededAttempt("s-free-2", source, "a-2", "sem_acesso", "2026-11-19T11:00:00.000Z"));
      assert.ok(gapsSync.syncGaps(rt).length > 0);

      const ui = captureUi();
      await command(commands, "study").handler(FIRST_TARGET, ui.ctx);
      assert.equal(rt.session?.target.targetId, FIRST_TARGET, "the target where the gap was found stays free");
      assert.match(sent.at(-1) ?? "", new RegExp(`Novo alvo ${FIRST_TARGET}`));

      await command(commands, "study").handler(SECOND_TARGET, ui.ctx);
      assert.equal(rt.session?.target.targetId, SECOND_TARGET, "an unrelated target stays free");
      assert.match(sent.at(-1) ?? "", new RegExp(`Novo alvo ${SECOND_TARGET}`));
      assert.ok(
        ui.notifications.every((message) => !message.includes("alvo bloqueado")),
        "neither start is refused",
      );
    });
  });

  it("/next skips a blocked target and names the gap", async () => {
    await withRuntime(async ({ dir, rt, commands, gapsSync }) => {
      const source = catalogTarget(FIRST_TARGET);
      rt.store.save(seededAttempt("s-next-1", source, "a-1", "sem_modelo", "2026-11-19T10:00:00.000Z"));
      rt.store.save(seededAttempt("s-next-2", source, "a-2", "sem_modelo", "2026-11-19T11:00:00.000Z"));
      assert.ok(gapsSync.syncGaps(rt).length > 0);

      writeCourseOverlay(dir, "gap-skip.json", "gap-skip", [DEPENDANT_TARGET, FIRST_TARGET]);
      writeCourseOverlay(dir, "gap-only.json", "gap-only", [DEPENDANT_TARGET]);

      const ui = captureUi();
      await command(commands, "next").handler("--course gap-skip", ui.ctx);
      assert.equal(rt.session?.target.targetId, FIRST_TARGET, "the blocked first entry is skipped");

      rt.session = null;
      await command(commands, "next").handler("--course gap-only", ui.ctx);
      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /percurso bloqueado/);
      assert.ok(message.includes(DEPENDANT_TARGET), "the blocked target is named");
      assert.match(message, /falta consolidar/);
      assert.ok(message.includes(source.skills?.[0] ?? ""), "the gap's skill is named");
      assert.equal(rt.session, null, "no blocked target starts");
    });
  });

  it("opening a gap is logged once with the supporting attempts", async () => {
    await withRuntime(async ({ rt, gapsSync }) => {
      const source = catalogTarget(FIRST_TARGET);
      rt.store.save(seededAttempt("s-log-1", source, "a-1", "sem_modelo", "2026-11-19T10:00:00.000Z"));
      rt.store.save(seededAttempt("s-log-2", source, "a-2", "sem_modelo", "2026-11-19T11:00:00.000Z"));

      const first = gapsSync.syncGaps(rt);
      gapsSync.syncGaps(rt);
      gapsSync.syncGaps(rt);

      const events: GapEvent[] = rt.store.listGapEvents();
      assert.equal(events.length, first.length, "one opened event per gap, never a duplicate");
      assert.ok(events.every((event) => event.kind === "opened" && event.reason === "confirmed"));
      for (const gap of first) {
        const matching = events.filter((event) => event.skill === gap.skill && event.diagnosis === gap.diagnosis);
        assert.equal(matching.length, 1, `${gap.skill} is logged once`);
        assert.deepEqual(matching[0]?.attemptIds, ["a-1", "a-2"], "the supporting attempts are recorded");
      }
      assert.ok(
        events.every((event) => event.kind !== "closed"),
        "S-72 never closes a gap",
      );
    });
  });
});
