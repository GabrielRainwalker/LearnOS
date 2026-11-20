/**
 * S-74 runtime — an upheld contest re-evaluates the gap and lifts the block.
 *
 * The Pi host is a small fake that records the command handlers (as in the
 * S-72/S-73 runtime tests); the catalog, the SQLite store and the harness are
 * real. The two sessions that confirm the gap are seeded through the store, and
 * the contested session is resumed so `/contest` can name its last attempt.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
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

interface GapsSyncModule {
  syncGaps(rt: FakeRuntime, now?: Date): Gap[];
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const SOURCE_TARGET = "ponder-bragg-2theta";
const DEPENDANT_TARGET = "nickel-bragg-220";
const SKILL = "dhkl-cubic";
const CONTESTED_SESSION = "s-gap-1";
const CONTESTED_ATTEMPT = "a-1";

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

async function loadContest(): Promise<RegisterModule> {
  const url = new URL("../../extensions/learning-os/commands/contest.ts", import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

async function loadGapsSync(): Promise<GapsSyncModule> {
  const url = new URL("../../extensions/learning-os/gaps-sync.ts", import.meta.url).href;
  return (await import(url)) as GapsSyncModule;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    gapsSync: GapsSyncModule;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-contest-gap-runtime-"));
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
      sendUserMessage() {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  const study = await loadStudy();
  study.register(rt);
  const contest = await loadContest();
  contest.register(rt);
  const gapsSync = await loadGapsSync();

  try {
    await run({ rt, commands, gapsSync });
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

/** Seeds the two closed attempts from two sessions that confirm the gap. */
function seedGap(rt: FakeRuntime, gapsSync: GapsSyncModule): void {
  // One skill per target keeps this fixture focused; the catalog target still
  // carries every skill, so `/study` and the dependants see the same data.
  const source: Target = { ...catalogTarget(SOURCE_TARGET), skills: [SKILL] };
  rt.store.save(seededAttempt(CONTESTED_SESSION, source, CONTESTED_ATTEMPT, "sem_modelo", "2026-11-19T10:00:00.000Z"));
  rt.store.save(seededAttempt("s-gap-2", source, "a-2", "sem_modelo", "2026-11-19T11:00:00.000Z"));
  const gaps = gapsSync.syncGaps(rt);
  assert.ok(
    gaps.some((gap) => gap.skill === SKILL),
    `the two sessions confirm the ${SKILL} gap`,
  );
}

/** Resumes the seeded contested session so `/contest` can see its last attempt. */
function resumeContestedSession(rt: FakeRuntime): void {
  const state = rt.store.load(CONTESTED_SESSION);
  assert.ok(state, "the seeded session is stored");
  rt.session = {
    harness: Harness.resume(crystallographyPack, rt.store, CONTESTED_SESSION),
    target: state.target,
  };
}

/** Opens a diagnosis contest on the last attempt and records the host's decision. */
async function openAndDecide(
  rt: FakeRuntime,
  commands: Map<string, CommandDefinition>,
  outcome: "upheld" | "rejected",
): Promise<{ contestId: string; ui: CapturedUi }> {
  const ui = captureUi();
  await command(commands, "contest").handler("O diagnóstico não se sustenta. --diagnosis", ui.ctx);
  const contest = rt.store.listContests(CONTESTED_SESSION)[0];
  assert.ok(contest, "the contest was recorded");
  await command(commands, "contest-decide").handler(
    `${contest.contestId} ${outcome} o host avaliou a justificativa.`,
    ui.ctx,
  );
  return { contestId: contest.contestId, ui };
}

describe("S-74 runtime — an upheld contest re-evaluates the gap", () => {
  it("an upheld contest lifts the block and appends a contest_upheld event", async () => {
    await withRuntime(async ({ rt, commands, gapsSync }) => {
      seedGap(rt, gapsSync);
      resumeContestedSession(rt);

      const { contestId, ui } = await openAndDecide(rt, commands, "upheld");
      assert.equal(rt.store.getContest(contestId)?.outcome, "upheld");

      const message = ui.notifications.at(-1) ?? "";
      assert.ok(
        message.includes(`lacuna em ${SKILL} reavaliada: 1 tentativas restantes, abaixo do limiar — desbloqueado`),
        `the notification reports the re-evaluation: ${message}`,
      );

      const closing = rt.store.listGapEvents().filter((event) => event.kind === "closed");
      assert.equal(closing.length, 1, "the contest appends one closing event");
      assert.equal(closing[0]?.skill, SKILL);
      assert.equal(closing[0]?.diagnosis, "sem_modelo");
      assert.equal(closing[0]?.reason, "contest_upheld");
      assert.deepEqual(closing[0]?.attemptIds, [CONTESTED_ATTEMPT], "the upheld attempt supports the closing");

      assert.deepEqual(gapsSync.syncGaps(rt), [], "the recomputed set no longer has the gap");

      await command(commands, "study").handler(DEPENDANT_TARGET, ui.ctx);
      assert.equal(rt.session?.target.targetId, DEPENDANT_TARGET, "the dependant target starts again");
    });
  });

  it("the contested attempt, the contest and the opened event are all still stored", async () => {
    await withRuntime(async ({ rt, commands, gapsSync }) => {
      seedGap(rt, gapsSync);
      resumeContestedSession(rt);
      const attemptsBefore = rt.store.load(CONTESTED_SESSION)?.attempts.length;
      const eventsBefore: GapEvent[] = rt.store.listGapEvents();
      assert.ok(eventsBefore.some((event) => event.kind === "opened"));

      const { contestId } = await openAndDecide(rt, commands, "upheld");

      const stored = rt.store.load(CONTESTED_SESSION);
      assert.equal(stored?.attempts.length, attemptsBefore, "the attempt is not erased");
      assert.ok(
        stored?.attempts.some((attempt) => attempt.attemptId === CONTESTED_ATTEMPT),
        "the contested attempt is still stored",
      );
      assert.equal(rt.store.getContest(contestId)?.outcome, "upheld", "the contest is still stored");

      const eventsAfter: GapEvent[] = rt.store.listGapEvents();
      assert.deepEqual(
        eventsAfter.slice(0, eventsBefore.length),
        eventsBefore,
        "the opening and every earlier event are untouched",
      );
      assert.ok(eventsAfter.length > eventsBefore.length, "the closing is appended after the history");
    });
  });

  it("a rejected contest changes no gap", async () => {
    await withRuntime(async ({ rt, commands, gapsSync }) => {
      seedGap(rt, gapsSync);
      resumeContestedSession(rt);
      const eventsBefore: GapEvent[] = rt.store.listGapEvents();
      const attemptBefore = rt.store.load(CONTESTED_SESSION)?.attempts;

      const { contestId, ui } = await openAndDecide(rt, commands, "rejected");
      assert.equal(rt.store.getContest(contestId)?.outcome, "rejected");

      assert.deepEqual(rt.store.listGapEvents(), eventsBefore, "a rejection appends no gap event");
      assert.deepEqual(rt.store.load(CONTESTED_SESSION)?.attempts, attemptBefore, "the attempt is unchanged");

      const gaps = gapsSync.syncGaps(rt);
      assert.ok(
        gaps.some((gap) => gap.skill === SKILL),
        "the gap stays open after a rejected contest",
      );

      await command(commands, "study").handler(DEPENDANT_TARGET, ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /alvo bloqueado/, "the dependant target is still refused");
    });
  });
});
