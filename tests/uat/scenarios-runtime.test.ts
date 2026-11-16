/**
 * S-36 — the UAT gaps found by the 2026-11-14 survey.
 *
 * Every scenario drives the real Pi session through the extension, with the
 * scripted stub model of `tests/runtime/stub-model.ts`, and asserts only on the
 * state persisted in SQLite (read through `LearnerStore`). The evidence is
 * appended with `recordEvidence`, so `npm run uat:auto` can report it.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Harness } from "../../src/core/controller.ts";
import type { CurrentItem, ExerciseState, HintLevel, Phase } from "../../src/core/types.ts";
import {
  arithmeticPack,
  readParameters as readAdditionParameters,
  sumAddends,
} from "../../src/packs/arithmetic/index.ts";
import { expectedValues, readParameters as readBraggParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubModel,
  type StubStep,
} from "../runtime/stub-model.ts";
import { recordEvidence } from "./evidence.ts";

const RUNTIME = process.env.LEARNING_OS_RUNTIME_TESTS === "1";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8")) as {
  public_parameters: Record<string, unknown>;
};

/** 2θ is wrong, so the harness moves to Diagnose with a failed-field verification. */
const WRONG_CRYSTAL = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

const ORIENT: StubStep = { kind: "text", text: "Qual é a pergunta condutora e qual bloco ler primeiro?" };
const DIAGNOSE: StubStep = { kind: "text", text: "Vamos diagnosticar o erro." };
const WAIT: StubStep = { kind: "text", text: "Aguardando a próxima tentativa." };
const FINAL: StubStep = { kind: "text", text: "Tentativa recebida." };

const toTurn = (actionKind: string, hintLevel: HintLevel = "none", diagnosis: string | null = null): StubStep => ({
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind,
    instruction:
      actionKind === "vary"
        ? "Resolva o novo item com a fonte fechada."
        : actionKind === "retry"
          ? "Refaça a conta com a fonte fechada."
          : "Apresente sua nova tentativa.",
    sourceVisibility: "hidden",
    hintLevel,
    diagnosis,
  },
});

const HINT_H2: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "hint",
    instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
    sourceVisibility: "hidden",
    hintLevel: "H2",
    diagnosis: "sem_execucao",
  },
};

const HINT_H3: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Diagnose",
    actionKind: "hint",
    instruction: "O ângulo que o difratômetro reporta é o dobro do ângulo de incidência.",
    sourceVisibility: "hidden",
    hintLevel: "H3",
    diagnosis: "sem_execucao",
  },
};

const HINT_H0: StubStep = {
  kind: "toolCall",
  name: "tutor_turn",
  arguments: {
    phase: "Intervene",
    actionKind: "hint",
    instruction: "Releia a relação entre os ângulos envolvidos.",
    sourceVisibility: "hidden",
    hintLevel: "H0",
    diagnosis: "sem_execucao",
  },
};

const RETRY: StubStep = toTurn("retry");

const VARY: StubStep = toTurn("vary");

const ARITHMETIC_WRONG = "5 + 7 + 2 = 15";

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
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

interface ToolResultLike {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
}

interface StudyStatusView {
  phase: Phase;
  hintLevel: HintLevel;
  sourceVisibility: string;
  slotsFilled: string[];
  currentItem?: CurrentItem;
}

interface ModelRuntimeConfig {
  getRegisteredProviderConfig(providerId: string): Record<string, unknown> | undefined;
}

