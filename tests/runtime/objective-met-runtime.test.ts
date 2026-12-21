/**
 * S-64 — runtime evidence for the explicit stop criterion.
 *
 * The extension, the `tutor_turn`/`study_status` tools, the SQLite store and the
 * harness are real; only the model is scripted. A seeded session already holds
 * `closed_production`; the tests fill `new_item_execution` through the same
 * runtime the learner uses and read the widget and `study_status` back.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
import type { CurrentItem, ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const TARGET_ID = "ponder-bragg-2theta";
const SESSION_ID = "s-objective-runtime";

const seededTarget: Target = {
  targetId: TARGET_ID,
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const READ_TURN = {
  phase: "Input" as const,
  actionKind: "read" as const,
  instruction: "Leia o bloco sobre a relação cúbica.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
};

const ATTEMPT_TURN = {
  phase: "ClosedAttempt" as const,
  actionKind: "attempt" as const,
  instruction: "Apresente a conta com a fonte fechada.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
};

const VARY_TURN = {
  phase: "Diagnose" as const,
  actionKind: "vary" as const,
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
};

const STOP_TURN = {
  phase: "Gate" as const,
  actionKind: "stop" as const,
  instruction: "Encerre este bloco.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
};

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface StudyStatusView {
  objectiveMet: boolean;
  phase: string;
  slotsFilled: string[];
}

interface ToolDefinition {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResult>;
}

interface CapturedUi {
  ctx: unknown;
  widgets: string[][];
}

const plainUi = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

function captureUi(): CapturedUi {
  const widgets: string[][] = [];
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: (_key: string, lines: string[]) => {
        widgets.push([...lines]);
      },
      notify: () => {},
    },
  };
  return { ctx, widgets };
}

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

/**
 * Seeds the state the product reaches after one unaided correct answer on the
 * original item: `closed_production` filled, phase Diagnose.
 */
function seedClosedProduction(path: string): ExerciseState {
  let tick = 0;
  const clock: Clock = {
    now: () => new Date(Date.UTC(2026, 10, 20, 12, 0, tick++)),
    id: () => `id-${tick++}`,
  };
  const store = new SqliteLearnerStore(path);
  try {
    const harness = Harness.begin(crystallographyPack, store, SESSION_ID, seededTarget, clock);
    assert.equal(harness.acceptTurn(READ_TURN).status, "accepted");
    assert.equal(harness.acceptTurn(ATTEMPT_TURN).status, "accepted");
    const outcome = harness.submitAttempt(answerFor(seededTarget.publicParameters));
    assert.equal(outcome.verification.ok, true);
    assert.equal(outcome.slotFilled, "closed_production");
    assert.equal(harness.phase, "Diagnose");
    return harness.snapshot();
  } finally {
    store.close();
  }
}

function readState(dataDir: string): ExerciseState {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1, "the extension persisted exactly one session");
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId, "the persisted session has an id");
    const state = store.load(sessionId);
    assert.ok(state, "the persisted session loads");
    return state;
  } finally {
    store.close();
  }
}

function textOf(result: ToolResult): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

