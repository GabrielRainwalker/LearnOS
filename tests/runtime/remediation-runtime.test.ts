/**
 * S-73 runtime — `/remediate` opens a derived closed retest, a pass closes the
 * gap (lifting the block), and a failure changes nothing but the attempt.
 *
 * The Pi host is a small fake that records the command handlers (as in the
 * S-70/S-72 runtime tests); the catalog, the SQLite store and the harness are
 * real. The two sessions that confirm the gap are seeded through the store.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import type { Gap, GapEvent } from "../../src/core/gaps.ts";
import type { Diagnosis, ExerciseState, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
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
    sendMessage(message: Record<string, unknown>, options?: Record<string, unknown>): void;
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

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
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
const CLOSE_AT = new Date("2026-11-20T12:00:00.000Z");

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

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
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

async function loadAdaptive(): Promise<AdaptiveModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href;
  return (await import(url)) as AdaptiveModule;
}

async function loadGapsSync(): Promise<GapsSyncModule> {
  const url = new URL("../../extensions/learning-os/gaps-sync.ts", import.meta.url).href;
  return (await import(url)) as GapsSyncModule;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    sent: string[];
    shown: Record<string, unknown>[];
    gapsSync: GapsSyncModule;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-remediation-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const sent: string[] = [];
  const shown: Record<string, unknown>[] = [];
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage(text) {
        sent.push(text);
      },
      sendMessage(message) {
        shown.push(message);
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
  const adaptive = await loadAdaptive();
  adaptive.registerAdaptiveCommands(rt);
  const gapsSync = await loadGapsSync();

  try {
    await run({ rt, commands, sent, shown, gapsSync });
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

/** Seeds the two closed attempts that confirm `skill`'s gap. */
function seedGap(rt: FakeRuntime, gapsSync: GapsSyncModule, skill: string): void {
  // One skill per target keeps this fixture focused: the catalog target still
  // carries every skill, so `/remediate` and the dependants see the same data.
  const source: Target = { ...catalogTarget(SOURCE_TARGET), skills: [skill] };
  rt.store.save(seededAttempt("s-gap-1", source, "a-1", "sem_modelo", "2026-11-19T10:00:00.000Z"));
  rt.store.save(seededAttempt("s-gap-2", source, "a-2", "sem_modelo", "2026-11-19T11:00:00.000Z"));
  const gaps = gapsSync.syncGaps(rt);
  assert.ok(
    gaps.some((gap) => gap.skill === skill),
    `the two sessions confirm the ${skill} gap`,
  );
}