interface ModelSwitchingSession {
  setModel(model: unknown): Promise<void>;
}

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readBraggParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm, θ = ${expected.theta_deg.toFixed(3)}°, 2θ = ${expected.two_theta_deg.toFixed(3)}°`;
}

function additionAnswer(parameters: Readonly<Record<string, unknown>>): string {
  const { addends } = readAdditionParameters(parameters);
  return `${addends.join(" + ")} = ${sumAddends(addends)}`;
}

function readState(dataDir: string): { sessionId: string; state: ExerciseState } {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1, "the extension persisted exactly one session");
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId, "the persisted session has an id");
    const state = store.load(sessionId);
    assert.ok(state, "the persisted session loads");
    return { sessionId, state };
  } finally {
    store.close();
  }
}

function toolResults(session: RuntimeSession, name: string): ToolResultLike[] {
  return (session.messages as ToolResultLike[]).filter(
    (message) => message.role === "toolResult" && message.toolName === name,
  );
}

function textOf(result: { content?: Array<{ type: string; text?: string }> }): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function toolDefinition(session: RuntimeSession, name: string): ToolDefinition {
  const definition = (
    session as unknown as {
      getToolDefinition(candidate: string): ToolDefinition | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

function statusView(session: RuntimeSession): Promise<ToolResult> {
  return toolDefinition(session, "study_status").execute("call-status", {}, undefined, undefined, uiCtx);
}

function seedDueAt(dataDir: string, dueAt: Date): void {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const sessionId = store.listSessions()[0]?.sessionId;
    assert.ok(sessionId, "the exercise has a session");
    const state = store.load(sessionId);
    assert.ok(state, "the exercise loads");
    assert.ok(state.schedule, "a schedule exists to move into the past");
    state.schedule = { ...state.schedule, dueAt: dueAt.toISOString() };
    store.save(state);
  } finally {
    store.close();
  }
}

/**
 * Opens the due retrieval sitting with the host operation the `/retrieve`
 * command itself calls, then `/study-resume` reattaches it in Pi. The arithmetic
 * statement carries the addends as digits; `/retrieve` would send that statement
 * through the learner `input` hook, which arithmetic parsing would read as an
 * answer, closing the sitting before the learner can answer.
 */
function openRetrievalSitting(dataDir: string): void {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const sessionId = store.listSessions()[0]?.sessionId;
    assert.ok(sessionId, "the exercise has a session");
    const harness = Harness.resume(arithmeticPack, store, sessionId);
    const started = harness.startRetrievalSession(`r-uat-${Date.now().toString(36)}`, new Date());
    assert.equal(started.ok, true, started.ok ? "" : started.reason);
  } finally {
    store.close();
  }
}

/** A sentence that exists only in the source corpus, never in the prompt. */
const SENTINEL = "SENTINELA-UAT-91d0: o espaçamento d(111) é a/√3 para a rede cúbica.";
const SOURCE_ID = "uat-sentinel-source";
const BLOCK_ID = "uat-sentinel-block";

function writeSentinelCorpus(dataDir: string): void {
  const dir = join(dataDir, "sources", SOURCE_ID);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "blocks.json"),
    JSON.stringify(
      {
        source: {
          sourceId: SOURCE_ID,
          hash: "sha256:uat-sentinel",
          role: "notes",
          authority: 1,
          lineage: "independent",
        },
        blocks: [
          {
            blockId: BLOCK_ID,
            locator: "p. 1, §1",
            verbatim: SENTINEL,
            extractionConfidence: "high",
          },
        ],
      },
      null,
      2,
    ),
  );
}

interface OpenSession {
  dataDir: string;
  stub: StubModel;
  session: RuntimeSession;
}

function closeSession(open: OpenSession): void {
  open.session.dispose();
  open.stub.dispose();
  rmSync(open.dataDir, { recursive: true, force: true });
}

function evidence(id: string, name: string, open: OpenSession, extra?: Record<string, unknown>): void {
  recordEvidence(id, name, open.dataDir, extra);
}

describe("S-36 UAT scenarios — the gaps of the checklist", () => {
  it("1.6 vary then an unaided correct answer fills new_item_execution and presents the new parameters", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-1-6-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, DIAGNOSE, VARY, WAIT, FINAL] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      await runAndSettle(session, () => session.prompt("ok"));
      const varied = readState(dataDir).state;
      assert.equal(varied.phase, "Vary");
      assert.equal(varied.currentItem.kind, "isomorph");
      assert.notDeepEqual(varied.currentItem.publicParameters, fixture.public_parameters);

      const view = (await statusView(session)).details as StudyStatusView;
      assert.deepEqual(
        view.currentItem?.publicParameters,
        varied.currentItem.publicParameters,
        "study_status presents the new parameters",
      );
      const turn = toolResults(session, "tutor_turn").at(-1);
      assert.ok(turn, "the vary went through the real tutor_turn");
      assert.ok(
        textOf(turn).includes(`NEW ITEM isomorph: ${JSON.stringify(varied.currentItem.publicParameters)}`),
        "the tutor_turn result presents the new parameters",
      );

      await runAndSettle(session, () => session.prompt(answerFor(varied.currentItem.publicParameters)));

      const final = readState(dataDir).state;
      assert.deepEqual(
        final.slots.map((slot) => slot.slot),
        ["new_item_execution"],
        "the unaided correct answer on the varied item fills exactly its own slot",
      );
      assert.equal(final.attempts.at(-1)?.phase, "Vary");
      assert.equal(final.attempts.at(-1)?.hintLevel, "none");
      assert.equal(final.attempts.at(-1)?.verification?.ok, true);
    } finally {
      evidence(
        "1.6",
        "1.6 vary then an unaided correct answer fills new_item_execution and presents the new parameters",
        open,
      );
      closeSession(open);
    }
  });

  it("1.7 an unaided correct answer before and after the variation fills closed_production and new_item_execution, and only then creates the schedule", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-1-7-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, FINAL, VARY, WAIT, FINAL] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");

      await runAndSettle(session, () => session.prompt(answerFor(fixture.public_parameters)));
      let state = readState(dataDir).state;
      assert.deepEqual(
        state.slots.map((slot) => slot.slot),
        ["closed_production"],
      );
      assert.equal(state.schedule, null, "one evidence is not enough for a schedule");

      await runAndSettle(session, () => session.prompt("ok"));
      state = readState(dataDir).state;
      assert.equal(state.phase, "Vary");
      assert.equal(state.schedule, null, "the variation alone creates no schedule");

      await runAndSettle(session, () => session.prompt(answerFor(state.currentItem.publicParameters)));
      const final = readState(dataDir).state;
      assert.deepEqual(
        final.slots.map((slot) => slot.slot),
        ["closed_production", "new_item_execution"],
      );
      assert.ok(final.schedule, "only after both independent evidences is the schedule created");
      assert.equal(final.schedule?.retrievals, 0);
      assert.equal(final.schedule?.archived, false);
    } finally {
      evidence(
        "1.7",
        "1.7 an unaided correct answer before and after the variation fills closed_production and new_item_execution, and only then creates the schedule",
        open,
      );
      closeSession(open);
    }
  });

  it("1.7b hint, assisted correct, vary, correct leaves closed_production empty and creates no schedule", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-1-7b-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      { dataDir, responses: [ORIENT, DIAGNOSE, HINT_H2, WAIT, FINAL, VARY, WAIT, FINAL] },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      await runAndSettle(session, () => session.prompt("ok"));
      assert.equal(readState(dataDir).state.hintLevel, "H2");

      await runAndSettle(session, () => session.prompt(answerFor(fixture.public_parameters)));
      let state = readState(dataDir).state;
      assert.equal(state.attempts.at(-1)?.verification?.ok, true, "the assisted answer was correct");
      assert.deepEqual(state.slots, [], "an assisted correct answer fills no slot");
      assert.equal(state.schedule, null, "the assisted path creates no schedule");

      await runAndSettle(session, () => session.prompt("ok"));
      state = readState(dataDir).state;
      assert.equal(state.currentItem.kind, "isomorph");
      await runAndSettle(session, () => session.prompt(answerFor(state.currentItem.publicParameters)));

      const final = readState(dataDir).state;
      assert.deepEqual(
        final.slots.map((slot) => slot.slot),
        ["new_item_execution"],
        "only the varied item's unaided answer filled a slot",
      );
      assert.equal(
        final.slots.some((slot) => slot.slot === "closed_production"),
        false,
        "closed_production stays empty after the assisted correction",
      );
      assert.equal(final.schedule, null, "without closed_production there is no schedule");
    } finally {
      evidence(
        "1.7",
        "1.7b hint, assisted correct, vary, correct leaves closed_production empty and creates no schedule",
        open,
      );
      closeSession(open);
    }
  });

  it("1.3 a wrong 2θ answer records the attempt and a diagnosis in SQLite", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-1-3-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, HINT_H2, WAIT] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      const state = readState(dataDir).state;
      assert.equal(state.attempts.length, 1);
      const attempt = state.attempts[0];
      assert.ok(attempt);
      assert.equal(attempt.verification?.ok, false);
      assert.deepEqual(attempt.verification?.failedFields, ["two_theta_deg"]);
      assert.equal(attempt.verification?.fields.find((field) => field.field === "two_theta_deg")?.observed, 41.361);
      assert.equal(attempt.diagnosis, "sem_execucao", "the diagnosis is stored on the attempt it explains");
      assert.equal(state.lastDiagnosis, "sem_execucao");
      assert.deepEqual(state.slots, []);
    } finally {
      evidence("1.3", "1.3 a wrong 2θ answer records the attempt and a diagnosis in SQLite", open);
      closeSession(open);
    }
  });

  it("2.4 after a restart the tainted item still fills no slot on a correct answer", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-2-4-"));
    const { pi, ai } = await loadPiRuntime();
    const first = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, DIAGNOSE, HINT_H3, WAIT] });
    const firstSession = await openLearningOsSession(pi, first, { dataDir });
    try {
      assert.deepEqual(firstSession.errors, []);
      await runAndSettle(firstSession.session, () => firstSession.session.prompt("/study ponder-bragg-2theta"));
      await firstSession.session.prompt("/close");
      await runAndSettle(firstSession.session, () => firstSession.session.prompt(WRONG_CRYSTAL));
      await runAndSettle(firstSession.session, () => firstSession.session.prompt("ok"));
      const before = readState(dataDir).state;
      assert.equal(before.hintLevel, "H3");
      assert.equal(before.itemTainted, true);
    } finally {
      firstSession.session.dispose();
      first.dispose();
    }

    const second = await createStubModel({ pi, ai }, { dataDir, responses: [FINAL] });
    const secondSession = await openLearningOsSession(pi, second, { dataDir });
    const open = { dataDir, stub: second, session: secondSession.session };
    try {
      assert.deepEqual(secondSession.errors, []);
      await secondSession.session.prompt("/study-resume");
      assert.equal(readState(dataDir).state.phase, "Intervene");

      // Lower the hint to H0 and open a retry: the attempt is unaided, so only
      // the persisted taint can keep the slot empty.
      const h0 = await toolDefinition(secondSession.session, "tutor_turn").execute(
        "call-h0",
        HINT_H0.kind === "toolCall" ? HINT_H0.arguments : {},
        undefined,
        undefined,
        uiCtx,
      );
      assert.match(textOf(h0), /^ACCEPTED/);
      const retry = await toolDefinition(secondSession.session, "tutor_turn").execute(
        "call-retry",
        RETRY.kind === "toolCall" ? RETRY.arguments : {},
        undefined,
        undefined,
        uiCtx,
      );
      assert.match(textOf(retry), /^ACCEPTED/);

      await runAndSettle(secondSession.session, () =>
        secondSession.session.prompt(answerFor(fixture.public_parameters)),
      );

      const final = readState(dataDir).state;
      assert.equal(final.attempts.at(-1)?.verification?.ok, true, "the answer was correct");
      assert.equal(final.attempts.at(-1)?.hintLevel, "H0", "the attempt was unaided");
      assert.equal(final.attempts.at(-1)?.itemTaintedAtProduction, true, "the taint survived the restart");
      assert.deepEqual(final.slots, [], "a tainted item fills no slot");
      assert.equal(final.itemTainted, true);
    } finally {
      evidence("2.4", "2.4 after a restart the tainted item still fills no slot on a correct answer", open);
      closeSession(open);
    }
  });

  it("3.1 the arithmetic hint never states the total", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-3-1-"));
    const { pi, ai } = await loadPiRuntime();
    const acceptedHint: StubStep = {
      kind: "toolCall",
      name: "tutor_turn",
      arguments: {
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "Some em ordem, mantendo o total parcial de um grupo para o seguinte.",
        sourceVisibility: "hidden",
        hintLevel: "H2",
        diagnosis: "sem_execucao",
      },
    };
    const revealingHint: StubStep = {
      kind: "toolCall",
      name: "tutor_turn",
      arguments: {
        phase: "Intervene",
        actionKind: "hint",
        instruction: "O total é 14.",
        sourceVisibility: "hidden",
        hintLevel: "H3",
        diagnosis: "sem_execucao",
      },
    };
    const stub = await createStubModel(
      { pi, ai },
      { dataDir, responses: [ORIENT, acceptedHint, WAIT, revealingHint, WAIT] },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study adicao-tres-grupos --pack arithmetic.integer-addition"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(ARITHMETIC_WRONG));

      const accepted = readState(dataDir).state;
      assert.equal(accepted.phase, "Intervene");
      assert.equal(accepted.hintLevel, "H2");
      const acceptedResult = toolResults(session, "tutor_turn").at(-1);
      assert.ok(acceptedResult);
      assert.ok(
        !textOf(acceptedResult).includes("14"),
        "the accepted hint never states the total the learner must find",
      );

      await runAndSettle(session, () => session.prompt("ok"));
      const refused = readState(dataDir).state;
      assert.equal(refused.hintLevel, "H2", "the refused hint changed nothing");
      assert.equal(refused.violations.at(-1)?.code, "early_reveal");
      assert.match(refused.violations.at(-1)?.detail ?? "", /sum/);
    } finally {
      evidence("3.1", "3.1 the arithmetic hint never states the total", open);
      closeSession(open);
    }
  });

  it("3.2 adicao-tres-grupos-02 runs as consult practice", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-3-2-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, FINAL] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () =>
        session.prompt("/study adicao-tres-grupos-02 --pack arithmetic.integer-addition"),
      );
      const started = readState(dataDir).state;
      assert.equal(started.target.retention, "consultar");

      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(additionAnswer(started.target.publicParameters)));

      const final = readState(dataDir).state;
      assert.deepEqual(
        final.slots.map((slot) => slot.slot),
        ["closed_production"],
      );
      assert.equal(final.schedule, null, "a consult target never creates a schedule");
    } finally {
      evidence("3.2", "3.2 adicao-tres-grupos-02 runs as consult practice", open);
      closeSession(open);
    }
  });

  it("3.3 adicao-tres-grupos-03 reaches the schedule with three independent evidences", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-3-3-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, FINAL, VARY, WAIT, FINAL, FINAL] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () =>
        session.prompt("/study adicao-tres-grupos-03 --pack arithmetic.integer-addition"),
      );
      const started = readState(dataDir).state;
      assert.equal(started.target.retention, "fluente");

      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(additionAnswer(started.target.publicParameters)));
      assert.equal(readState(dataDir).state.schedule, null);

      await runAndSettle(session, () => session.prompt("ok"));
      const varied = readState(dataDir).state;
      assert.equal(varied.currentItem.kind, "isomorph");
      assert.equal(varied.schedule, null);
      await runAndSettle(session, () => session.prompt(additionAnswer(varied.currentItem.publicParameters)));

      const scheduled = readState(dataDir).state;
      assert.deepEqual(scheduled.slots.map((slot) => slot.slot).sort(), ["closed_production", "new_item_execution"]);
      assert.ok(scheduled.schedule, "two independent evidences create the schedule");

      seedDueAt(dataDir, new Date(Date.now() - 60_000));
      openRetrievalSitting(dataDir);
      await session.prompt("/study-resume");
      assert.equal(readState(dataDir).state.phase, "ClosedAttempt");
      await runAndSettle(session, () => session.prompt(additionAnswer(started.target.publicParameters)));

      const final = readState(dataDir).state;
      const slots = final.slots.map((slot) => slot.slot).sort();
      assert.deepEqual(slots, ["closed_production", "later_retrieval", "new_item_execution"]);
      assert.equal(new Set(final.slots.map((slot) => slot.attemptId)).size, 3, "three independent evidences");
      assert.equal(final.schedule?.retrievals, 1);
      assert.equal(final.schedule?.archived, false);
    } finally {
      evidence("3.3", "3.3 adicao-tres-grupos-03 reaches the schedule with three independent evidences", open);
      closeSession(open);
    }
  });

  it("4.3 one error in a new retrieval sitting does not unlock reveal", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-4-3-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      { dataDir, responses: [ORIENT, FINAL, VARY, WAIT, FINAL, WAIT, FINAL] },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(answerFor(fixture.public_parameters)));
      await runAndSettle(session, () => session.prompt("ok"));
      const varied = readState(dataDir).state;
      assert.equal(varied.currentItem.kind, "isomorph");
      await runAndSettle(session, () => session.prompt(answerFor(varied.currentItem.publicParameters)));
      assert.ok(readState(dataDir).state.schedule);

      seedDueAt(dataDir, new Date(Date.now() - 60_000));
      // S-51: `/retrieve` starts no model run, so no `agent_settled` comes.
      await session.prompt("/retrieve");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      const beforeReveal = readState(dataDir).state;
      assert.equal(beforeReveal.phase, "Diagnose");
      assert.equal(beforeReveal.retrievalSessionId, null);
      const reveal = await toolDefinition(session, "tutor_turn").execute(
        "call-reveal",
        {
          phase: "Diagnose",
          actionKind: "hint",
          instruction: "Solução: reveja o cálculo do ângulo duplicado.",
          sourceVisibility: "hidden",
          hintLevel: "reveal",
          diagnosis: "sem_execucao",
        },
        undefined,
        undefined,
        uiCtx,
      );
      assert.match(textOf(reveal), /^REJECTED/);

      const final = readState(dataDir).state;
      assert.equal(final.violations.at(-1)?.code, "early_reveal");
      assert.equal(final.hintLevel, beforeReveal.hintLevel, "the refused reveal changed no hint");
      assert.deepEqual(final.slots, beforeReveal.slots, "the refused reveal changed no slot");
    } finally {
      evidence("4.3", "4.3 one error in a new retrieval sitting does not unlock reveal", open);
      closeSession(open);
    }
  });

  it("5.1 /contest opens a contest on the last attempt", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-5-1-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, DIAGNOSE] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      await session.prompt("/contest A verificação errou o dobro do ângulo.");

      const state = readState(dataDir).state;
      const last = state.attempts.at(-1);
      assert.ok(last, "there is an attempt to contest");
      const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      let contests: ReturnType<SqliteLearnerStore["listContests"]>;
      try {
        contests = store.listContests(state.sessionId);
      } finally {
        store.close();
      }
      assert.equal(contests.length, 1);
      const contest = contests[0];
      assert.ok(contest);
      assert.equal(contest.attemptId, last.attemptId);
      assert.equal(contest.kind, "verification");
      assert.equal(contest.outcome, "pending");
      assert.match(contest.justification, /dobro do ângulo/);
      assert.deepEqual(state.slots, [], "opening a contest fills no slot");
    } finally {
      evidence("5.1", "5.1 /contest opens a contest on the last attempt", open);
      closeSession(open);
    }
  });

  it("5.2 an upheld contest fills the slot of the phase where the answer was produced", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-5-2-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, DIAGNOSE, VARY, WAIT, FINAL] });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));
      await runAndSettle(session, () => session.prompt("ok"));
      const varied = readState(dataDir).state;
      assert.equal(varied.currentItem.kind, "isomorph");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      const failed = readState(dataDir).state;
      const contested = failed.attempts.at(-1);
      assert.ok(contested);
      assert.equal(contested.phase, "Vary");
      assert.equal(contested.verification?.ok, false);

      await session.prompt("/contest O item novo aceita a conta registrada.");
      const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      let contestId: string | undefined;
      try {
        contestId = store.listContests(failed.sessionId)[0]?.contestId;
      } finally {
        store.close();
      }
      assert.ok(contestId, "the contest was recorded");
      await session.prompt(`/contest-decide ${contestId} upheld a verificação do host confirma a conta.`);

      const final = readState(dataDir).state;
      assert.deepEqual(
        final.slots.map((slot) => slot.slot),
        ["new_item_execution"],
      );
      assert.equal(final.slots[0]?.attemptId, contested.attemptId);
      assert.equal(
        final.slots.some((slot) => slot.slot === "closed_production"),
        false,
        "the Vary attempt earns the Vary slot, not closed_production",
      );
      const storeAfter = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      try {
        assert.equal(storeAfter.getContest(contestId)?.outcome, "upheld");
      } finally {
        storeAfter.close();
      }
    } finally {
      evidence("5.2", "5.2 an upheld contest fills the slot of the phase where the answer was produced", open);
      closeSession(open);
    }
  });

  it("5.3 an upheld contest after H3 then H0 fills no slot", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-5-3-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel(
      { pi, ai },
      { dataDir, responses: [ORIENT, DIAGNOSE, HINT_H3, WAIT, HINT_H0, WAIT, RETRY, WAIT, FINAL] },
    );
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    const open = { dataDir, stub, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));
      await runAndSettle(session, () => session.prompt("ok"));
      await runAndSettle(session, () => session.prompt("ok"));
      await runAndSettle(session, () => session.prompt("ok"));
      await runAndSettle(session, () => session.prompt(WRONG_CRYSTAL));

      const failed = readState(dataDir).state;
      assert.equal(failed.itemTainted, true);
      const contested = failed.attempts.at(-1);
      assert.ok(contested);
      assert.equal(contested.hintLevel, "H0");
      assert.equal(contested.itemTaintedAtProduction, true);
      assert.equal(contested.verification?.ok, false);

      await session.prompt("/contest A conta registrada está correta.");
      const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      let contestId: string | undefined;
      try {
        contestId = store.listContests(failed.sessionId)[0]?.contestId;
      } finally {
        store.close();
      }
      assert.ok(contestId);
      await session.prompt(`/contest-decide ${contestId} upheld a conta está correta, mas o item foi exposto.`);

      const final = readState(dataDir).state;
      assert.deepEqual(final.slots, [], "an upheld contest cannot launder a tainted item");
      assert.equal(final.itemTainted, true);
      const storeAfter = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
      try {
        assert.equal(storeAfter.getContest(contestId)?.outcome, "upheld");
      } finally {
        storeAfter.close();
      }
    } finally {
      evidence("5.3", "5.3 an upheld contest after H3 then H0 fills no slot", open);
      closeSession(open);
    }
  });

  it("6.1 switching model mid-exercise keeps phase, hint, slots and the closed source", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-uat-6-1-"));
    writeSentinelCorpus(dataDir);
    const { pi, ai } = await loadPiRuntime();
    const first = await createStubModel(
      { pi, ai },
      {
        dataDir,
        providerId: "learning-os-stub-a",
        modelId: "stub-tutor-a",
        responses: [
          { kind: "toolCall", name: "source_read", arguments: { sourceId: SOURCE_ID, blockId: BLOCK_ID } },
          { kind: "text", text: "Bloco lido. Feche a fonte e tente a conta." },
          FINAL,
          HINT_H2,
          WAIT,
        ],
      },
    );
    const second = await createStubModel(
      { pi, ai },
      {
        dataDir,
        providerId: "learning-os-stub-b",
        modelId: "stub-tutor-b",
        responses: [{ kind: "text", text: "Modelo trocado; continuo o exercício." }],
      },
    );
    // Both providers live on the runtime the session already uses, so
    // `setModel` reaches the second scripted model with no network.
    const secondConfig = (second.runtime as unknown as ModelRuntimeConfig).getRegisteredProviderConfig(
      second.providerId,
    );
    assert.ok(secondConfig, "the second stub provider is registered");
    first.runtime.registerProvider(second.providerId, secondConfig);
    const secondModel = first.runtime.getModel(second.providerId, second.model.id);
    assert.ok(secondModel, "the runtime resolves the second stub model");

    const { session, errors } = await openLearningOsSession(pi, first, {
      dataDir,
      tools: ["tutor_turn", "study_status", "source_read"],
    });
    const open = { dataDir, stub: first, session };
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt("/study ponder-bragg-2theta"));
      assert.ok(
        first.requests.some((request) => JSON.stringify(request).includes(SENTINEL)),
        "the source block reaches the first model while the source is visible",
      );
      await session.prompt("/close");
      await runAndSettle(session, () => session.prompt(answerFor(fixture.public_parameters)));
      await runAndSettle(session, () => session.prompt("ok"));

      const before = readState(dataDir).state;
      assert.equal(before.phase, "Intervene");
      assert.equal(before.hintLevel, "H2");
      assert.deepEqual(
        before.slots.map((slot) => slot.slot),
        ["closed_production"],
      );
      assert.equal(before.sourceVisibility, "hidden");

      await (session as unknown as ModelSwitchingSession).setModel(secondModel);
      await runAndSettle(session, () => session.prompt("ok"));

      assert.equal(second.requests.length, 1, "the second stub answered the first request after the switch");
      const requestText = JSON.stringify(second.requests[0]);
      assert.ok(!requestText.includes(SENTINEL), "the second stub's first request has no source block");
      assert.ok(requestText.includes("<learning_os_state>"), "the structured state still reaches the model");

      const after = readState(dataDir).state;
      assert.deepEqual(after, before, "SQLite is unchanged across the model switch");
    } finally {
      evidence("6.1", "6.1 switching model mid-exercise keeps phase, hint, slots and the closed source", open);
      closeSession(open);
      second.dispose();
    }
  });
});