function toolDefinition(session: RuntimeSession, name: string): ToolDefinition {
  const definition = (
    session as unknown as {
      getToolDefinition(name: string): ToolDefinition | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

/** Opens a real session over the seeded store and resumes the exercise. */
async function resumeSeeded(
  prefix: string,
): Promise<{ dataDir: string; stub: Awaited<ReturnType<typeof createStubModel>>; session: RuntimeSession }> {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  seedClosedProduction(join(dataDir, "learner.sqlite"));
  const { pi, ai } = await loadPiRuntime();
  const stub = await createStubModel({ pi, ai }, { dataDir });
  const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
  assert.deepEqual(errors, []);
  // `/study-resume` only reattaches the exercise; it starts no agent run.
  await session.prompt(`/study-resume ${SESSION_ID}`);
  return { dataDir, stub, session };
}

function close(open: { dataDir: string; stub: { dispose(): void }; session: { dispose(): void } }): void {
  open.session.dispose();
  open.stub.dispose();
  rmSync(open.dataDir, { recursive: true, force: true });
}

/** Answers the isomorph item the harness already bound, through the real input hook. */
async function answerCurrentItem(session: RuntimeSession, dataDir: string): Promise<ExerciseState> {
  const varied: CurrentItem = readState(dataDir).currentItem;
  assert.equal(varied.kind, "isomorph");
  await runAndSettle(session, () => session.prompt(answerFor(varied.publicParameters)));

  const state = readState(dataDir);
  assert.ok(
    state.slots.some((slot) => slot.slot === "new_item_execution"),
    "the correct answer on the varied item filled new_item_execution",
  );
  assert.equal(state.phase, "Diagnose");
  return state;
}

/** Runs `vary`, then answers the new item correctly through the real input hook. */
async function fillNewItemExecution(session: RuntimeSession, dataDir: string, ctx: unknown): Promise<ExerciseState> {
  const vary = await toolDefinition(session, "tutor_turn").execute("call-vary", VARY_TURN, undefined, undefined, ctx);
  assert.match(textOf(vary), /^ACCEPTED/, "the vary was accepted");
  return answerCurrentItem(session, dataDir);
}

describe("S-64 runtime — objective cumprido", () => {
  it("the widget shows objetivo cumprido once the last non-retrieval slot is filled", { skip: !RUNTIME }, async () => {
    const open = await resumeSeeded("learning-os-s64-widget-");
    try {
      const ui = captureUi();
      const vary = await toolDefinition(open.session, "tutor_turn").execute(
        "call-vary",
        VARY_TURN,
        undefined,
        undefined,
        ui.ctx,
      );
      assert.match(textOf(vary), /^ACCEPTED/);

      const before = ui.widgets.at(-1) ?? [];
      assert.ok(
        !before.some((line) => line.includes("objetivo cumprido")),
        "new_item_execution is still missing, so the panel does not claim the objective is met",
      );

      const state = await answerCurrentItem(open.session, open.dataDir);
      assert.ok(state.schedule, "the fluent target has a retrieval scheduled");

      const stop = await toolDefinition(open.session, "tutor_turn").execute(
        "call-stop",
        STOP_TURN,
        undefined,
        undefined,
        ui.ctx,
      );
      assert.match(textOf(stop), /^ACCEPTED/);

      const lines = ui.widgets.at(-1) ?? [];
      const objectiveLine = lines.find((line) => line.startsWith("✓ objetivo cumprido"));
      assert.equal(
        objectiveLine,
        `✓ objetivo cumprido · recuperação agendada para ${state.schedule?.dueAt}.\n↳ Seguir para o próximo: /next`,
        "the panel announces the met objective and the scheduled retrieval",
      );
    } finally {
      close(open);
    }
  });

  it("study_status reports objectiveMet", { skip: !RUNTIME }, async () => {
    const open = await resumeSeeded("learning-os-s64-status-");
    try {
      const before = await toolDefinition(open.session, "study_status").execute(
        "call-status",
        {},
        undefined,
        undefined,
        plainUi,
      );
      const beforeView = before.details as StudyStatusView;
      assert.deepEqual(beforeView.slotsFilled, ["closed_production"]);
      assert.equal(beforeView.objectiveMet, false, "new_item_execution is still missing");

      const state = await fillNewItemExecution(open.session, open.dataDir, plainUi);
      assert.ok(state.slots.some((slot) => slot.slot === "new_item_execution"));

      const after = await toolDefinition(open.session, "study_status").execute(
        "call-status",
        {},
        undefined,
        undefined,
        plainUi,
      );
      const afterView = after.details as StudyStatusView;
      assert.equal(afterView.objectiveMet, true, "every non-retrieval required slot is filled");
      assert.match(textOf(after), /"objectiveMet": true/);
    } finally {
      close(open);
    }
  });
});