describe("S-73 runtime — remediation and closed retest", () => {
  it("/remediate starts a closed retest with the source hidden and no hint", async () => {
    await withRuntime(async ({ rt, commands, gapsSync }) => {
      seedGap(rt, gapsSync, "dhkl-cubic");
      const ui = captureUi();

      await command(commands, "remediate").handler("dhkl-cubic", ui.ctx);

      const target = rt.session?.target;
      assert.ok(target, "the remediation session started");
      assert.equal(target.targetId, "ponder-bragg-2theta-rem-1", "the derived item id is new");
      assert.deepEqual(target.lineage, { from: SOURCE_TARGET }, "the derived target keeps lineage");
      assert.deepEqual(target.requiredSlots, ["closed_production"], "the retest asks for one closed production");
      assert.equal(rt.session?.harness.phase, "Target", "it starts like /study, with a short input");
      assert.equal(rt.session?.harness.snapshot().hintLevel, "none", "no hint is in force");

      const remediations = rt.store.listRemediations();
      assert.equal(remediations.length, 1);
      assert.equal(remediations[0]?.status, "open", "the remediation is stored as open");
      assert.equal(remediations[0]?.sessionId, rt.session?.harness.snapshot().sessionId);
      assert.deepEqual(remediations[0]?.gapAttemptIds, ["a-1", "a-2"], "the supporting attempts travel with it");

      rt.session?.harness.closeSource();
      const closed = rt.session?.harness.snapshot();
      assert.equal(closed?.phase, "ClosedAttempt");
      assert.equal(closed?.sourceVisibility, "hidden", "the retest runs with the source hidden");
      assert.equal(closed?.hintLevel, "none", "the retest runs with no help");

      const outcome = rt.session?.harness.submitAttempt(answerFor(closed?.currentItem.publicParameters ?? {}));
      assert.equal(outcome?.verification.ok, true);
      assert.equal(outcome?.slotFilled, "closed_production", "the derived target's slot is what fills");
    });
  });

  it("passing the retest appends a closed event and the dependant target starts again", async () => {
    await withRuntime(async ({ rt, commands, gapsSync, shown }) => {
      seedGap(rt, gapsSync, "dhkl-cubic");
      const ui = captureUi();

      await command(commands, "remediate").handler("dhkl-cubic", ui.ctx);
      rt.session?.harness.closeSource();
      const parameters = rt.session?.harness.snapshot().currentItem.publicParameters ?? {};
      const outcome = rt.session?.harness.submitAttempt(answerFor(parameters));
      assert.equal(outcome?.verification.ok, true);
      const retestAttemptId = outcome?.attempt.attemptId;
      assert.ok(retestAttemptId);

      const gaps = gapsSync.syncGaps(rt, CLOSE_AT);
      assert.deepEqual(gaps, [], "the passed retest leaves no open gap");

      const [remediation] = rt.store.listRemediations();
      assert.equal(remediation?.status, "passed", "the remediation is marked passed");
      assert.equal(remediation?.closedAt, CLOSE_AT.toISOString());

      const events: GapEvent[] = rt.store.listGapEvents();
      const closing = events.find((event) => event.kind === "closed");
      assert.ok(closing, "the closing is recorded");
      assert.equal(closing.skill, "dhkl-cubic");
      assert.equal(closing.reason, "retest_passed");
      assert.deepEqual(closing.attemptIds, [retestAttemptId], "the retest attempt supports the closing");
      assert.equal(events.filter((event) => event.kind === "opened").length, 1, "the opening is still stored");

      assert.ok(
        shown.some((message) => message["content"] === "lacuna em dhkl-cubic fechada pelo reteste"),
        "the learner sees that the retest closed the gap",
      );

      // The dependant target was refused before; now it starts.
      await command(commands, "study").handler(DEPENDANT_TARGET, ui.ctx);
      assert.equal(rt.session?.target.targetId, DEPENDANT_TARGET, "the block lifted with the closing event");

      // The original target's evidence is untouched: the retest was its own target.
      assert.deepEqual(
        rt.store.load("s-gap-1")?.slots.map((slot) => slot.slot) ?? ["missing"],
        [],
        "no slot is credited to the original session",
      );
    });
  });

  it("a failed retest keeps the gap open and keeps every attempt and event", async () => {
    await withRuntime(async ({ rt, commands, gapsSync }) => {
      seedGap(rt, gapsSync, "dhkl-cubic");
      const ui = captureUi();

      await command(commands, "remediate").handler("dhkl-cubic", ui.ctx);
      const sessionId = rt.session?.harness.snapshot().sessionId;
      assert.ok(sessionId);
      rt.session?.harness.closeSource();
      const outcome = rt.session?.harness.submitAttempt("d = 0.1 nm; theta = 1; 2theta = 2");
      assert.equal(outcome?.verification.ok, false, "the wrong answer fails");

      const eventsBefore = rt.store.listGapEvents().length;
      const gaps = gapsSync.syncGaps(rt, CLOSE_AT);
      assert.ok(
        gaps.some((gap) => gap.skill === "dhkl-cubic"),
        "the gap stays open after a failed retest",
      );

      const [remediation] = rt.store.listRemediations();
      assert.equal(remediation?.status, "open", "the remediation can be retried in the same session");
      assert.equal(remediation?.closedAt, null);
      assert.equal(rt.store.listGapEvents().length, eventsBefore, "a failure appends no closing event");
      assert.ok(
        rt.store.listGapEvents().every((event) => event.kind === "opened"),
        "every earlier event is kept and no closed event exists",
      );

      assert.equal(rt.store.load(sessionId)?.attempts.length, 1, "the failed retest attempt is kept");
      assert.equal(rt.store.load("s-gap-1")?.attempts.length, 1, "the supporting attempts are kept");
      assert.equal(rt.store.load("s-gap-2")?.attempts.length, 1);

      // The dependant target is still refused and names /remediate.
      await command(commands, "study").handler(DEPENDANT_TARGET, ui.ctx);
      assert.equal(rt.session?.target.targetId, remediation?.derived.targetId, "the failed retest session stays open");
      const refusal = ui.notifications.at(-1) ?? "";
      assert.match(refusal, /alvo bloqueado/);
      assert.match(refusal, /\/remediate/);
    });
  });
});
